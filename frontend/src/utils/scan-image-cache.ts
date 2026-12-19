import { callFn } from "../firebase";

const cache = new Map<string, string>();
const inFlight = new Map<string, Promise<string>>();

export interface ScanImageResult {
  ok: boolean;
  storagePath: string;
  contentType: string;
  dataUrl: string;
  metadata?: Record<string, string>;
}

/**
 * Hämtar en lagrad pallflaggebild från Cloud Storage via autentiserad Cloud Function (`getScanImage`)
 * och cachar data-URL i minnet under sessionen.
 */
export async function loadScanImageDataUrl(storagePath: string): Promise<string> {
  const clean = String(storagePath ?? "").trim();
  if (!clean) throw new Error("Ingen bildsökväg angiven.");
  if (clean.startsWith("data:image/")) return clean;

  const cached = cache.get(clean);
  if (cached) return cached;

  const pending = inFlight.get(clean);
  if (pending) return pending;

  const promise = callFn<ScanImageResult>("getScanImage", { storagePath: clean })
    .then((res) => {
      if (!res?.ok || !res.dataUrl) {
        throw new Error("Kunde inte ladda pallflaggebilden.");
      }
      cache.set(clean, res.dataUrl);
      return res.dataUrl;
    })
    .finally(() => {
      inFlight.delete(clean);
    });

  inFlight.set(clean, promise);
  return promise;
}

export function rememberScanImageDataUrl(storagePath: string, dataUrl: string): void {
  if (storagePath && dataUrl) {
    cache.set(storagePath, dataUrl);
  }
}
