import { LitElement, html, css, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  Unsubscribe,
  where,
} from "firebase/firestore";
import { db, callFn } from "../firebase";
import { faIcon } from "../utils/icons";

export interface ShiftBemanning {
  p01: string;
  p02: string;
  p03: string;
  p04: string;
  mixer: string;
  warehouse: string;
}

export interface ShiftAvvikelse {
  id: string;
  bancoArt: string;
  fault: string;
  amount: number | null;
  signedBy: string;
  signatureImage?: string;
  image?: string;
}

export interface ShiftDoc {
  shiftId: string;
  shiftRef: string;
  date?: string;
  line: string;
  shift: string;
  status: string;
  operatorEmail?: string;
  bemanning?: Partial<ShiftBemanning>;
  brixCalibration?: { status?: string; signature?: string; signatureImage?: string };
  avvikelser?: ShiftAvvikelse[];
  comment?: string | null;
  startedAt?: any;
}

interface ShiftBatchDoc {
  id: string;
  batchId: string;
  bancoArt?: string | null;
  name: string;
  bb?: string;
  startTime?: string;
  stopTime?: string;
  startCount?: number | null;
  stopCount?: number | null;
  orderResult?: number | null;
  palletType?: string | null;
  emptiesPallets?: number | null;
  emptiesLayers?: number | null;
  emptiesCansPerLayer?: number | null;
  emptiesLayersPerPallet?: number | null;
  productPallets?: number | null;
  productDfps?: number | null;
  liquidAmount?: number | null;
  firstKontrollRow?: string;
  lastControlSignature?: string;
  receptBomSnapshot?: Record<string, any> | null;
}

interface ShiftStopDoc {
  stopId: string;
  bancoArt?: string;
  machine?: string;
  cause?: string;
  start?: string;
  stop?: string;
  duration?: string;
  durationMin?: number | null;
  type?: string;
}

const DEFAULT_CANS_PER_LAYER = 506;
const DEFAULT_LAYERS_PER_PALLET = 17;

function formatSlashDate(iso?: string | null): string {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  return `${m[3]} / ${m[2]} / ${m[1]}`;
}

function formatNum(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "";
  return val.toLocaleString("en-US");
}

function escapeHtml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function calcCanDiscrepancies(b: ShiftBatchDoc): {
  emptiesDiff: string;
  productDiff: string;
  emptiesMissing: boolean;
  productMissing: boolean;
} {
  const stopCount = Number(b.stopCount ?? b.orderResult ?? 0);
  const empPallets = Number(b.emptiesPallets ?? 0);
  const empLayers = Number(b.emptiesLayers ?? 0);
  const cansPerLayer = Number(b.emptiesCansPerLayer ?? DEFAULT_CANS_PER_LAYER);
  const layersPerPallet = Number(b.emptiesLayersPerPallet ?? DEFAULT_LAYERS_PER_PALLET);
  const emptiesCount = (empPallets * layersPerPallet + empLayers) * cansPerLayer;

  const prodPallets = Number(b.productPallets ?? 0);
  const prodDfps = Number(b.productDfps ?? 0);
  const snap = b.receptBomSnapshot;
  const dfpSize = Number(snap?.DFP_Size ?? 0);
  const dfpsPerPallet = Number(snap?.DFPs_Per_Pallet ?? 0);
  const productCount =
    dfpSize > 0 && dfpsPerPallet > 0
      ? (prodPallets * dfpsPerPallet + prodDfps) * dfpSize
      : 0;

  const emptiesMissing = emptiesCount === 0;
  const productMissing = productCount === 0;

  return {
    emptiesDiff: emptiesMissing ? "Mängd saknas" : String(stopCount - emptiesCount),
    productDiff: productMissing ? "Mängd saknas" : String(productCount - stopCount),
    emptiesMissing,
    productMissing,
  };
}

@customElement("tappnings-rapport")
export class TappningsRapport extends LitElement {
  @property({ type: String }) shiftId = "";
  @property({ type: String }) collectionName: "shifts" | "shifts_history" = "shifts";
  @property({ type: Boolean }) readonly = false;
  @property({ type: String }) defaultSign = "";

  private get isHistory(): boolean {
    return this.collectionName === "shifts_history";
  }

  @state() private shiftDoc: ShiftDoc | null = null;
  @state() private batches: ShiftBatchDoc[] = [];
  @state() private stops: ShiftStopDoc[] = [];
  @state() private loading = true;
  @state() private syncStatus: "idle" | "saving" | "saved" | "error" = "idle";
  @state() private syncError = "";

  private unsubShift?: Unsubscribe;
  private unsubBatches?: Unsubscribe;
  private unsubStops?: Unsubscribe;
  private dirtyShift = false;
  private shiftSaveInFlight = 0;
  private dirtyBatchIds = new Set<string>();
  private inFlightBatchIds = new Set<string>();

