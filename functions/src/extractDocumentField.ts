import { randomUUID } from "crypto";
import { GoogleGenAI, Type } from "@google/genai";
import { defineSecret } from "firebase-functions/params";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { requireRole } from "./auth";

const db = getFirestore();
const geminiApiKey = defineSecret("GEMINI_API_KEY");

const SCANS_COLLECTION = "document_scans";

interface ExtractDocumentFieldRequest {
  imageBase64: string;
  mimeType?: string;
  searchFor: string;
  hint?: string;
  saveImage?: boolean;
  productionBatchId?: string;
  fieldTag?: string;
  line?: string;
}

interface ExtractDocumentFieldResponse {
  ok: boolean;
  configured: boolean;
  value: string | null;
  matchedLabel: string | null;
  detectedLanguage: string | null;
  confidence: number;
  reasoning: string;
  storageSaved: boolean;
  storagePath: string | null;
  scanId: string | null;
}

interface GeminiFieldExtraction {
  extractedValue?: string | null;
  matchedLabel?: string | null;
  detectedLanguage?: string | null;
  confidence?: number;
  reasoning?: string;
}

function safeSegment(raw: string | undefined, fallback: string): string {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

function extFromMime(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes("png")) return "png";
  if (m.includes("webp")) return "webp";
  return "jpg";
}

/**
 * Generell flerspråkig dokument-/etikett-OCR med Gemini.
 * Söker efter angiven måltext (`searchFor`, t.ex. "Batchnummer lock") på valfritt språk
 * (svenska, engelska, polska, tyska m.fl.) och returnerar värdet som textsträng.
 * Om `saveImage: true` sparas fotot i Cloud Storage taggat med produktionsbatchnummer.
 */
export const extractDocumentField = onCall<
  ExtractDocumentFieldRequest,
  Promise<ExtractDocumentFieldResponse>
