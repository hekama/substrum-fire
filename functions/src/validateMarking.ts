import { GoogleGenAI, Type } from "@google/genai";
import { defineSecret } from "firebase-functions/params";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { requireRole } from "./auth";

const geminiApiKey = defineSecret("GEMINI_API_KEY");

interface ValidateMarkingRequest {
  imageBase64: string;
  mimeType?: string;
  expectedBatchId: string;
  expectedBbDate: string;
}

interface GeminiOcrPayload {
  ocrAnalysis?: string;
  extractedBatch?: string | null;
  extractedDate?: string | null;
  isTextCentered?: boolean;
  placementReasoning?: string;
}

interface ValidateMarkingResponse {
  ok: boolean;
  configured: boolean;
  status: "OK" | "EJ OK";
  matchPercentage: number;
  reasoning: string;
  detectedText: string;
  ocrAnalysis?: string;
  extractedBatch?: string | null;
  extractedDate?: string | null;
  isTextCentered?: boolean;
  placementReasoning?: string;
}

function cleanAlphaNum(raw: string | null | undefined): string {
  return String(raw ?? "")
    .replace(/[^A-Z0-9]/gi, "")
    .toUpperCase();
}

/**
 * Räknar antal korrekta tecken baserat på Levenshtein-avstånd.
 * Hanterar överhoppade/extra tecken utan att hela strängen förskjuts.
 */
function calculateCharacterMatch(expected: string, actual: string): {
  correctChars: number;
  totalChars: number;
} {
  if (!expected) return { correctChars: 0, totalChars: 0 };
  if (!actual) return { correctChars: 0, totalChars: expected.length };

  const m = expected.length;
  const n = actual.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (expected[i - 1] === actual[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1];
      } else {
        dp[i][j] = 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
  }

  const editDistance = dp[m][n];
  return {
    correctChars: Math.max(0, m - editDistance),
    totalChars: m,
  };
}

/**
 * Bygger normaliserade datumvarianter från t.ex. YYYY-MM-DD eller DD-MM-YYYY
 * så att utskrift som "19-06-2028" matchar Substroms "2028-06-19".
 */
function buildDateCandidates(rawDate: string | null | undefined): string[] {
  const s = String(rawDate ?? "").trim();
  if (!s) return [];
  const candidates = new Set<string>([cleanAlphaNum(s)]);

  const iso = /^(\d{4})[-./](\d{2})[-./](\d{2})$/.exec(s);
  if (iso) {
    const [, yyyy, mm, dd] = iso;
    const yy = yyyy.slice(2);
    candidates.add(`${yyyy}${mm}${dd}`);
    candidates.add(`${dd}${mm}${yyyy}`);
    candidates.add(`${dd}${mm}${yy}`);
    candidates.add(`${mm}${yyyy}`);
  }

  const dmy = /^(\d{2})[-./](\d{2})[-./](\d{4})$/.exec(s);
  if (dmy) {
    const [, dd, mm, yyyy] = dmy;
    const yy = yyyy.slice(2);
    candidates.add(`${dd}${mm}${yyyy}`);
    candidates.add(`${yyyy}${mm}${dd}`);
    candidates.add(`${dd}${mm}${yy}`);
    candidates.add(`${mm}${yyyy}`);
  }

  return Array.from(candidates).filter(Boolean);
}

function bestDateMatch(
  expectedRaw: string,
  actualRaw: string | null | undefined
): { correctChars: number; totalChars: number } {
  const expCandidates = buildDateCandidates(expectedRaw);
  const actClean = cleanAlphaNum(actualRaw);

  if (expCandidates.length === 0) return { correctChars: 0, totalChars: 0 };
  if (!actClean) return { correctChars: 0, totalChars: expCandidates[0].length };

  let best = { correctChars: 0, totalChars: expCandidates[0].length };
  let bestRatio = -1;

  for (const exp of expCandidates) {
    const res = calculateCharacterMatch(exp, actClean);
    const ratio = res.totalChars > 0 ? res.correctChars / res.totalChars : 0;
    if (ratio > bestRatio) {
      bestRatio = ratio;
      best = res;
    }
  }
  return best;
}

/**
 * Blind OCR + deterministisk Levenshtein-validering av burkbotten/lasermärkning.
 * AI agerar enbart "ögon" (ser aldrig förväntat facit), TypeScript agerar "hjärna".
 * Degraderar graciöst om GEMINI_API_KEY ännu inte konfigurerats på servern.
 */