  static styles = css`
    :host {
      display: block;
      font-family: Arial, Helvetica, sans-serif;
      font-size: 11px;
      color: #111;
    }

    * {
      box-sizing: border-box;
    }

    .toolbar {
      max-width: 297mm;
      margin: 0 auto 12px;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      background: #1e293b;
      color: #fff;
      padding: 10px 16px;
      border-radius: 10px;
    }

    .toolbar button {
      background: #0f766e;
      color: #fff;
      border: none;
      padding: 8px 14px;
      border-radius: 6px;
      font-weight: 700;
      font-size: 12px;
      cursor: pointer;
    }

    .toolbar button:hover:not(:disabled) {
      background: #115e59;
    }

    .toolbar button.secondary {
      background: #334155;
    }

    .toolbar button.secondary:hover:not(:disabled) {
      background: #475569;
    }

    .toolbar .spacer {
      flex: 1;
    }

    .sync-pill {
      font-size: 11px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.12);
      color: #e2e8f0;
    }

    .sync-pill.saving {
      background: #fef3c7;
      color: #92400e;
    }

    .sync-pill.saved {
      background: #dcfce7;
      color: #166534;
    }

    .sync-pill.error {
      background: #fee2e2;
      color: #991b1b;
    }

    .sheet-scroll {
      overflow-x: auto;
      padding-bottom: 12px;
    }

    .sheet {
      width: 297mm;
      min-height: 195mm;
      margin: 0 auto;
      background: #fff;
      padding: 10mm 11mm;
      box-shadow: 0 4px 20px rgba(15, 23, 42, 0.16);
      border-radius: 4px;
    }

    .top-header {
      display: grid;
      grid-template-columns: 185px 1fr 220px;
      gap: 16px;
      align-items: start;
      margin-bottom: 14px;
    }

    .brand-mark {
      font-size: 20px;
      font-weight: 900;
      letter-spacing: -0.04em;
      color: #3b82f6;
      margin-bottom: 6px;
    }

    .brand-mark span {
      color: #d97706;
    }

    .report-title {
      text-align: center;
      font-size: 20px;
      font-weight: 700;
      font-family: Georgia, "Times New Roman", serif;
      margin: 2px 0 12px;
      color: #111;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }

    th,
    td {
      border: 1.5px solid #111;
      padding: 0;
      height: 22px;
      vertical-align: middle;
      font-size: 10.5px;
    }

    th,
    .hdr {
      background: #84bfd1;
      font-weight: 700;
      padding: 3px 5px;
      text-align: center;
      font-size: 10px;
    }

    .hdr-left {
      background: #84bfd1;
      font-weight: 700;
      padding: 3px 6px;
      text-align: left;
      font-size: 10px;
    }

    .lbl {
      font-weight: 700;
      padding: 2px 6px;
      font-size: 10px;
      white-space: nowrap;
    }

    .cell-text {
      padding: 2px 5px;
      font-size: 10.5px;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .cell-text.center {
      text-align: center;
    }

    .cell-text.right {
      text-align: right;
    }

    td input,
    td select {
      width: 100%;
      height: 100%;
      border: none;
      padding: 2px 5px;
      font: inherit;
      font-size: 10.5px;
      background: transparent;
      color: #1e3a8a;
      font-weight: 600;
    }

    td input.center,
    td select.center {
      text-align: center;
      text-align-last: center;
    }

    td input.right {
      text-align: right;
    }

    td input:focus,
    td select:focus {
      outline: 2px solid #0f766e;
      outline-offset: -2px;
      background: #f0fdfa;
    }

    td input[readonly],
    td select:disabled {
      color: #111;
      background: transparent;
    }

    .sum-row td {
      border: none;
      padding: 3px 5px;
      font-weight: 700;
    }

    .sum-row td.sum-box {
      border: 1.5px solid #111;
      text-align: right;
      font-size: 11px;
    }

    .split-grid {
      display: grid;
      grid-template-columns: 1.85fr 1fr;
      gap: 28px;
      align-items: start;
      margin-top: 14px;
    }

    .btn-del {
      background: none;
      border: none;
      color: #94a3b8;
      font-size: 13px;
      cursor: pointer;
      width: 100%;
      height: 100%;
    }

    .btn-del:hover {
      color: #dc2626;
    }

    .sig-img {
      max-height: 24px;
      max-width: 100%;
      display: block;
      margin: 0 auto;
      object-fit: contain;
    }

    .loading-box {
      max-width: 297mm;
      margin: 0 auto;
      background: #fff;
      border-radius: 10px;
      padding: 2rem;
      text-align: center;
      color: #475569;
      font-size: 13px;
    }

    .muted {
      color: #64748b;
      font-style: italic;
    }

    @media print {
      .toolbar,
      .no-print {
        display: none !important;
      }
      .sheet-scroll {
        overflow: visible;
        padding: 0;
      }
      .sheet {
        width: 100%;
        min-height: auto;
        padding: 0;
        box-shadow: none;
      }
      td input,
      td select {
        color: #000;
        appearance: none;
        -webkit-appearance: none;
      }
    }
  `;

  protected updated(changed: PropertyValues) {
    if (changed.has("shiftId") || changed.has("collectionName")) {
      this.subscribeShift();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.cleanup();
  }

  private cleanup() {
    this.unsubShift?.();
    this.unsubBatches?.();
    this.unsubStops?.();
    this.dirtyShift = false;
    this.dirtyBatchIds.clear();
    this.inFlightBatchIds.clear();
  }

  private toNumOrNull(val: unknown): number | null {
    if (val === null || val === undefined || String(val).trim() === "") return null;
    const n = Number(String(val).replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }

  private parseDurationMinutes(durRaw: unknown): number | null {
    const s = String(durRaw ?? "").trim();
    const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]) + Math.round(Number(m[3] ?? 0) / 60);
  }

  private async loadHistoricalShift(sid: string) {
    try {
      const [shiftSnap, batchesSnap, stopsSnap, devsSnap, staffSnap] = await Promise.all([
        getDoc(doc(db, "shifts_history", sid)),
        getDocs(query(collection(db, "batches_history"), where("Shift_Ref", "==", sid))),
        getDocs(query(collection(db, "stops_history"), where("Shift_Ref", "==", sid))),
        getDocs(query(collection(db, "deviations_history"), where("Shift_Ref", "==", sid))),
        getDocs(collection(db, "staff")),
      ]);

      if (this.shiftId !== sid) return;

      if (!shiftSnap.exists()) {
        this.shiftDoc = null;
        this.loading = false;
        return;
      }

      const staffNames = new Map<string, string>();
      staffSnap.forEach((d) => {
        const s = d.data();
        const name = String(s.name ?? s.Name ?? "").trim();
        if (!name) return;
        staffNames.set(d.id, name);
        if (s.personalId != null) staffNames.set(String(s.personalId), name);
        if (s.id != null) staffNames.set(String(s.id), name);
      });
      const resolveStaff = (raw: unknown): string => {
        const s = String(raw ?? "").trim();
        if (!s) return "";
        return staffNames.get(s) ?? s;
      };

      const d = shiftSnap.data();
      const date = String(d.Date ?? d.date ?? "").slice(0, 10);
      const line = String(d.Line ?? d.line ?? "");
      const shiftType = String(d.Shift_Type ?? d.shift ?? "");
      const p01Name = resolveStaff(d.P01);
      const refRaw = String(d.Refractometer ?? "").trim().toLowerCase();
      const brixStatus =
        refRaw === "1" || refRaw === "ok" || refRaw === "true"
          ? "OK"
          : refRaw === "0" || refRaw === "ej ok" || refRaw === "false"
          ? "EJ OK"
          : "";

      const avvikelser: ShiftAvvikelse[] = [];
      devsSnap.forEach((devDoc) => {
        const dv = devDoc.data();
        const rawSign = String(dv.Signed_By ?? dv.signedBy ?? "");
        const isInline = rawSign.startsWith("data:image/");
        avvikelser.push({
          id: devDoc.id,
          bancoArt: String(dv.Banco_Art ?? dv.bancoArt ?? ""),
          fault: String(dv.Fault ?? dv.fault ?? ""),
          amount: this.toNumOrNull(dv.Amount ?? dv.amount),
          signedBy: isInline ? "" : rawSign.includes("/") ? "Signerad" : rawSign,
          signatureImage: isInline ? rawSign : "",
        });
      });

      this.shiftDoc = {
        shiftId: sid,
        shiftRef: `${date} · ${line} ${shiftType}`.trim() || sid,
        date,
        line,
        shift: shiftType,
        status: "CLOSED",
        operatorEmail: String(d.UserEmail ?? ""),
        bemanning: {
          p01: p01Name,
          p02: resolveStaff(d.P02),
          p03: resolveStaff(d.P03),
          p04: resolveStaff(d.P04),
          mixer: resolveStaff(d.Mixer),
          warehouse: resolveStaff(d.Warehouse),
        },
        brixCalibration: {
          status: brixStatus,
          signature: p01Name || String(d.UserEmail ?? "").split("@")[0] || "",
        },
        avvikelser,
      };

      const bList: ShiftBatchDoc[] = [];
      batchesSnap.forEach((bDoc) => {
        const b = bDoc.data();
        const startRaw = String(b.Start ?? b.startTime ?? "");
        const stopRaw = String(b.Stop ?? b.stopTime ?? "");
        bList.push({
          id: bDoc.id,
          batchId: String(b.BatchID ?? b.batchId ?? bDoc.id),
          bancoArt: b.Banco_Art != null ? String(b.Banco_Art) : null,
          name: String(b.Name ?? b.name ?? ""),
          bb: String(b.BB ?? b.bb ?? "").slice(0, 10),
          startTime: startRaw.length >= 5 ? startRaw.slice(0, 5) : startRaw,
          stopTime: stopRaw.length >= 5 ? stopRaw.slice(0, 5) : stopRaw,
          startCount: this.toNumOrNull(b.Start_Count) ?? 0,
          stopCount: this.toNumOrNull(b.Stop_Count),
          orderResult: this.toNumOrNull(b.Order_Result ?? b.Product_Count),
          palletType: String(b.Pallet_Type ?? "EUR"),
          emptiesPallets: this.toNumOrNull(b.Empties_Pallets),
          emptiesLayers: this.toNumOrNull(b.Empties_Layers),
          emptiesCansPerLayer: null,
          emptiesLayersPerPallet: null,
          productPallets: this.toNumOrNull(b.Product_Pallets),
          productDfps: this.toNumOrNull(b.Product_DFPs),
          liquidAmount: this.toNumOrNull(b.Liquid_Amount),
          firstKontrollRow: String(b.Product_Quality ?? ""),
          lastControlSignature: "",
          receptBomSnapshot: b.DFP_Per_Pallet
            ? { DFPs_Per_Pallet: Number(b.DFP_Per_Pallet), DFP_Size: 24 }
            : null,
        });
      });
      bList.sort((a, b) => (a.startTime ?? "").localeCompare(b.startTime ?? ""));
      this.batches = bList;

      const sList: ShiftStopDoc[] = [];
      stopsSnap.forEach((sDoc) => {
        const st = sDoc.data();
        const startRaw = String(st.Start ?? st.start ?? "");
        const stopRaw = String(st.Stop ?? st.stop ?? "");
        const durRaw = String(st.Duration ?? st.duration ?? "");
        sList.push({
          stopId: sDoc.id,
          bancoArt: String(st.Banco_Art ?? st.bancoArt ?? ""),
          machine: String(st.Machine ?? st.machine ?? ""),
          cause: String(st.Cause ?? st.cause ?? ""),
          start: startRaw.length >= 5 ? startRaw.slice(0, 5) : startRaw,
          stop: stopRaw.length >= 5 ? stopRaw.slice(0, 5) : stopRaw,
          duration: durRaw.length >= 8 ? durRaw.slice(0, 8) : durRaw,
          durationMin: this.parseDurationMinutes(durRaw),
          type: String(st.Type ?? st.type ?? ""),
        });
      });
      sList.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
      this.stops = sList;
    } catch (err) {
      console.error("Kunde inte ladda historisk Tappningsrapport:", err);
      this.shiftDoc = null;
    } finally {
      if (this.shiftId === sid) this.loading = false;
    }
  }

