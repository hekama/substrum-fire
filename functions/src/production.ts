import { randomUUID } from "crypto";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import {
  fetchArticleSnapshotFromFirestore,
  fetchLineMachinesFromFirestore,
} from "./db/firestoreRepos";
import { requireRole } from "./auth";
import { closeActiveStopIfAny, logAutoSortbyteStop } from "./stops";
import { exportBatchSummaryInternal } from "./driveExport";
import { fetchLidIconsMap } from "./articles";

const db = getFirestore();

/** Returnerar svensk lokal tid (Europe/Stockholm): YYYY-MM-DD, HH:MM:SS, datetime, ISO-vecka & år */
function getNowParts() {
  const now = new Date();
  const svFormatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = Object.fromEntries(
    svFormatter.formatToParts(now).map((p) => [p.type, p.value])
  );

  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  const datetime = `${date} ${time}`;

  const tmp = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);

  return {
    date,
    time,
    datetime,
    week,
    year: Number(parts.year),
    dd: parts.day,
    mm: parts.month,
    yyyy: parts.year,
  };
}

/** Lägger till X dagar på ett YYYY-MM-DD-datum (för bäst före / BB) */
function addDays(baseDate: string, days: number): string {
  const [y, m, d] = baseDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

const ORDERS_COLLECTION = "orders";
const ARTICLES_COLLECTION = "articles";

function toNumOrNull(val: unknown): number | null {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/** Mappar en Firestore `orders`-rad + valfri `articles`-BOM till samma fältformat som tidigare SQL-JOIN */
function mapOrderWithArticleBom(
  docId: string,
  p: Record<string, any>,
  a?: Record<string, any> | null
) {
  return {
    id: docId,
    Banco_Art: p.bancoArt ?? p.Banco_Art ?? null,
    Name: String(p.name ?? p.Name ?? ""),
    comment: p.comment ?? p.Comment ?? "",
    Amount: Number(p.amount ?? p.Amount ?? 0),
    Result: Number(p.result ?? p.Result ?? 0),
    Line: String(p.line ?? p.Line ?? ""),
    Planned_Date: p.plannedDate ?? p.Planned_Date ?? null,
    Product_Type: p.productType ?? p.Product_Type ?? a?.productType ?? null,
    Shift: p.shift ?? p.Shift ?? null,
    Week: toNumOrNull(p.week ?? p.Week),
    sort_order: Number(p.sortOrder ?? p.sort_order ?? 9999),
    Status: String(p.status ?? p.Status ?? "Planerad"),
    Year: toNumOrNull(p.year ?? p.Year),
    // BOM-fält från Firestore articles (för (i)-popup i Batchsekvens)
    ...(a
      ? {
          Customer_Art: a.customerArt ?? null,
          Name_Print: a.namePrint ?? null,
          Brand: a.brand ?? null,
          Lid: a.lid ?? null,
          Can: a.can ?? null,
          GTIN: a.gtin ?? null,
          GTIN_DFP: a.gtinDfp ?? null,
          GTIN_Pallet: a.gtinPallet ?? null,
          BB: toNumOrNull(a.bb),
          Batch: a.batch ?? null,
          Product_Size: toNumOrNull(a.productSize),
          DFP_Tray: a.dfpTray ?? null,
          DFP_Size: toNumOrNull(a.dfpSize),
          DFPs_Per_Pallet: toNumOrNull(a.dfpsPerPallet),
          Pallet_Type: a.palletType ?? null,
          Brix_Nominal: toNumOrNull(a.brixNominal),
          co2_Nominal: toNumOrNull(a.co2Nominal),
          Pasteur_Temp: a.pasteurTemp ?? null,
          co2_Setting_L1: toNumOrNull(a.co2SettingL1),
          Mixer_Setting_L1: toNumOrNull(a.mixerSettingL1),
          co2_Setting_L2: toNumOrNull(a.co2SettingL2),
          Mixer_Setting_L2: toNumOrNull(a.mixerSettingL2),
          Mixer_Water_Setting_L2: toNumOrNull(a.mixerWaterSettingL2),
          Has_Can_Label: a.hasCanLabel ? 1 : 0,
          Can_Label_Name: a.canLabelName ?? null,
          Recepie_file: a.recipeFile ?? null,
        }
      : {}),
  };
}

async function getPlannedOrdersFromFirestore(line: string, week: number, year: number) {
  const snap = await db.collection(ORDERS_COLLECTION).where("line", "==", line).get();
  const closedSet = new Set(["klar", "utförd", "utford", "raderad"]);

  const matched = snap.docs
    .map((docSnap) => ({ id: docSnap.id, data: docSnap.data() }))
    .filter(({ data }) => {
      const rowYear = toNumOrNull(data.year ?? data.Year);
      const rowWeek = toNumOrNull(data.week ?? data.Week);
      if (rowYear !== year || rowWeek !== week) return false;
      const st = String(data.status ?? data.Status ?? "Planerad").toLowerCase();
      return !closedSet.has(st);
    });

  // Hämta unika artiklar för BOM-berikning via db.getAll
  const uniqueBanco = new Set<string>();
  for (const { data } of matched) {
    const ba = data.bancoArt ?? data.Banco_Art;
    if (ba != null && String(ba).trim()) {
      uniqueBanco.add(String(ba).trim().replace(/\//g, "_"));
    }
  }

  const artMap = new Map<string, Record<string, any>>();
  if (uniqueBanco.size > 0) {
    const refs = Array.from(uniqueBanco).map((id) => db.collection(ARTICLES_COLLECTION).doc(id));
    const artSnaps = await db.getAll(...refs);
    for (const s of artSnaps) {
      if (s.exists) artMap.set(s.id, s.data() ?? {});
    }
  }

  matched.sort((a, b) => {
    const sa = Number(a.data.sortOrder ?? a.data.sort_order ?? 9999);
    const sb = Number(b.data.sortOrder ?? b.data.sort_order ?? 9999);
    return sa - sb || a.id.localeCompare(b.id);
  });

  return matched.map(({ id, data }) => {
    const ba = data.bancoArt ?? data.Banco_Art;
    const key = ba != null ? String(ba).trim().replace(/\//g, "_") : "";
    return mapOrderWithArticleBom(id, data, key ? artMap.get(key) ?? null : null);
  });
}

async function getRecentCompletedOrdersFromFirestore(
  line: string,
  limit: number,
  week: number,
  year: number
) {
  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  const snap = await db.collection(ORDERS_COLLECTION).where("line", "==", line).get();
  const doneSet = new Set(["klar", "utförd", "utford"]);

  const matched = snap.docs
    .map((docSnap) => ({ id: docSnap.id, data: docSnap.data() }))
    .filter(({ data }) => {
      const rowYear = toNumOrNull(data.year ?? data.Year);
      const rowWeek = toNumOrNull(data.week ?? data.Week);
      if (rowYear !== year || rowWeek !== week) return false;
      const st = String(data.status ?? data.Status ?? "").toLowerCase();
      return doneSet.has(st);
    });

  matched.sort((a, b) => {
    const sa = Number(a.data.sortOrder ?? a.data.sort_order ?? 0);
    const sb = Number(b.data.sortOrder ?? b.data.sort_order ?? 0);
    return sb - sa;
  });

  const sliced = matched.slice(0, safeLimit).sort((a, b) => {
    const sa = Number(a.data.sortOrder ?? a.data.sort_order ?? 0);
    const sb = Number(b.data.sortOrder ?? b.data.sort_order ?? 0);
    return sa - sb;
  });

  return sliced.map(({ id, data }) => mapOrderWithArticleBom(id, data, null));
}

async function markOrderStatusInFirestore(orderId: string, status: string) {
  await db
    .collection(ORDERS_COLLECTION)
    .doc(orderId)
    .set(
      {
        status,
        lastUpdated: new Date().toISOString(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
}

async function updateOrderProgressInFirestore(
  orderId: string,
  result: number,
  status: string
) {
  await db
    .collection(ORDERS_COLLECTION)
    .doc(orderId)
    .set(
      {
        result,
        status,
        lastUpdated: new Date().toISOString(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
}

/** 1. Hämta planerade/pågående ordrar för en linje från Firestore orders (exakt samma vecka & sortOrder som Produktionsplanering) */
export const getLineOrders = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);

  const { line, includeCompleted = false, week, year } = (request.data ?? {}) as {
    line?: string;
    includeCompleted?: boolean;
    week?: number;
    year?: number;
  };
  if (!line) {
    throw new HttpsError("invalid-argument", "'line' krävs.");
  }

  const nowParts = getNowParts();
  const targetWeek = typeof week === "number" ? week : nowParts.week;
  const targetYear = typeof year === "number" ? year : nowParts.year;

  const [orders, completedOrders, lidIcons] = await Promise.all([
    getPlannedOrdersFromFirestore(line, targetWeek, targetYear),
    includeCompleted
      ? getRecentCompletedOrdersFromFirestore(line, 12, targetWeek, targetYear)
      : Promise.resolve([]),
    fetchLidIconsMap(),
  ]);
  return { ok: true, week: targetWeek, year: targetYear, orders, completedOrders, lidIcons };
});

/** 1b. Hämta artikelinformation + föreslaget BatchID, Bäst före & Starträknare */
export const getArticleInfo = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);

  const { bancoArt, orderId } = (request.data ?? {}) as {
    bancoArt?: string;
    orderId?: string | null;
  };

  if (!bancoArt) {
    throw new HttpsError("invalid-argument", "'bancoArt' krävs.");
  }

  const article = await fetchArticleSnapshotFromFirestore(bancoArt);
  const { date, dd, mm, yyyy } = getNowParts();

  const bbDays = article?.BB != null && !Number.isNaN(Number(article.BB)) ? Number(article.BB) : 546;
  const suggestedBB = addDays(date, bbDays);
  const batchPrefix = String(article?.Batch || bancoArt).trim();
  const suggestedBatchId = `${batchPrefix}${dd}${mm}${yyyy}`;

  let suggestedStartCount = 0;
  if (orderId) {
    try {
      const prevSnap = await db.collection("batches").where("orderId", "==", orderId).get();
      prevSnap.forEach((docSnap) => {
        const b = docSnap.data();
        const sc = Number(b.startCount ?? 0);
        const ec = Number(b.stopCount ?? b.orderResult ?? 0);
        if (ec > sc) {
          suggestedStartCount += ec - sc;
        } else if (Number(b.orderResult ?? 0) > 0) {
          suggestedStartCount += Number(b.orderResult ?? 0);
        }
      });
    } catch (err) {
      console.warn("Kunde inte räkna tidigare producerat på ordern:", err);
    }
  }

  return {
    ok: true,
    article,
    suggestedBatchId,
    suggestedBB,
    suggestedStartCount,
  };
});

/** 1c. Hämta maskiner för en linje från Firestore `machines` */
export const getLineMachines = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "op1", "op2", "wh", "viewer"]);

  const { line } = (request.data ?? {}) as { line?: string };
  if (!line) {
    throw new HttpsError("invalid-argument", "'line' krävs.");
  }

  const machines = await fetchLineMachinesFromFirestore(line);
  return { ok: true, machines };
});

/** 2. Starta en ny batch i Firestore (med fryst BOM/recept-kvitto från Firestore `articles`) */
export const startBatch = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = request.data as {
    line?: string;
    batchId?: string;
    name?: string;
    orderId?: string | null;
    gtin?: string | null;
    verifyGtin?: boolean;
    bancoArt?: string | null;
    productType?: string | null;
    orderAmount?: number | null;
    startTime?: string | null;
    startCount?: number | null;
    bb?: string | null;
    lidBatchNo?: string | null;
    palletType?: string | null;
    comment?: string | null;
    receptBomSnapshot?: Record<string, any> | null;
  };

  if (!data.line || !data.batchId || (!data.name && !data.bancoArt)) {
    throw new HttpsError(
      "invalid-argument",
      "'line', 'batchId' samt antingen 'name' eller 'bancoArt' krävs."
    );
  }

  const lineRef = db.collection("lines").doc(data.line);
  const lineSnap = await lineRef.get();
  const lineData = lineSnap.data();

  if (!lineData?.activeShiftId) {
    throw new HttpsError(
      "failed-precondition",
      `Inget aktivt skift på linje ${data.line}. Starta ett skift först.`
    );
  }

  if (lineData.activeBatchId) {
    throw new HttpsError(
      "failed-precondition",
      `Linje ${data.line} har redan en pågående batch (${lineData.activeBatchCode}). Avsluta den först.`
    );
  }

  const appsheetId = randomUUID();
  const { date, time, week, year } = getNowParts();

  // Hämta fryst kopia från Artiklar om bancoArt angetts
  let snapshot = data.receptBomSnapshot ?? null;
  let article: Record<string, any> | null = null;

  if (data.bancoArt) {
    article = await fetchArticleSnapshotFromFirestore(data.bancoArt);
    if (!article) {
      throw new HttpsError(
        "not-found",
        `Hittade ingen artikel med Banco_Art '${data.bancoArt}' i Firestore articles.`
      );
    }
    snapshot = {
      ...article,
      snapshot_taken_at: `${date} ${time}`,
    };
  }

  // GTIN-verifiering när operatören skannar i mobilvyn ("0000" godkänns som nöd-override)
  const expectedGtin = article?.GTIN ? String(article.GTIN).trim() : "";
  if (data.verifyGtin && expectedGtin) {
    const scanned = String(data.gtin ?? "").trim();
    if (scanned !== expectedGtin && scanned !== "0000") {
      throw new HttpsError(
        "invalid-argument",
        `GTIN stämmer inte! Ska vara: ${expectedGtin} (eller 0000 om streckkod saknas).`
      );
    }
  }

  const computedBB =
    data.bb && data.bb.trim()
      ? data.bb.trim()
      : article?.BB != null
      ? addDays(date, Number(article.BB))
      : addDays(date, 546);

  const resolvedName = data.name || article?.Name || data.batchId;

  const startHm =
    data.startTime && data.startTime.trim()
      ? data.startTime.trim().slice(0, 5)
      : time.slice(0, 5);

  // Stäng ev. pågående stopp eller logga automatiskt Sortbyte mellan föregående och ny batch
  let autoSortbyteMin: number | null = null;
  if (lineData.activeStop?.id) {
    await closeActiveStopIfAny(data.line);
  } else {
    try {
      const prevBatchesSnap = await db
        .collection("batches")
        .where("shiftId", "==", lineData.activeShiftId)
        .get();
      let latestStop = "";
      prevBatchesSnap.forEach((docSnap) => {
        const b = docSnap.data();
        if (b.finished && b.stopTime && String(b.stopTime) > latestStop) {
          latestStop = String(b.stopTime);
        }
      });
      if (latestStop) {
        const logged = await logAutoSortbyteStop({
          shiftId: lineData.activeShiftId,
          shiftRef: lineData.activeShiftRef ?? "",
          shiftName: lineData.activeShiftName ?? "",
          line: data.line,
          date,
          prevBatchStopTime: latestStop,
          newBatchStartTime: startHm,
          newBatchId: appsheetId,
          newBatchCode: data.batchId,
          bancoArt: data.bancoArt ?? null,
        });
        if (logged) autoSortbyteMin = logged.durationMin;
      }
    } catch (err) {
      console.warn("Kunde inte kontrollera automatiskt sortbyte:", err);
    }
  }

  // Ärva redan ifylld skiftchecklista till batchens KVA-03-01 uppstartskontroller
  let shiftChecklist: Record<string, string> = {};
  try {
    const shiftSnap = await db.collection("shifts").doc(lineData.activeShiftId).get();
    shiftChecklist = (shiftSnap.data()?.checklist ?? {}) as Record<string, string>;
  } catch {
    shiftChecklist = {};
  }

  // Spara levande batchdokument i Firestore (Firebase-first under drift!)
  await db.collection("batches").doc(appsheetId).set({
    appsheetId,
    batchId: data.batchId,
    orderId: data.orderId ?? null,
    shiftId: lineData.activeShiftId,
    shiftRef: lineData.activeShiftRef,
    shift: lineData.activeShiftName,
    line: data.line,
    date,
    week,
    year,
    startTime: startHm,
    stopTime: "",
    bancoArt: data.bancoArt ?? null,
    name: resolvedName,
    gtin: data.gtin ?? article?.GTIN ?? null,
    productType: data.productType ?? article?.Product_Type ?? null,
    orderAmount: data.orderAmount ?? null,
    orderResult: 0,
    startCount: data.startCount ?? 0,
    stopCount: null,
    bb: computedBB ?? "",
    lidBatchNo: data.lidBatchNo ?? "",
    palletType: data.palletType ?? article?.Pallet_Type ?? "EUR",
    comment: data.comment ?? "",
    finished: false,
    orderFinished: false,
    syncedToSql: false,
    receptBomSnapshot: snapshot,
    startupChecks: {
      cipControl: shiftChecklist.cipCheck || "",
      productSheet: "",
      foaming: shiftChecklist.desFiller || "",
      fillLevelCheck: shiftChecklist.fillLevel || "",
      dateCheck: shiftChecklist.dateMarker || "",
      rinseWater: shiftChecklist.rinserType || "",
      operatorSign: "",
      verifiedBy: "",
    },
    createdBy: user.email,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  await lineRef.update({
    activeBatchId: appsheetId,
    activeBatchCode: data.batchId,
    activeOrderId: data.orderId ?? null,
    activeBancoArt: data.bancoArt ?? null,
    updatedAt: FieldValue.serverTimestamp(),
  });

  // Markera ordern som Pågående i Firestore orders så Produktionsplanering & Batchlog visar samma status direkt
  if (data.orderId) {
    try {
      await markOrderStatusInFirestore(data.orderId, "Pågående");
    } catch (err) {
      console.warn("Kunde inte markera order som Pågående i Firestore orders:", err);
    }
  }

  return {
    ok: true,
    appsheetId,
    batchId: data.batchId,
    shiftRef: lineData.activeShiftRef,
    autoSortbyteMin,
  };
});

/** 2b. Uppdatera fält och uppstartskontroller på KVA-03-01 / Tappningsrapport (Firebase-first, SQL-synk om redan avslutad) */
export const updateBatchReport = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = request.data as {
    batchDocId?: string;
    date?: string;
    startTime?: string;
    stopTime?: string;
    bb?: string;
    lidBatchNo?: string;
    comment?: string;
    startCount?: number | null;
    stopCount?: number | null;
    orderResult?: number | null;
    palletType?: string | null;
    emptiesPreset?: string | null;
    emptiesPallets?: number | null;
    emptiesLayers?: number | null;
    emptiesCansPerLayer?: number | null;
    emptiesLayersPerPallet?: number | null;
    productPallets?: number | null;
    productDfps?: number | null;
    liquidAmount?: number | null;
    signatureImage?: string | null;
    lidChangeAcknowledged?: boolean;
    startupChecks?: {
      cipControl?: string;
      productSheet?: string;
      foaming?: string;
      fillLevelCheck?: string;
      dateCheck?: string;
      rinseWater?: string;
      operatorSign?: string;
      verifiedBy?: string;
    };
  };

  if (!data.batchDocId) {
    throw new HttpsError("invalid-argument", "'batchDocId' krävs.");
  }

  const batchRef = db.collection("batches").doc(data.batchDocId);
  const batchSnap = await batchRef.get();
  const batch = batchSnap.data();

  if (!batchSnap.exists || !batch) {
    throw new HttpsError("not-found", `Hittade ingen batch med ID '${data.batchDocId}'.`);
  }

  const mergedStartup = {
    ...(batch.startupChecks ?? {}),
    ...(data.startupChecks ?? {}),
  };

  const nextDate = data.date ?? batch.date;
  const nextStartTime = data.startTime !== undefined ? data.startTime : batch.startTime ?? "";
  const nextStopTime = data.stopTime !== undefined ? data.stopTime : batch.stopTime ?? "";
  const nextBB = data.bb !== undefined ? data.bb : batch.bb ?? "";
  const nextLid = data.lidBatchNo !== undefined ? data.lidBatchNo : batch.lidBatchNo ?? "";
  const nextComment = data.comment !== undefined ? data.comment : batch.comment ?? "";
  const nextStartCount = data.startCount !== undefined ? data.startCount : batch.startCount ?? 0;
  const nextStopCount = data.stopCount !== undefined ? data.stopCount : batch.stopCount ?? null;
  const nextOrderResult = data.orderResult !== undefined ? data.orderResult : batch.orderResult ?? 0;
  const nextPalletType = data.palletType !== undefined ? data.palletType : batch.palletType ?? null;

  const fsPatch: Record<string, any> = {
    date: nextDate,
    startTime: nextStartTime,
    stopTime: nextStopTime,
    bb: nextBB,
    lidBatchNo: nextLid,
    comment: nextComment,
    startCount: nextStartCount,
    stopCount: nextStopCount,
    orderResult: nextOrderResult,
    palletType: nextPalletType,
    startupChecks: mergedStartup,
    updatedBy: user.email,
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (data.emptiesPreset !== undefined) fsPatch.emptiesPreset = data.emptiesPreset;
  if (data.emptiesPallets !== undefined) fsPatch.emptiesPallets = data.emptiesPallets;
  if (data.emptiesLayers !== undefined) fsPatch.emptiesLayers = data.emptiesLayers;
  if (data.emptiesCansPerLayer !== undefined) fsPatch.emptiesCansPerLayer = data.emptiesCansPerLayer;
  if (data.emptiesLayersPerPallet !== undefined) fsPatch.emptiesLayersPerPallet = data.emptiesLayersPerPallet;
  if (data.productPallets !== undefined) fsPatch.productPallets = data.productPallets;
  if (data.productDfps !== undefined) fsPatch.productDfps = data.productDfps;
  if (data.liquidAmount !== undefined) fsPatch.liquidAmount = data.liquidAmount;
  if (data.signatureImage !== undefined) fsPatch.signatureImage = data.signatureImage;
  if (data.lidChangeAcknowledged !== undefined) {
    fsPatch.lidChangeAcknowledged = Boolean(data.lidChangeAcknowledged);
  }

  await batchRef.update(fsPatch);

  return { ok: true };
});

