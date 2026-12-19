import { randomBytes, timingSafeEqual } from "crypto";
import { onCall, onRequest } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { requireRole } from "./auth";
import { exportArticlesCsvInternal } from "./nicelabel";

const db = getFirestore();

const ARTICLES_COLLECTION = "articles";
const CHANGE_LOG_COLLECTION = "article_change_log";
const CONFIG_DOC_PATH = "config/exports";

function safeTokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function toSafeDocId(raw: string): string {
  return raw.trim().replace(/\//g, "_");
}

function toOptStr(v: unknown, maxLen?: number): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return maxLen ? s.slice(0, maxLen) : s;
}

function toOptNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function toBool(v: unknown): boolean {
  return v === true || v === 1 || v === "1" || String(v).toLowerCase() === "true";
}

/**
 * Konverterar hållbarhet till dagar om Gemini returnerar månader (t.ex. 12/18/24).
 * Standardvärde i Substrum: 546 dagar (~18 månader).
 */
function normalizeBbDays(raw: unknown): number {
  const n = toOptNum(raw);
  if (n == null || n <= 0) return 546;
  if (n <= 60) {
    if (Math.round(n) === 12) return 365;
    if (Math.round(n) === 18) return 546;
    if (Math.round(n) === 24) return 730;
    return Math.round(n * 30.4);
  }
  return Math.round(n);
}

/** Matchar gamla SQL-logiken för att slå ihop Notes utan dubbletter */
function mergeNotes(existingNotes: string | null, incomingNotes: string | null): string | null {
  const next = incomingNotes ? incomingNotes.trim() : "";
  const prev = existingNotes ? existingNotes.trim() : "";
  if (!next) return prev || null;
  if (!prev) return next;
  if (prev.includes(next)) return prev;
  return `${prev}\n${next}`;
}

