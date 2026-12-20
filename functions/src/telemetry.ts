import { randomUUID, timingSafeEqual } from "crypto";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { onRequest } from "firebase-functions/v2/https";

const VALID_LINES = new Set(["B01", "B02", "P01"]);
const AUTO_STOP_THRESHOLD_MS = 2 * 60 * 1000; // 2 minuter stillestånd
const SAMPLE_MIN_MS = 30 * 1000; // Max 1 punkt / 30 s om inget ändras signifikant
const TOKEN_CACHE_TTL_MS = 60 * 1000;

let cachedFirestoreToken: { value: string; expiresAt: number } | null = null;

async function resolveExpectedTelemetryToken(): Promise<string> {
  const envKey = String(process.env.NODERED_API_KEY || "").trim();
  if (envKey) return envKey;

  const now = Date.now();
  if (cachedFirestoreToken && cachedFirestoreToken.expiresAt > now) {
    return cachedFirestoreToken.value;
  }

  try {
    const snap = await getFirestore().collection("config").doc("exports").get();
    const token = String(snap.data()?.noderedToken ?? "").trim();
    cachedFirestoreToken = { value: token, expiresAt: now + TOKEN_CACHE_TTL_MS };
    return token;
  } catch (err) {
    console.warn("Kunde inte läsa config/exports.noderedToken:", err);
    return "";
  }
}

interface IncomingTelemetry {
  line: "B01" | "B02" | "P01";
  unitsCount: number;
  fillerRunning: boolean;
  brix?: number;
  cansPerMinute?: number;
  co2?: number;
  pasteurTemp?: number;
  timestamp?: string;
}

interface TelemetryPoint {
  t: string;
  brix?: number;
  units: number;
  running: boolean;
  cpm?: number;
}

function safeKeyEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function formatTimeHHMMStockholm(date: Date): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const h = parts.find((p) => p.type === "hour")?.value || "00";
  const m = parts.find((p) => p.type === "minute")?.value || "00";
  return `${h}:${m}`;
}

