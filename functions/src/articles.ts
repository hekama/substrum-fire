import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { requireRole } from "./auth";
import { exportArticlesCsvInternal } from "./nicelabel";

const db = getFirestore();

const ARTICLES_COLLECTION = "articles";
const ORDERS_COLLECTION = "orders";
const CHANGE_LOG_COLLECTION = "article_change_log";
const LID_ICONS_PREFIX = "images-lid-icons/";

function normalizeLidKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^images-lid-icons\//i, "")
    .replace(/\.(png|jpe?g|webp|gif|svg)$/i, "")
    .replace(/[\/\\]+/g, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function fetchLidIconsMap(): Promise<Record<string, string>> {
  const lidIcons: Record<string, string> = {};
  try {
    const [files] = await getStorage().bucket().getFiles({ prefix: LID_ICONS_PREFIX });
    for (const f of files) {
      if (!f.name || f.name.endsWith("/")) continue;
      const key = normalizeLidKey(f.name);
      if (key) lidIcons[key] = f.name;
    }
  } catch (err) {
    console.warn("Kunde inte lista images-lid-icons i Cloud Storage:", err);
  }
  return lidIcons;
}

function contentTypeForPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

export interface ArticleRecord {
  Banco_Art: string;
  Customer_Art: string | null;
  Name: string;
  Name_Print: string | null;
  GTIN: string | null;
  BB: number | null;
  Batch: string | null;
  GTIN_DFP: string | null;
  GTIN_Pallet: string | null;
  Brand: string | null;
  DFP_Tray: string | null;
  Lid: string | null;
  Can: string | null;
  co2_Nominal: number | null;
  Brix_Nominal: number | null;
  co2_Setting_L1: number | null;
  Mixer_Setting_L1: number | null;
  co2_Setting_L2: number | null;
  Mixer_Setting_L2: number | null;
  Mixer_Water_Setting_L2: number | null;
  Product_Size: number | null;
  Pasteur_Temp: string | null;
  Pallet_Type: string | null;
  Logotype_Image: string | null;
  Editor: string | null;
  DFP_Size: number | null;
  DFPs_Per_Pallet: number | null;
  Recepie_file: string | null;
  Has_Can_Label: number;
  Can_Label_Image: string | null;
  Can_Label_Name: string | null;
  Notes: string | null;
  Product_Type: string | null;
  status: string | null;
  active: number;
  created_at: string | null;
}

const EDITABLE_FIELDS = [
  "Customer_Art",
  "Name",
  "Name_Print",
  "GTIN",
  "BB",
  "Batch",
  "GTIN_DFP",
  "GTIN_Pallet",
  "Brand",
  "DFP_Tray",
  "Lid",
  "Can",
  "co2_Nominal",
  "Brix_Nominal",
  "co2_Setting_L1",
  "Mixer_Setting_L1",
  "co2_Setting_L2",
  "Mixer_Setting_L2",
  "Mixer_Water_Setting_L2",
  "Product_Size",
  "Pasteur_Temp",
  "Pallet_Type",
  "Logotype_Image",
  "DFP_Size",
  "DFPs_Per_Pallet",
  "Recepie_file",
  "Has_Can_Label",
  "Can_Label_Image",
  "Can_Label_Name",
  "Notes",
  "Product_Type",
  "status",
] as const;

function toSafeDocId(raw: string): string {
  const cleaned = raw.trim().replace(/\//g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new HttpsError("invalid-argument", `Ogiltigt artikelnummer: '${raw}'.`);
  }
  return cleaned;
}

/** Validerar EAN-13 checksiffra (0000000000000 godkänns som AppSheet default) */
function isValidEan13(raw: string): boolean {
  const s = raw.trim();
  if (!s || s === "0000000000000") return true;
  if (!/^\d{13}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(s[12]);
}

/** Validerar GTIN-13 eller GTIN-14 checksiffra (AppSheet Trimmad_GTIN-formel) */
function isValidGtin13Or14(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (!/^\d{13,14}$/.test(s)) return false;
  const padded = s.length === 13 ? `0${s}` : s;
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(padded[13]);
}

function getIsoWeekAndYear(): { week: number; year: number } {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  const utc = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { week, year: utc.getUTCFullYear() };
}

function toNum(v: any): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

function toBoolNum(v: any): number {
  if (v === true || v === 1 || v === "1" || v === "Y" || v === "TRUE") return 1;
  return 0;
}

function toOptStr(v: any): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function toIsoStr(v: any): string | null {
  if (!v) return null;
  if (typeof v === "string") return v;
  if (typeof v?.toDate === "function") return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

/** Mappar Firestore-dokument (camelCase från migreringen) till API-kontraktet ArticleRecord */
function mapDoc(docId: string, d: Record<string, any>): ArticleRecord {
  const bancoArt = toOptStr(d.bancoArt ?? d.Banco_Art) ?? docId;
  return {
    Banco_Art: bancoArt,
    Customer_Art: toOptStr(d.customerArt ?? d.Customer_Art),
    Name: toOptStr(d.name ?? d.Name) ?? bancoArt,
    Name_Print: toOptStr(d.namePrint ?? d.Name_Print),
    GTIN: toOptStr(d.gtin ?? d.GTIN),
    BB: toNum(d.bb ?? d.BB),
    Batch: toOptStr(d.batch ?? d.Batch),
    GTIN_DFP: toOptStr(d.gtinDfp ?? d.GTIN_DFP),
    GTIN_Pallet: toOptStr(d.gtinPallet ?? d.GTIN_Pallet),
    Brand: toOptStr(d.brand ?? d.Brand),
    DFP_Tray: toOptStr(d.dfpTray ?? d.DFP_Tray),
    Lid: toOptStr(d.lid ?? d.Lid),
    Can: toOptStr(d.can ?? d.Can),
    co2_Nominal: toNum(d.co2Nominal ?? d.co2_Nominal),
    Brix_Nominal: toNum(d.brixNominal ?? d.Brix_Nominal),
    co2_Setting_L1: toNum(d.co2SettingL1 ?? d.co2_Setting_L1),
    Mixer_Setting_L1: toNum(d.mixerSettingL1 ?? d.Mixer_Setting_L1),
    co2_Setting_L2: toNum(d.co2SettingL2 ?? d.co2_Setting_L2),
    Mixer_Setting_L2: toNum(d.mixerSettingL2 ?? d.Mixer_Setting_L2),
    Mixer_Water_Setting_L2: toNum(d.mixerWaterSettingL2 ?? d.Mixer_Water_Setting_L2),
    Product_Size: toNum(d.productSize ?? d.Product_Size),
    Pasteur_Temp: toOptStr(d.pasteurTemp ?? d.Pasteur_Temp),
    Pallet_Type: toOptStr(d.palletType ?? d.Pallet_Type),
    Logotype_Image: toOptStr(d.logotypeImage ?? d.Logotype_Image),
    Editor: toOptStr(d.editor ?? d.Editor),
    DFP_Size: toNum(d.dfpSize ?? d.DFP_Size),
    DFPs_Per_Pallet: toNum(d.dfpsPerPallet ?? d.DFPs_Per_Pallet),
    Recepie_file: toOptStr(d.recipeFile ?? d.Recepie_file),
    Has_Can_Label: toBoolNum(d.hasCanLabel ?? d.Has_Can_Label),
    Can_Label_Image: toOptStr(d.canLabelImage ?? d.Can_Label_Image),
    Can_Label_Name: toOptStr(d.canLabelName ?? d.Can_Label_Name),
    Notes: toOptStr(d.notes ?? d.Notes),
    Product_Type: toOptStr(d.productType ?? d.Product_Type),
    status: toOptStr(d.status) ?? "Utkast",
    active: d.active === undefined ? 1 : toBoolNum(d.active),
    created_at: toIsoStr(d.createdAt ?? d.created_at),
  };
}

function cleanStr(v: unknown, maxLen?: number): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return maxLen ? s.slice(0, maxLen) : s;
}

function cleanNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isNaN(n) ? null : n;
}

/** 1. Hämta artiklar, varumärken, förslagsvärden och veckans produktion från Firestore */
export const getArticlesData = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);

  const snap = await db.collection(ARTICLES_COLLECTION).get();
  const articles = snap.docs.map((docSnap) => mapDoc(docSnap.id, docSnap.data()));

  articles.sort((a, b) => {
    const brandA = a.Brand || "Övrigt";
    const brandB = b.Brand || "Övrigt";
    const brandCmp = brandA.localeCompare(brandB, "sv");
    if (brandCmp !== 0) return brandCmp;
    return a.Banco_Art.localeCompare(b.Banco_Art, "sv");
  });

  const brandSet = new Set<string>();
  const lidSet = new Set<string>();
  const traySet = new Set<string>();
  const dfpSizeSet = new Set<number>();

  for (const a of articles) {
    if (a.Brand) brandSet.add(a.Brand);
    if (a.Lid) lidSet.add(a.Lid);
    if (a.DFP_Tray) traySet.add(a.DFP_Tray);
    if (a.DFP_Size != null) dfpSizeSet.add(a.DFP_Size);
  }

  // Hämta veckans planerade produktionsordrar från Firestore orders (utan sammansatt index)
  const { week, year } = getIsoWeekAndYear();
  let weekOrders: Array<Record<string, any>> = [];
  try {
    const ordersSnap = await db
      .collection(ORDERS_COLLECTION)
      .where("week", "==", week)
      .get();

    const validLines = new Set(["B01", "B02", "P01"]);
    const rawOrders: Array<Record<string, any> & { sortOrder: number }> = [];

    for (const docSnap of ordersSnap.docs) {
      const r = docSnap.data();
      const rowYear = toNum(r.year ?? r.Year);
      const line = String(r.line ?? r.Line ?? "");
      if (rowYear !== year || !validLines.has(line)) continue;
      rawOrders.push({
        id: docSnap.id,
        bancoArt: String(r.bancoArt ?? r.Banco_Art ?? ""),
        name: String(r.name ?? r.Name ?? ""),
        comment: String(r.comment ?? r.Comment ?? ""),
        amount: Number(r.amount ?? r.Amount ?? 0),
        result: Number(r.result ?? r.Result ?? 0),
        line,
        status: String(r.status ?? r.Status ?? "Planerad"),
        week: Number(r.week ?? r.Week ?? week),
        year: Number(rowYear ?? year),
        sortOrder: Number(r.sortOrder ?? r.sort_order ?? 9999),
      });
    }

    rawOrders.sort((a, b) => {
      const lCmp = a.line.localeCompare(b.line, "sv");
      if (lCmp !== 0) return lCmp;
      return a.sortOrder - b.sortOrder;
    });

    weekOrders = rawOrders.map(({ sortOrder: _so, ...rest }) => rest);
  } catch (err) {
    console.warn("Kunde inte läsa veckans produktion från Firestore orders:", err);
  }

  // Lista lock-ikoner från Cloud Storage (`images-lid-icons/`) så nya uppladdade ikoner syns automatiskt
  const lidIcons = await fetchLidIconsMap();

  return {
    ok: true,
    tableName: "Firestore · articles",
    week,
    year,
    articles,
    brands: Array.from(brandSet).sort((a, b) => a.localeCompare(b, "sv")),
    lids: Array.from(lidSet).sort((a, b) => a.localeCompare(b, "sv")),
    dfpTrays: Array.from(traySet).sort((a, b) => a.localeCompare(b, "sv")),
    dfpSizes: Array.from(dfpSizeSet).sort((a, b) => a - b),
    weekOrders,
    lidIcons,
  };
});

