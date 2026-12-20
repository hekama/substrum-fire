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
const MATERIAL_IMAGES_COLLECTION = "material_flag_images";

export type PackagingMaterialType =
  | "carton"
  | "shrink_film"
  | "can_label"
  | "pallet_label";

const VALID_MATERIAL_TYPES: readonly PackagingMaterialType[] = [
  "carton",
  "shrink_film",
  "can_label",
  "pallet_label",
];

const MATERIAL_LABELS: Record<PackagingMaterialType, string> = {
  carton: "Kartong / Tråg (pallflagga)",
  shrink_film: "Krympplast / Sträckfilm (pall-/rullflagga)",
  can_label: "Burketikett (rull-/pallflagga)",
  pallet_label: "Färdig pallflagga / Pallmärkning",
};

interface ScanMaterialFlagRequest {
  imageBase64: string;
  mimeType?: string;
  materialType: PackagingMaterialType;
  batchDocId?: string;
  productionBatchId?: string;
  expectedArticleNo?: string;
  expectedBatchId?: string;
  line?: string;
  hint?: string;
}

interface ScanMaterialFlagResponse {
  ok: boolean;
  configured: boolean;
  materialType: PackagingMaterialType;
  batchCode: string | null;
  articleNo: string | null;
  matchedLabel: string | null;
  detectedLanguage: string | null;
  confidence: number;
  reasoning: string;
  storageSaved: boolean;
  imageReused: boolean;
  storagePath: string | null;
  scanId: string | null;
  originalScanId: string | null;
  dedupKey: string | null;
  matchesExpectedBatch: boolean | null;
}

interface GeminiMaterialExtraction {
  batchCode?: string | null;
  articleNo?: string | null;
  matchedLabel?: string | null;
  detectedLanguage?: string | null;
  confidence?: number;
  reasoning?: string;
}

function normalizeCode(raw: string | null | undefined): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "");
}