  private subscribeShift() {
    this.cleanup();
    this.shiftDoc = null;
    this.batches = [];
    this.stops = [];
    this.syncStatus = "idle";
    this.syncError = "";

    if (!this.shiftId) {
      this.loading = false;
      return;
    }

    this.loading = true;
    const sid = this.shiftId;

    if (this.isHistory) {
      void this.loadHistoricalShift(sid);
      return;
    }

    this.unsubShift = onSnapshot(doc(db, "shifts", sid), (snap) => {
      if (snap.exists()) {
        if (!this.dirtyShift && this.shiftSaveInFlight === 0) {
          this.shiftDoc = { shiftId: snap.id, ...(snap.data() as Omit<ShiftDoc, "shiftId">) };
        }
      } else {
        this.shiftDoc = null;
      }
      this.loading = false;
    });

    this.unsubBatches = onSnapshot(
      query(collection(db, "batches"), where("shiftId", "==", sid)),
      (snap) => {
        const localById = new Map(this.batches.map((b) => [b.id, b]));
        const list: ShiftBatchDoc[] = [];
        snap.forEach((d) => {
          const isProtected = this.dirtyBatchIds.has(d.id) || this.inFlightBatchIds.has(d.id);
          if (isProtected && localById.has(d.id)) {
            list.push(localById.get(d.id)!);
            return;
          }
          const data = d.data();
          list.push({
            id: d.id,
            batchId: String(data.batchId ?? d.id),
            bancoArt: data.bancoArt ?? null,
            name: String(data.name ?? ""),
            bb: String(data.bb ?? ""),
            startTime: String(data.startTime ?? ""),
            stopTime: String(data.stopTime ?? ""),
            startCount: data.startCount != null ? Number(data.startCount) : 0,
            stopCount: data.stopCount != null ? Number(data.stopCount) : null,
            orderResult: data.orderResult != null ? Number(data.orderResult) : null,
            palletType: data.palletType ?? data.receptBomSnapshot?.Pallet_Type ?? "EUR",
            emptiesPallets: data.emptiesPallets != null ? Number(data.emptiesPallets) : null,
            emptiesLayers: data.emptiesLayers != null ? Number(data.emptiesLayers) : null,
            emptiesCansPerLayer:
              data.emptiesCansPerLayer != null ? Number(data.emptiesCansPerLayer) : null,
            emptiesLayersPerPallet:
              data.emptiesLayersPerPallet != null ? Number(data.emptiesLayersPerPallet) : null,
            productPallets: data.productPallets != null ? Number(data.productPallets) : null,
            productDfps: data.productDfps != null ? Number(data.productDfps) : null,
            liquidAmount: data.liquidAmount != null ? Number(data.liquidAmount) : null,
            firstKontrollRow: String(data.firstKontrollRow ?? ""),
            lastControlSignature: String(data.lastControlSignature ?? ""),
            receptBomSnapshot: data.receptBomSnapshot ?? null,
          });
        });
        list.sort((a, b) => (a.startTime ?? "").localeCompare(b.startTime ?? ""));
        this.batches = list;
      }
    );

    this.unsubStops = onSnapshot(collection(db, "shifts", sid, "stops"), (snap) => {
      const list: ShiftStopDoc[] = [];
      snap.forEach((d) => {
        const data = d.data();
        list.push({
          stopId: d.id,
          bancoArt: String(data.bancoArt ?? ""),
          machine: String(data.machine ?? ""),
          cause: String(data.cause ?? ""),
          start: String(data.start ?? ""),
          stop: String(data.stop ?? ""),
          duration: String(data.duration ?? ""),
          durationMin: data.durationMin != null ? Number(data.durationMin) : null,
          type: String(data.type ?? ""),
        });
      });
      list.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
      this.stops = list;
    });
  }