export const validateMarking = onCall<ValidateMarkingRequest, Promise<ValidateMarkingResponse>>(
  {
    region: "europe-west1",
    timeoutSeconds: 30,
    memory: "512MiB",
    secrets: [geminiApiKey],
  },
  async (request) => {
    await requireRole(request, ["admin", "planner", "op1", "op2"]);

    const {
      imageBase64,
      mimeType = "image/jpeg",
      expectedBatchId,
      expectedBbDate = "",
    } = request.data ?? {};

    if (!imageBase64 || !expectedBatchId) {
      throw new HttpsError("invalid-argument", "Bilddata och förväntat BatchID krävs.");
    }

    const apiKey = String(geminiApiKey.value() || process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return {
        ok: false,
        configured: false,
        status: "EJ OK",
        matchPercentage: 0,
        detectedText: "",
        reasoning:
          "GEMINI_API_KEY är inte konfigurerad på servern ännu – gör manuell bedömning av märkningen nedan.",
      };
    }

    const ai = new GoogleGenAI({ apiKey });
    const model = String(process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();

    // Strikt "blind" prompt – förväntat facit skickas ALDRIG till AI:n för att eliminera gissningsbias
    const prompt = [
      "Analysera bläckstråle- eller lasermärkningen på denna burkbotten eller förpackning.",
      "Bläckstråleskrift har få bläckdroppar per siffra – var extra skeptisk och dubbelkolla siffror som 3, 5, 6 och 8 som lätt blandas ihop.",
      "",
      "Gör följande i exakt denna ordning:",
      "1. Visuell steg-för-steg-analys (ocrAnalysis): beskriv kort hur tecknen formas och notera tveksamma siffror (t.ex. öppen/sluten ögla på 6 eller 8).",
      "2. Extrahera Batchnumret baserat på analysen (extractedBatch). Sätt null om ej läsbart.",
      "3. Extrahera Bäst-före-datumet i formatet DD-MM-YYYY eller YYYY-MM-DD (extractedDate). Sätt null om ej läsbart.",
      "4. Bedöm om texten är centrerad och tydligt placerad på burkbottnen (isTextCentered) och ge en kort förklaring (placementReasoning).",
      "",
      "Svara på svenska i det strikta JSON-formatet.",
    ].join("\n");

    let response;
    try {
      response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType,
                  data: imageBase64,
                },
              },
            ],
          },
        ],
        config: {
          temperature: 0.0,
          topK: 1,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              ocrAnalysis: { type: Type.STRING },
              extractedBatch: { type: Type.STRING, nullable: true },
              extractedDate: { type: Type.STRING, nullable: true },
              isTextCentered: { type: Type.BOOLEAN },
              placementReasoning: { type: Type.STRING },
            },
            required: ["ocrAnalysis", "isTextCentered", "placementReasoning"],
          },
        },
      });
    } catch (err: any) {
      console.error(`Gemini API-fel (modell: ${model}):`, err);
      const status = err?.status ?? "";
      return {
        ok: false,
        configured: true,
        status: "EJ OK",
        matchPercentage: 0,
        detectedText: "",
        reasoning: `Gemini API-fel${status ? ` [${status}]` : ""} med modell '${model}': ${err?.message ?? String(err)}`,
      };
    }

    const raw = (response.text || "{}")
      .replace(/```json/gi, "")
      .replace(/```/g, "")
      .trim();

    let aiData: GeminiOcrPayload;
    try {
      aiData = JSON.parse(raw) as GeminiOcrPayload;
    } catch {
      return {
        ok: true,
        configured: true,
        status: "EJ OK",
        matchPercentage: 0,
        detectedText: raw.slice(0, 120),
        reasoning: `AI formaterade svaret fel: ${raw.slice(0, 240)}`,
      };
    }

    // Programmatisk tecken-för-tecken-jämförelse (Levenshtein)
    const cleanExpBatch = cleanAlphaNum(expectedBatchId);
    const cleanAiBatch = cleanAlphaNum(aiData.extractedBatch);
    const batchResult = calculateCharacterMatch(cleanExpBatch, cleanAiBatch);
    const dateResult = bestDateMatch(expectedBbDate, aiData.extractedDate);

    const totalExpectedChars = batchResult.totalChars + dateResult.totalChars;
    const totalCorrectChars = batchResult.correctChars + dateResult.correctChars;
    let score = totalExpectedChars > 0 ? totalCorrectChars / totalExpectedChars : 0;

    const reasonParts: string[] = [
      `Batch: ${batchResult.correctChars}/${batchResult.totalChars} tecken rätt (läste '${aiData.extractedBatch || "Inget"}', förväntade '${expectedBatchId}').`,
    ];
    if (dateResult.totalChars > 0) {
      reasonParts.push(
        `Datum: ${dateResult.correctChars}/${dateResult.totalChars} tecken rätt (läste '${aiData.extractedDate || "Inget"}', förväntade '${expectedBbDate}').`
      );
    }

    if (aiData.isTextCentered === false) {
      score -= 0.15;
      reasonParts.push(`PLACERING (-15%): ${aiData.placementReasoning || "Texten är ej centrerad."}`);
    } else {
      reasonParts.push("Placering OK.");
    }

    const matchPercentage = Math.min(100, Math.max(0, Math.round(score * 100)));
    const status: "OK" | "EJ OK" = matchPercentage >= 85 ? "OK" : "EJ OK";
    const detectedText = [aiData.extractedBatch, aiData.extractedDate].filter(Boolean).join(" | ");

    return {
      ok: true,
      configured: true,
      status,
      matchPercentage,
      detectedText,
      reasoning: reasonParts.join(" "),
      ocrAnalysis: aiData.ocrAnalysis || "",
      extractedBatch: aiData.extractedBatch ?? null,
      extractedDate: aiData.extractedDate ?? null,
      isTextCentered: aiData.isTextCentered,
      placementReasoning: aiData.placementReasoning || "",
    };
  }
);