function formatDateISOStockholm(date: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function parseMinutes(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function diffMinutes(start: string, stop: string): number {
  const s = parseMinutes(start);
  const e = parseMinutes(stop);
  if (s === null || e === null) return 0;
  return e >= s ? e - s : 24 * 60 - s + e;
}

function formatDurationHHMMSS(mins: number): string {
  const h = String(Math.floor(mins / 60)).padStart(2, "0");
  const m = String(mins % 60).padStart(2, "0");
  return `${h}:${m}:00`;
}

/**
 * HTTPS-endpoint för Node-RED (`POST /ingestTelemetry`).
 * Autentiseras med headern `x-api-key: <NODERED_API_KEY>` (sätt miljövariabel/secret NODERED_API_KEY).
 *
 * 1. Uppdaterar `linjestatus/{line}` för live-visning på mobil/platta.
 * 2. Loggar kompakt Brix-/telemetriserie (JSON) i `telemetri_serier/{activeBatchId}`.
 * 3. Skapar automatiskt ett oklassificerat stopp i `shifts/{activeShiftId}/stops/{stopId}`
 *    vid >= 2 min stillestånd och stänger det automatiskt när tappmaskinen startar igen.
 */
export const ingestTelemetry = onRequest(
  {
    region: "europe-west1",
    cors: true,
    timeoutSeconds: 20,
    memory: "256MiB",
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Endast POST tillåts." });
      return;
    }

    const expectedKey = await resolveExpectedTelemetryToken();
    if (!expectedKey) {
      res.status(503).json({
        error:
          "Node-RED-token saknas. Sätt fältet 'noderedToken' i Firestore config/exports (eller miljövariabeln NODERED_API_KEY).",
      });
      return;
    }

    const authHeader = String(req.headers.authorization || "").trim();
    const bearerKey = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const headerKey = String(req.headers["x-api-key"] || "").trim() || bearerKey;
    if (!headerKey || !safeKeyEquals(headerKey, expectedKey)) {
      res.status(401).json({ error: "Ogiltig eller saknad x-api-key / Bearer-token." });
      return;
    }

    const body = (req.body || {}) as Partial<IncomingTelemetry>;
    if (!body.line || !VALID_LINES.has(body.line)) {
      res.status(400).json({ error: "Ogiltig linje. Ange B01, B02 eller P01." });
      return;
    }
    if (typeof body.unitsCount !== "number" || Number.isNaN(body.unitsCount)) {
      res.status(400).json({ error: "unitsCount måste vara ett tal." });
      return;
    }
    if (typeof body.fillerRunning !== "boolean") {
      res.status(400).json({ error: "fillerRunning måste vara true eller false." });
      return;
    }

    const now = body.timestamp ? new Date(body.timestamp) : new Date();
    const validNow = Number.isNaN(now.getTime()) ? new Date() : now;
    const nowIso = validNow.toISOString();
    const line = body.line;

    const db = getFirestore();
    const statusRef = db.collection("linjestatus").doc(line);
    const lineRef = db.collection("lines").doc(line);

    const [prevSnap, lineSnap] = await Promise.all([statusRef.get(), lineRef.get()]);
    const prev = prevSnap.exists ? prevSnap.data()! : {};
    const lineData = lineSnap.exists ? lineSnap.data()! : {};

    const activeShiftId: string | null = lineData.activeShiftId ?? null;
    const activeBatchId: string | null = lineData.activeBatchId ?? null;
    let activeBatch: Record<string, any> | null = null;
    if (activeBatchId) {
      const bSnap = await db.collection("batches").doc(activeBatchId).get();
      if (bSnap.exists) {
        activeBatch = { id: bSnap.id, ...bSnap.data() };
      }
    }

    const brixNominalRaw = activeBatch?.receptBomSnapshot?.Brix_Nominal;
    const brixNominal =
      brixNominalRaw !== undefined && brixNominalRaw !== null && !Number.isNaN(Number(brixNominalRaw))
        ? Number(brixNominalRaw)
        : undefined;

    // === 1. AUTO-STOPP VID STILLESTÅND >= 2 MIN ===
    let stoppedSince: string | null = prev.stoppedSince ?? null;
    let activeAutoStopId: string | null = prev.activeAutoStopId ?? null;
    let activeAutoStopShiftId: string | null = prev.activeAutoStopShiftId ?? activeShiftId;
    let autoStopAction: "none" | "created" | "closed" = "none";

    if (body.fillerRunning) {
      if (activeAutoStopId && activeAutoStopShiftId) {
        const stopRef = db
          .collection("shifts")
          .doc(activeAutoStopShiftId)
          .collection("stops")
          .doc(activeAutoStopId);
        const stopSnap = await stopRef.get();
        if (stopSnap.exists && !stopSnap.data()?.stop) {
          const stopTime = formatTimeHHMMStockholm(validNow);
          const startTime = String(stopSnap.data()?.start || stopTime);
          const mins = diffMinutes(startTime, stopTime);
          await stopRef.update({
            stop: stopTime,
            stopFull: `${stopTime}:00`,
            duration: formatDurationHHMMSS(mins),
            durationMin: mins,
            closed: true,
            updatedAt: FieldValue.serverTimestamp(),
          });
          autoStopAction = "closed";
        }
      }
      stoppedSince = null;
      activeAutoStopId = null;
      activeAutoStopShiftId = null;
    } else {
      if (!stoppedSince) {
        stoppedSince = nowIso;
      }
      const elapsedMs = validNow.getTime() - new Date(stoppedSince).getTime();
      if (activeBatch && activeShiftId && !activeAutoStopId && elapsedMs >= AUTO_STOP_THRESHOLD_MS) {
        const stopId = randomUUID();
        const stopRef = db
          .collection("shifts")
          .doc(activeShiftId)
          .collection("stops")
          .doc(stopId);
        const startHHMM = formatTimeHHMMStockholm(new Date(stoppedSince));
        await stopRef.set({
          stopId,
          shiftId: activeShiftId,
          shiftRef: lineData.activeShiftRef ?? activeBatch.shiftRef ?? "",
          parentBatchId: activeBatch.id,
          batchCode: activeBatch.batchId ?? lineData.activeBatchCode ?? "",
          line,
          shift: activeBatch.shift ?? lineData.activeShiftName ?? "",
          date: formatDateISOStockholm(new Date(stoppedSince)),
          bancoArt: activeBatch.bancoArt ?? "",
          machine: "",
          machineIds: [],
          cause: "",
          image: "",
          start: startHHMM,
          startFull: `${startHHMM}:00`,
          startIso: stoppedSince,
          stop: "",
          stopFull: "",
          duration: "",
          durationMin: 0,
          type: "Oklassificerat",
          closed: false,
          autoGenerated: true,
          autoSource: "node-red",
          needsClassification: true,
          syncedToSql: false,
          createdAt: FieldValue.serverTimestamp(),
        });
        activeAutoStopId = stopId;
        activeAutoStopShiftId = activeShiftId;
        autoStopAction = "created";
      }
    }

    // === 2. UPPDATERA LIVE LINJESTATUS ===
    const nextStatus = {
      line,
      unitsCount: Math.max(0, Math.round(body.unitsCount)),
      fillerRunning: body.fillerRunning,
      ...(typeof body.brix === "number" && !Number.isNaN(body.brix)
        ? { brix: Number(body.brix.toFixed(2)) }
        : {}),
      ...(typeof body.cansPerMinute === "number" && !Number.isNaN(body.cansPerMinute)
        ? { cansPerMinute: Math.round(body.cansPerMinute) }
        : {}),
      ...(typeof body.co2 === "number" && !Number.isNaN(body.co2)
        ? { co2: Number(body.co2.toFixed(2)) }
        : {}),
      ...(typeof body.pasteurTemp === "number" && !Number.isNaN(body.pasteurTemp)
        ? { pasteurTemp: Number(body.pasteurTemp.toFixed(1)) }
        : {}),
      updatedAt: nowIso,
      stoppedSince,
      activeAutoStopId,
      activeAutoStopShiftId,
      source: "node-red",
    };
    await statusRef.set(nextStatus, { merge: true });

    // === 3. LOGGA BRIX-/TELEMETRISERIE (JSON) FÖR AKTIV BATCH ===
    let seriesSampleCount = 0;
    if (activeBatch) {
      const seriesRef = db.collection("telemetri_serier").doc(activeBatch.id);
      const seriesSnap = await seriesRef.get();
      const existing = seriesSnap.exists ? seriesSnap.data()! : null;
      const points: TelemetryPoint[] = Array.isArray(existing?.points) ? existing.points : [];
      const lastPoint = points[points.length - 1];

      const incomingPoint: TelemetryPoint = {
        t: nowIso,
        units: nextStatus.unitsCount,
        running: body.fillerRunning,
        ...(nextStatus.brix !== undefined ? { brix: nextStatus.brix } : {}),
        ...(nextStatus.cansPerMinute !== undefined ? { cpm: nextStatus.cansPerMinute } : {}),
      };

      const brixDelta =
        typeof lastPoint?.brix === "number" && typeof incomingPoint.brix === "number"
          ? Math.abs(incomingPoint.brix - lastPoint.brix)
          : 0;
      const elapsedSinceLast = lastPoint
        ? validNow.getTime() - new Date(lastPoint.t).getTime()
        : Number.POSITIVE_INFINITY;

      const shouldAppend =
        !lastPoint ||
        lastPoint.running !== incomingPoint.running ||
        brixDelta >= 0.05 ||
        elapsedSinceLast >= SAMPLE_MIN_MS;

      if (shouldAppend) {
        const nextPoints = [...points, incomingPoint].slice(-2000);
        const brixVals = nextPoints
          .map((p) => p.brix)
          .filter((v): v is number => typeof v === "number");
        const stats =
          brixVals.length > 0
            ? {
                brixMin: Number(Math.min(...brixVals).toFixed(2)),
                brixMax: Number(Math.max(...brixVals).toFixed(2)),
                brixAvg: Number(
                  (brixVals.reduce((a, b) => a + b, 0) / brixVals.length).toFixed(2)
                ),
              }
            : {};

        await seriesRef.set({
          id: activeBatch.id,
          batchId: activeBatch.batchId ?? "",
          bancoArt: activeBatch.bancoArt ?? "",
          line,
          ...(brixNominal !== undefined ? { brixNominal } : {}),
          startedAt: existing?.startedAt || nowIso,
          updatedAt: nowIso,
          sampleCount: nextPoints.length,
          ...stats,
          points: nextPoints,
        });
        seriesSampleCount = nextPoints.length;
      } else {
        seriesSampleCount = points.length;
      }
    }

    res.status(200).json({
      ok: true,
      line,
      updatedAt: nowIso,
      autoStopAction,
      activeAutoStopId,
      seriesSampleCount,
      activeBatch: activeBatch
        ? {
            id: activeBatch.id,
            batchId: activeBatch.batchId,
            bancoArt: activeBatch.bancoArt,
            name: activeBatch.name,
            brixNominal: brixNominal ?? null,
          }
        : null,
    });
  }
);