/** 3. Logga eller uppdatera kvalitetskontroll (100 % Firestore) */
export const logControl = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = request.data as {
    line?: string;
    batchDocId?: string;
    controlId?: string;
    time?: string;
    curAmount?: number | null;
    taste?: "OK" | "EJ OK" | "" | null;
    aroma?: "OK" | "EJ OK" | "" | null;
    appearence?: "OK" | "EJ OK" | "" | null;
    fillLevel?: "OK" | "EJ OK" | "" | null;
    brix?: number | null;
    co2?: number | null;
    pasteurReading?: number | null;
    pH?: number | null;
    signature?: string | null;
    markingCheck?: boolean | null;
    markingImage?: string | null;
    markingMatchPercentage?: string | null;
    reasoning?: string | null;
    signatureImage?: string | null;
    marksShiftChange?: boolean | null;
  };

  let parentBatchId = data.batchDocId ?? "";
  let line = data.line ?? "";

  if (parentBatchId) {
    const batchSnap = await db.collection("batches").doc(parentBatchId).get();
    const b = batchSnap.data();
    if (!batchSnap.exists || !b) {
      throw new HttpsError("not-found", `Hittade ingen batch med ID '${parentBatchId}'.`);
    }
    line = b.line;
  } else {
    if (!line) {
      throw new HttpsError("invalid-argument", "'batchDocId' eller 'line' krävs.");
    }
    const lineSnap = await db.collection("lines").doc(line).get();
    const lineData = lineSnap.data();
    if (!lineData?.activeShiftId || !lineData?.activeBatchId) {
      throw new HttpsError(
        "failed-precondition",
        `Linje ${line} måste ha både aktivt skift och aktiv batch för att logga kontroll.`
      );
    }
    parentBatchId = lineData.activeBatchId;
  }

  const controlId = data.controlId && data.controlId.trim() ? data.controlId.trim() : randomUUID();
  const { time: nowTime } = getNowParts();
  const displayTime = (data.time ?? nowTime.slice(0, 5)).trim() || nowTime.slice(0, 5);

  const cleanOk = (v: unknown): "OK" | "EJ OK" | null =>
    v === "OK" || v === "EJ OK" ? v : null;

  const tasteVal = cleanOk(data.taste);
  const aromaVal = cleanOk(data.aroma);
  const appearenceVal = cleanOk(data.appearence);
  const fillLevelVal = cleanOk(data.fillLevel);
  const signatureText = data.signature ?? "";
  const signatureImg = data.signatureImage ?? "";
  const effectiveSignature = signatureImg || signatureText;

  const controlRef = db
    .collection("batches")
    .doc(parentBatchId)
    .collection("controls")
    .doc(controlId);

  const existing = await controlRef.get();
  const existingData = existing.data() ?? {};

  await controlRef.set(
    {
      controlId,
      parentBatchId,
      time: displayTime.slice(0, 5),
      curAmount: data.curAmount ?? null,
      taste: tasteVal ?? "",
      aroma: aromaVal ?? "",
      appearence: appearenceVal ?? "",
      fillLevel: fillLevelVal ?? "",
      brix: data.brix ?? null,
      co2: data.co2 ?? null,
      pasteurReading: data.pasteurReading ?? null,
      pH: data.pH ?? null,
      markingCheck: data.markingCheck !== undefined ? data.markingCheck : existingData.markingCheck ?? null,
      markingImage: data.markingImage !== undefined ? data.markingImage ?? "" : existingData.markingImage ?? "",
      markingMatchPercentage:
        data.markingMatchPercentage !== undefined
          ? data.markingMatchPercentage ?? ""
          : existingData.markingMatchPercentage ?? "",
      reasoning: data.reasoning !== undefined ? data.reasoning ?? "" : existingData.reasoning ?? "",
      signature: signatureText,
      signatureImage: signatureImg || (existingData.signatureImage ?? ""),
      marksShiftChange: Boolean(data.marksShiftChange),
      updatedBy: user.email,
      updatedAt: FieldValue.serverTimestamp(),
      ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
    },
    { merge: true }
  );

  // Uppdatera sammanfattad "Lukt, smak, utseende" på batchdokumentet för Tappningsrapporten
  if (aromaVal || tasteVal || appearenceVal || effectiveSignature) {
    const summaryPatch: Record<string, any> = {};
    if (aromaVal && tasteVal && appearenceVal) {
      summaryPatch.firstKontrollRow = `${tasteVal}, ${aromaVal}, ${appearenceVal}`;
    }
    if (effectiveSignature) {
      summaryPatch.lastControlSignature = effectiveSignature;
    }
    if (Object.keys(summaryPatch).length > 0) {
      await db.collection("batches").doc(parentBatchId).set(summaryPatch, { merge: true });
    }
  }

  return { ok: true, controlId, parentBatchId, syncedToSql: false };
});