/** 2. Skapa ny artikel (eller kopia) / uppdatera befintlig artikel i Firestore */
export const saveArticle = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner"]);

  const payload = (request.data ?? {}) as {
    mode?: "create" | "update";
    article?: Partial<ArticleRecord>;
  };

  const mode = payload.mode === "create" ? "create" : "update";
  const a = payload.article ?? {};
  const bancoArt = cleanStr(a.Banco_Art, 20);
  const name = cleanStr(a.Name, 255);

  if (!bancoArt) {
    throw new HttpsError("invalid-argument", "Artikelnummer (Banco_Art) krävs.");
  }
  if (!name) {
    throw new HttpsError("invalid-argument", "Benämning (Name) krävs.");
  }

  const gtin = cleanStr(a.GTIN, 14) ?? "0000000000000";
  if (!isValidEan13(gtin)) {
    throw new HttpsError(
      "invalid-argument",
      `Ogiltig EAN-13 streckkod på burk ('${gtin}'). Måste vara 13 siffror med giltig checksiffra (eller 0000000000000).`
    );
  }

  const gtinDfp = cleanStr(a.GTIN_DFP, 255);
  if (gtinDfp && !isValidGtin13Or14(gtinDfp)) {
    throw new HttpsError(
      "invalid-argument",
      `Ogiltig kartong-streckkod GTIN_DFP ('${gtinDfp}'). Måste vara 13 eller 14 siffror med giltig checksiffra.`
    );
  }

  const docId = toSafeDocId(bancoArt);
  const docRef = db.collection(ARTICLES_COLLECTION).doc(docId);
  const existingSnap = await docRef.get();
  const existing = existingSnap.exists ? mapDoc(docId, existingSnap.data() ?? {}) : null;

  if (mode === "create" && existing) {
    throw new HttpsError(
      "already-exists",
      `Artikelnummer '${bancoArt}' finns redan i Firestore (${ARTICLES_COLLECTION}). Välj ett annat artikelnummer.`
    );
  }
  if (mode === "update" && !existing) {
    throw new HttpsError("not-found", `Hittade ingen artikel med nr '${bancoArt}'.`);
  }

  const normalized: Record<string, any> = {
    Customer_Art: cleanStr(a.Customer_Art, 20),
    Name: name,
    Name_Print: cleanStr(a.Name_Print) ?? name,
    GTIN: gtin,
    BB: cleanNum(a.BB) ?? 546,
    Batch: cleanStr(a.Batch, 255) ?? bancoArt,
    GTIN_DFP: gtinDfp,
    GTIN_Pallet: cleanStr(a.GTIN_Pallet, 255),
    Brand: cleanStr(a.Brand, 255),
    DFP_Tray: cleanStr(a.DFP_Tray, 255),
    Lid: cleanStr(a.Lid, 255),
    Can: cleanStr(a.Can, 255),
    co2_Nominal: cleanNum(a.co2_Nominal),
    Brix_Nominal: cleanNum(a.Brix_Nominal),
    co2_Setting_L1: cleanNum(a.co2_Setting_L1),
    Mixer_Setting_L1: cleanNum(a.Mixer_Setting_L1),
    co2_Setting_L2: cleanNum(a.co2_Setting_L2),
    Mixer_Setting_L2: cleanNum(a.Mixer_Setting_L2),
    Mixer_Water_Setting_L2: cleanNum(a.Mixer_Water_Setting_L2),
    Product_Size: cleanNum(a.Product_Size) ?? 330,
    Pasteur_Temp: cleanStr(a.Pasteur_Temp, 10) ?? "72.0",
    Pallet_Type: cleanStr(a.Pallet_Type, 50) ?? "EUR",
    Logotype_Image: cleanStr(a.Logotype_Image),
    DFP_Size: cleanNum(a.DFP_Size) ?? 24,
    DFPs_Per_Pallet: cleanNum(a.DFPs_Per_Pallet),
    Recepie_file: cleanStr(a.Recepie_file),
    Has_Can_Label: a.Has_Can_Label ? 1 : 0,
    Can_Label_Image: cleanStr(a.Can_Label_Image),
    Can_Label_Name: cleanStr(a.Can_Label_Name),
    Notes: cleanStr(a.Notes),
    Product_Type: a.Product_Type === "PET" ? "PET" : "ALU",
    status: cleanStr(a.status, 50) ?? (mode === "create" ? "Utkast" : existing?.status ?? "Utkast"),
  };

  const firestoreDoc: Record<string, any> = {
    bancoArt,
    customerArt: normalized.Customer_Art,
    name: normalized.Name,
    namePrint: normalized.Name_Print,
    gtin: normalized.GTIN,
    bb: normalized.BB,
    batch: normalized.Batch,
    gtinDfp: normalized.GTIN_DFP,
    gtinPallet: normalized.GTIN_Pallet,
    brand: normalized.Brand,
    dfpTray: normalized.DFP_Tray,
    lid: normalized.Lid,
    can: normalized.Can,
    co2Nominal: normalized.co2_Nominal,
    brixNominal: normalized.Brix_Nominal,
    co2SettingL1: normalized.co2_Setting_L1,
    mixerSettingL1: normalized.Mixer_Setting_L1,
    co2SettingL2: normalized.co2_Setting_L2,
    mixerSettingL2: normalized.Mixer_Setting_L2,
    mixerWaterSettingL2: normalized.Mixer_Water_Setting_L2,
    productSize: normalized.Product_Size,
    pasteurTemp: normalized.Pasteur_Temp,
    palletType: normalized.Pallet_Type,
    logotypeImage: normalized.Logotype_Image,
    dfpSize: normalized.DFP_Size,
    dfpsPerPallet: normalized.DFPs_Per_Pallet,
    recipeFile: normalized.Recepie_file,
    hasCanLabel: Boolean(normalized.Has_Can_Label),
    canLabelImage: normalized.Can_Label_Image,
    canLabelName: normalized.Can_Label_Name,
    notes: normalized.Notes,
    productType: normalized.Product_Type,
    status: normalized.status,
    editor: user.email,
    updatedAt: FieldValue.serverTimestamp(),
  };

  const nowIso = new Date().toISOString();

  if (mode === "create") {
    firestoreDoc.active = true;
    firestoreDoc.createdAt = nowIso;
    firestoreDoc.source = "substrum";
    await docRef.set(firestoreDoc);

    await db.collection(CHANGE_LOG_COLLECTION).add({
      table_name: ARTICLES_COLLECTION,
      record_id: bancoArt,
      action: "INSERT",
      old_value: "",
      new_value: `Ny artikel: ${bancoArt} – ${name}`,
      changed_by: user.email,
      changed_at: nowIso,
      createdAt: FieldValue.serverTimestamp(),
    });
  } else {
    await docRef.set(firestoreDoc, { merge: true });

    const oldChanges: string[] = [];
    const newChanges: string[] = [];
    for (const f of EDITABLE_FIELDS) {
      const prev = existing ? (existing as any)[f] : null;
      const next = normalized[f];
      const prevStr = prev === null || prev === undefined ? "" : String(prev);
      const nextStr = next === null || next === undefined ? "" : String(next);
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
        changed_by: user.email,
        changed_at: nowIso,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  }

  const savedSnap = await docRef.get();
  // Uppdatera Loftware NiceLabel artiklar.csv automatiskt (non-fatal)
  try {
    await exportArticlesCsvInternal(mode === "create" ? "article_create" : "article_update", user.email);
  } catch (err) {
    console.warn("Auto-export av artiklar.csv misslyckades:", err);
  }
  return {
    ok: true,
    article: savedSnap.exists ? mapDoc(docId, savedSnap.data() ?? {}) : null,
  };
});

