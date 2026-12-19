export type LineId = "B01" | "B02" | "P01";
export type ShiftType = "FM" | "DAG" | "EM";
export type CheckResult = "OK" | "EJ OK";
export type StopType =
  | "Sortbyte"
  | "Tekniskt"
  | "Operativt"
  | "Planerat"
  | "Annat"
  | "Oklassificerat";

export interface PlannedOrder {
  id: string;
  Banco_Art: string | null;
  Name: string;
  comment?: string | null;
  Amount?: number | null;
  Result?: number | null;
  Line: string;
  Planned_Date?: string | null;
  Product_Type?: string | null;
  Shift?: string | null;
  Week?: number | null;
  Year?: number | null;
  sort_order?: number | null;
  Status?: string | null;
  // Berikade BOM-fält från LEFT JOIN Artiklar
  Customer_Art?: string | null;
  Name_Print?: string | null;
  Brand?: string | null;
  Lid?: string | null;
  Can?: string | null;
  GTIN?: string | null;
  GTIN_DFP?: string | null;
  GTIN_Pallet?: string | null;
  BB?: number | null;
  Batch?: string | null;
  Product_Size?: number | null;
  DFP_Tray?: string | null;
  DFP_Size?: number | null;
  DFPs_Per_Pallet?: number | null;
  Pallet_Type?: string | null;
  Brix_Nominal?: number | null;
  co2_Nominal?: number | null;
  Pasteur_Temp?: string | number | null;
  co2_Setting_L1?: number | null;
  Mixer_Setting_L1?: number | null;
  co2_Setting_L2?: number | null;
  Mixer_Setting_L2?: number | null;
  Mixer_Water_Setting_L2?: number | null;
  Has_Can_Label?: number | boolean | null;
  Can_Label_Name?: string | null;
  Recepie_file?: string | null;
}

export interface LineMachine {
  id: string;
  line: string;
  name: string;
}

export interface StaffOption {
  id: number;
  personalId: string;
  name: string;
  email: string;
  shiftTeam: string;
}

export interface LineTelemetry {
  line: LineId;
  unitsCount: number;
  brix?: number;
  fillerRunning: boolean;
  cansPerMinute?: number;
  co2?: number;
  pasteurTemp?: number;
  updatedAt: string;
  stoppedSince?: string | null;
  activeAutoStopId?: string | null;
  source?: string;
}

export interface TelemetryPoint {
  t: string;
  brix?: number;
  units: number;
  running: boolean;
  cpm?: number;
}

export interface BatchTelemetrySeries {
  id: string;
  batchId: string;
  bancoArt: string;
  line: LineId;
  brixNominal?: number;
  startedAt: string;
  updatedAt: string;
  sampleCount: number;
  brixMin?: number;
  brixMax?: number;
  brixAvg?: number;
  points: TelemetryPoint[];
}

export interface EmptiesPreset {
  id: string;
  label: string;
  layersPerPallet: number;
  cansPerLayer: number;
  size: number;
  productType: "ALU" | "PET";
}

export const EMPTIES_PRESETS: EmptiesPreset[] = [
  {
    id: "alu330",
    label: "330 ml Aluburk (17 lager × 506 = 8 602/pall)",
    layersPerPallet: 17,
    cansPerLayer: 506,
    size: 330,
    productType: "ALU",
  },
  {
    id: "alu500",
    label: "500 ml Aluburk (14 lager × 389 = 5 446/pall)",
    layersPerPallet: 14,
    cansPerLayer: 389,
    size: 500,
    productType: "ALU",
  },
  {
    id: "alu250",
    label: "250 ml Slimburk (19 lager × 602 = 11 438/pall)",
    layersPerPallet: 19,
    cansPerLayer: 602,
    size: 250,
    productType: "ALU",
  },
  {
    id: "pet500",
    label: "500 ml PET-flaska (10 lager × 280 = 2 800/pall)",
    layersPerPallet: 10,
    cansPerLayer: 280,
    size: 500,
    productType: "PET",
  },
];

export const LID_CHANGE_LEAD_CANS = 8000;
export const QUALITY_CONTROL_INTERVAL_MINUTES = 60;

