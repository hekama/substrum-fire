import { LitElement, html, css, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { collection, doc, getDoc, getDocs, onSnapshot, query, Unsubscribe, where } from "firebase/firestore";
import { db, callFn } from "../firebase";
import { faIcon } from "../utils/icons";
import { resolveDriveRecipeLinks } from "./article-manager";
import {
  computeControlTimer,
  formatCountdown,
  requestNotificationPermissionIfNeeded,
  triggerControlReminderAlert,
} from "../utils/control-timer";

export interface StartupChecks {
  cipControl: string;
  productSheet: string;
  foaming: string;
  fillLevelCheck: string;
  dateCheck: string;
  rinseWater: string;
  operatorSign: string;
  verifiedBy: string;
}

export interface BatchReportDoc {
  appsheetId: string;
  batchId: string;
  orderId?: string | null;
  shiftRef?: string | null;
  shift: string;
  line: string;
  date: string;
  startTime: string;
  stopTime: string;
  bancoArt?: string | null;
  name: string;
  bb: string;
  lidBatchNo: string;
  orderAmount?: number | null;
  orderResult?: number | null;
  comment?: string;
  finished?: boolean;
  receptBomSnapshot?: Record<string, any> | null;
  startupChecks?: Partial<StartupChecks>;
}

export interface ControlRowDoc {
  controlId: string;
  time: string;
  curAmount: number | null;
  taste: string;
  aroma: string;
  appearence: string;
  fillLevel: string;
  brix: number | null;
  co2: number | null;
  pasteurReading: number | null;
  pH?: number | null;
  signature: string;
  signatureImage?: string;
  markingImage?: string;
  markingCheck?: boolean | null;
  createdAt?: any;
}

interface TargetSpec {
  label: string;
  min?: number;
  max?: number;
  hint?: string;
}

function parseNumericTarget(
  raw: unknown,
  toleranceDown: number,
  toleranceUp: number,
  unit = ""
): TargetSpec {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return { label: "" };
  }
  const str = String(raw).trim().replace(/,/g, ".");
  // Hantera ev. intervall t.ex. "2.6 - 3.4" eller "2.6–3.4"
  const rangeMatch = str.match(/^(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)/);
  if (rangeMatch) {
    const min = Number(rangeMatch[1]);
    const max = Number(rangeMatch[2]);
    return {
      label: `${min} – ${max}${unit ? ` ${unit}` : ""}`,
      min,
      max,
      hint: `(${min}–${max})`,
    };
  }
  const numMatch = str.match(/^(\d+(?:\.\d+)?)/);
  if (numMatch) {
    const nom = Number(numMatch[1]);
    const min = Math.max(0, Number((nom - toleranceDown).toFixed(2)));
    const max = Number((nom + toleranceUp).toFixed(2));
    return {
      label: `${nom}${unit ? ` ${unit}` : ""}`,
      min,
      max,
      hint: `(${min}–${max})`,
    };
  }
  return { label: str };
}

function escapeHtml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isOutOfRange(val: number | null | undefined, spec: TargetSpec): boolean {
  if (val === null || val === undefined || Number.isNaN(val)) return false;
  if (spec.min !== undefined && val < spec.min) return true;
  if (spec.max !== undefined && val > spec.max) return true;
  return false;
}

@customElement("kva-report")
export class KvaReport extends LitElement {
  @property({ type: String }) batchDocId = "";
  @property({ type: String }) collectionName: "batches" | "batches_history" = "batches";
  @property({ type: Boolean }) readonly = false;
  @property({ type: String }) defaultSign = "";

  private get isHistory(): boolean {
    return this.collectionName === "batches_history";
  }

  private get isReadonly(): boolean {
    return this.readonly || this.isHistory;
  }

  @state() private batch: BatchReportDoc | null = null;
  @state() private controls: ControlRowDoc[] = [];
  @state() private loading = true;
  @state() private syncStatus: "idle" | "saving" | "saved" | "error" = "idle";
  @state() private syncError = "";
  @state() private previewPhotoUrl = "";
  @state() private reminderEnabled = true;
  @state() private tick = 0;

  private unsubBatch?: Unsubscribe;
  private unsubControls?: Unsubscribe;
  private dirtyBatch = false;
  private batchSaveInFlight = 0;
  private dirtyRowIds = new Set<string>();
  private inFlightRowIds = new Set<string>();
  private tickerId?: number;
  private lastAlertedSlotKey = "";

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

    .timer-pill {
      font-size: 11px;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(59, 130, 246, 0.25);
      color: #bfdbfe;
    }

    .timer-pill.soon {
      background: #fef3c7;
      color: #92400e;
    }

    .timer-pill.due {
      background: #dc2626;
      color: #fff;
      animation: kvaPulse 1.4s infinite;
    }

