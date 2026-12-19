import { randomUUID } from "crypto";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { requireRole } from "./auth";

const db = getFirestore();

export type StopType = "Sortbyte" | "Tekniskt" | "Operativt" | "Planerat" | "Annat" | "Oklassificerat";

/** Räknar ut HH:MM:SS mellan två ISO-tidsstämplar */
function calcDuration(startIso: string, endDate: Date): string {
  const diffSec = Math.max(0, Math.floor((endDate.getTime() - new Date(startIso).getTime()) / 1000));
  const h = String(Math.floor(diffSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
  const s = String(diffSec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

/** Räknar ut HH:MM:SS och minuter mellan två HH:MM(:SS) strängar samma dag */
function calcHmDiff(startHm: string, stopHm: string): { duration: string; durationMin: number } | null {
  const parse = (t: string): number | null => {
    const parts = t.trim().split(":").map(Number);
    if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
    return parts[0] * 3600 + parts[1] * 60 + (parts[2] && !Number.isNaN(parts[2]) ? parts[2] : 0);
  };
  const s = parse(startHm);
  const e = parse(stopHm);
  if (s === null || e === null || e <= s) return null;
  const diffSec = e - s;
  const h = String(Math.floor(diffSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
  const sec = String(diffSec % 60).padStart(2, "0");
  return { duration: `${h}:${m}:${sec}`, durationMin: Math.round(diffSec / 60) };
}

function getSwedishNow() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  return {
    now,
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}:${p.second}`,
  };
}

/** Stänger ev. aktivt stopp på linjen i Firestore */
export async function closeActiveStopIfAny(
  line: string,
  extra?: { cause?: string | null; machine?: string | null; image?: string | null }
) {
  const lineRef = db.collection("lines").doc(line);
  const lineData = (await lineRef.get()).data();
  const activeStop = lineData?.activeStop;

  if (!activeStop?.id) return null;

  const { now, time } = getSwedishNow();
  const duration = calcDuration(activeStop.startIso, now);
  const durationMin = Math.round(
    Math.max(0, (now.getTime() - new Date(activeStop.startIso).getTime()) / 60000)
  );

  if (lineData?.activeShiftId) {
    await db
      .collection("shifts")
      .doc(lineData.activeShiftId)
      .collection("stops")
      .doc(activeStop.id)
      .set(
        {
          stop: time.slice(0, 5),
          stopFull: time,
          duration,
          durationMin,
          ...(extra?.cause !== undefined ? { cause: extra.cause ?? "" } : {}),
          ...(extra?.machine !== undefined ? { machine: extra.machine ?? "" } : {}),
          ...(extra?.image !== undefined ? { image: extra.image ?? "" } : {}),
          closed: true,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  }

  await lineRef.update({
    activeStop: null,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return { stopId: activeStop.id, duration, durationMin };
}

/** Loggar automatiskt Sortbyte-stopp i Firestore om det finns ett glapp mellan föregående och ny batch */
export async function logAutoSortbyteStop(params: {
  shiftId: string;
  shiftRef: string;
  shiftName: string;
  line: string;
  date: string;
  prevBatchStopTime: string;
  newBatchStartTime: string;
  newBatchId: string;
  newBatchCode: string;
  bancoArt: string | null;
}) {
  const diff = calcHmDiff(params.prevBatchStopTime, params.newBatchStartTime);
  if (!diff || diff.durationMin < 1) return null;

  const stopId = randomUUID();
  const startFull =
    params.prevBatchStopTime.length === 5 ? `${params.prevBatchStopTime}:00` : params.prevBatchStopTime;
  const stopFull =
    params.newBatchStartTime.length === 5 ? `${params.newBatchStartTime}:00` : params.newBatchStartTime;

  await db
    .collection("shifts")
    .doc(params.shiftId)
    .collection("stops")
    .doc(stopId)
    .set({
      stopId,
      shiftId: params.shiftId,
      shiftRef: params.shiftRef,
      parentBatchId: params.newBatchId,
      batchCode: params.newBatchCode,
      line: params.line,
      shift: params.shiftName,
      date: params.date,
      bancoArt: params.bancoArt ?? "",
      machine: "",
      cause: "Automatiskt sortbyte mellan batcher",
      start: params.prevBatchStopTime.slice(0, 5),
      startFull,
      stop: params.newBatchStartTime.slice(0, 5),
      stopFull,
      duration: diff.duration,
      durationMin: diff.durationMin,
      type: "Sortbyte" as StopType,
      closed: true,
      autoLogged: true,
      syncedToSql: false,
      createdAt: FieldValue.serverTimestamp(),
    });

  return { stopId, durationMin: diff.durationMin };
}

/** Starta ett stopp (100 % Firestore) */
export const startStop = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = request.data as {
    line?: string;
    type?: StopType;
    machine?: string | null;
    cause?: string | null;
    image?: string | null;
  };

  if (!data.line || !data.type) {
    throw new HttpsError("invalid-argument", "'line' och 'type' krävs.");
  }

  const lineRef = db.collection("lines").doc(data.line);
  const lineData = (await lineRef.get()).data();

  if (!lineData?.activeShiftId) {
    throw new HttpsError("failed-precondition", `Inget aktivt skift på linje ${data.line}.`);
  }

  // Om ett annat stopp redan rullar, stäng det först
  await closeActiveStopIfAny(data.line);

  const stopId = randomUUID();
  const { now, date, time } = getSwedishNow();

  await db
    .collection("shifts")
    .doc(lineData.activeShiftId)
    .collection("stops")
    .doc(stopId)
    .set({
      stopId,
      shiftId: lineData.activeShiftId,
      shiftRef: lineData.activeShiftRef ?? "",
      parentBatchId: lineData.activeBatchId ?? null,
      batchCode: lineData.activeBatchCode ?? lineData.activeShiftRef ?? "",
      line: data.line,
      shift: lineData.activeShiftName ?? "",
      date,
      bancoArt: lineData.activeBancoArt ?? "",
      machine: data.machine ?? "",
      cause: data.cause ?? "",
      image: data.image ?? "",
      start: time.slice(0, 5),
      startFull: time,
      startIso: now.toISOString(),
      stop: "",
      stopFull: "",
      duration: "",
      durationMin: null,
      type: data.type,
      closed: false,
      syncedToSql: false,
      createdAt: FieldValue.serverTimestamp(),
    });

  await lineRef.update({
    activeStop: {
      id: stopId,
      type: data.type,
      machine: data.machine ?? null,
      cause: data.cause ?? null,
      start: time,
      startIso: now.toISOString(),
    },
    updatedAt: FieldValue.serverTimestamp(),
  });

  return { ok: true, stopId, start: time };
});

/** Avsluta pågående stopp manuellt */
export const endStop = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = request.data as {
    line?: string;
    cause?: string | null;
    machine?: string | null;
    image?: string | null;
  };

  if (!data.line) {
    throw new HttpsError("invalid-argument", "'line' krävs.");
  }

  const closed = await closeActiveStopIfAny(data.line, {
    cause: data.cause,
    machine: data.machine,
    image: data.image,
  });

  if (!closed) {
    throw new HttpsError("failed-precondition", `Inget aktivt stopp på linje ${data.line}.`);
  }

  return { ok: true, ...closed };
});

/** Spara nytt färdigt stopp eller uppdatera ett befintligt stopp (100 % Firestore) */
export const saveStop = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const data = (request.data ?? {}) as {
    line?: string;
    shiftId?: string;
    stopId?: string;
    type?: StopType;
    machine?: string | null;
    cause?: string | null;
    image?: string | null;
    start?: string;
    stop?: string;
    durationMin?: number | null;
    bancoArt?: string | null;
    machineIds?: string[];
    needsClassification?: boolean;
    autoGenerated?: boolean;
    autoSource?: "sortbyte" | "node-red" | null;
  };

  let shiftId = data.shiftId ?? "";
  let shiftRef = "";
  let shiftName = "";
  let line = data.line ?? "";
  let shiftDate = "";
  let activeBatchId: string | null = null;
  let activeBatchCode = "";
  let activeBancoArt = "";

  if (shiftId) {
    const sSnap = await db.collection("shifts").doc(shiftId).get();
    const sData = sSnap.data();
    if (!sSnap.exists || !sData) {
      throw new HttpsError("not-found", `Hittade inget skift med ID '${shiftId}'.`);
    }
    shiftRef = String(sData.shiftRef ?? "");
    shiftName = String(sData.shift ?? "");
    line = String(sData.line ?? line);
    shiftDate = String(sData.date ?? "");
  } else {
    if (!line) {
      throw new HttpsError("invalid-argument", "'line' eller 'shiftId' krävs.");
    }
    const lineData = (await db.collection("lines").doc(line).get()).data();
    if (!lineData?.activeShiftId) {
      throw new HttpsError("failed-precondition", `Inget aktivt skift på linje ${line}.`);
    }
    shiftId = lineData.activeShiftId;
    shiftRef = String(lineData.activeShiftRef ?? "");
    shiftName = String(lineData.activeShiftName ?? "");
    activeBatchId = lineData.activeBatchId ?? null;
    activeBatchCode = String(lineData.activeBatchCode ?? shiftRef);
    activeBancoArt = String(lineData.activeBancoArt ?? "");
  }

  const { date: nowDate, time: nowTime } = getSwedishNow();
  const stopId = data.stopId && data.stopId.trim() ? data.stopId.trim() : randomUUID();
  const stopRef = db.collection("shifts").doc(shiftId).collection("stops").doc(stopId);
  const existingSnap = await stopRef.get();
  const existing = existingSnap.data() ?? {};

  const startHm = (data.start ?? existing.start ?? nowTime.slice(0, 5)).trim().slice(0, 5);
  const stopHm = (data.stop ?? existing.stop ?? nowTime.slice(0, 5)).trim().slice(0, 5);
  const startFull = startHm.length === 5 ? `${startHm}:00` : startHm;
  const stopFull = stopHm ? (stopHm.length === 5 ? `${stopHm}:00` : stopHm) : "";

  let duration = "";
  let durationMin: number | null =
    data.durationMin !== undefined && data.durationMin !== null ? Math.max(0, Math.round(data.durationMin)) : null;

  if (startHm && stopHm) {
    const diff = calcHmDiff(startHm, stopHm);
    if (diff) {
      duration = diff.duration;
      durationMin = diff.durationMin;
    } else if (startHm === stopHm) {
      duration = "00:00:00";
      durationMin = durationMin ?? 0;
    }
  }
  if (!duration && durationMin !== null) {
    const h = String(Math.floor(durationMin / 60)).padStart(2, "0");
    const m = String(durationMin % 60).padStart(2, "0");
    duration = `${h}:${m}:00`;
  }

  const finalType: StopType = data.type ?? existing.type ?? "Tekniskt";
  const finalMachine = data.machine !== undefined ? data.machine ?? "" : String(existing.machine ?? "");
  const finalCause = data.cause !== undefined ? data.cause ?? "" : String(existing.cause ?? "");
  const finalImage = data.image !== undefined ? data.image ?? "" : String(existing.image ?? "");
  const finalBancoArt =
    data.bancoArt !== undefined ? data.bancoArt ?? "" : String(existing.bancoArt ?? activeBancoArt);
  const finalDate = String(existing.date ?? (shiftDate || nowDate));
  const finalClosed = Boolean(stopHm || existing.closed);

  await stopRef.set(
    {
      stopId,
      shiftId,
      shiftRef,
      parentBatchId: existing.parentBatchId ?? activeBatchId,
      batchCode: existing.batchCode ?? (activeBatchCode || shiftRef),
      line,
      shift: shiftName,
      date: finalDate,
      bancoArt: finalBancoArt,
      machine: finalMachine,
      cause: finalCause,
      image: finalImage,
      start: startHm,
      startFull,
      stop: stopHm,
      stopFull,
      duration,
      durationMin,
      type: finalType,
      closed: finalClosed,
      ...(data.machineIds !== undefined ? { machineIds: data.machineIds } : {}),
      ...(data.needsClassification !== undefined
        ? { needsClassification: Boolean(data.needsClassification) }
        : existing.needsClassification
          ? { needsClassification: false }
          : {}),
      ...(data.autoGenerated !== undefined ? { autoGenerated: Boolean(data.autoGenerated) } : {}),
      ...(data.autoSource !== undefined ? { autoSource: data.autoSource } : {}),
      updatedBy: user.email,
      updatedAt: FieldValue.serverTimestamp(),
      ...(existingSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
    },
    { merge: true }
  );

  // Om detta var ett pågående activeStop på linjen som redigerades/stängdes, uppdatera linjedokumentet
  if (line) {
    const lineRef = db.collection("lines").doc(line);
    const lineSnap = await lineRef.get();
    const activeStop = lineSnap.data()?.activeStop;
    if (activeStop?.id === stopId) {
      if (finalClosed) {
        await lineRef.update({ activeStop: null, updatedAt: FieldValue.serverTimestamp() });
      } else {
        await lineRef.update({
          activeStop: {
            ...activeStop,
            type: finalType,
            machine: finalMachine || null,
            cause: finalCause || null,
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }
  }

  return { ok: true, stopId, durationMin, syncedToSql: false };
});

/** Ta bort ett stopp från skiftet i Firestore */
export const deleteStop = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "op1", "op2"]);

  const { shiftId, stopId, line } = (request.data ?? {}) as {
    shiftId?: string;
    stopId?: string;
    line?: string;
  };

  if (!shiftId || !stopId) {
    throw new HttpsError("invalid-argument", "'shiftId' och 'stopId' krävs.");
  }

  await db.collection("shifts").doc(shiftId).collection("stops").doc(stopId).delete();

  if (line) {
    const lineRef = db.collection("lines").doc(line);
    const lineSnap = await lineRef.get();
    if (lineSnap.data()?.activeStop?.id === stopId) {
      await lineRef.update({ activeStop: null, updatedAt: FieldValue.serverTimestamp() });
    }
  }

  return { ok: true };
});