  private getLineHeading(): string {
    const line = this.shiftDoc?.line ?? "";
    if (line === "P01") return `Tappningsrapport ${line} PET-linjen`;
    return `Tappningsrapport ${line} Burklinjen`;
  }

  private getEffectiveDate(): string {
    if (this.shiftDoc?.date) return this.shiftDoc.date;
    if (this.batches[0]?.startTime && this.shiftDoc?.startedAt?.toDate) {
      return (this.shiftDoc.startedAt.toDate() as Date).toISOString().slice(0, 10);
    }
    if (this.shiftDoc?.startedAt?.toDate) {
      return (this.shiftDoc.startedAt.toDate() as Date).toISOString().slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
  }

  private getDefaultBrixSign(): string {
    const saved = this.shiftDoc?.brixCalibration?.signature;
    if (saved) return saved;
    const fromBatch = this.batches.find((b) => b.lastControlSignature)?.lastControlSignature;
    return fromBatch ?? "";
  }

  private async flushShiftSave() {
    if (this.readonly || !this.shiftDoc || !this.dirtyShift) return;
    this.dirtyShift = false;
    this.shiftSaveInFlight++;
    this.syncStatus = "saving";
    this.syncError = "";
    try {
      await callFn("updateShiftReport", {
        shiftId: this.shiftId,
        date: this.getEffectiveDate(),
        bemanning: this.shiftDoc.bemanning ?? {},
        brixCalibration: this.shiftDoc.brixCalibration ?? { status: "OK", signature: "" },
        avvikelser: this.shiftDoc.avvikelser ?? [],
      });
      this.syncStatus = "saved";
    } catch (err: any) {
      console.error("Fel vid sparning av tappningsrapport:", err);
      this.dirtyShift = true;
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte spara tappningsrapport.";
    } finally {
      this.shiftSaveInFlight = Math.max(0, this.shiftSaveInFlight - 1);
    }
  }

  private patchBemanning(field: keyof ShiftBemanning, value: string) {
    if (this.readonly || !this.shiftDoc) return;
    this.shiftDoc = {
      ...this.shiftDoc,
      bemanning: { ...(this.shiftDoc.bemanning ?? {}), [field]: value },
    };
    this.dirtyShift = true;
  }

  private patchBrix(patch: { status?: string; signature?: string }, immediate = false) {
    if (this.readonly || !this.shiftDoc) return;
    this.shiftDoc = {
      ...this.shiftDoc,
      brixCalibration: {
        status: "OK",
        signature: this.getDefaultBrixSign(),
        ...(this.shiftDoc.brixCalibration ?? {}),
        ...patch,
      },
    };
    this.dirtyShift = true;
    if (immediate) void this.flushShiftSave();
  }

  private handleAddAvvikelse() {
    if (this.readonly || !this.shiftDoc) return;
    const defaultArt = this.batches[this.batches.length - 1]?.bancoArt ?? "";
    const next: ShiftAvvikelse = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      bancoArt: defaultArt,
      fault: "",
      amount: null,
      signedBy: this.defaultSign || "",
    };
    this.shiftDoc = {
      ...this.shiftDoc,
      avvikelser: [...(this.shiftDoc.avvikelser ?? []), next],
    };
    this.dirtyShift = true;
    void this.flushShiftSave();
  }

  private patchAvvikelse(id: string, patch: Partial<ShiftAvvikelse>, immediate = false) {
    if (this.readonly || !this.shiftDoc) return;
    this.shiftDoc = {
      ...this.shiftDoc,
      avvikelser: (this.shiftDoc.avvikelser ?? []).map((a) =>
        a.id === id ? { ...a, ...patch } : a
      ),
    };
    this.dirtyShift = true;
    if (immediate) void this.flushShiftSave();
  }

  private deleteAvvikelse(id: string) {
    if (this.readonly || !this.shiftDoc) return;
    this.shiftDoc = {
      ...this.shiftDoc,
      avvikelser: (this.shiftDoc.avvikelser ?? []).filter((a) => a.id !== id),
    };
    this.dirtyShift = true;
    void this.flushShiftSave();
  }

  private patchBatchField(batchDocId: string, patch: Partial<ShiftBatchDoc>, immediate = false) {
    if (this.readonly) return;
    this.batches = this.batches.map((b) => (b.id === batchDocId ? { ...b, ...patch } : b));
    this.dirtyBatchIds.add(batchDocId);
    if (immediate) void this.flushBatchField(batchDocId);
  }

  private async flushBatchField(batchDocId: string) {
    if (this.readonly || !this.dirtyBatchIds.has(batchDocId)) return;
    const b = this.batches.find((x) => x.id === batchDocId);
    if (!b) return;

    this.dirtyBatchIds.delete(batchDocId);
    this.inFlightBatchIds.add(batchDocId);
    this.syncStatus = "saving";
    this.syncError = "";
    try {
      await callFn("updateBatchReport", {
        batchDocId,
        startCount: b.startCount ?? 0,
        stopCount: b.stopCount ?? null,
        palletType: b.palletType ?? null,
        emptiesPallets: b.emptiesPallets ?? null,
        emptiesLayers: b.emptiesLayers ?? null,
        productPallets: b.productPallets ?? null,
        productDfps: b.productDfps ?? null,
        liquidAmount: b.liquidAmount ?? null,
      });
      this.syncStatus = "saved";
    } catch (err: any) {
      console.error("Fel vid sparning av batchfält på tappningsrapport:", err);
      this.dirtyBatchIds.add(batchDocId);
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte spara batchfält.";
    } finally {
      this.inFlightBatchIds.delete(batchDocId);
    }
  }

  private parseNumber(raw: string): number | null {
    const clean = raw.trim().replace(",", ".");
    if (!clean) return null;
    const n = Number(clean);
    return Number.isNaN(n) ? null : n;
  }

  private get totalProduced(): number {
    return this.batches.reduce((sum, b) => {
      const sc = Number(b.startCount ?? 0);
      const ec = Number(b.stopCount ?? b.orderResult ?? 0);
      return sum + Math.max(0, ec - sc);
    }, 0);
  }