    @keyframes kvaPulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.65; }
    }

    .sheet-scroll {
      overflow-x: auto;
      padding-bottom: 12px;
    }

    /* A4 liggande ark (extra toppmarginal för hålslag i pärm) */
    .sheet {
      width: 297mm;
      min-height: 190mm;
      margin: 0 auto;
      background: #fff;
      padding: 22mm 12mm 10mm;
      box-shadow: 0 4px 20px rgba(15, 23, 42, 0.16);
      border-radius: 4px;
    }

    .add-row-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 6px;
    }

    .add-row-btn {
      width: 34px;
      height: 34px;
      padding: 0;
      border-radius: 8px;
      border: none;
      background: #0d9488;
      color: #fff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 1rem;
      cursor: pointer;
      box-shadow: 0 2px 6px rgba(13, 148, 136, 0.28);
      transition: background 0.12s, transform 0.1s;
    }

    .add-row-btn:hover {
      background: #0f766e;
      transform: scale(1.04);
    }

    .doc-header {
      display: grid;
      grid-template-columns: 1fr 2fr 1fr;
      align-items: start;
      margin-bottom: 10px;
    }

    .doc-meta {
      font-size: 9px;
      line-height: 1.35;
    }

    .doc-title {
      text-align: center;
      font-size: 18px;
      font-weight: bold;
      margin: 4px 0 0;
    }

    .doc-subtitle {
      text-align: center;
      font-size: 10px;
      color: #475569;
      margin-top: 2px;
    }

    .doc-company {
      text-align: right;
      font-size: 9px;
      line-height: 1.35;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 8px;
      table-layout: fixed;
    }

    th,
    td {
      border: 1px solid #222;
      padding: 0;
      height: 24px;
      vertical-align: middle;
    }

    .lbl {
      background: #e5e7eb;
      font-weight: bold;
      padding: 3px 6px;
      font-size: 10px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    td input,
    td select {
      width: 100%;
      height: 100%;
      border: none;
      padding: 3px 6px;
      font: inherit;
      font-size: 11px;
      background: transparent;
      color: #1e3a8a;
      font-weight: 600;
    }

    td input:focus,
    td select:focus {
      outline: 2px solid #0f766e;
      outline-offset: -2px;
      background: #f0fdfa;
    }

    td input[readonly],
    td select:disabled {
      background: #f8fafc;
      color: #111;
    }

    td input:out-of-range,
    td input.out-of-range,
    td select.ej-ok {
      background: #fee2e2;
      color: #991b1b;
    }

    .mid-grid {
      display: grid;
      grid-template-columns: 2fr 1fr;
      gap: 10px;
      margin-bottom: 8px;
    }

    .checks-table th {
      background: #e5e7eb;
      padding: 4px;
      font-size: 10px;
      text-align: center;
    }

    .checks-table td input,
    .checks-table td select {
      text-align: center;
      text-align-last: center;
    }

    .target-hint {
      display: block;
      font-weight: normal;
      font-size: 9px;
      color: #475569;
    }

    .btn-del {
      background: none;
      border: none;
      color: #94a3b8;
      font-size: 14px;
      cursor: pointer;
      padding: 0 4px;
      width: 100%;
      height: 100%;
    }

    .btn-del:hover {
      color: #b91c1c;
    }

    .sig-img {
      max-height: 22px;
      max-width: 100%;
      display: block;
      margin: 0 auto;
      object-fit: contain;
    }

    .photo-btn {
      background: none;
      border: none;
      cursor: pointer;
      font-size: 12px;
      padding: 0 3px;
      vertical-align: middle;
    }

    .recipe-bar {
      max-width: 297mm;
      margin: 0 auto 10px;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 8px 12px;
      display: flex;
      flex-wrap: wrap;
      gap: 6px 16px;
      align-items: center;
      font-size: 11px;
      color: #334155;
    }

    .photo-modal-bg {
      position: fixed;
      inset: 0;
      z-index: 999;
      background: rgba(15, 23, 42, 0.72);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }

    .photo-modal-box {
      background: #fff;
      border-radius: 12px;
      padding: 12px;
      max-width: 90vw;
      max-height: 90vh;
      text-align: center;
    }

    .photo-modal-box img {
      max-width: 100%;
      max-height: 75vh;
      border-radius: 8px;
      display: block;
    }

    .empty-row {
      text-align: center;
      color: #64748b;
      font-style: italic;
      padding: 10px;
      height: 36px;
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
        padding: 14mm 0 0;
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

  connectedCallback() {
    super.connectedCallback();
    this.tickerId = window.setInterval(() => {
      if (this.batch && !this.batch.finished) {
        this.tick++;
        if (this.reminderEnabled) {
          const t = computeControlTimer(this.batch as any, this.controls as any);
          if (t && t.status === "due") {
            const key = `${this.batchDocId}_${t.slotIndex}`;
            if (this.lastAlertedSlotKey !== key) {
              this.lastAlertedSlotKey = key;
              triggerControlReminderAlert(this.batch.batchId, t.slotIndex, t.dueHm);
            }
          }
        }
      }
    }, 1000);
  }

  protected updated(changed: PropertyValues) {
    if (changed.has("batchDocId") || changed.has("collectionName")) {
      this.lastAlertedSlotKey = "";
      this.subscribeBatch();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.cleanupSubscriptions();
    if (this.tickerId) window.clearInterval(this.tickerId);
  }

  private cleanupSubscriptions() {
    this.unsubBatch?.();
    this.unsubControls?.();
    this.dirtyBatch = false;
    this.dirtyRowIds.clear();
    this.inFlightRowIds.clear();
  }

  private toNumOrNull(val: unknown): number | null {
    if (val === null || val === undefined || String(val).trim() === "") return null;
    const n = Number(String(val).replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }

  private normalizeBatchDoc(docId: string, data: Record<string, any>): BatchReportDoc {
    const startRaw = String(data.startTime ?? data.Start ?? "");
    const stopRaw = String(data.stopTime ?? data.Stop ?? "");
    const dateRaw = String(data.date ?? data.Date ?? "");
    const bbRaw = String(data.bb ?? data.BB ?? "");
    return {
      appsheetId: String(data.appsheetId ?? data.appsheet_id ?? docId),
      batchId: String(data.batchId ?? data.BatchID ?? docId),
      orderId: data.orderId ?? data.Order_Ref ?? null,
      shiftRef: data.shiftRef ?? data.Shift_Ref ?? null,
      shift: String(data.shift ?? data.Shift ?? ""),
      line: String(data.line ?? data.Line ?? ""),
      date: dateRaw.slice(0, 10),
      startTime: startRaw.length >= 5 ? startRaw.slice(0, 5) : startRaw,
      stopTime: stopRaw.length >= 5 ? stopRaw.slice(0, 5) : stopRaw,
      bancoArt:
        data.bancoArt != null
          ? String(data.bancoArt)
          : data.Banco_Art != null
          ? String(data.Banco_Art)
          : null,
      name: String(data.name ?? data.Name ?? ""),
      bb: bbRaw.slice(0, 10),
      lidBatchNo: String(data.lidBatchNo ?? data.Lid_Batch_No ?? ""),
      orderAmount: this.toNumOrNull(data.orderAmount ?? data.Order_Amount),
      orderResult: this.toNumOrNull(
        data.orderResult ?? data.Order_Result ?? data.Product_Count
      ),
      comment: String(data.comment ?? data.Comment ?? ""),
      finished: this.isHistory ? true : Boolean(data.finished ?? data.Finished),
      receptBomSnapshot: data.receptBomSnapshot ?? null,
      startupChecks: this.isHistory
        ? {
            ...(data.startupChecks ?? {}),
            productSheet: data.startupChecks?.productSheet || "OK",
          }
        : data.startupChecks ?? {},
    };
  }

  private async attachFallbackArticleSnapshot(docId: string, bancoArt: string) {
    try {
      const artSnap = await getDoc(doc(db, "articles", bancoArt));
      if (!artSnap.exists() || this.batchDocId !== docId || !this.batch) return;
      if (this.batch.receptBomSnapshot) return;
      const a = artSnap.data();
      this.batch = {
        ...this.batch,
        receptBomSnapshot: {
          Brix_Nominal: a.brixNominal ?? a.Brix_Nominal ?? null,
          co2_Nominal: a.co2Nominal ?? a.co2_Nominal ?? null,
          Pasteur_Temp: a.pasteurTemp ?? a.Pasteur_Temp ?? null,
          Can: a.can ?? a.Can ?? null,
          Lid: a.lid ?? a.Lid ?? null,
          DFP_Tray: a.dfpTray ?? a.DFP_Tray ?? null,
          co2_Setting_L1: a.co2SettingL1 ?? a.co2_Setting_L1 ?? null,
          Mixer_Setting_L1: a.mixerSettingL1 ?? a.Mixer_Setting_L1 ?? null,
          co2_Setting_L2: a.co2SettingL2 ?? a.co2_Setting_L2 ?? null,
          Mixer_Setting_L2: a.mixerSettingL2 ?? a.Mixer_Setting_L2 ?? null,
          Recepie_file: a.recipeFile ?? a.Recepie_file ?? null,
        },
      };
    } catch {
      // ignore optional fallback
    }
  }

  private toOkFlag(val: unknown): string {
    if (val === true || val === 1) return "OK";
    if (val === false || val === 0) return "EJ OK";
    const s = String(val ?? "").trim().toLowerCase();
    if (!s) return "";
    if (s === "1" || s === "ok" || s === "true" || s === "ja") return "OK";
    if (s === "0" || s === "ej ok" || s === "false" || s === "nej") return "EJ OK";
    return "";
  }

  private async attachHistoricalStartupChecks(docId: string, batch: BatchReportDoc) {
    try {
      const [shiftSnap, checkSnap] = await Promise.all([
        batch.shiftRef ? getDoc(doc(db, "shifts_history", String(batch.shiftRef))) : Promise.resolve(null),
        batch.batchId
          ? getDocs(query(collection(db, "checklists_history"), where("BatchID", "==", batch.batchId)))
          : Promise.resolve(null),
      ]);

      if (this.batchDocId !== docId || !this.batch) return;

      const merged: Partial<StartupChecks> = { ...(this.batch.startupChecks ?? {}) };
      const mergeCheck = (key: keyof StartupChecks, val: string) => {
        if (!val) return;
        if (!merged[key] || val === "OK") {
          merged[key] = val;
        }
      };

      if (shiftSnap?.exists()) {
        const s = shiftSnap.data();
        mergeCheck("cipControl", this.toOkFlag(s.CIP_Check ?? s.cipCheck));
        mergeCheck("foaming", this.toOkFlag(s.Des_Filler ?? s.desFiller));
        mergeCheck("fillLevelCheck", this.toOkFlag(s.Fill_Level ?? s.fillLevel));
        mergeCheck("dateCheck", this.toOkFlag(s.Date_Marker ?? s.dateMarker));
        mergeCheck("rinseWater", this.toOkFlag(s.RinserType ?? s.rinserType));

        const p01Raw = String(s.P01 ?? "").trim();
        if (p01Raw && !merged.operatorSign) {
          let p01Label = p01Raw;
          try {
            const stSnap = await getDoc(doc(db, "staff", p01Raw));
            if (stSnap.exists()) {
              p01Label = String(stSnap.data().name ?? stSnap.data().Name ?? p01Raw);
            } else if (s.UserEmail) {
              p01Label = String(s.UserEmail).split("@")[0];
            }
          } catch {
            if (s.UserEmail) p01Label = String(s.UserEmail).split("@")[0];
          }
          merged.operatorSign = p01Label;
        }
      }

      if (checkSnap && !checkSnap.empty) {
        checkSnap.forEach((d) => {
          const c = d.data();
          const typeStr = String(c.Type ?? c.type ?? "").toLowerCase();
          const nameStr = String(c.Name ?? c.name ?? "").toLowerCase();
          const flag = this.toOkFlag(c.Checked ?? c.checked);
          if (!flag) return;
          if (typeStr.includes("product") || nameStr.includes("produktblad") || nameStr.includes("recept")) {
            mergeCheck("productSheet", flag);
          } else if (typeStr.includes("cip") || nameStr.includes("cip")) {
            mergeCheck("cipControl", flag);
          } else if (typeStr.includes("des_filler") || nameStr.includes("skum") || nameStr.includes("desinf")) {
            mergeCheck("foaming", flag);
          } else if (typeStr.includes("fill_level") || nameStr.includes("nivå") || nameStr.includes("fyllhöjd")) {
            mergeCheck("fillLevelCheck", flag);
          } else if (typeStr.includes("date") || nameStr.includes("datum")) {
            mergeCheck("dateCheck", flag);
          } else if (typeStr.includes("rinser") || nameStr.includes("rinser") || nameStr.includes("skölj")) {
            mergeCheck("rinseWater", flag);
          }
        });
      }

      if (this.batchDocId !== docId || !this.batch) return;
      this.batch = {
        ...this.batch,
        startupChecks: merged,
      };
    } catch {
      // ignore optional lookup errors if shifts_history / checklists_history not yet migrated
    }
  }

  private subscribeBatch() {
    this.cleanupSubscriptions();
    this.batch = null;
    this.controls = [];
    this.syncStatus = "idle";
    this.syncError = "";

    if (!this.batchDocId) {
      this.loading = false;
      return;
    }

    this.loading = true;
    const docId = this.batchDocId;
    const colName = this.collectionName || "batches";

    this.unsubBatch = onSnapshot(doc(db, colName, docId), (snap) => {
      if (snap.exists()) {
        // Skydda pågående lokal redigering mot att ett föråldrat snapshot skriver över rutan
        if (!this.dirtyBatch && this.batchSaveInFlight === 0) {
          const normalized = this.normalizeBatchDoc(docId, snap.data());
          this.batch = normalized;
          if (this.isHistory) {
            if (!normalized.receptBomSnapshot && normalized.bancoArt) {
              void this.attachFallbackArticleSnapshot(docId, normalized.bancoArt);
            }
            void this.attachHistoricalStartupChecks(docId, normalized);
          }
        }
      } else {
        this.batch = null;
      }
      this.loading = false;
    });

    this.unsubControls = onSnapshot(collection(db, colName, docId, "controls"), (snap) => {
      const localById = new Map(this.controls.map((r) => [r.controlId, r]));
      const list: ControlRowDoc[] = [];
      snap.forEach((d) => {
        const isProtected = this.dirtyRowIds.has(d.id) || this.inFlightRowIds.has(d.id);
        if (isProtected && localById.has(d.id)) {
          list.push(localById.get(d.id)!);
          return;
        }
        const data = d.data();
        const rawTime = String(data.time ?? data.Time ?? "");
        const rawSigImg = String(data.signatureImage ?? data.Signature_Image ?? "");
        const isInlineSig = rawSigImg.startsWith("data:image/");
        const rawSigText = String(data.signature ?? "");
        const resolvedSig =
          rawSigText || (!isInlineSig && rawSigImg ? "Signerad" : "");
        const rawMarking = String(data.markingImage ?? data.Marking_Image ?? "");
        const viewableMarking =
          rawMarking.startsWith("data:image/") ||
          rawMarking.startsWith("http://") ||
          rawMarking.startsWith("https://")
            ? rawMarking
            : "";

        list.push({
          controlId: d.id,
          time: rawTime.length >= 5 ? rawTime.slice(0, 5) : rawTime,
          curAmount: this.toNumOrNull(data.curAmount ?? data.Cur_Amount),
          taste: String(data.taste ?? data.Taste ?? ""),
          aroma: String(data.aroma ?? data.Aroma ?? ""),
          appearence: String(data.appearence ?? data.Appearence ?? ""),
          fillLevel: String(data.fillLevel ?? data.Fill_Level ?? ""),
          brix: this.toNumOrNull(data.brix ?? data.Brix),
          co2: this.toNumOrNull(data.co2 ?? data.CO2),
          pasteurReading: this.toNumOrNull(data.pasteurReading ?? data.Pasteur_Reading),
          pH: this.toNumOrNull(data.pH),
          signature: resolvedSig,
          signatureImage: isInlineSig ? rawSigImg : "",
          markingImage: viewableMarking,
          markingCheck: data.markingCheck ?? data.Marking_Check ?? null,
          createdAt: data.createdAt ?? data.Control_Datetime ?? null,
        });
      });
      list.sort((a, b) => {
        const ta = a.createdAt?.toMillis
          ? a.createdAt.toMillis()
          : typeof a.createdAt === "string"
          ? Date.parse(a.createdAt) || 0
          : 0;
        const tb = b.createdAt?.toMillis
          ? b.createdAt.toMillis()
          : typeof b.createdAt === "string"
          ? Date.parse(b.createdAt) || 0
          : 0;
        if (ta !== tb) return ta - tb;
        return a.time.localeCompare(b.time);
      });
      this.controls = list;
    });
  }

  private get targets(): { brix: TargetSpec; temp: TargetSpec; co2: TargetSpec } {
    const snap = this.batch?.receptBomSnapshot;
    return {
      brix: parseNumericTarget(snap?.Brix_Nominal, 0.4, 0.4),
      temp: parseNumericTarget(snap?.Pasteur_Temp, 1.0, 2.0, "°C"),
      co2: parseNumericTarget(snap?.co2_Nominal, 0.3, 0.3),
    };
  }

  private patchBatchField(
    patch: Partial<Pick<BatchReportDoc, "date" | "startTime" | "stopTime" | "bb" | "lidBatchNo" | "comment">>,
    immediate = false
  ) {
    if (this.isReadonly || !this.batch) return;
    this.batch = { ...this.batch, ...patch };
    this.dirtyBatch = true;
    if (immediate) void this.flushBatchSave();
  }

  private patchStartupCheck(field: keyof StartupChecks, value: string, immediate = false) {
    if (this.isReadonly || !this.batch) return;
    this.batch = {
      ...this.batch,
      startupChecks: {
        ...(this.batch.startupChecks ?? {}),
        [field]: value,
      },
    };
    this.dirtyBatch = true;
    if (immediate) void this.flushBatchSave();
  }

  private async flushBatchSave() {
    if (this.readonly || !this.batch || !this.dirtyBatch) return;
    this.dirtyBatch = false;
    this.batchSaveInFlight++;
    this.syncStatus = "saving";
    this.syncError = "";
    try {
      await callFn("updateBatchReport", {
        batchDocId: this.batchDocId,
        date: this.batch.date,
        startTime: this.batch.startTime ?? "",
        stopTime: this.batch.stopTime ?? "",
        bb: this.batch.bb ?? "",
        lidBatchNo: this.batch.lidBatchNo ?? "",
        comment: this.batch.comment ?? "",
        startupChecks: this.batch.startupChecks ?? {},
      });
      this.syncStatus = "saved";
    } catch (err: any) {
      console.error("Fel vid sparning av batchrapport:", err);
      this.dirtyBatch = true;
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte spara batchrapport.";
    } finally {
      this.batchSaveInFlight = Math.max(0, this.batchSaveInFlight - 1);
    }
  }

  private async handleAddRow() {
    if (this.isReadonly || !this.batch) return;
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    this.syncStatus = "saving";
    this.syncError = "";
    try {
      const res = await callFn<{ ok: boolean; controlId: string }>("logControl", {
        batchDocId: this.batchDocId,
        time: timeStr,
        signature: this.defaultSign || "",
      });
      this.syncStatus = "saved";
      await this.updateComplete;
      window.setTimeout(() => {
        const input = this.renderRoot.querySelector<HTMLInputElement>(
          `input[data-qty-id="${res.controlId}"]`
        );
        input?.focus();
      }, 120);
    } catch (err: any) {
      console.error("Kunde inte skapa kontrollrad:", err);
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte lägga till kontrollrad.";
    }
  }

  private patchControlRow(controlId: string, patch: Partial<ControlRowDoc>, immediate = false) {
    if (this.readonly) return;
    this.controls = this.controls.map((row) =>
      row.controlId === controlId ? { ...row, ...patch } : row
    );
    this.dirtyRowIds.add(controlId);
    if (immediate) void this.flushControlRow(controlId);
  }

  private async flushControlRow(controlId: string) {
    if (this.readonly || !this.dirtyRowIds.has(controlId)) return;
    const row = this.controls.find((r) => r.controlId === controlId);
    if (!row) return;

    this.dirtyRowIds.delete(controlId);
    this.inFlightRowIds.add(controlId);
    this.syncStatus = "saving";
    this.syncError = "";
    try {
      await callFn("logControl", {
        batchDocId: this.batchDocId,
        controlId: row.controlId,
        time: row.time,
        curAmount: row.curAmount,
        taste: row.taste || null,
        aroma: row.aroma || null,
        appearence: row.appearence || null,
        fillLevel: row.fillLevel || null,
        brix: row.brix,
        co2: row.co2,
        pasteurReading: row.pasteurReading,
        signature: row.signature || null,
      });
      this.syncStatus = "saved";
    } catch (err: any) {
      console.error("Fel vid sparning av kontrollrad:", err);
      this.dirtyRowIds.add(controlId);
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte spara kontrollrad.";
    } finally {
      this.inFlightRowIds.delete(controlId);
    }
  }

  private async handleDeleteRow(controlId: string) {
    if (this.readonly) return;
    if (!confirm("Ta bort denna kontrollrad?")) return;
    this.syncStatus = "saving";
    this.syncError = "";
    try {
      await callFn("deleteControl", { batchDocId: this.batchDocId, controlId });
      this.syncStatus = "saved";
    } catch (err: any) {
      console.error("Kunde inte radera kontrollrad:", err);
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte radera kontrollrad.";
    }
  }

  private parseNumberInput(raw: string): number | null {
    const clean = raw.trim().replace(",", ".");
    if (!clean) return null;
    const n = Number(clean);
    return Number.isNaN(n) ? null : n;
  }

  /** Genererar ren A4-liggande utskrift/PDF via dold iframe utan appens navigeringsfält */
  private handlePrintPdf() {
    if (!this.batch) return;
    const b = this.batch;
    const sc = b.startupChecks ?? {};
    const t = this.targets;

    const rowsHtml =
      this.controls.length === 0
        ? `<tr><td colspan="10" style="text-align:center;color:#64748b;font-style:italic;">Inga timkontroller registrerade</td></tr>`
        : this.controls
            .map((r) => {
              const brixBad = isOutOfRange(r.brix, t.brix);
              const co2Bad = isOutOfRange(r.co2, t.co2);
              const tempBad = isOutOfRange(r.pasteurReading, t.temp);
              const okCell = (v: string) =>
                `<td class="c ${v === "EJ OK" ? "bad" : ""}">${escapeHtml(v)}</td>`;
              return `
                <tr>
                  <td class="c">${escapeHtml(r.time)}</td>
                  <td class="c">${r.curAmount != null ? escapeHtml(r.curAmount) : ""}</td>
                  ${okCell(r.taste)}
                  ${okCell(r.aroma)}
                  ${okCell(r.appearence)}
                  ${okCell(r.fillLevel)}
                  <td class="c ${brixBad ? "bad" : ""}">${r.brix != null ? escapeHtml(r.brix) : ""}</td>
                  <td class="c ${co2Bad ? "bad" : ""}">${r.co2 != null ? escapeHtml(r.co2) : ""}</td>
                  <td class="c ${tempBad ? "bad" : ""}">${r.pasteurReading != null ? escapeHtml(r.pasteurReading) : ""}</td>
                  <td class="c">${
                    r.signatureImage?.startsWith("data:image/") || r.signature?.startsWith("data:image/")
                      ? `<img src="${
                          r.signatureImage?.startsWith("data:image/") ? r.signatureImage : r.signature
                        }" style="max-height:20px;max-width:100%;object-fit:contain;" />`
                      : escapeHtml(r.signature)
                  }</td>
                </tr>
              `;
            })
            .join("");

    const printDoc = `<!DOCTYPE html>
<html lang="sv">
<head>
  <meta charset="UTF-8" />
  <title>KVA-03-01 – ${escapeHtml(b.batchId)} – Kontroll Tappning</title>
  <style>
    @page { size: A4 landscape; margin: 22mm 8mm 8mm 8mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; font-size: 11px; color: #000; background: #fff; }
    .doc-header { display: grid; grid-template-columns: 1fr 2fr 1fr; align-items: start; margin-bottom: 10px; }
    .doc-meta { font-size: 9px; line-height: 1.35; }
    .doc-title { text-align: center; font-size: 18px; font-weight: bold; margin: 4px 0 0; }
    .doc-sub { text-align: center; font-size: 10px; color: #334155; margin-top: 2px; }
    .doc-company { text-align: right; font-size: 9px; line-height: 1.35; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 8px; table-layout: fixed; }
    th, td { border: 1px solid #222; padding: 3px 6px; height: 24px; vertical-align: middle; font-size: 11px; }
    .lbl { background: #e5e7eb; font-weight: bold; font-size: 10px; white-space: nowrap; }
    .val { font-weight: 600; }
    .c { text-align: center; font-weight: 600; }
    .bad { background: #fee2e2; color: #991b1b; }
    .mid-grid { display: grid; grid-template-columns: 2fr 1fr; gap: 10px; margin-bottom: 8px; }
    .checks th { background: #e5e7eb; font-size: 10px; text-align: center; padding: 4px; }
    .hint { display: block; font-weight: normal; font-size: 9px; color: #475569; }
  </style>
</head>
<body>
  <div class="doc-header">
    <div class="doc-meta">
      Dokument: KVA-03-01.<br>
      13:e Protein Import AB - Banco Site<br>
      Upprättat av Peter Just Godkänt av: Fredrik Nilsson<br>
      Version 2, Gäller från 2025-09-17
    </div>
    <div>
      <div class="doc-title">Kontroll Tappning</div>
      <div class="doc-sub">Batch: ${escapeHtml(b.batchId)}${b.shiftRef ? ` · Skiftref: ${escapeHtml(b.shiftRef)}` : ""}</div>
    </div>
    <div></div>
  </div>

  <table>
    <colgroup>
      <col style="width:11%"><col style="width:16%"><col style="width:11%"><col style="width:12%">
      <col style="width:10%"><col style="width:12%"><col style="width:10%"><col style="width:18%">
    </colgroup>
    <tr>
      <td class="lbl">Datum</td><td class="val">${escapeHtml(b.date)}</td>
      <td class="lbl">Uppstart kl</td><td class="val">${escapeHtml(b.startTime)}</td>
      <td class="lbl">Avslut kl</td><td class="val">${escapeHtml(b.stopTime)}</td>
      <td class="lbl">Linje</td><td class="val">${escapeHtml(b.line)}</td>
    </tr>
    <tr>
      <td class="lbl">Artikel nr</td><td class="val">${escapeHtml(b.bancoArt ?? "")}</td>
      <td class="lbl">Sort</td><td colspan="3" class="val">${escapeHtml(b.name)}</td>
      <td class="lbl">Skift</td><td class="val">${escapeHtml(b.shift)}</td>
    </tr>
    <tr>
      <td class="lbl">Bäst före datum</td><td class="val">${escapeHtml(b.bb)}</td>
      <td class="lbl">CIP KONTROLL</td><td class="c ${sc.cipControl === "EJ OK" ? "bad" : ""}">${escapeHtml(sc.cipControl ?? "")}</td>
      <td class="lbl">Batchnr lock</td><td colspan="3" class="val">${escapeHtml(b.lidBatchNo)}</td>
    </tr>
  </table>

  <div class="mid-grid">
    <table>
      <tr>
        <td class="lbl">Kontroll Produktblad</td><td class="c ${sc.productSheet === "EJ OK" ? "bad" : ""}">${escapeHtml(sc.productSheet ?? "")}</td>
        <td class="lbl">Skummat tappen</td><td class="c ${sc.foaming === "EJ OK" ? "bad" : ""}">${escapeHtml(sc.foaming ?? "")}</td>
        <td class="lbl">Nivåkontroll</td><td class="c ${sc.fillLevelCheck === "EJ OK" ? "bad" : ""}">${escapeHtml(sc.fillLevelCheck ?? "")}</td>
      </tr>
      <tr>
        <td class="lbl">Datum kontroll</td><td class="c ${sc.dateCheck === "EJ OK" ? "bad" : ""}">${escapeHtml(sc.dateCheck ?? "")}</td>
        <td class="lbl">Rinservatten</td><td class="c ${sc.rinseWater === "EJ OK" ? "bad" : ""}">${escapeHtml(sc.rinseWater ?? "")}</td>
        <td class="lbl">Sign. Tappmaskinist</td><td class="c">${escapeHtml(sc.operatorSign ?? "")}</td>
      </tr>
    </table>

    <table>
      <tr>
        <th class="lbl" colspan="3" style="text-align:center;">Riktvärden (Fryst recept)</th>
        <th class="lbl" style="text-align:center;">Verifierad av:</th>
      </tr>
      <tr>
        <td class="lbl" style="text-align:center;">Brix</td>
        <td class="lbl" style="text-align:center;">Temp Pastör</td>
        <td class="lbl" style="text-align:center;">CO2 (g/l)</td>
        <td rowspan="2" class="c">${escapeHtml(sc.verifiedBy ?? "")}</td>
      </tr>
      <tr>
        <td class="c">${escapeHtml(t.brix.label)}</td>
        <td class="c">${escapeHtml(t.temp.label)}</td>
        <td class="c">${escapeHtml(t.co2.label)}</td>
      </tr>
    </table>
  </div>

  <table class="checks">
    <thead>
      <tr>
        <th style="width:8%">Tid</th>
        <th style="width:13%">Antal prod. Burk</th>
        <th style="width:8%">Smak</th>
        <th style="width:8%">Lukt</th>
        <th style="width:9%">Utseende</th>
        <th style="width:10%">Nivåkontroll</th>
        <th style="width:11%">Brix <span class="hint">${escapeHtml(t.brix.hint ?? "")}</span></th>
        <th style="width:11%">Kolsyra (g/l) <span class="hint">${escapeHtml(t.co2.hint ?? "")}</span></th>
        <th style="width:13%">Pastör temp Digital <span class="hint">${escapeHtml(t.temp.hint ?? "")}</span></th>
        <th style="width:9%">Sign.</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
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

  private renderOkSelect(
    value: string,
    onChange: (val: string) => void
  ) {
    return html`
      <select
        class=${value === "EJ OK" ? "ej-ok" : ""}
        ?disabled=${this.readonly}
        .value=${value}
        @change=${(e: Event) => onChange((e.target as HTMLSelectElement).value)}
      >
        <option value="" ?selected=${!value}></option>
        <option value="OK" ?selected=${value === "OK"}>OK</option>
        <option value="EJ OK" ?selected=${value === "EJ OK"}>EJ OK</option>
      </select>
    `;
  }

  render() {
    if (this.loading) {
      return html`<div class="loading-box">Laddar KVA-03-01 Kontrollrapport...</div>`;
    }

    if (!this.batch) {
      return html`<div class="loading-box">Hittade ingen batchrapport för ID <code>${this.batchDocId}</code>.</div>`;
    }

    const b = this.batch;
    const sc = b.startupChecks ?? {};
    const t = this.targets;
    void this.tick;
    const ctrlTimer = computeControlTimer(b as any, this.controls as any);

    return html`
      <div class="toolbar">
        <button type="button" class="secondary" @click=${this.handlePrintPdf}>
          ${faIcon("print")} Skriv ut / Spara som PDF
        </button>
        ${ctrlTimer
          ? html`
              <span class="timer-pill ${ctrlTimer.status}">
                ${faIcon("clock")}
                ${ctrlTimer.status === "due"
                  ? `Dags för timkontroll #${ctrlTimer.slotIndex} (+${formatCountdown(ctrlTimer.remainingMs)})`
                  : `Nästa timkontroll #${ctrlTimer.slotIndex} kl ${ctrlTimer.dueHm} (${formatCountdown(ctrlTimer.remainingMs)})`}
              </span>
              <button
                type="button"
                class="secondary"
                style="padding:6px 10px;"
                title=${this.reminderEnabled ? "Stäng av ljudpåminnelse" : "Aktivera ljudpåminnelse"}
                @click=${async () => {
                  this.reminderEnabled = !this.reminderEnabled;
                  if (this.reminderEnabled) await requestNotificationPermissionIfNeeded();
                }}
              >
                ${faIcon(this.reminderEnabled ? "bell" : "bellSlash")}
              </button>
            `
          : ""}
        <div class="spacer"></div>
        ${this.isHistory
          ? html`<span class="sync-pill saved">${faIcon("boxArchive")} Migrerad historik (MySQL · KVA-03-01)</span>`
          : this.syncStatus === "saving"
          ? html`<span class="sync-pill saving">${faIcon("arrowsRotate")} Sparar till Firestore...</span>`
          : this.syncStatus === "saved"
          ? html`<span class="sync-pill saved">${faIcon("check")} Synkad i realtid</span>`
          : this.syncStatus === "error"
          ? html`<span class="sync-pill error">${faIcon("warning")} ${this.syncError}</span>`
          : b.finished
          ? html`<span class="sync-pill saved">${faIcon("check")} Sparad i Firestore (KVA-03-01)</span>`
          : html`<span class="sync-pill">${faIcon("circle", { color: "#22c55e", size: "0.72em" })} Firestore Live (KVA-03-01)</span>`}
      </div>

      ${b.receptBomSnapshot
        ? html`
            <div class="recipe-bar no-print">
              <strong>${faIcon("bookOpen")} Recept & inställningar (${b.line}):</strong>
              <span>CO2-inst: <strong>${(b.line === "B01" ? b.receptBomSnapshot.co2_Setting_L1 : b.receptBomSnapshot.co2_Setting_L2) ?? "–"}</strong></span>
              <span>Mixer: <strong>${(b.line === "B01" ? b.receptBomSnapshot.Mixer_Setting_L1 : b.receptBomSnapshot.Mixer_Setting_L2) ?? "–"}</strong></span>
              <span>Burk/Lock: <strong>${b.receptBomSnapshot.Can ?? "–"} / ${b.receptBomSnapshot.Lid ?? "–"}</strong></span>
              <span>Tråg: <strong>${b.receptBomSnapshot.DFP_Tray ?? "–"}</strong></span>
              ${(() => {
                const rec = resolveDriveRecipeLinks(b.receptBomSnapshot.Recepie_file);
                return rec
                  ? html`
                      <span>
                        ${faIcon("filePdf", { color: "#dc2626" })} Receptfil:
                        <a
                          href=${rec.viewUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          style="color:#1d4ed8;font-weight:700;text-decoration:underline;"
                          @click=${() => {
                            if (!this.readonly && this.batch?.startupChecks?.productSheet !== "OK") {
                              void this.patchStartupCheck("productSheet", "OK", true);
                            }
                          }}
                        >
                          ${rec.label} ${faIcon("upRightFromSquare", { size: "0.85em" })}
                        </a>
                      </span>
                    `
                  : "";
              })()}
            </div>
          `
        : ""}

      <div class="sheet-scroll">
        <div class="sheet">
          <!-- Sidhuvud -->
          <div class="doc-header">
            <div class="doc-meta">
              Dokument: KVA-03-01.<br />
              13:e Protein Import AB - Banco Site<br />
              Upprättat av Peter Just Godkänt av: Fredrik Nilsson<br />
              Version 2, Gäller från 2025-09-17
            </div>
            <div>
              <h1 class="doc-title">Kontroll Tappning</h1>
              <div class="doc-subtitle">
                Batch: <strong>${b.batchId}</strong>${b.shiftRef ? ` · Skiftref: ${b.shiftRef}` : ""}
                ${b.finished ? " · AVSLUTAD" : " · PÅGÅENDE"}
              </div>
            </div>
            <div></div>
          </div>

          <!-- Grunddata för körningen -->
          <table>
            <colgroup>
              <col style="width: 11%" />
              <col style="width: 16%" />
              <col style="width: 11%" />
              <col style="width: 12%" />
              <col style="width: 10%" />
              <col style="width: 12%" />
              <col style="width: 10%" />
              <col style="width: 18%" />
            </colgroup>
            <tr>
              <td class="lbl">Datum</td>
              <td>
                <input
                  type="date"
                  ?readonly=${this.readonly}
                  .value=${b.date ?? ""}
                  @change=${(e: Event) =>
                    this.patchBatchField({ date: (e.target as HTMLInputElement).value }, true)}
                />
              </td>
              <td class="lbl">Uppstart kl</td>
              <td>
                <input
                  type="time"
                  ?readonly=${this.readonly}
                  .value=${b.startTime ?? ""}
                  @change=${(e: Event) =>
                    this.patchBatchField({ startTime: (e.target as HTMLInputElement).value }, true)}
                />
              </td>
              <td class="lbl">Avslut kl</td>
              <td>
                <input
                  type="time"
                  ?readonly=${this.readonly}
                  .value=${b.stopTime ?? ""}
                  @change=${(e: Event) =>
                    this.patchBatchField({ stopTime: (e.target as HTMLInputElement).value }, true)}
                />
              </td>
              <td class="lbl">Linje</td>
              <td><input type="text" readonly .value=${b.line ?? ""} /></td>
            </tr>
            <tr>
              <td class="lbl">Artikel nr</td>
              <td><input type="text" readonly .value=${b.bancoArt ?? ""} /></td>
              <td class="lbl">Sort</td>
              <td colspan="3"><input type="text" readonly .value=${b.name ?? ""} /></td>
              <td class="lbl">Skift</td>
              <td><input type="text" readonly .value=${b.shift ?? ""} /></td>
            </tr>
            <tr>
              <td class="lbl">Bäst före datum</td>
              <td>
                <input
                  type="date"
                  ?readonly=${this.readonly}
                  .value=${b.bb ?? ""}
                  @change=${(e: Event) =>
                    this.patchBatchField({ bb: (e.target as HTMLInputElement).value }, true)}
                />
              </td>
              <td class="lbl">CIP KONTROLL</td>
              <td>
                ${this.renderOkSelect(sc.cipControl ?? "", (v) =>
                  this.patchStartupCheck("cipControl", v, true)
                )}
              </td>
              <td class="lbl">Batchnr lock</td>
              <td colspan="3">
                <input
                  type="text"
                  ?readonly=${this.readonly}
                  placeholder="Skanna eller skriv batchnr..."
                  .value=${b.lidBatchNo ?? ""}
                  @input=${(e: Event) =>
                    this.patchBatchField({ lidBatchNo: (e.target as HTMLInputElement).value })}
                  @blur=${() => void this.flushBatchSave()}
                />
              </td>
            </tr>
          </table>

          <!-- Uppstartskontroller + Riktvärden -->
          <div class="mid-grid">
            <table>
              <tr>
                <td class="lbl">Kontroll Produktblad</td>
                <td>
                  ${this.renderOkSelect(sc.productSheet ?? "", (v) =>
                    this.patchStartupCheck("productSheet", v, true)
                  )}
                </td>
                <td class="lbl">Skummat tappen</td>
                <td>
                  ${this.renderOkSelect(sc.foaming ?? "", (v) =>
                    this.patchStartupCheck("foaming", v, true)
                  )}
                </td>
                <td class="lbl">Nivåkontroll</td>
                <td>
                  ${this.renderOkSelect(sc.fillLevelCheck ?? "", (v) =>
                    this.patchStartupCheck("fillLevelCheck", v, true)
                  )}
                </td>
              </tr>
              <tr>
                <td class="lbl">Datum kontroll</td>
                <td>
                  ${this.renderOkSelect(sc.dateCheck ?? "", (v) =>
                    this.patchStartupCheck("dateCheck", v, true)
                  )}
                </td>
                <td class="lbl">Rinservatten</td>
                <td>
                  ${this.renderOkSelect(sc.rinseWater ?? "", (v) =>
                    this.patchStartupCheck("rinseWater", v, true)
                  )}
                </td>
                <td class="lbl">Sign. Tappmaskinist</td>
                <td>
                  <input
                    type="text"
                    ?readonly=${this.readonly}
                    placeholder="Initialer"
                    .value=${sc.operatorSign ?? ""}
                    @input=${(e: Event) =>
                      this.patchStartupCheck("operatorSign", (e.target as HTMLInputElement).value)}
                    @blur=${() => void this.flushBatchSave()}
                  />
                </td>
              </tr>
            </table>

            <!-- Riktvärdesruta (fryst från Artiklar) -->
            <table>
              <tr>
                <th class="lbl" colspan="3" style="text-align:center;">Riktvärden (Fryst recept)</th>
                <th class="lbl" style="text-align:center;">Verifierad av:</th>
              </tr>
              <tr>
                <td class="lbl" style="text-align:center;">Brix</td>
                <td class="lbl" style="text-align:center;">Temp Pastör</td>
                <td class="lbl" style="text-align:center;">CO2 (g/l)</td>
                <td rowspan="2">
                  <input
                    type="text"
                    ?readonly=${this.readonly}
                    placeholder="Prod.chef / Labb"
                    style="text-align:center;"
                    .value=${sc.verifiedBy ?? ""}
                    @input=${(e: Event) =>
                      this.patchStartupCheck("verifiedBy", (e.target as HTMLInputElement).value)}
                    @blur=${() => void this.flushBatchSave()}
                  />
                </td>
              </tr>
              <tr>
                <td><input readonly style="text-align:center;" .value=${t.brix.label} /></td>
                <td><input readonly style="text-align:center;" .value=${t.temp.label} /></td>
                <td><input readonly style="text-align:center;" .value=${t.co2.label} /></td>
              </tr>
            </table>
          </div>

          <!-- Timkontroller -->
          <table class="checks-table">
            <thead>
              <tr>
                <th style="width: 8%">Tid</th>
                <th style="width: 12%">Antal prod. Burk</th>
                <th style="width: 8%">Smak</th>
                <th style="width: 8%">Lukt</th>
                <th style="width: 9%">Utseende</th>
                <th style="width: 10%">Nivåkontroll</th>
                <th style="width: 11%">
                  Brix <span class="target-hint">${t.brix.hint ?? ""}</span>
                </th>
                <th style="width: 11%">
                  Kolsyra (g/l) <span class="target-hint">${t.co2.hint ?? ""}</span>
                </th>
                <th style="width: 12%">
                  Pastör temp Digital <span class="target-hint">${t.temp.hint ?? ""}</span>
                </th>
                <th style="width: 8%">Sign.</th>
                <th class="no-print" style="width: 3%"></th>
              </tr>
            </thead>
            <tbody>
              ${this.controls.length === 0
                ? html`
                    <tr>
                      <td colspan="11" class="empty-row">
                        Inga timkontroller loggade ännu — klicka på <strong>+</strong> nedan eller logga från mobilen.
                      </td>
                    </tr>
                  `
                : this.controls.map(
                    (row) => html`
                      <tr>
                        <td>
                          <input
                            type="time"
                            ?readonly=${this.readonly}
                            .value=${row.time}
                            @change=${(e: Event) =>
                              this.patchControlRow(
                                row.controlId,
                                { time: (e.target as HTMLInputElement).value },
                                true
                              )}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            inputmode="numeric"
                            data-qty-id=${row.controlId}
                            ?readonly=${this.readonly}
                            .value=${row.curAmount != null ? String(row.curAmount) : ""}
                            @input=${(e: Event) =>
                              this.patchControlRow(row.controlId, {
                                curAmount: this.parseNumberInput((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushControlRow(row.controlId)}
                          />
                        </td>
                        <td>
                          ${this.renderOkSelect(row.taste, (v) =>
                            this.patchControlRow(row.controlId, { taste: v }, true)
                          )}
                        </td>
                        <td>
                          ${this.renderOkSelect(row.aroma, (v) =>
                            this.patchControlRow(row.controlId, { aroma: v }, true)
                          )}
                        </td>
                        <td>
                          ${this.renderOkSelect(row.appearence, (v) =>
                            this.patchControlRow(row.controlId, { appearence: v }, true)
                          )}
                        </td>
                        <td>
                          ${this.renderOkSelect(row.fillLevel, (v) =>
                            this.patchControlRow(row.controlId, { fillLevel: v }, true)
                          )}
                        </td>
                        <td>
                          <input
                            type="number"
                            step="0.1"
                            min=${t.brix.min ?? ""}
                            max=${t.brix.max ?? ""}
                            class=${isOutOfRange(row.brix, t.brix) ? "out-of-range" : ""}
                            ?readonly=${this.readonly}
                            .value=${row.brix != null ? String(row.brix) : ""}
                            @input=${(e: Event) =>
                              this.patchControlRow(row.controlId, {
                                brix: this.parseNumberInput((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushControlRow(row.controlId)}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            step="0.1"
                            min=${t.co2.min ?? ""}
                            max=${t.co2.max ?? ""}
                            class=${isOutOfRange(row.co2, t.co2) ? "out-of-range" : ""}
                            ?readonly=${this.readonly}
                            .value=${row.co2 != null ? String(row.co2) : ""}
                            @input=${(e: Event) =>
                              this.patchControlRow(row.controlId, {
                                co2: this.parseNumberInput((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushControlRow(row.controlId)}
                          />
                        </td>
                        <td>
                          <input
                            type="number"
                            step="0.1"
                            min=${t.temp.min ?? ""}
                            max=${t.temp.max ?? ""}
                            class=${isOutOfRange(row.pasteurReading, t.temp) ? "out-of-range" : ""}
                            ?readonly=${this.readonly}
                            .value=${row.pasteurReading != null ? String(row.pasteurReading) : ""}
                            @input=${(e: Event) =>
                              this.patchControlRow(row.controlId, {
                                pasteurReading: this.parseNumberInput((e.target as HTMLInputElement).value),
                              })}
                            @blur=${() => void this.flushControlRow(row.controlId)}
                          />
                        </td>
                        <td>
                          ${row.signatureImage?.startsWith("data:image/") || row.signature?.startsWith("data:image/")
                            ? html`<img
                                class="sig-img"
                                src=${row.signatureImage?.startsWith("data:image/")
                                  ? row.signatureImage
                                  : row.signature}
                                alt="Signatur"
                                title=${!row.signature?.startsWith("data:image/") ? row.signature || "Ritsignatur från mobil" : "Ritsignatur från mobil"}
                              />`
                            : html`
                                <input
                                  type="text"
                                  ?readonly=${this.readonly}
                                  .value=${row.signature}
                                  @input=${(e: Event) =>
                                    this.patchControlRow(row.controlId, {
                                      signature: (e.target as HTMLInputElement).value,
                                    })}
                                  @blur=${() => void this.flushControlRow(row.controlId)}
                                />
                              `}
                        </td>
                        <td class="no-print" style="text-align:center;white-space:nowrap;">
                          ${row.markingImage
                            ? html`
                                <button
                                  type="button"
                                  class="photo-btn"
                                  title="Visa foto på burkmärkning"
                                  @click=${() => (this.previewPhotoUrl = row.markingImage ?? "")}
                                >
                                  ${faIcon("camera")}
                                </button>
                              `
                            : ""}
                          ${!this.readonly
                            ? html`
                                <button
                                  type="button"
                                  class="btn-del"
                                  style="width:auto;"
                                  title="Ta bort rad"
                                  @click=${() => this.handleDeleteRow(row.controlId)}
                                >
                                  ×
                                </button>
                              `
                            : ""}
                        </td>
                      </tr>
                    `
                  )}
            </tbody>
          </table>
          ${!this.readonly
            ? html`
                <div class="add-row-wrap no-print">
                  <button
                    type="button"
                    class="add-row-btn"
                    title="Lägg till kontrollrad"
                    aria-label="Lägg till kontrollrad"
                    @click=${this.handleAddRow}
                  >
                    ${faIcon("plus")}
                  </button>
                  <span style="font-size:0.78rem;color:#64748b;">Lägg till kontrollrad</span>
                </div>
              `
            : ""}
        </div>
      </div>

      ${this.previewPhotoUrl
        ? html`
            <div class="photo-modal-bg no-print" @click=${() => (this.previewPhotoUrl = "")}>
              <div class="photo-modal-box" @click=${(e: Event) => e.stopPropagation()}>
                <img src=${this.previewPhotoUrl} alt="Burkmärkning" />
                <button
                  type="button"
                  style="margin-top:10px;padding:6px 14px;border-radius:6px;border:none;background:#1e293b;color:#fff;font-weight:700;cursor:pointer;"
                  @click=${() => (this.previewPhotoUrl = "")}
                >
                  Stäng
                </button>
              </div>
            </div>
          `
        : ""}
    `;
  }
}