function safeSegment(raw: string | undefined | null, fallback: string): string {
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

function getSwedishNowHm(): string {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return fmt.format(new Date()).slice(0, 5);
}

function cleanTriState(v: unknown): "OK" | "EJ OK" | "-" | "" {
  if (v === "OK" || v === "EJ OK" || v === "-") return v;
  return "";
}

function toNumOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

async function rebuildBatchPackagingSummary(batchDocId: string) {
  const batchRef = db.collection("batches").doc(batchDocId);
  const [ctrlSnap, scanSnap] = await Promise.all([
    batchRef.collection("packaging_controls").get(),
    batchRef.collection("packaging_scans").get(),
  ]);

  const controls = ctrlSnap.docs.map((d) => d.data());
  controls.sort((a, b) => {
    const sa = Number(a.slotIndex ?? 0);
    const sb = Number(b.slotIndex ?? 0);
    if (sa !== sb) return sa - sb;
    return String(a.time ?? "").localeCompare(String(b.time ?? ""));
  });

  let latestCartonBatch = "";
  let latestCartonArticle = "";
  let latestCartonImagePath = "";
  let latestShrinkFilmBatch = "";
  let latestShrinkFilmArticle = "";
  let latestShrinkFilmImagePath = "";
  let latestCanLabelBatch = "";
  let latestCanLabelArticle = "";
  let latestCanLabelImagePath = "";
  let latestPalletMarkingArticle = "";
  let latestPalletMarkingBatch = "";
  let latestPalletMarkingImagePath = "";
  let latestPalletsProduced: number | null = null;
  let lastTime = "";

  // Först från skanningar (i tidsordning)
  const scans = scanSnap.docs.map((d) => d.data());
  scans.sort((a, b) => String(a.createdAtIso ?? "").localeCompare(String(b.createdAtIso ?? "")));
  for (const s of scans) {
    const mt = s.materialType as PackagingMaterialType;
    if (mt === "carton") {
      if (s.batchCode) latestCartonBatch = String(s.batchCode);
      if (s.articleNo) latestCartonArticle = String(s.articleNo);
      if (s.storagePath) latestCartonImagePath = String(s.storagePath);
    } else if (mt === "shrink_film") {
      if (s.batchCode) latestShrinkFilmBatch = String(s.batchCode);
      if (s.articleNo) latestShrinkFilmArticle = String(s.articleNo);
      if (s.storagePath) latestShrinkFilmImagePath = String(s.storagePath);
    } else if (mt === "can_label") {
      if (s.batchCode) latestCanLabelBatch = String(s.batchCode);
      if (s.articleNo) latestCanLabelArticle = String(s.articleNo);
      if (s.storagePath) latestCanLabelImagePath = String(s.storagePath);
    } else if (mt === "pallet_label") {
      if (s.articleNo) latestPalletMarkingArticle = String(s.articleNo);
      if (s.batchCode) latestPalletMarkingBatch = String(s.batchCode);
      if (s.storagePath) latestPalletMarkingImagePath = String(s.storagePath);
    }
  }

  // Sedan överlagrat med senaste kontrollrader (manuella ändringar vinner)
  for (const c of controls) {
    if (c.cartonBatchNo) latestCartonBatch = String(c.cartonBatchNo);
    if (c.cartonArticleNo) latestCartonArticle = String(c.cartonArticleNo);
    if (c.cartonImagePath) latestCartonImagePath = String(c.cartonImagePath);
    if (c.shrinkFilmBatchNo) latestShrinkFilmBatch = String(c.shrinkFilmBatchNo);
    if (c.shrinkFilmArticleNo) latestShrinkFilmArticle = String(c.shrinkFilmArticleNo);
    if (c.shrinkFilmImagePath) latestShrinkFilmImagePath = String(c.shrinkFilmImagePath);
    if (c.canLabelBatchNo) latestCanLabelBatch = String(c.canLabelBatchNo);
    if (c.canLabelArticleNo) latestCanLabelArticle = String(c.canLabelArticleNo);
    if (c.canLabelImagePath) latestCanLabelImagePath = String(c.canLabelImagePath);
    if (c.palletMarkingArticleNo) latestPalletMarkingArticle = String(c.palletMarkingArticleNo);
    if (c.palletMarkingBatchNo) latestPalletMarkingBatch = String(c.palletMarkingBatchNo);
    if (c.palletMarkingImagePath) latestPalletMarkingImagePath = String(c.palletMarkingImagePath);
    if (c.palletsProduced !== null && c.palletsProduced !== undefined) {
      latestPalletsProduced = Number(c.palletsProduced);
    }
    if (c.time) lastTime = String(c.time);
  }

  await batchRef.set(
    {
      packagingSummary: {
        controlCount: controls.length,
        scanCount: scans.length,
        lastControlTime: lastTime,
        cartonBatchNo: latestCartonBatch,
        cartonArticleNo: latestCartonArticle,
        cartonImagePath: latestCartonImagePath,
        shrinkFilmBatchNo: latestShrinkFilmBatch,
        shrinkFilmArticleNo: latestShrinkFilmArticle,
        shrinkFilmImagePath: latestShrinkFilmImagePath,
        canLabelBatchNo: latestCanLabelBatch,
        canLabelArticleNo: latestCanLabelArticle,
        canLabelImagePath: latestCanLabelImagePath,
        palletMarkingArticleNo: latestPalletMarkingArticle,
        palletMarkingBatchNo: latestPalletMarkingBatch,
        palletMarkingImagePath: latestPalletMarkingImagePath,
        palletsProduced: latestPalletsProduced,
        updatedAt: FieldValue.serverTimestamp(),
      },
    },
    { merge: true }
  );
}

/**
 * 1. Flerspråkig AI-OCR för material- och pallflaggor (P02) med smart bilddeduplicering.
 * Extraherar både batchkod och artikelnummer. Om en bild redan finns för samma material + batch
 * sparas ingen ny bild i Cloud Storage utan den ursprungliga bilden återanvänds via referens.
 */
export const scanMaterialFlag = onCall<
  ScanMaterialFlagRequest,
  Promise<ScanMaterialFlagResponse>
>(
  {
    region: "europe-west1",
    timeoutSeconds: 30,
    memory: "512MiB",
    secrets: [geminiApiKey],
  },
  async (request) => {
    const user = await requireRole(request, ["admin", "planner", "op2", "op1"]);

    const {
      imageBase64,
      mimeType = "image/jpeg",
      materialType,
      batchDocId = "",
      productionBatchId = "",
      expectedArticleNo = "",
      expectedBatchId = "",
      line = "",
      hint = "",
    } = request.data ?? {};

    if (!imageBase64) {
      throw new HttpsError("invalid-argument", "Bilddata saknas.");
    }
    if (!VALID_MATERIAL_TYPES.includes(materialType)) {
      throw new HttpsError("invalid-argument", `Ogiltig materialtyp: '${materialType}'.`);
    }

    const apiKey = String(geminiApiKey.value() || process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return {
        ok: false,
        configured: false,
        materialType,
        batchCode: null,
        articleNo: null,
        matchedLabel: null,
        detectedLanguage: null,
        confidence: 0,
        reasoning: "GEMINI_API_KEY är inte konfigurerad på servern ännu.",
        storageSaved: false,
        imageReused: false,
        storagePath: null,
        scanId: null,
        originalScanId: null,
        dedupKey: null,
        matchesExpectedBatch: null,
      };
    }

    const ai = new GoogleGenAI({ apiKey });
    const model = String(process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
    const matLabel = MATERIAL_LABELS[materialType];

    const promptLines = [
      "Du är en mycket noggrann OCR-läsare för förpackningsmaterial och pallflaggor i dryckesproduktion.",
      `Du läser en etikett / pallflagga för: ${matLabel}.`,
      "",
      "Extrahera följande två fält ur bilden (etiketten kan vara på SVENSKA, ENGELSKA, POLSKA, TYSKA eller annat europeiskt språk):",
      "1. 'batchCode': Batchnummer / Lotnummer / Produktionsorder / Charge på materialet eller pallen.",
      "   Synonymer: Batch, Batchnr, Batch No, Lot, Lot No, L/N, Nr partii, Partia, Seria, Charge, Chargen-Nr, Losnummer, Order, PO, Prod.nr.",
      "2. 'articleNo': Artikelnummer / Produktkod / SKU på etiketten eller pallflaggan.",
      "   Synonymer: Art.nr, Artikel, Artikelnummer, Art No, Item, SKU, Indeks, Nr art., Material, Mat.nr, Banco Art.",
      "",
      "Regler:",
      "- Läs tecken ytterst noggrant (särskilt 0/O, 1/I/L, 3/5/6/8).",
      "- Returnera ENBART själva värdet i 'batchCode' och 'articleNo' (utan etiketttext framför). Sätt null om fältet saknas eller är oläsligt.",
      "- Om det är en färdig pallflagga (pallet_label) och den har både artikelnummer (t.ex. 5 siffror som 19194 eller 27554) och batchkod (t.ex. 2755419122026), extrahera båda i respektive fält.",
      "- Ange vilken rubrik du matchade i 'matchedLabel', språket i 'detectedLanguage', säkerhet 0–100 i 'confidence' och kort svensk förklaring i 'reasoning'.",
    ];
    if (expectedArticleNo || expectedBatchId) {
      promptLines.push(
        "",
        `Kontext för aktiv produktionsbatch (enbart ledtråd – gissa aldrig om texten inte syns i bilden): Art.nr=${expectedArticleNo || "–"}, Batch=${expectedBatchId || "–"}`
      );
    }
    if (hint && hint.trim()) {
      promptLines.push("", `Extra ledtråd: ${hint.trim()}`);
    }

    let extracted: GeminiMaterialExtraction = {};
    try {
      const response = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              { text: promptLines.join("\n") },
              { inlineData: { mimeType, data: imageBase64 } },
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
              batchCode: { type: Type.STRING, nullable: true },
              articleNo: { type: Type.STRING, nullable: true },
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
      extracted = JSON.parse(raw) as GeminiMaterialExtraction;
    } catch (err: any) {
      console.error(`Fel vid material-OCR (${materialType}, modell ${model}):`, err);
      return {
        ok: false,
        configured: true,
        materialType,
        batchCode: null,
        articleNo: null,
        matchedLabel: null,
        detectedLanguage: null,
        confidence: 0,
        reasoning: `Gemini API-fel med modell '${model}': ${err?.message ?? String(err)}`,
        storageSaved: false,
        imageReused: false,
        storagePath: null,
        scanId: null,
        originalScanId: null,
        dedupKey: null,
        matchesExpectedBatch: null,
      };
    }

    const batchCode = extracted.batchCode ? String(extracted.batchCode).trim() : null;
    const articleNo = extracted.articleNo ? String(extracted.articleNo).trim() : null;
    const confidence = Math.min(100, Math.max(0, Math.round(Number(extracted.confidence) || 0)));
    const matchedLabel = extracted.matchedLabel ? String(extracted.matchedLabel).trim() : null;
    const detectedLanguage = extracted.detectedLanguage
      ? String(extracted.detectedLanguage).trim()
      : null;
    const reasoning = extracted.reasoning ? String(extracted.reasoning).trim() : "";

    const normBatch = normalizeCode(batchCode);
    const normArt = normalizeCode(articleNo);
    const scanId = randomUUID().slice(0, 12);
    const nowIso = new Date().toISOString();

    // Kontrollera matchning mot förväntad batch för färdig pallflagga
    let matchesExpectedBatch: boolean | null = null;
    if (materialType === "pallet_label" && (expectedArticleNo || expectedBatchId)) {
      const expArtNorm = normalizeCode(expectedArticleNo);
      const expBatchNorm = normalizeCode(expectedBatchId);
      const artOk = !expArtNorm || !normArt || normArt === expArtNorm || normArt.includes(expArtNorm);
      const batchOk =
        !expBatchNorm ||
        !normBatch ||
        normBatch === expBatchNorm ||
        normBatch.includes(expBatchNorm) ||
        (expArtNorm && normBatch === expArtNorm);
      if (normArt || normBatch) {
        matchesExpectedBatch = Boolean(artOk && batchOk);
      } else {
        matchesExpectedBatch = false;
      }
    }

    // Bygg dedupliceringsnyckel:
    // - För råmaterial (carton, shrink_film, can_label): dedup tvärs över batcher på (materialType + batchCode [+ ev. olika articleNo])
    // - För färdig pallflagga (pallet_label): dedup per produktionsbatch + avläst kod
    let dedupKey: string | null = null;
    let existingDoc: FirebaseFirestore.DocumentSnapshot | null = null;

    if (materialType === "pallet_label") {
      const prodScope = safeSegment(productionBatchId || batchDocId, "unassigned");
      const codePart = normBatch || normArt;
      if (codePart) {
        dedupKey = `pallet_label__${prodScope}__${codePart}`;
        const snap = await db.collection(MATERIAL_IMAGES_COLLECTION).doc(dedupKey).get();
        if (snap.exists && snap.data()?.storagePath) {
          existingDoc = snap;
        }
      }
    } else if (normBatch) {
      const baseKey = `${materialType}__${normBatch}`;
      const artKey = normArt ? `${materialType}__${normBatch}__${normArt}` : baseKey;

      if (normArt) {
        const exactSnap = await db.collection(MATERIAL_IMAGES_COLLECTION).doc(artKey).get();
        if (exactSnap.exists && exactSnap.data()?.storagePath) {
          existingDoc = exactSnap;
          dedupKey = artKey;
        } else {
          const baseSnap = await db.collection(MATERIAL_IMAGES_COLLECTION).doc(baseKey).get();
          const baseData = baseSnap.data();
          if (
            baseSnap.exists &&
            baseData?.storagePath &&
            (!baseData.normArticleNo || baseData.normArticleNo === normArt)
          ) {
            existingDoc = baseSnap;
            dedupKey = baseKey;
          } else {
            dedupKey = baseSnap.exists ? artKey : baseKey;
          }
        }
      } else {
        const baseSnap = await db.collection(MATERIAL_IMAGES_COLLECTION).doc(baseKey).get();
        if (baseSnap.exists && baseSnap.data()?.storagePath) {
          existingDoc = baseSnap;
          dedupKey = baseKey;
        } else {
          // Fallback: om en tidigare skanning av samma material+batch hade artikelnummer
          const qSnap = await db
            .collection(MATERIAL_IMAGES_COLLECTION)
            .where("materialType", "==", materialType)
            .where("normBatchCode", "==", normBatch)
            .limit(1)
            .get();
          if (!qSnap.empty && qSnap.docs[0].data()?.storagePath) {
            existingDoc = qSnap.docs[0];
            dedupKey = qSnap.docs[0].id;
          } else {
            dedupKey = baseKey;
          }
        }
      }
    }

    let storageSaved = false;
    let imageReused = false;
    let storagePath: string | null = null;
    let originalScanId: string = scanId;

    if (existingDoc && existingDoc.exists && existingDoc.data()?.storagePath) {
      // Samma material + batch finns redan → återanvänd första bilden, ladda ej upp dubblett!
      const prev = existingDoc.data()!;
      storagePath = String(prev.storagePath);
      originalScanId = String(prev.originalScanId ?? existingDoc.id);
      imageReused = true;
      storageSaved = true;

      try {
        await existingDoc.ref.set(
          {
            usageCount: FieldValue.increment(1),
            lastUsedAt: FieldValue.serverTimestamp(),
            lastUsedBatchId: productionBatchId || batchDocId || null,
            ...(normArt && !prev.normArticleNo
              ? { articleNo, normArticleNo: normArt }
              : {}),
          },
          { merge: true }
        );
      } catch (err) {
        console.warn("Kunde inte uppdatera usageCount på material_flag_images:", err);
      }
    } else {
      // Ny materialbatch (eller oläslig kod men bilden sparas ändå för spårbarhet)
      const ext = extFromMime(mimeType);
      const dateStr = nowIso.slice(0, 10);
      const codeSlug = safeSegment(normBatch || normArt || productionBatchId, "flag");
      storagePath = `scans/materials/${materialType}/${dateStr}_${codeSlug}_${scanId}.${ext}`;

      try {
        const buffer = Buffer.from(imageBase64, "base64");
        await getStorage()
          .bucket()
          .file(storagePath)
          .save(buffer, {
            resumable: false,
            contentType: mimeType,
            metadata: {
              cacheControl: "private, max-age=86400",
              metadata: {
                materialType,
                batchCode: batchCode ?? "",
                articleNo: articleNo ?? "",
                productionBatchId: String(productionBatchId || "").trim(),
                batchDocId: String(batchDocId || "").trim(),
                dedupKey: dedupKey ?? "",
                line: String(line || "").trim(),
                uploadedBy: user.email,
                uploadedAt: nowIso,
              },
            },
          });
        storageSaved = true;

        // Registrera som kanonisk bild i material_flag_images om vi har en giltig dedupKey
        if (dedupKey) {
          await db
            .collection(MATERIAL_IMAGES_COLLECTION)
            .doc(dedupKey)
            .set(
              {
                dedupKey,
                materialType,
                batchCode: batchCode ?? null,
                normBatchCode: normBatch || null,
                articleNo: articleNo ?? null,
                normArticleNo: normArt || null,
                storagePath,
                originalScanId: scanId,
                firstBatchDocId: batchDocId || null,
                firstProductionBatchId: productionBatchId || null,
                usageCount: 1,
                createdBy: user.email,
                createdAtIso: nowIso,
                createdAt: FieldValue.serverTimestamp(),
                lastUsedAt: FieldValue.serverTimestamp(),
              },
              { merge: true }
            );
        }
      } catch (err: any) {
        console.warn("Kunde inte spara pallflaggebild i Cloud Storage:", err?.message ?? err);
        storagePath = null;
      }
    }

    const scanRecord = {
      scanId,
      originalScanId,
      materialType,
      fieldTag: materialType,
      searchFor: matLabel,
      batchDocId: batchDocId || null,
      productionBatchId: String(productionBatchId || "").trim() || null,
      batchCode,
      articleNo,
      extractedValue: batchCode || articleNo || null,
      matchedLabel,
      detectedLanguage,
      confidence,
      reasoning,
      matchesExpectedBatch,
      dedupKey,
      imageReused,
      storageRequested: true,
      storageSaved,
      storagePath,
      line: String(line || "").trim() || null,
      createdBy: user.email,
      createdAtIso: nowIso,
      createdAt: FieldValue.serverTimestamp(),
    };

    // 1. Global spårbarhetslogg
    try {
      await db.collection(SCANS_COLLECTION).doc(scanId).set(scanRecord);
    } catch (err) {
      console.warn("Kunde inte logga document_scans:", err);
    }

    // 2. Koppla direkt till samma produktionsbatch (`batches/{batchDocId}/packaging_scans`)
    if (batchDocId) {
      try {
        await db
          .collection("batches")
          .doc(batchDocId)
          .collection("packaging_scans")
          .doc(scanId)
          .set(scanRecord);
        await rebuildBatchPackagingSummary(batchDocId);
      } catch (err) {
        console.warn("Kunde inte spara packaging_scans på batch:", err);
      }
    }

    return {
      ok: true,
      configured: true,
      materialType,
      batchCode,
      articleNo,
      matchedLabel,
      detectedLanguage,
      confidence,
      reasoning,
      storageSaved,
      imageReused,
      storagePath,
      scanId,
      originalScanId,
      dedupKey,
      matchesExpectedBatch,
    };
  }
);

/**
 * 2. Hämtar en lagrad pallflaggebild från låst Cloud Storage som base64 data-URL för visning i UI.
 */
export const getScanImage = onCall(
  {
    region: "europe-west1",
    timeoutSeconds: 20,
    memory: "512MiB",
  },
  async (request) => {
    await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);

    const { storagePath } = (request.data ?? {}) as { storagePath?: string };
    const cleanPath = String(storagePath ?? "").trim();

    if (!cleanPath || !cleanPath.startsWith("scans/") || cleanPath.includes("..")) {
      throw new HttpsError("invalid-argument", "Ogiltig sökväg till skannad bild.");
    }

    try {
      const file = getStorage().bucket().file(cleanPath);
      const [exists] = await file.exists();
      if (!exists) {
        throw new HttpsError("not-found", "Hittade ingen lagrad bild på angiven sökväg.");
      }

      const [[meta], [buffer]] = await Promise.all([file.getMetadata(), file.download()]);
      const contentType = String(meta.contentType || "image/jpeg");
      const dataUrl = `data:${contentType};base64,${buffer.toString("base64")}`;

      return {
        ok: true,
        storagePath: cleanPath,
        contentType,
        dataUrl,
        metadata: meta.metadata ?? {},
      };
    } catch (err: any) {
      if (err instanceof HttpsError) throw err;
      console.error("Kunde inte hämta skannad bild:", err);
      throw new HttpsError("internal", "Kunde inte ladda bilden från lagring.");
    }
  }
);

/**
 * 3. Logga eller uppdatera P02 Kartongvikare-kontroll (Uppstart eller timme 1..N) på samma batch.
 */
export const logPackagingControl = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op2"]);

  const data = (request.data ?? {}) as {
    batchDocId?: string;
    line?: string;
    controlId?: string;
    slotIndex?: number;
    slotType?: "startup" | "hourly";
    time?: string;
    cartonBatchNo?: string;
    cartonArticleNo?: string;
    cartonScanId?: string;
    cartonImagePath?: string;
    canLabelOk?: string;
    canLabelBatchNo?: string;
    canLabelArticleNo?: string;
    canLabelScanId?: string;
    canLabelImagePath?: string;
    gluedCartonOk?: string;
    shrinkFilmBatchNo?: string;
    shrinkFilmArticleNo?: string;
    shrinkFilmScanId?: string;
    shrinkFilmImagePath?: string;
    casesPerPallet?: number | string | null;
    wrappedPalletOk?: string;
    palletMarkingArticleNo?: string;
    palletMarkingBatchNo?: string;
    palletMarkingScanId?: string;
    palletMarkingImagePath?: string;
    palletMarkingMatch?: boolean | null;
    palletsProduced?: number | string | null;
    trayOrCartonLabelOk?: string;
    signature?: string;
    signatureImage?: string;
  };

  let parentBatchId = String(data.batchDocId ?? "").trim();

  if (parentBatchId) {
    const bSnap = await db.collection("batches").doc(parentBatchId).get();
    if (!bSnap.exists) {
      throw new HttpsError("not-found", `Hittade ingen batch med ID '${parentBatchId}'.`);
    }
  } else if (data.line) {
    const lineSnap = await db.collection("lines").doc(data.line).get();
    const lineData = lineSnap.data();
    if (!lineData?.activeBatchId) {
      throw new HttpsError(
        "failed-precondition",
        `Ingen aktiv batch på linje ${data.line}. Vänta tills P01 startat batchen eller välj en batch i skiftet.`
      );
    }
    parentBatchId = String(lineData.activeBatchId);
  } else {
    throw new HttpsError("invalid-argument", "'batchDocId' eller 'line' krävs.");
  }

  const batchRef = db.collection("batches").doc(parentBatchId);
  const colRef = batchRef.collection("packaging_controls");

  const controlId =
    data.controlId && data.controlId.trim() ? data.controlId.trim() : randomUUID();
  const controlRef = colRef.doc(controlId);
  const existing = await controlRef.get();
  const existingData = existing.data() ?? {};

  // Bestäm slotIndex (0 = Uppstart, 1..N = timkontroller) om det är en ny rad
  let slotIndex: number;
  if (typeof data.slotIndex === "number" && Number.isFinite(data.slotIndex) && data.slotIndex >= 0) {
    slotIndex = Math.floor(data.slotIndex);
  } else if (existing.exists && typeof existingData.slotIndex === "number") {
    slotIndex = existingData.slotIndex;
  } else {
    const allSnap = await colRef.get();
    if (allSnap.empty) {
      slotIndex = 0; // Första kolumnen blir Uppstart
    } else {
      let maxSlot = -1;
      allSnap.forEach((d) => {
        const s = Number(d.data().slotIndex ?? 0);
        if (s > maxSlot) maxSlot = s;
      });
      slotIndex = maxSlot + 1;
    }
  }

  const slotType: "startup" | "hourly" =
    data.slotType === "startup" || slotIndex === 0 ? "startup" : "hourly";
  const displayTime = (data.time ?? existingData.time ?? getSwedishNowHm()).trim().slice(0, 5);

  const pickStr = (incoming: string | undefined, prev: unknown) =>
    incoming !== undefined ? String(incoming).trim() : String(prev ?? "");

  await controlRef.set(
    {
      controlId,
      parentBatchId,
      slotIndex,
      slotType,
      time: displayTime,
      cartonBatchNo: pickStr(data.cartonBatchNo, existingData.cartonBatchNo),
      cartonArticleNo: pickStr(data.cartonArticleNo, existingData.cartonArticleNo),
      cartonScanId: pickStr(data.cartonScanId, existingData.cartonScanId),
      cartonImagePath: pickStr(data.cartonImagePath, existingData.cartonImagePath),
      canLabelOk:
        data.canLabelOk !== undefined
          ? cleanTriState(data.canLabelOk)
          : String(existingData.canLabelOk ?? ""),
      canLabelBatchNo: pickStr(data.canLabelBatchNo, existingData.canLabelBatchNo),
      canLabelArticleNo: pickStr(data.canLabelArticleNo, existingData.canLabelArticleNo),
      canLabelScanId: pickStr(data.canLabelScanId, existingData.canLabelScanId),
      canLabelImagePath: pickStr(data.canLabelImagePath, existingData.canLabelImagePath),
      gluedCartonOk:
        data.gluedCartonOk !== undefined
          ? cleanTriState(data.gluedCartonOk)
          : String(existingData.gluedCartonOk ?? ""),
      shrinkFilmBatchNo: pickStr(data.shrinkFilmBatchNo, existingData.shrinkFilmBatchNo),
      shrinkFilmArticleNo: pickStr(data.shrinkFilmArticleNo, existingData.shrinkFilmArticleNo),
      shrinkFilmScanId: pickStr(data.shrinkFilmScanId, existingData.shrinkFilmScanId),
      shrinkFilmImagePath: pickStr(data.shrinkFilmImagePath, existingData.shrinkFilmImagePath),
      casesPerPallet:
        data.casesPerPallet !== undefined
          ? toNumOrNull(data.casesPerPallet)
          : existingData.casesPerPallet ?? null,
      wrappedPalletOk:
        data.wrappedPalletOk !== undefined
          ? cleanTriState(data.wrappedPalletOk)
          : String(existingData.wrappedPalletOk ?? ""),
      palletMarkingArticleNo: pickStr(
        data.palletMarkingArticleNo,
        existingData.palletMarkingArticleNo
      ),
      palletMarkingBatchNo: pickStr(data.palletMarkingBatchNo, existingData.palletMarkingBatchNo),
      palletMarkingScanId: pickStr(data.palletMarkingScanId, existingData.palletMarkingScanId),
      palletMarkingImagePath: pickStr(
        data.palletMarkingImagePath,
        existingData.palletMarkingImagePath
      ),
      palletMarkingMatch:
        data.palletMarkingMatch !== undefined
          ? data.palletMarkingMatch
          : existingData.palletMarkingMatch ?? null,
      palletsProduced:
        data.palletsProduced !== undefined
          ? toNumOrNull(data.palletsProduced)
          : existingData.palletsProduced ?? null,
      trayOrCartonLabelOk:
        data.trayOrCartonLabelOk !== undefined
          ? cleanTriState(data.trayOrCartonLabelOk)
          : String(existingData.trayOrCartonLabelOk ?? ""),
      signature: pickStr(data.signature, existingData.signature),
      signatureImage: pickStr(data.signatureImage, existingData.signatureImage),
      updatedBy: user.email,
      updatedAt: FieldValue.serverTimestamp(),
      ...(existing.exists ? {} : { createdBy: user.email, createdAt: FieldValue.serverTimestamp() }),
    },
    { merge: true }
  );

  await rebuildBatchPackagingSummary(parentBatchId);

  return { ok: true, controlId, parentBatchId, slotIndex, slotType };
});