export function formatTimeHHMM(date: Date = new Date()): string {
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

export function detectDefaultShiftType(date: Date = new Date()): ShiftType {
  const hour = date.getHours();
  if (hour >= 4 && hour < 7) return "FM";
  if (hour >= 7 && hour < 12) return "DAG";
  if (hour >= 12 && hour < 23) return "EM";
  return "FM";
}

export function normalizeLidKey(lid: string | null | undefined): string {
  return String(lid || "")
    .trim()
    .replace(/\//g, "-")
    .toLowerCase();
}

export function parseTimeToMinutes(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec((hhmm || "").trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function calculateStopDurationMinutes(start: string, stop?: string): number {
  if (!stop) return 0;
  const s = parseTimeToMinutes(start);
  const e = parseTimeToMinutes(stop);
  if (s === null || e === null) return 0;
  if (e >= s) return e - s;
  return 24 * 60 - s + e;
}

export function validateGtin(
  scanned: string,
  expected: string
): { valid: boolean; isBypass: boolean; message: string } {
  const cleanScanned = scanned.trim();
  const cleanExpected = expected.trim();

  if (!cleanScanned) {
    return {
      valid: false,
      isBypass: false,
      message: "Skanna eller ange burkens EAN/GTIN.",
    };
  }
  if (cleanScanned === "0000") {
    return {
      valid: true,
      isBypass: true,
      message: "Godkänd med undantagskod 0000.",
    };
  }
  if (!cleanExpected) {
    return {
      valid: true,
      isBypass: false,
      message: "GTIN registrerad (artikeln saknar sparat GTIN-krav).",
    };
  }
  if (cleanScanned === cleanExpected) {
    return {
      valid: true,
      isBypass: false,
      message: "GTIN stämmer med artikeln.",
    };
  }
  return {
    valid: false,
    isBypass: false,
    message: `GTIN stämmer inte! Ska vara: ${cleanExpected}`,
  };
}

export function calculateEmptiesCount(
  pallets: number,
  layers: number,
  preset: Pick<EmptiesPreset, "layersPerPallet" | "cansPerLayer"> | undefined
): number {
  if (!preset) return 0;
  const p = Math.max(0, Number(pallets) || 0);
  const l = Math.max(0, Number(layers) || 0);
  return Math.round(p * preset.layersPerPallet * preset.cansPerLayer + l * preset.cansPerLayer);
}

export function calculateProductCount(
  dfpPerPallet: number,
  productPallets: number,
  productDfps: number,
  dfpSize: number
): number {
  const dpp = Math.max(0, Number(dfpPerPallet) || 0);
  const pallets = Math.max(0, Number(productPallets) || 0);
  const dfps = Math.max(0, Number(productDfps) || 0);
  const size = Math.max(0, Number(dfpSize) || 0);
  return Math.round(dpp * pallets * size + dfps * size);
}

export function isOutsideTarget(
  val: number | null,
  rawTarget: unknown,
  tolDown: number,
  tolUp: number
): boolean {
  if (val === null || rawTarget === null || rawTarget === undefined) return false;
  const str = String(rawTarget).trim().replace(",", ".");
  const range = str.match(/^(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)/);
  if (range) return val < Number(range[1]) || val > Number(range[2]);
  const num = str.match(/^(\d+(?:\.\d+)?)/);
  if (num) {
    const nom = Number(num[1]);
    return val < nom - tolDown || val > nom + tolUp;
  }
  return false;
}

export function parseNum(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  if (!clean) return null;
  const n = Number(clean);
  return Number.isNaN(n) ? null : n;
}

export function buildDriveRecipeUrl(rawFile: string | null | undefined): string {
  const s = String(rawFile || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  return `https://drive.google.com/file/d/${encodeURIComponent(s)}/view`;
}

export interface LidChangeReminder {
  status: "none" | "upcoming" | "due" | "acknowledged";
  currentLid: string;
  nextLid: string;
  nextOrder?: Pick<PlannedOrder, "id" | "Banco_Art" | "Name">;
  orderAmount: number;
  currentProduced: number;
  remainingCans: number;
  changeAtCount: number;
}

export function calculateLidChangeReminder(params: {
  activeBatch: Record<string, any>;
  activeOrder?: PlannedOrder;
  nextOrder?: PlannedOrder;
  batchControls?: Array<Record<string, any>>;
  liveUnitsCount?: number;
  leadCans?: number;
}): LidChangeReminder {
  const {
    activeBatch,
    activeOrder,
    nextOrder,
    batchControls = [],
    liveUnitsCount,
    leadCans = LID_CHANGE_LEAD_CANS,
  } = params;

  const currentLid = String(
    activeBatch.receptBomSnapshot?.Lid || activeOrder?.Lid || ""
  ).trim();
  const nextLid = String(nextOrder?.Lid || "").trim();
  const orderAmount = Number(activeOrder?.Amount ?? activeBatch.orderAmount ?? 0);

  const maxControlCount = batchControls.reduce(
    (max, c) => Math.max(max, Number(c.curAmount) || 0),
    0
  );
  const currentProduced = Math.max(
    Number(activeBatch.startCount || 0),
    Number(activeOrder?.Result || 0),
    maxControlCount,
    typeof liveUnitsCount === "number" && Number.isFinite(liveUnitsCount) ? liveUnitsCount : 0
  );
  const remainingCans = Math.max(0, orderAmount - currentProduced);
  const changeAtCount = Math.max(0, orderAmount - leadCans);

  if (!nextOrder || !currentLid || !nextLid) {
    return {
      status: "none",
      currentLid,
      nextLid,
      nextOrder,
      orderAmount,
      currentProduced,
      remainingCans,
      changeAtCount,
    };
  }

  if (normalizeLidKey(currentLid) === normalizeLidKey(nextLid)) {
    return {
      status: "none",
      currentLid,
      nextLid,
      nextOrder,
      orderAmount,
      currentProduced,
      remainingCans,
      changeAtCount,
    };
  }

  if (activeBatch.lidChangeAcknowledged) {
    return {
      status: "acknowledged",
      currentLid,
      nextLid,
      nextOrder,
      orderAmount,
      currentProduced,
      remainingCans,
      changeAtCount,
    };
  }

  const isDue = orderAmount > 0 && remainingCans <= leadCans;
  return {
    status: isDue ? "due" : "upcoming",
    currentLid,
    nextLid,
    nextOrder,
    orderAmount,
    currentProduced,
    remainingCans,
    changeAtCount,
  };
}

export interface QualityControlReminder {
  status: "due" | "soon" | "ok";
  isInitialCheck: boolean;
  controlNumber: number;
  nextDueTime: string;
  minutesUntilDue: number;
  overdueMinutes: number;
}

function combineDateAndTime(dateIso: string, hhmm: string): Date | null {
  const mins = parseTimeToMinutes(hhmm);
  const dMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateIso || "").trim());
  if (mins === null || !dMatch) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return new Date(Number(dMatch[1]), Number(dMatch[2]) - 1, Number(dMatch[3]), h, m, 0, 0);
}

export function calculateQualityControlReminder(params: {
  batch: Record<string, any>;
  controls: Array<Record<string, any>>;
  now?: Date;
  intervalMinutes?: number;
  soonThresholdMinutes?: number;
}): QualityControlReminder {
  const {
    batch,
    controls,
    now = new Date(),
    intervalMinutes = QUALITY_CONTROL_INTERVAL_MINUTES,
    soonThresholdMinutes = 5,
  } = params;

  const createdMs = batch.createdAt?.toMillis
    ? batch.createdAt.toMillis()
    : now.getTime();
  const batchStart =
    combineDateAndTime(String(batch.date || ""), String(batch.startTime || "")) ||
    new Date(createdMs);
  const intervalMs = intervalMinutes * 60_000;

  if (controls.length === 0) {
    const diffMin = Math.floor((batchStart.getTime() - now.getTime()) / 60_000);
    return {
      status: "due",
      isInitialCheck: true,
      controlNumber: 1,
      nextDueTime: formatTimeHHMM(batchStart),
      minutesUntilDue: Math.min(0, diffMin),
      overdueMinutes: Math.max(0, Math.floor((now.getTime() - batchStart.getTime()) / 60_000)),
    };
  }

  const scheduledMs = batchStart.getTime() + controls.length * intervalMs;

  let latestCtrlMs = batchStart.getTime();
  for (const c of controls) {
    const dt =
      (c.time ? combineDateAndTime(String(batch.date || ""), String(c.time)) : null) ||
      (c.createdAt?.toMillis ? new Date(c.createdAt.toMillis()) : null);
    if (dt && !Number.isNaN(dt.getTime()) && dt.getTime() > latestCtrlMs) {
      latestCtrlMs = dt.getTime();
    }
  }
  const fromLastMs = latestCtrlMs + intervalMs;
  const nextDue = new Date(Math.min(scheduledMs, fromLastMs));
  const diffMin = Math.ceil((nextDue.getTime() - now.getTime()) / 60_000);

  if (diffMin <= 0) {
    return {
      status: "due",
      isInitialCheck: false,
      controlNumber: controls.length + 1,
      nextDueTime: formatTimeHHMM(nextDue),
      minutesUntilDue: diffMin,
      overdueMinutes: Math.abs(diffMin),
    };
  }

  return {
    status: diffMin <= soonThresholdMinutes ? "soon" : "ok",
    isInitialCheck: false,
    controlNumber: controls.length + 1,
    nextDueTime: formatTimeHHMM(nextDue),
    minutesUntilDue: diffMin,
    overdueMinutes: 0,
  };
}