/** 3. Snabbvalidera / ändra status (t.ex. 1-klicks "Godkänd") */
export const setArticleStatus = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner"]);

  const { bancoArt, status } = (request.data ?? {}) as {
    bancoArt?: string;
    status?: string;
  };
  if (!bancoArt || !status) {
    throw new HttpsError("invalid-argument", "'bancoArt' och 'status' krävs.");
  }

  const docId = toSafeDocId(bancoArt);
  const docRef = db.collection(ARTICLES_COLLECTION).doc(docId);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new HttpsError("not-found", `Hittade ingen artikel '${bancoArt}'.`);
  }
  const prevStatus = String(snap.data()?.status ?? "");

  await docRef.set(
    {
      status,
      editor: user.email,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  await db.collection(CHANGE_LOG_COLLECTION).add({
    table_name: ARTICLES_COLLECTION,
    record_id: bancoArt,
    action: "UPDATE",
    old_value: `status: ${prevStatus || "–"}`,
    new_value: `status: ${status}`,
    changed_by: user.email,
    changed_at: new Date().toISOString(),
    createdAt: FieldValue.serverTimestamp(),
  });

  try {
    await exportArticlesCsvInternal("article_status", user.email);
  } catch (err) {
    console.warn("Auto-export av artiklar.csv misslyckades:", err);
  }

  return { ok: true, bancoArt, status };
});

