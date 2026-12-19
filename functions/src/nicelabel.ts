import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { onCall, onRequest } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { requireRole } from "./auth";

const db = getFirestore();

const ARTICLES_COLLECTION = "articles";
const META_DOC_PATH = "meta/nicelabel_csv";
const CONFIG_DOC_PATH = "config/exports";
const STORAGE_CSV_PATH = "exports/artiklar.csv";
const UTF8_BOM = "\uFEFF";

const CSV_HEADERS = [
  "Banco_Art",
  "Customer_Art",
  "Name",
  "Name_Print",
  "GTIN",
  "GTIN_DFP",
  "GTIN_Pallet",
  "BB",
  "Batch",
  "Brand",
  "Product_Size",
  "Product_Type",
  "DFP_Tray",
  "DFP_Size",
  "DFPs_Per_Pallet",
  "Units_Per_Pallet",
  "Pallet_Type",
  "Lid",
  "Can",
  "Has_Can_Label",
  "Can_Label_Name",
  "Pasteur_Temp",
  "Brix_Nominal",
  "co2_Nominal",
  "Notes",
  "Status",
  "Updated_At",
] as const;

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return "";
  const s = String(val).replace(/\r?\n/g, " ").trim();
  if (s.includes(";") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toNum(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toIsoStr(val: any): string {
  if (!val) return "";
  if (typeof val === "string") return val;
  if (typeof val?.toDate === "function") return val.toDate().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

export interface BuiltCsvResult {
  csv: string;
  rowCount: number;
  sizeBytes: number;
  sha256: string;
  generatedAt: string;
}

/** Bygger komplett `artiklar.csv` (UTF-8 med BOM, `;`-avgränsad, CRLF) från aktiva Firestore-artiklar */
export async function buildArticlesCsv(): Promise<BuiltCsvResult> {
  const snap = await db.collection(ARTICLES_COLLECTION).get();
  const activeDocs: Array<{ sortKey: string; row: Record<string, any> }> = [];

  for (const docSnap of snap.docs) {
    const d = docSnap.data();
    if (d.active === false || d.active === 0) continue;
    const bancoArt = String(d.bancoArt ?? d.Banco_Art ?? docSnap.id).trim();
    activeDocs.push({ sortKey: bancoArt, row: { ...d, _docId: docSnap.id } });
  }

  activeDocs.sort((a, b) => a.sortKey.localeCompare(b.sortKey, "sv", { numeric: true }));

  const lines: string[] = [CSV_HEADERS.join(";")];

  for (const { row: d } of activeDocs) {
    const dfpSize = toNum(d.dfpSize ?? d.DFP_Size);
    const dfpsPerPallet = toNum(d.dfpsPerPallet ?? d.DFPs_Per_Pallet);
    const unitsPerPallet =
      dfpSize != null && dfpsPerPallet != null ? dfpSize * dfpsPerPallet : "";
    const hasLabel =
      d.hasCanLabel === true || d.hasCanLabel === 1 || d.Has_Can_Label === 1 ? "1" : "0";

    const values: unknown[] = [
      d.bancoArt ?? d.Banco_Art ?? d._docId,
      d.customerArt ?? d.Customer_Art ?? "",
      d.name ?? d.Name ?? "",
      d.namePrint ?? d.Name_Print ?? d.name ?? d.Name ?? "",
      d.gtin ?? d.GTIN ?? "",
      d.gtinDfp ?? d.GTIN_DFP ?? "",
      d.gtinPallet ?? d.GTIN_Pallet ?? "",
      toNum(d.bb ?? d.BB) ?? "",
      d.batch ?? d.Batch ?? "",
      d.brand ?? d.Brand ?? "",
      toNum(d.productSize ?? d.Product_Size) ?? "",
      d.productType ?? d.Product_Type ?? "",
      d.dfpTray ?? d.DFP_Tray ?? "",
      dfpSize ?? "",
      dfpsPerPallet ?? "",
      unitsPerPallet,
      d.palletType ?? d.Pallet_Type ?? "",
      d.lid ?? d.Lid ?? "",
      d.can ?? d.Can ?? "",
      hasLabel,
      d.canLabelName ?? d.Can_Label_Name ?? "",
      d.pasteurTemp ?? d.Pasteur_Temp ?? "",
      toNum(d.brixNominal ?? d.Brix_Nominal) ?? "",
      toNum(d.co2Nominal ?? d.co2_Nominal) ?? "",
      d.notes ?? d.Notes ?? "",
      d.status ?? "",
      toIsoStr(d.updatedAt ?? d.createdAt ?? d.created_at),
    ];

    lines.push(values.map(escapeCsvCell).join(";"));
  }

  const csv = `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
  const buf = Buffer.from(csv, "utf8");
  const sha256 = createHash("sha256").update(buf).digest("hex");

  return {
    csv,
    rowCount: activeDocs.length,
    sizeBytes: buf.byteLength,
    sha256,
    generatedAt: new Date().toISOString(),
  };
}

/** Genererar & sparar `exports/artiklar.csv` i Cloud Storage + uppdaterar `meta/nicelabel_csv` */
export async function exportArticlesCsvInternal(
  trigger: string,
  actorEmail: string
): Promise<BuiltCsvResult & { storageSaved: boolean; storageError?: string }> {
  const built = await buildArticlesCsv();
  let storageSaved = false;
  let storageError: string | undefined;

  try {
    const bucket = getStorage().bucket();
    const file = bucket.file(STORAGE_CSV_PATH);
    await file.save(Buffer.from(built.csv, "utf8"), {
      resumable: false,
      contentType: "text/csv; charset=utf-8",
      metadata: {
        cacheControl: "no-store",
        contentDisposition: 'attachment; filename="artiklar.csv"',
        metadata: {
          sha256: built.sha256,
          rowCount: String(built.rowCount),
          exportedBy: actorEmail,
          trigger,
        },
      },
    });
    storageSaved = true;
  } catch (err: any) {
    storageError = err?.message ?? String(err);
    console.warn("Kunde inte spara artiklar.csv till Cloud Storage:", storageError);
  }

  await db.doc(META_DOC_PATH).set(
    {
      rowCount: built.rowCount,
      sizeBytes: built.sizeBytes,
      sha256: built.sha256,
      lastExportedAt: built.generatedAt,
      lastExportedBy: actorEmail,
      trigger,
      storagePath: STORAGE_CSV_PATH,
      storageSaved,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return { ...built, storageSaved, storageError };
}

function safeTokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

/** 1. Manuell export + nedladdning från Artikelinformation (admin/planner) */
export const exportArticlesCsv = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner"]);
  const res = await exportArticlesCsvInternal("manual_export", user.email);
  return {
    ok: true,
    filename: "artiklar.csv",
    rowCount: res.rowCount,
    sizeBytes: res.sizeBytes,
    sha256: res.sha256,
    generatedAt: res.generatedAt,
    storageSaved: res.storageSaved,
    storageError: res.storageError ?? null,
    csv: res.csv,
  };
});

/** 2. Hämta metadata för NiceLabel CSV-synk (admin/planner) */
export const getNicelabelSyncInfo = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner"]);
  const [metaSnap, cfgSnap] = await Promise.all([
    db.doc(META_DOC_PATH).get(),
    db.doc(CONFIG_DOC_PATH).get(),
  ]);
  const meta = metaSnap.exists ? metaSnap.data() ?? null : null;
  const cfg = cfgSnap.exists ? cfgSnap.data() ?? {} : {};
  return {
    ok: true,
    meta,
    hasToken: Boolean(cfg.nicelabelToken),
    tokenPreview:
      user.role === "admin" && typeof cfg.nicelabelToken === "string"
        ? `${cfg.nicelabelToken.slice(0, 6)}...`
        : null,
    endpointPath: "https://europe-west1-substrum-fire.cloudfunctions.net/articlesCsv",
  };
});

/** 3. Skapa/rotera synk-token för etikett-PC:ns automatiska hämtning (enbart admin) */
export const rotateNicelabelToken = onCall(async (request) => {
  const user = await requireRole(request, ["admin"]);
  const token = randomBytes(24).toString("base64url");
  await db.doc(CONFIG_DOC_PATH).set(
    {
      nicelabelToken: token,
      nicelabelTokenRotatedAt: new Date().toISOString(),
      nicelabelTokenRotatedBy: user.email,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return {
    ok: true,
    token,
    url: `https://europe-west1-substrum-fire.cloudfunctions.net/articlesCsv?token=${token}`,
  };
});

/** 4. Token-skyddad HTTPS-endpoint för etikett-PC:ns atomiska synkskript (stödjer ETag/304) */
export const articlesCsv = onRequest(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  const authHeader = req.get("Authorization") ?? "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const queryToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
  const provided = bearer || queryToken;

  if (!provided) {
    res.status(401).send("Missing token");
    return;
  }

  const cfgSnap = await db.doc(CONFIG_DOC_PATH).get();
  const expected = String(cfgSnap.data()?.nicelabelToken ?? "");
  if (!expected || !safeTokenEquals(provided, expected)) {
    res.status(403).send("Invalid token");
    return;
  }

  try {
    const metaSnap = await db.doc(META_DOC_PATH).get();
    const meta = metaSnap.data();
    const ifNoneMatch = req.get("If-None-Match");

    if (meta?.sha256 && ifNoneMatch === `"${meta.sha256}"`) {
      res.status(304).end();
      return;
    }

    // Försök läsa senast cachad fil från Cloud Storage, annars bygg direkt från Firestore
    let bodyBuf: Buffer | null = null;
    let etag = meta?.sha256 ? `"${meta.sha256}"` : "";
    let rowCount = meta?.rowCount != null ? String(meta.rowCount) : "";

    if (meta?.storageSaved) {
      try {
        const [downloaded] = await getStorage().bucket().file(STORAGE_CSV_PATH).download();
        bodyBuf = downloaded;
      } catch {
        bodyBuf = null;
      }
    }

    if (!bodyBuf) {
      const built = await buildArticlesCsv();
      bodyBuf = Buffer.from(built.csv, "utf8");
      etag = `"${built.sha256}"`;
      rowCount = String(built.rowCount);
      if (ifNoneMatch === etag) {
        res.status(304).end();
        return;
      }
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="artiklar.csv"');
    res.setHeader("Cache-Control", "no-store");
    if (etag) res.setHeader("ETag", etag);
    if (rowCount) res.setHeader("X-Row-Count", rowCount);

    if (req.method === "HEAD") {
      res.status(200).end();
      return;
    }
    res.status(200).send(bodyBuf);
  } catch (err: any) {
    console.error("Fel i articlesCsv endpoint:", err);
    res.status(500).send("Internal error");
  }
});