>(
  {
    region: "europe-west1",
    timeoutSeconds: 30,
    memory: "512MiB",
    secrets: [geminiApiKey],
  },
  async (request) => {
    const user = await requireRole(request, ["admin", "planner", "op1", "op2", "wh"]);

    const {
      imageBase64,
      mimeType = "image/jpeg",
      searchFor,
      hint = "",
      saveImage = false,
      productionBatchId = "",
      fieldTag = "",
      line = "",
    } = request.data ?? {};

    const cleanSearch = String(searchFor ?? "").trim();
    if (!imageBase64 || !cleanSearch) {
      throw new HttpsError("invalid-argument", "Bilddata och 'searchFor' krävs.");
    }

    const apiKey = String(geminiApiKey.value() || process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return {
        ok: false,
        configured: false,
        value: null,
        matchedLabel: null,
        detectedLanguage: null,
        confidence: 0,
        reasoning: "GEMINI_API_KEY är inte konfigurerad på servern ännu.",
        storageSaved: false,
        storagePath: null,
        scanId: null,
      };
    }

    const ai = new GoogleGenAI({ apiKey });
    const model = String(process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();

    const promptLines = [
      "Du är en noggrann OCR- och dokumentläsare för dryckes- och förpackningsproduktion.",
      `Hitta värdet för följande fält i fotot: "${cleanSearch}".`,
      "",
      "Etiketten / pallflaggan / följesedeln kan vara skriven på SVENSKA, ENGELSKA, POLSKA, TYSKA eller annat europeiskt språk.",
      "Vanliga synonymer att känna igen:",
      "- Batchnummer / Lot: Batch, Batch No, Lot, Lot No, L/N, Nr partii, Partia, Seria, Nr serii, Charge, Losnummer, Chargen-Nr.",
      "- Ordernummer: Order, PO, Zamówienie, Nr zamówienia, Auftrag.",
      "- Bäst före: Bäst före, BB, BBE, Best Before, Najlepiej spożyć przed, Data ważności, MHD.",
      "- Artikelnummer: Art nr, SKU, Item, Nr art., Indeks, Artikel-Nr.",
      "",
      "Regler:",
      "1. Läs tecken mycket noggrant (var extra uppmärksam på 0/O, 1/I/L, 3/5/6/8).",
      "2. Returnera ENBART själva värdet i 'extractedValue' (utan rubriken/etikettnamnet framför). Sätt null om det inte finns eller är oläsligt.",
      "3. Ange exakt vilken rubrik/ord du matchade i 'matchedLabel'.",
      "4. Ange språket på dokumentet i 'detectedLanguage' (t.ex. 'Polska', 'Engelska', 'Svenska').",
      "5. Ange säkerhet 0–100 i 'confidence' och ge en kort svensk förklaring i 'reasoning'.",
    ];
    if (hint && hint.trim()) {
      promptLines.push("", `Extra ledtråd: ${hint.trim()}`);
    }

    let extracted: GeminiFieldExtraction = {};
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              { text: promptLines.join("\n") },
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
              extractedValue: { type: Type.STRING, nullable: true },
              matchedLabel: { type: Type.STRING, nullable: true },
              detectedLanguage: { type: Type.STRING, nullable: true },
              confidence: { type: Type.NUMBER },
              reasoning: { type: Type.STRING },
            },
            required: ["confidence", "reasoning"],
          },
        },
      });

      const raw = (response.text || "{}")
        .replace(/```json/gi, "")
        .replace(/```/g, "")
        .trim();
      extracted = JSON.parse(raw) as GeminiFieldExtraction;
    } catch (err: any) {
      console.error(`Fel vid dokument-OCR (modell: ${model}):`, err);
      const status = err?.status ?? "";
      return {
        ok: false,
        configured: true,
        value: null,
        matchedLabel: null,
        detectedLanguage: null,
        confidence: 0,
        reasoning: `Gemini API-fel${status ? ` [${status}]` : ""} med modell '${model}': ${err?.message ?? String(err)}`,
        storageSaved: false,
        storagePath: null,
        scanId: null,
      };
    }

    const cleanValue = extracted.extractedValue ? String(extracted.extractedValue).trim() : null;
    const confidence = Math.min(100, Math.max(0, Math.round(Number(extracted.confidence) || 0)));
    const matchedLabel = extracted.matchedLabel ? String(extracted.matchedLabel).trim() : null;
    const detectedLanguage = extracted.detectedLanguage
      ? String(extracted.detectedLanguage).trim()
      : null;
    const reasoning = extracted.reasoning ? String(extracted.reasoning).trim() : "";

    // Spara bild i Cloud Storage om saveImage=true (taggad med produktionsbatchnummer)
    let storageSaved = false;
    let storagePath: string | null = null;
    const scanId = randomUUID().slice(0, 12);
    const nowIso = new Date().toISOString();
    const batchTag = safeSegment(productionBatchId, "unassigned");
    const tagSlug = safeSegment(fieldTag || cleanSearch, "doc");

    if (saveImage) {
      const ext = extFromMime(mimeType);
      const dateStr = nowIso.slice(0, 10);
      storagePath = `scans/${batchTag}/${dateStr}_${tagSlug}_${scanId}.${ext}`;
      try {
        const buffer = Buffer.from(imageBase64, "base64");
        await getStorage()
          .bucket()
          .file(storagePath)
          .save(buffer, {
            resumable: false,
            contentType: mimeType,
            metadata: {
              cacheControl: "private, max-age=3600",
              metadata: {
                productionBatchId: String(productionBatchId || "").trim(),
                fieldTag: tagSlug,
                searchFor: cleanSearch,
                extractedValue: cleanValue ?? "",
                matchedLabel: matchedLabel ?? "",
                detectedLanguage: detectedLanguage ?? "",
                line: String(line || "").trim(),
                uploadedBy: user.email,
                uploadedAt: nowIso,
              },
            },
          });
        storageSaved = true;
      } catch (err: any) {
        console.warn("Kunde inte spara OCR-bild i Cloud Storage:", err?.message ?? err);
      }
    }

    // Spara spårbarhet i Firestore `document_scans`
    try {
      await db
        .collection(SCANS_COLLECTION)
        .doc(scanId)
        .set({
          scanId,
          productionBatchId: String(productionBatchId || "").trim() || null,
          fieldTag: tagSlug,
          searchFor: cleanSearch,
          extractedValue: cleanValue,
          matchedLabel,
          detectedLanguage,
          confidence,
          reasoning,
          line: String(line || "").trim() || null,
          storageRequested: Boolean(saveImage),
          storageSaved,
          storagePath: storageSaved ? storagePath : null,
          createdBy: user.email,
          createdAtIso: nowIso,
          createdAt: FieldValue.serverTimestamp(),
        });
    } catch (err) {
      console.warn("Kunde inte logga document_scans i Firestore:", err);
    }

    return {
      ok: true,
      configured: true,
      value: cleanValue,
      matchedLabel,
      detectedLanguage,
      confidence,
      reasoning,
      storageSaved,
      storagePath: storageSaved ? storagePath : null,
      scanId,
    };
  }
);