/**
 * 4. Ta bort en P02 Kartongvikare-kontrollkolumn.
 */
export const deletePackagingControl = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "op2"]);

  const { batchDocId, controlId } = (request.data ?? {}) as {
    batchDocId?: string;
    controlId?: string;
  };

  if (!batchDocId || !controlId) {
    throw new HttpsError("invalid-argument", "'batchDocId' och 'controlId' krävs.");
  }

  await db
    .collection("batches")
    .doc(batchDocId)
    .collection("packaging_controls")
    .doc(controlId)
    .delete();

  await rebuildBatchPackagingSummary(batchDocId);

  return { ok: true };
});

/**
 * 5. Uppdatera skiftets övergripande P02-signaturer (Sign. i sidhuvud + försäkran i sidfot).
 */
export const updateShiftPackagingMeta = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op2"]);

  const { shiftId, headerSign, assuranceSign, assuranceSignatureImage } = (request.data ?? {}) as {
    shiftId?: string;
    headerSign?: string;
    assuranceSign?: string;
    assuranceSignatureImage?: string;
  };

  if (!shiftId) {
    throw new HttpsError("invalid-argument", "'shiftId' krävs.");
  }

  const shiftRef = db.collection("shifts").doc(shiftId);
  const snap = await shiftRef.get();
  if (!snap.exists) {
    throw new HttpsError("not-found", `Hittade inget skift med ID '${shiftId}'.`);
  }

  const prev = (snap.data()?.packagingMeta ?? {}) as Record<string, any>;
  await shiftRef.set(
    {
      packagingMeta: {
        headerSign: headerSign !== undefined ? String(headerSign).trim() : prev.headerSign ?? "",
        assuranceSign:
          assuranceSign !== undefined ? String(assuranceSign).trim() : prev.assuranceSign ?? "",
        assuranceSignatureImage:
          assuranceSignatureImage !== undefined
            ? String(assuranceSignatureImage)
            : prev.assuranceSignatureImage ?? "",
        updatedBy: user.email,
        updatedAt: FieldValue.serverTimestamp(),
      },
    },
    { merge: true }
  );

  return { ok: true };
});