/** 4. Arkivera (active = false) eller återställ (active = true) artikel */
export const archiveArticle = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner"]);

  const { bancoArt, active = false } = (request.data ?? {}) as {
    bancoArt?: string;
    active?: boolean;
  };
  if (!bancoArt) {
    throw new HttpsError("invalid-argument", "'bancoArt' krävs.");
  }

  const docId = toSafeDocId(bancoArt);
  const docRef = db.collection(ARTICLES_COLLECTION).doc(docId);
  const snap = await docRef.get();
  if (!snap.exists) {
    throw new HttpsError("not-found", `Hittade ingen artikel '${bancoArt}'.`);
  }

  const nextActive = Boolean(active);
  await docRef.set(
    {
      active: nextActive,
      editor: user.email,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  await db.collection(CHANGE_LOG_COLLECTION).add({
    table_name: ARTICLES_COLLECTION,
    record_id: bancoArt,
    action: nextActive ? "RESTORE" : "ARCHIVE",
    old_value: `active: ${nextActive ? 0 : 1}`,
    new_value: `active: ${nextActive ? 1 : 0}`,
    changed_by: user.email,
    changed_at: new Date().toISOString(),
    createdAt: FieldValue.serverTimestamp(),
  });

  try {
    await exportArticlesCsvInternal(nextActive ? "article_restore" : "article_archive", user.email);
  } catch (err) {
    console.warn("Auto-export av artiklar.csv misslyckades:", err);
  }

  return { ok: true, bancoArt, active: nextActive };
});