  private handlePrintPdf() {
    if (!this.shiftDoc) return;
    const s = this.shiftDoc;
    const bem = s.bemanning ?? {};
    const dateStr = formatSlashDate(this.getEffectiveDate());
    const heading = this.getLineHeading();
    const brixStatus = s.brixCalibration?.status || "OK";
    const brixSign = this.getDefaultBrixSign();

    const bbRows =
      this.batches.length === 0
        ? `<tr><td>&nbsp;</td><td></td></tr>`
        : this.batches
            .map(
              (b) =>
                `<tr><td class="c">${escapeHtml(b.bancoArt ?? "")}</td><td class="c">${escapeHtml(
                  formatSlashDate(b.bb)
                )}</td></tr>`
            )
            .join("");

    const prodRows =
      this.batches.length === 0
        ? `<tr><td colspan="14" class="c muted">Inga batcher loggade på detta skift</td></tr>`
        : this.batches
            .map(
              (b) => `
                <tr>
                  <td class="c">${escapeHtml(b.bancoArt ?? "")}</td>
                  <td>${escapeHtml(b.name)}</td>
                  <td class="c">${escapeHtml(b.batchId)}</td>
                  <td class="c">${escapeHtml(b.startTime ?? "")}</td>
                  <td class="c">${b.startCount != null ? escapeHtml(b.startCount) : "0"}</td>
                  <td class="c">${escapeHtml(b.stopTime ?? "")}</td>
                  <td class="r">${escapeHtml(formatNum(b.stopCount ?? b.orderResult))}</td>
                  <td class="c">${b.emptiesPallets != null ? escapeHtml(b.emptiesPallets) : ""}</td>
                  <td class="c">${b.emptiesLayers != null ? escapeHtml(b.emptiesLayers) : ""}</td>
                  <td class="c">${b.productPallets != null ? escapeHtml(b.productPallets) : ""}</td>
                  <td class="c">${b.productDfps != null ? escapeHtml(b.productDfps) : ""}</td>
                  <td class="c">${escapeHtml(b.palletType ?? "")}</td>
                  <td class="c">${b.liquidAmount != null ? escapeHtml(b.liquidAmount) : "–"}</td>
                  <td class="c">${escapeHtml(b.firstKontrollRow || "–")}</td>
                </tr>
              `
            )
            .join("");

    const avvRows =
      (s.avvikelser ?? []).length === 0
        ? `<tr><td>&nbsp;</td><td></td><td></td><td></td></tr>`
        : (s.avvikelser ?? [])
            .map((a) => {
              const sigImg = a.signatureImage?.startsWith("data:image/")
                ? a.signatureImage
                : a.signedBy?.startsWith("data:image/")
                ? a.signedBy
                : "";
              return `
                <tr>
                  <td class="c">${escapeHtml(a.bancoArt)}</td>
                  <td>${escapeHtml(a.fault)}</td>
                  <td class="c">${a.amount != null ? escapeHtml(a.amount) : ""}</td>
                  <td class="c">${
                    sigImg
                      ? `<img src="${sigImg}" style="max-height:20px;max-width:100%;object-fit:contain;" />`
                      : escapeHtml(a.signedBy)
                  }</td>
                </tr>
              `;
            })
            .join("");

    const stopRows =
      this.stops.length === 0
        ? `<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td></tr>`
        : this.stops
            .map(
              (st) => `
                <tr>
                  <td class="c">${escapeHtml(st.bancoArt ?? "")}</td>
                  <td>${escapeHtml(st.machine ?? "")}</td>
                  <td>${escapeHtml(st.cause ?? "")}</td>
                  <td class="c">${escapeHtml(st.start ?? "")}</td>
                  <td class="c">${st.durationMin != null ? escapeHtml(st.durationMin) : ""}</td>
                  <td class="c">${escapeHtml(st.type ?? "")}</td>
                </tr>
              `
            )
            .join("");

    const discRows =
      this.batches.length === 0
        ? `<tr><td>&nbsp;</td><td></td><td></td></tr>`
        : this.batches
            .map((b) => {
              const d = calcCanDiscrepancies(b);
              return `
                <tr>
                  <td class="c">${escapeHtml(b.bancoArt ?? "")}</td>
                  <td class="c">${escapeHtml(d.emptiesDiff)}</td>
                  <td class="c">${escapeHtml(d.productDiff)}</td>
                </tr>
              `;
            })
            .join("");

    const printDoc = `<!DOCTYPE html>
<html lang="sv">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(heading)} – ${escapeHtml(dateStr)}</title>
  <style>
    @page { size: A4 landscape; margin: 8mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 10.5px; color: #000; background: #fff; }
    .top-header { display: grid; grid-template-columns: 185px 1fr 220px; gap: 16px; align-items: start; margin-bottom: 14px; }
    .brand { font-size: 20px; font-weight: 900; letter-spacing: -0.04em; color: #3b82f6; margin-bottom: 6px; }
    .brand span { color: #d97706; }
    .title { text-align: center; font-size: 20px; font-weight: 700; font-family: Georgia, "Times New Roman", serif; margin: 2px 0 12px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1.5px solid #111; padding: 3px 5px; height: 22px; vertical-align: middle; font-size: 10.5px; }
    th, .hdr { background: #84bfd1; font-weight: 700; text-align: center; font-size: 10px; }
    .hdr-left { background: #84bfd1; font-weight: 700; text-align: left; font-size: 10px; }
    .lbl { font-weight: 700; font-size: 10px; }
    .c { text-align: center; }
    .r { text-align: right; }
    .muted { color: #64748b; font-style: italic; }
    .sum td { border: none; font-weight: 700; }
    .sum td.sum-box { border: 1.5px solid #111; text-align: right; }
    .split { display: grid; grid-template-columns: 1.85fr 1fr; gap: 28px; align-items: start; margin-top: 14px; }
  </style>
</head>
<body>
  <div class="top-header">
    <div>
      <div class="brand">pr<span>13</span>tein</div>
      <table>
        <colgroup><col style="width:32%"><col style="width:68%"></colgroup>
        <tr><th class="hdr-left" colspan="2">Bemanning</th></tr>
        <tr><td class="lbl">1a op:</td><td class="c">${escapeHtml(bem.p01 ?? "")}</td></tr>
        <tr><td class="lbl">op:</td><td class="c">${escapeHtml(bem.p02 ?? "")}</td></tr>
        <tr><td class="lbl">op:</td><td class="c">${escapeHtml(bem.p03 ?? "")}</td></tr>
        <tr><td class="lbl">op:</td><td class="c">${escapeHtml(bem.p04 ?? "")}</td></tr>
        <tr><td class="lbl">mix:</td><td class="c">${escapeHtml(bem.mixer ?? "")}</td></tr>
        <tr><td class="lbl">truck:</td><td class="c">${escapeHtml(bem.warehouse ?? "")}</td></tr>
      </table>
    </div>
    <div>
      <div class="title">${escapeHtml(heading)}</div>
      <table style="width:230px;margin:0 auto;">
        <colgroup><col style="width:38%"><col style="width:62%"></colgroup>
        <tr><td class="hdr">Datum</td><td class="c">${escapeHtml(dateStr)}</td></tr>
      </table>
    </div>
    <div style="margin-top:28px;">
      <table>
        <colgroup><col style="width:42%"><col style="width:58%"></colgroup>
        <tr><th class="hdr">Artikelnr</th><th class="hdr">Bäst före datum</th></tr>
        ${bbRows}
      </table>
    </div>
  </div>

  <table>
    <colgroup>
      <col style="width:6%"><col style="width:17%"><col style="width:11%">
      <col style="width:5.5%"><col style="width:5.5%"><col style="width:5.5%"><col style="width:7.5%">
      <col style="width:4.5%"><col style="width:4.5%"><col style="width:4.5%"><col style="width:4.5%">
      <col style="width:4.5%"><col style="width:6%"><col style="width:13.5%">
    </colgroup>
    <thead>
      <tr>
        <th class="hdr-left" colspan="4">Produktion</th>
        <th class="hdr">Räkneverk</th>
        <th class="hdr"></th>
        <th class="hdr">Räkneverk</th>
        <th class="hdr" colspan="2">Tomburk</th>
        <th class="hdr" colspan="2">Fullgods&gt;Lager</th>
        <th class="hdr" rowspan="2">Pall</th>
        <th class="hdr" rowspan="2">HL in till tank</th>
        <th class="hdr" rowspan="2">Lukt, smak utseende</th>
      </tr>
      <tr>
        <th class="hdr">Artikelnr</th>
        <th class="hdr">Sort</th>
        <th class="hdr">Batchnummer</th>
        <th class="hdr">Start kl</th>
        <th class="hdr">start</th>
        <th class="hdr">Stopp kl</th>
        <th class="hdr">Tappmaskin</th>
        <th class="hdr">Pall</th>
        <th class="hdr">Lager</th>
        <th class="hdr">Pall</th>
        <th class="hdr">Kolli</th>
      </tr>
    </thead>
    <tbody>
      ${prodRows}
      <tr class="sum">
        <td colspan="6" class="r">Summa</td>
        <td class="sum-box">${escapeHtml(formatNum(this.totalProduced))}</td>
        <td colspan="7"></td>
      </tr>
    </tbody>
  </table>

  <div class="split">
    <table>
      <colgroup><col style="width:14%"><col style="width:54%"><col style="width:16%"><col style="width:16%"></colgroup>
      <tr><th class="hdr-left" colspan="4">Avvikelser</th></tr>
      <tr><th class="hdr">Artikelnr</th><th class="hdr">Orsak</th><th class="hdr">Antal Burk</th><th class="hdr">Underskrift</th></tr>
      ${avvRows}
    </table>
    <table>
      <tr><th class="hdr" colspan="2">Kalibrering Brixmätare</th></tr>
      <tr><td class="c" style="height:32px;width:50%;">${escapeHtml(brixStatus)}</td><td class="c" style="height:32px;width:50%;">${
        (s.brixCalibration?.signatureImage?.startsWith("data:image/")
          ? s.brixCalibration.signatureImage
          : brixSign.startsWith("data:image/")
          ? brixSign
          : "")
          ? `<img src="${
              s.brixCalibration?.signatureImage?.startsWith("data:image/")
                ? s.brixCalibration.signatureImage
                : brixSign
            }" style="max-height:26px;max-width:100%;object-fit:contain;" />`
          : escapeHtml(brixSign)
      }</td></tr>
    </table>
  </div>

  <div class="split">
    <table>
      <colgroup><col style="width:12%"><col style="width:20%"><col style="width:32%"><col style="width:12%"><col style="width:11%"><col style="width:13%"></colgroup>
      <tr><th class="hdr-left" colspan="6">Stopporsaker</th></tr>
      <tr><th class="hdr">Artikelnr</th><th class="hdr">Maskin</th><th class="hdr">Orsak</th><th class="hdr">Klockslag</th><th class="hdr">Tid (min)</th><th class="hdr">Stopptyp</th></tr>
      ${stopRows}
    </table>
    <table>
      <colgroup><col style="width:26%"><col style="width:37%"><col style="width:37%"></colgroup>
      <tr><th class="hdr" colspan="3">Avvikelser Burkkörning</th></tr>
      <tr><th class="hdr">Artikelnr</th><th class="hdr">Tomburk&gt;Datum</th><th class="hdr">Datum&gt;Pallmärk</th></tr>
      ${discRows}
    </table>
  </div>