/** 3b. Ta bort en kvalitetskontrollrad från Firestore */
export const deleteControl = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "op1", "op2"]);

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
    .collection("controls")
    .doc(controlId)
    .delete();

  return { ok: true };
});

/** 4. Avsluta aktiv batch på linjen (eller "Överlämna till EM") i Firestore */
export const finishBatch = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = request.data as {
    line?: string;
    name?: string;
    stopTime?: string | null;
    stopCount?: number | null;
    orderResult?: number | null;
    orderFinished?: boolean;
    handover?: boolean;
    comment?: string | null;
    palletType?: string | null;
    emptiesPreset?: string | null;
    emptiesPallets?: number | null;
    emptiesLayers?: number | null;
    emptiesCansPerLayer?: number | null;
    emptiesLayersPerPallet?: number | null;
    productPallets?: number | null;
    productDfps?: number | null;
    liquidAmount?: number | null;
    signatureImage?: string | null;
  };

  if (!data.line) {
    throw new HttpsError("invalid-argument", "'line' krävs.");
  }

  const lineRef = db.collection("lines").doc(data.line);
  const lineSnap = await lineRef.get();
  const lineData = lineSnap.data();

  if (!lineData?.activeBatchId) {
    throw new HttpsError(
      "failed-precondition",
      `Det finns ingen aktiv batch på linje ${data.line}.`
    );
  }

  const batchDocId = lineData.activeBatchId as string;
  const batchRef = db.collection("batches").doc(batchDocId);
  const batchSnap = await batchRef.get();
  const batch = batchSnap.data() ?? {};

  const { time } = getNowParts();
  const isHandover = Boolean(data.handover);
  const finalStopHm =
    data.stopTime && data.stopTime.trim()
      ? data.stopTime.trim().slice(0, 5)
      : isHandover && (batch.shift ?? lineData.activeShiftName) === "FM"
      ? "14:30"
      : time.slice(0, 5);

  const startCount = Number(batch.startCount ?? 0);
  const stopCount = data.stopCount !== undefined ? data.stopCount : batch.stopCount ?? null;
  const computedResult =
    data.orderResult != null && data.orderResult > 0
      ? data.orderResult
      : stopCount != null
      ? Math.max(0, Number(stopCount) - startCount)
      : Number(batch.orderResult ?? 0);
  const finalOrderFinished = isHandover ? false : Boolean(data.orderFinished);
  const finalComment = data.comment !== undefined ? data.comment : batch.comment ?? null;
  const finalPalletType = data.palletType !== undefined ? data.palletType : batch.palletType ?? null;

  // 1. Räkna batchens sparade timkontroller i Firestore
  const controlsSnap = await batchRef.collection("controls").get();
  const flushedControls = controlsSnap.size;

  // 2. Uppdatera orderstatus och totalt utfall i Firestore `orders`
  if (lineData.activeOrderId) {
    let totalOrderResult = computedResult;
    try {
      const otherBatches = await db
        .collection("batches")
        .where("orderId", "==", lineData.activeOrderId)
        .get();
      let sum = 0;
      otherBatches.forEach((docSnap) => {
        if (docSnap.id === batchDocId) return;
        const b = docSnap.data();
        const sc = Number(b.startCount ?? 0);
        const ec = Number(b.stopCount ?? b.orderResult ?? 0);
        sum += ec > sc ? ec - sc : Number(b.orderResult ?? 0);
      });
      totalOrderResult = sum + computedResult;
    } catch {
      totalOrderResult = computedResult;
    }

    await updateOrderProgressInFirestore(
      lineData.activeOrderId,
      totalOrderResult,
      finalOrderFinished ? "Klar" : "Pågående"
    );
  }

  // 3. Markera batchen som avslutad i Firestore
  const closePatch: Record<string, any> = {
    stopTime: finalStopHm,
    stopCount,
    orderResult: computedResult,
    finished: true,
    orderFinished: finalOrderFinished,
    handoverToNextShift: isHandover,
    palletType: finalPalletType,
    ...(finalComment != null ? { comment: finalComment } : {}),
    finishedBy: user.email,
    finishedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (data.emptiesPreset !== undefined) closePatch.emptiesPreset = data.emptiesPreset;
  if (data.emptiesPallets !== undefined) closePatch.emptiesPallets = data.emptiesPallets;
  if (data.emptiesLayers !== undefined) closePatch.emptiesLayers = data.emptiesLayers;
  if (data.emptiesCansPerLayer !== undefined) closePatch.emptiesCansPerLayer = data.emptiesCansPerLayer;
  if (data.emptiesLayersPerPallet !== undefined) closePatch.emptiesLayersPerPallet = data.emptiesLayersPerPallet;
  if (data.productPallets !== undefined) closePatch.productPallets = data.productPallets;
  if (data.productDfps !== undefined) closePatch.productDfps = data.productDfps;
  if (data.liquidAmount !== undefined) closePatch.liquidAmount = data.liquidAmount;
  if (data.signatureImage !== undefined) closePatch.signatureImage = data.signatureImage;

  await batchRef.set(closePatch, { merge: true });

  await lineRef.update({
    activeBatchId: null,
    activeBatchCode: null,
    activeOrderId: null,
    activeBancoArt: null,
    updatedAt: FieldValue.serverTimestamp(),
  });

  // Generera NotebookLM-sammanfattning (Cloud Storage + ev. Google Drive SubstrumNotes)
  try {
    await exportBatchSummaryInternal(batchDocId, user.email);
  } catch (err) {
    console.warn("NotebookLM batch-export misslyckades:", err);
  }

  return {
    ok: true,
    closedBatchId: batchDocId,
    orderFinished: finalOrderFinished,
    handover: isHandover,
    flushedControls,
  };
});
