export interface ControlTimerState {
  slotIndex: number;
  dueMs: number;
  dueHm: string;
  remainingMs: number;
  status: "ok" | "soon" | "due";
}

const HOUR_MS = 60 * 60 * 1000;
const EARLY_WINDOW_MS = 15 * 60 * 1000;
const SOON_WINDOW_MS = 5 * 60 * 1000;

function parseDateHmMs(dateStr?: string, hmStr?: string): number | null {
  if (!hmStr) return null;
  const m = hmStr.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null;

  const base =
    dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
      ? new Date(`${dateStr}T00:00:00`)
      : new Date();
  base.setHours(hh, mm, 0, 0);
  return base.getTime();
}

export function resolveBatchStartMs(batch: Record<string, any> | null): number | null {
  if (!batch) return null;
  if (batch.createdAt?.toMillis) {
    return batch.createdAt.toMillis();
  }
  return parseDateHmMs(batch.date, batch.startTime);
}

export function resolveLatestControlMs(
  controls: Array<Record<string, any>>,
  batchDate?: string
): number | null {
  let latest: number | null = null;
  for (const c of controls) {
    let ms: number | null = null;
    if (c.createdAt?.toMillis) {
      ms = c.createdAt.toMillis();
    } else if (c.time) {
      ms = parseDateHmMs(batchDate, String(c.time));
    }
    if (ms !== null && (latest === null || ms > latest)) {
      latest = ms;
    }
  }
  return latest;
}

/**
 * Beräknar nästa timkontroll räknat i 60-minutersintervall från batchstart.
 * En kontroll loggad tidigast 15 min före utsatt klockslag bockar av den timmen.
 */
export function computeControlTimer(
  batch: Record<string, any> | null,
  controls: Array<Record<string, any>>,
  nowMs = Date.now()
): ControlTimerState | null {
  if (!batch || batch.finished) return null;
  const startMs = resolveBatchStartMs(batch);
  if (startMs === null) return null;

  const latestCtrlMs = resolveLatestControlMs(controls, batch.date);

  let k = 1;
  while (k <= 24) {
    const slotMs = startMs + k * HOUR_MS;
    const satisfied = latestCtrlMs !== null && latestCtrlMs >= slotMs - EARLY_WINDOW_MS;
    if (!satisfied) {
      const remainingMs = slotMs - nowMs;
      const dueDate = new Date(slotMs);
      const dueHm = `${String(dueDate.getHours()).padStart(2, "0")}:${String(
        dueDate.getMinutes()
      ).padStart(2, "0")}`;
      const status: "ok" | "soon" | "due" =
        remainingMs <= 0 ? "due" : remainingMs <= SOON_WINDOW_MS ? "soon" : "ok";
      return {
        slotIndex: k,
        dueMs: slotMs,
        dueHm,
        remainingMs,
        status,
      };
    }
    k++;
  }
  return null;
}

export function formatCountdown(ms: number): string {
  const absSec = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(absSec / 3600);
  const m = Math.floor((absSec % 3600) / 60);
  const s = absSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Mjuk tvåtonig ljudsignal (Web Audio API) + vibration på mobil */
export function triggerControlReminderAlert(batchCode: string, slotIndex: number, dueHm: string) {
  // 1. Vibration på mobil
  if (typeof navigator !== "undefined" && "vibrate" in navigator) {
    try {
      navigator.vibrate([180, 90, 180, 90, 260]);
    } catch {
      // ignore
    }
  }

  // 2. Diskret ljudsignal via Web Audio API
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const playTone = (freq: number, startOffset: number, dur: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + startOffset);
        gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + startOffset + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + startOffset);
        osc.stop(ctx.currentTime + startOffset + dur + 0.02);
      };
      playTone(660, 0, 0.22);
      playTone(880, 0.25, 0.32);
      window.setTimeout(() => void ctx.close().catch(() => {}), 900);
    }
  } catch {
    // Web Audio kan kräva tidigare användarinteraktion
  }

  // 3. Systemnotis om användaren gett tillåtelse
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      new Notification("Dags för timkontroll – Substrum", {
        body: `Batch ${batchCode}: Timkontroll #${slotIndex} (kl ${dueHm}) ska loggas nu.`,
        tag: `sub-ctrl-${batchCode}-${slotIndex}`,
      });
    } catch {
      // ignore
    }
  }
}

export async function requestNotificationPermissionIfNeeded(): Promise<void> {
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    try {
      await Notification.requestPermission();
    } catch {
      // ignore
    }
  }
}