/** 5. Hämta ändringslogg 100 % från Firestore article_change_log (inkl. migrerad MySQL change_log) */
export const getArticleChangeLog = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);

  const fsSnap = await db
    .collection(CHANGE_LOG_COLLECTION)
    .orderBy("changed_at", "desc")
    .limit(200)
    .get();

  const logs = fsSnap.docs.map((docSnap) => {
    const d = docSnap.data();
    return {
      id: docSnap.id,
      source: String(d.table_name ?? ARTICLES_COLLECTION),
      record_id: String(d.record_id ?? ""),
      action: String(d.action ?? "UPDATE"),
      old_value: String(d.old_value ?? ""),
      new_value: String(d.new_value ?? ""),
      changed_at: toIsoStr(d.changed_at) ?? "",
      changed_by: String(d.changed_by ?? ""),
    };
  });

  return { ok: true, logs };
});

/** 6. Streamar en lock-/kapsylikon från Cloud Storage (`images-lid-icons/`) med 24h webbläsarcache */
export const lidIcon = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  const rawPath = typeof req.query.path === "string" ? req.query.path.trim() : "";
  if (
    !rawPath ||
    !rawPath.startsWith(LID_ICONS_PREFIX) ||
    rawPath.includes("..") ||
    rawPath.includes("\0") ||
    rawPath.endsWith("/")
  ) {
    res.status(400).send("Invalid icon path");
    return;
  }

  try {
    const file = getStorage().bucket().file(rawPath);
    const [exists] = await file.exists();
    if (!exists) {
      res.status(404).send("Icon not found");
      return;
    }
    const [meta] = await file.getMetadata();
    const contentType = meta.contentType || contentTypeForPath(rawPath);
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    if (req.method === "HEAD") {
      res.status(200).end();
      return;
    }
    const [buf] = await file.download();
    res.status(200).send(buf);
  } catch (err: any) {
    console.error("Fel i lidIcon:", err?.message ?? err);
    res.status(500).send("Internal error");
  }
});