</body>
</html>`;

    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);

    const frameDoc = iframe.contentWindow?.document;
    if (!frameDoc) {
      iframe.remove();
      window.print();
      return;
    }

    frameDoc.open();
    frameDoc.write(printDoc);
    frameDoc.close();

    window.setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      window.setTimeout(() => iframe.remove(), 1500);
    }, 150);
  }

  render() {
    if (this.loading) {
      return html`<div class="loading-box">Laddar Tappningsrapport...</div>`;
    }

    if (!this.shiftDoc) {
      return html`<div class="loading-box">Hittade inget skift för ID <code>${this.shiftId}</code>.</div>`;
    }

    const s = this.shiftDoc;
    const bem = s.bemanning ?? {};
    const avvikelser = s.avvikelser ?? [];
    const brixStatus = s.brixCalibration?.status ?? "OK";
    const brixSign = this.getDefaultBrixSign();

    return html`
      <div class="toolbar">
        ${!this.readonly
          ? html`<button type="button" @click=${this.handleAddAvvikelse}>+ Lägg till avvikelse</button>`
          : ""}
        <button type="button" class="secondary" @click=${this.handlePrintPdf}>
          ${faIcon("print")} Skriv ut / Spara som PDF
        </button>
        <div class="spacer"></div>
        ${this.isHistory
          ? html`<span class="sync-pill saved">${faIcon("boxArchive")} Migrerad historik (MySQL · Tappningsrapport)</span>`
          : this.syncStatus === "saving"
          ? html`<span class="sync-pill saving">${faIcon("arrowsRotate")} Sparar...</span>`
          : this.syncStatus === "saved"
          ? html`<span class="sync-pill saved">${faIcon("check")} Synkad i realtid</span>`
          : this.syncStatus === "error"
          ? html`<span class="sync-pill error">${faIcon("warning")} ${this.syncError}</span>`
          : html`<span class="sync-pill">${faIcon("arrowsRotate")} Live Tappningsrapport (${s.shiftRef})</span>`}
      </div>

      <div class="sheet-scroll">
        <div class="sheet">
          <!-- Sidhuvud: Bemanning | Titel & Datum | Artikelnr & Bäst före -->
          <div class="top-header">
            <div>
              <div class="brand-mark">pr<span>13</span>tein</div>
              <table>
                <colgroup>
                  <col style="width: 32%" />
                  <col style="width: 68%" />
                </colgroup>
                <tr>
                  <th class="hdr-left" colspan="2">Bemanning</th>
                </tr>
                <tr>
                  <td class="lbl">1a op:</td>
                  <td>
                    <input
                      class="center"
                      ?readonly=${this.readonly}
                      .value=${bem.p01 ?? ""}
                      @input=${(e: Event) =>
                        this.patchBemanning("p01", (e.target as HTMLInputElement).value)}
                      @blur=${() => void this.flushShiftSave()}
                    />
                  </td>
                </tr>
                <tr>
                  <td class="lbl">op:</td>
                  <td>
                    <input
                      class="center"
                      ?readonly=${this.readonly}
                      .value=${bem.p02 ?? ""}
                      @input=${(e: Event) =>
                        this.patchBemanning("p02", (e.target as HTMLInputElement).value)}
                      @blur=${() => void this.flushShiftSave()}
                    />
                  </td>
                </tr>
                <tr>
                  <td class="lbl">op:</td>
                  <td>
                    <input
                      class="center"
                      ?readonly=${this.readonly}
                      .value=${bem.p03 ?? ""}
                      @input=${(e: Event) =>
                        this.patchBemanning("p03", (e.target as HTMLInputElement).value)}
                      @blur=${() => void this.flushShiftSave()}
                    />
                  </td>
                </tr>
                <tr>
                  <td class="lbl">op:</td>
                  <td>
                    <input
                      class="center"
                      ?readonly=${this.readonly}
                      .value=${bem.p04 ?? ""}
                      @input=${(e: Event) =>
                        this.patchBemanning("p04", (e.target as HTMLInputElement).value)}
                      @blur=${() => void this.flushShiftSave()}
                    />
                  </td>
                </tr>
                <tr>
                  <td class="lbl">mix:</td>
                  <td>
                    <input
                      class="center"
                      ?readonly=${this.readonly}
                      .value=${bem.mixer ?? ""}
                      @input=${(e: Event) =>
                        this.patchBemanning("mixer", (e.target as HTMLInputElement).value)}
                      @blur=${() => void this.flushShiftSave()}
                    />
                  </td>
                </tr>
                <tr>
                  <td class="lbl">truck:</td>
                  <td>
                    <input
                      class="center"
                      ?readonly=${this.readonly}
                      .value=${bem.warehouse ?? ""}
                      @input=${(e: Event) =>
                        this.patchBemanning("warehouse", (e.target as HTMLInputElement).value)}
                      @blur=${() => void this.flushShiftSave()}
                    />
                  </td>
                </tr>
              </table>
            </div>

            <div>
              <div class="report-title">${this.getLineHeading()}</div>
              <table style="width: 240px; margin: 0 auto;">
                <colgroup>
                  <col style="width: 36%" />
                  <col style="width: 64%" />
                </colgroup>
                <tr>
                  <td class="hdr">Datum</td>
                  <td class="cell-text center" style="font-weight: 600;">
                    ${formatSlashDate(this.getEffectiveDate())}
                  </td>
                </tr>
              </table>
            </div>

            <div style="margin-top: 28px;">
              <table>
                <colgroup>
                  <col style="width: 42%" />
                  <col style="width: 58%" />
                </colgroup>
                <tr>
                  <th class="hdr">Artikelnr</th>
                  <th class="hdr">Bäst före datum</th>
                </tr>
                ${this.batches.length === 0
                  ? html`<tr><td class="cell-text center muted">–</td><td class="cell-text center muted">–</td></tr>`
                  : this.batches.map(
                      (b) => html`
                        <tr>
                          <td class="cell-text center">${b.bancoArt ?? ""}</td>
                          <td class="cell-text center">${formatSlashDate(b.bb)}</td>
                        </tr>
                      `
                    )}
              </table>
            </div>
          </div>

          <!-- Produktionstabell -->
          <table>
            <colgroup>
              <col style="width: 6%" />
              <col style="width: 17%" />
              <col style="width: 11%" />
              <col style="width: 5.5%" />
              <col style="width: 5.5%" />
              <col style="width: 5.5%" />
              <col style="width: 7.5%" />
              <col style="width: 4.5%" />
              <col style="width: 4.5%" />
              <col style="width: 4.5%" />
              <col style="width: 4.5%" />
              <col style="width: 4.5%" />
              <col style="width: 6%" />
              <col style="width: 13.5%" />
            </colgroup>
            <thead>
              <tr>
                <th class="hdr-left" colspan="4">Produktion</th>
                <th class="hdr">Räkneverk</th>
                <th class="hdr"></th>
                <th class="hdr">Räkneverk</th>
                <th class="hdr" colspan="2">Tomburk</th>
                <th class="hdr" colspan="2">Fullgods&gt;Lager</th>
                <th class="hdr" rowspan="2">Pall</th>
                <th class="hdr" rowspan="2">HL in till tank</th>
                <th class="hdr" rowspan="2">Lukt, smak utseende</th>
              </tr>
              <tr>
                <th class="hdr">Artikelnr</th>
                <th class="hdr">Sort</th>
                <th class="hdr">Batchnummer</th>
                <th class="hdr">Start kl</th>
                <th class="hdr">start</th>
                <th class="hdr">Stopp kl</th>
                <th class="hdr">Tappmaskin</th>
                <th class="hdr">Pall</th>
                <th class="hdr">Lager</th>
                <th class="hdr">Pall</th>
                <th class="hdr">Kolli</th>
              </tr>
            </thead>
            <tbody>
              ${this.batches.length === 0
                ? html`
                    <tr>
                      <td colspan="14" class="cell-text center muted" style="height:30px;">
                        Inga batcher har startats på detta skift ännu.
                      </td>
                    </tr>
                  `
                : this.batches.map(
                    (b) => html`
                      <tr>
                        <td class="cell-text center">${b.bancoArt ?? ""}</td>
                        <td class="cell-text" title=${b.name}>${b.name}</td>
                        <td class="cell-text center">${b.batchId}</td>
                        <td class="cell-text center">${b.startTime ?? ""}</td>
                        <td>
                          <input
                            type="number"
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${b.startCount != null ? String(b.startCount) : "0"}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                startCount: this.parseNumber((e.target as HTMLInputElement).value) ?? 0,
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td class="cell-text center">${b.stopTime ?? ""}</td>
                        <td>
                          <input
                            type="number"
                            class="right"
                            ?readonly=${this.readonly}
                            .value=${b.stopCount != null
                              ? String(b.stopCount)
                              : b.orderResult != null
                              ? String(b.orderResult)
                              : ""}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                stopCount: this.parseNumber((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${b.emptiesPallets != null ? String(b.emptiesPallets) : ""}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                emptiesPallets: this.parseNumber((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${b.emptiesLayers != null ? String(b.emptiesLayers) : ""}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                emptiesLayers: this.parseNumber((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${b.productPallets != null ? String(b.productPallets) : ""}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                productPallets: this.parseNumber((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${b.productDfps != null ? String(b.productDfps) : ""}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                productDfps: this.parseNumber((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td>
                          <input
                            type="text"
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${b.palletType ?? ""}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                palletType: (e.target as HTMLInputElement).value,
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            step="0.1"
                            class="center"
                            placeholder="–"
                            ?readonly=${this.readonly}
                            .value=${b.liquidAmount != null ? String(b.liquidAmount) : ""}
                            @input=${(e: Event) =>
                              this.patchBatchField(b.id, {
                                liquidAmount: this.parseNumber((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushBatchField(b.id)}
                          />
                        </td>
                        <td class="cell-text center">${b.firstKontrollRow || "–"}</td>
                      </tr>
                    `
                  )}
              <tr class="sum-row">
                <td colspan="6" style="text-align:right;">Summa</td>
                <td class="sum-box">${formatNum(this.totalProduced)}</td>
                <td colspan="7"></td>
              </tr>
            </tbody>
          </table>

          <!-- Avvikelser & Kalibrering Brixmätare -->
          <div class="split-grid">
            <table>
              <colgroup>
                <col style="width: 14%" />
                <col style="width: 50%" />
                <col style="width: 16%" />
                <col style="width: 15%" />
                <col class="no-print" style="width: 5%" />
              </colgroup>
              <tr>
                <th class="hdr-left" colspan="5">Avvikelser</th>
              </tr>
              <tr>
                <th class="hdr">Artikelnr</th>
                <th class="hdr">Orsak</th>
                <th class="hdr">Antal Burk</th>
                <th class="hdr">Underskrift</th>
                <th class="hdr no-print"></th>
              </tr>
              ${avvikelser.length === 0
                ? html`
                    <tr>
                      <td colspan="5" class="cell-text center muted">
                        Inga avvikelser registrerade
                      </td>
                    </tr>
                  `
                : avvikelser.map(
                    (a) => html`
                      <tr>
                        <td>
                          <input
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${a.bancoArt}
                            @input=${(e: Event) =>
                              this.patchAvvikelse(a.id, {
                                bancoArt: (e.target as HTMLInputElement).value,
                              })}
                            @blur=${() => void this.flushShiftSave()}
                          />
                        </td>
                        <td>
                          <input
                            ?readonly=${this.readonly}
                            .value=${a.fault}
                            @input=${(e: Event) =>
                              this.patchAvvikelse(a.id, {
                                fault: (e.target as HTMLInputElement).value,
                              })}
                            @blur=${() => void this.flushShiftSave()}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            class="center"
                            ?readonly=${this.readonly}
                            .value=${a.amount != null ? String(a.amount) : ""}
                            @input=${(e: Event) =>
                              this.patchAvvikelse(a.id, {
                                amount: this.parseNumber((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushShiftSave()}
                          />
                        </td>
                        <td>
                          ${a.signatureImage?.startsWith("data:image/") || a.signedBy?.startsWith("data:image/")
                            ? html`<img
                                class="sig-img"
                                src=${a.signatureImage?.startsWith("data:image/")
                                  ? a.signatureImage
                                  : a.signedBy}
                                alt="Signatur"
                              />`
                            : html`
                                <input
                                  class="center"
                                  ?readonly=${this.readonly}
                                  .value=${a.signedBy}
                                  @input=${(e: Event) =>
                                    this.patchAvvikelse(a.id, {
                                      signedBy: (e.target as HTMLInputElement).value,
                                    })}
                                  @blur=${() => void this.flushShiftSave()}
                                />
                              `}
                        </td>
                        <td class="no-print">
                          ${!this.readonly
                            ? html`<button class="btn-del" @click=${() => this.deleteAvvikelse(a.id)}>×</button>`
                            : ""}
                        </td>
                      </tr>
                    `
                  )}
            </table>

            <table>
              <tr>
                <th class="hdr" colspan="2">Kalibrering Brixmätare</th>
              </tr>
              <tr>
                <td style="height: 32px; width: 50%;">
                  <select
                    class="center"
                    ?disabled=${this.readonly}
                    .value=${brixStatus}
                    @change=${(e: Event) =>
                      this.patchBrix({ status: (e.target as HTMLSelectElement).value }, true)}
                  >
                    <option value="OK" ?selected=${brixStatus === "OK"}>OK</option>
                    <option value="EJ OK" ?selected=${brixStatus === "EJ OK"}>EJ OK</option>
                  </select>
                </td>
                <td style="height: 32px; width: 50%;">
                  ${s.brixCalibration?.signatureImage?.startsWith("data:image/") ||
                  brixSign.startsWith("data:image/")
                    ? html`<img
                        class="sig-img"
                        src=${s.brixCalibration?.signatureImage?.startsWith("data:image/")
                          ? s.brixCalibration.signatureImage
                          : brixSign}
                        alt="Signatur"
                      />`
                    : html`
                        <input
                          class="center"
                          placeholder="Sign."
                          ?readonly=${this.readonly}
                          .value=${brixSign}
                          @input=${(e: Event) =>
                            this.patchBrix({ signature: (e.target as HTMLInputElement).value })}
                          @blur=${() => void this.flushShiftSave()}
                        />
                      `}
                </td>
              </tr>
            </table>
          </div>

          <!-- Stopporsaker & Avvikelser Burkkörning -->
          <div class="split-grid">
            <table>
              <colgroup>
                <col style="width: 12%" />
                <col style="width: 20%" />
                <col style="width: 32%" />
                <col style="width: 12%" />
                <col style="width: 11%" />
                <col style="width: 13%" />
              </colgroup>
              <tr>
                <th class="hdr-left" colspan="6">Stopporsaker</th>
              </tr>
              <tr>
                <th class="hdr">Artikelnr</th>
                <th class="hdr">Maskin</th>
                <th class="hdr">Orsak</th>
                <th class="hdr">Klockslag</th>
                <th class="hdr">Tid (min)</th>
                <th class="hdr">Stopptyp</th>
              </tr>
              ${this.stops.length === 0
                ? html`
                    <tr>
                      <td colspan="6" class="cell-text center muted">
                        Inga stopp loggade på detta skift
                      </td>
                    </tr>
                  `
                : this.stops.map(
                    (st) => html`
                      <tr>
                        <td class="cell-text center">${st.bancoArt ?? ""}</td>
                        <td class="cell-text">${st.machine ?? ""}</td>
                        <td class="cell-text">${st.cause ?? ""}</td>
                        <td class="cell-text center">${st.start ?? ""}</td>
                        <td class="cell-text center">
                          ${st.durationMin != null ? st.durationMin : "Pågår"}
                        </td>
                        <td class="cell-text center">${st.type ?? ""}</td>
                      </tr>
                    `
                  )}
            </table>

            <table>
              <colgroup>
                <col style="width: 26%" />
                <col style="width: 37%" />
                <col style="width: 37%" />
              </colgroup>
              <tr>
                <th class="hdr" colspan="3">Avvikelser Burkkörning</th>
              </tr>
              <tr>
                <th class="hdr">Artikelnr</th>
                <th class="hdr">Tomburk&gt;Datum</th>
                <th class="hdr">Datum&gt;Pallmärk</th>
              </tr>
              ${this.batches.length === 0
                ? html`<tr><td colspan="3" class="cell-text center muted">–</td></tr>`
                : this.batches.map((b) => {
                    const d = calcCanDiscrepancies(b);
                    return html`
                      <tr>
                        <td class="cell-text center">${b.bancoArt ?? ""}</td>
                        <td class="cell-text center ${d.emptiesMissing ? "muted" : ""}">
                          ${d.emptiesDiff}
                        </td>
                        <td class="cell-text center ${d.productMissing ? "muted" : ""}">
                          ${d.productDiff}
                        </td>
                      </tr>
                    `;
                  })}
            </table>
          </div>
        </div>
      </div>
    `;
  }
}