/** Admin: skapa eller rotera bearer-token för Apps Script-receptimporten */
export const rotateRecipeIngestToken = onCall(async (request) => {
  const user = await requireRole(request, ["admin"]);
  const token = randomBytes(24).toString("base64url");
  await db.doc(CONFIG_DOC_PATH).set(
    {
      recipeIngestToken: token,
      recipeIngestTokenRotatedAt: new Date().toISOString(),
      recipeIngestTokenRotatedBy: user.email,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return {
    ok: true,
    token,
    endpoint: "https://europe-west1-substrum-fire.cloudfunctions.net/ingestRecipeArticle",
  };
});

/**
 * Token-skyddad HTTP POST-endpoint för Google Apps Script (Gemini tapprecept-import).
 * Upsertar i Firestore `articles`, loggar diff i `article_change_log`
 * och regenererar Loftware NiceLabel `artiklar.csv` automatiskt.
 */
export const ingestRecipeArticle = onRequest(async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed (use POST)" });
    return;
  }

  const authHeader = req.get("Authorization") ?? "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const queryToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
  const provided = bearer || queryToken;

  if (!provided) {
    res.status(401).json({ ok: false, error: "Missing bearer token" });
    return;
  }

  const cfgSnap = await db.doc(CONFIG_DOC_PATH).get();
  const expected = String(cfgSnap.data()?.recipeIngestToken ?? "");
  if (!expected || !safeTokenEquals(provided, expected)) {
    res.status(403).json({ ok: false, error: "Invalid token" });
    return;
  }

  const body = (req.body ?? {}) as Record<string, any>;
  const bancoArt = toOptStr(body.Banco_Art ?? body.bancoArt, 20);
  const name = toOptStr(body.Name ?? body.name, 255);

  if (!bancoArt || !name) {
    res.status(400).json({ ok: false, error: "Banco_Art och Name krävs." });
    return;
  }

  const docId = toSafeDocId(bancoArt);
  if (!docId || docId === "." || docId === "..") {
    res.status(400).json({ ok: false, error: `Ogiltigt Banco_Art: '${bancoArt}'` });
    return;
  }

  try {
    const docRef = db.collection(ARTICLES_COLLECTION).doc(docId);
    const existingSnap = await docRef.get();
    const existing = existingSnap.exists ? existingSnap.data() ?? {} : null;

    const incomingNotes = toOptStr(body.Notes ?? body.notes);
    const mergedNotes = mergeNotes(toOptStr(existing?.notes), incomingNotes);
    const bbDays = normalizeBbDays(body.BB ?? body.bb);
    const nowIso = new Date().toISOString();

    const docData: Record<string, any> = {
      bancoArt,
      name,
      brand: toOptStr(body.Brand ?? body.brand, 255),
      batch: toOptStr(body.Batch ?? body.batch, 255) ?? bancoArt,
      gtin: toOptStr(body.GTIN ?? body.gtin, 14),
      can: toOptStr(body.Can ?? body.can, 255),
      lid: toOptStr(body.Lid ?? body.lid, 255),
      dfpTray: toOptStr(body.DFP_Tray ?? body.dfpTray, 255),
      dfpSize: toOptNum(body.DFP_Size ?? body.dfpSize),
      gtinDfp: toOptStr(body.GTIN_DFP ?? body.gtinDfp, 255),
      gtinPallet: toOptStr(body.GTIN_Pallet ?? body.gtinPallet, 255),
      canLabelName: toOptStr(body.Can_Label_Name ?? body.canLabelName, 255),
      hasCanLabel: toBool(body.Has_Can_Label ?? body.hasCanLabel),
      pasteurTemp: toOptStr(body.Pasteur_Temp ?? body.pasteurTemp, 20),
      co2Nominal: toOptNum(body.co2_Nominal ?? body.co2Nominal),
      productSize: toOptNum(body.Product_Size ?? body.productSize),
      dfpsPerPallet: toOptNum(body.DFPs_Per_Pallet ?? body.dfpsPerPallet),
      bb: bbDays,
      notes: mergedNotes,
      recipeFile: toOptStr(body.Recepie_file ?? body.recipeFile, 255),
      editor: "Gemini",
      status: "Utkast",
      active: true,
      updatedAt: FieldValue.serverTimestamp(),
    };

    let action: "created" | "updated" = "created";

    if (!existing) {
      docData.createdAt = nowIso;
      docData.namePrint = name;
      docData.source = "apps_script_gemini";
      await docRef.set(docData, { merge: true });

      await db.collection(CHANGE_LOG_COLLECTION).add({
        table_name: ARTICLES_COLLECTION,
        record_id: bancoArt,
        action: "INSERT",
        old_value: "",
        new_value: `Ny artikel från receptmail (Gemini): ${bancoArt} – ${name}`,
        changed_by: "Gemini (Receptmail)",
        changed_at: nowIso,
        createdAt: FieldValue.serverTimestamp(),
      });
    } else {
      action = "updated";
      await docRef.set(docData, { merge: true });

      const diffFields = [
        "name",
        "brand",
        "batch",
        "gtin",
        "can",
        "lid",
        "dfpTray",
        "dfpSize",
        "gtinDfp",
        "gtinPallet",
        "canLabelName",
        "hasCanLabel",
        "pasteurTemp",
        "co2Nominal",
        "productSize",
        "dfpsPerPallet",
        "bb",
        "notes",
        "recipeFile",
        "status",
      ];
      const oldChanges: string[] = [];
      const newChanges: string[] = [];
      for (const f of diffFields) {
        const prev = existing[f];
        const next = docData[f];
        const prevStr = prev == null ? "" : String(prev);
        const nextStr = next == null ? "" : String(next);
        if (prevStr !== nextStr) {
          oldChanges.push(`${f}: ${prevStr || "–"}`);
          newChanges.push(`${f}: ${nextStr || "–"}`);
        }
      }
      if (oldChanges.length > 0) {
        await db.collection(CHANGE_LOG_COLLECTION).add({
          table_name: ARTICLES_COLLECTION,
          record_id: bancoArt,
          action: "UPDATE",
          old_value: oldChanges.join(" | "),
          new_value: newChanges.join(" | "),
          changed_by: "Gemini (Receptmail)",
          changed_at: nowIso,
          createdAt: FieldValue.serverTimestamp(),
        });
      }
    }

    // Regenerera Loftware NiceLabel artiklar.csv (non-fatal)
    let csvUpdated = false;
    try {
      await exportArticlesCsvInternal("recipe_ingest", "Gemini");
      csvUpdated = true;
    } catch (err) {
      console.warn("Auto-export av artiklar.csv efter receptimport misslyckades:", err);
    }

    res.status(200).json({
      ok: true,
      action,
      bancoArt,
      bbDays,
      csvUpdated,
    });
  } catch (err: any) {
    console.error("Fel i ingestRecipeArticle:", err);
    res.status(500).json({ ok: false, error: err?.message ?? String(err) });
  }
});
