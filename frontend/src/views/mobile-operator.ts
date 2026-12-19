import { LitElement, css, html, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  collection,
  doc,
  onSnapshot,
  query,
  Unsubscribe,
  where,
} from "firebase/firestore";
import { callFn, db } from "../firebase";
import { operatorSharedStyles } from "../styles/operator-styles";
import { faIcon } from "../utils/icons";
import { renderLidAvatar } from "../utils/lid-icons";
import {
  requestNotificationPermissionIfNeeded,
  triggerControlReminderAlert,
} from "../utils/control-timer";
import {
  BatchTelemetrySeries,
  buildDriveRecipeUrl,
  calculateLidChangeReminder,
  calculateQualityControlReminder,
  LineId,
  LineMachine,
  LineTelemetry,
  normalizeLidKey,
  PlannedOrder,
} from "../utils/operator-calculations";
import "../components/sub-line-telemetry-card";
import "./operator/shift-setup-wizard";
import "./operator/batch-start-modal";
import "./operator/batch-finish-modal";
import "./operator/control-modal";
import "./operator/stop-modal";
import "./operator/deviation-modal";
import "./operator/crew-edit-modal";
import "./operator/bom-info-modal";
import type { ShiftDeviationItem } from "./operator/deviation-modal";
import type { BomModalInput } from "./operator/bom-info-modal";

@customElement("mobile-operator")
export class MobileOperator extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      :host {
        display: block;
        color: var(--text-primary);
      }

      .sub-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        margin-bottom: 12px;
      }

      .shell {
        max-width: 1280px;
        width: 100%;
        margin: 0 auto;
        padding: 4px 0 24px;
        box-sizing: border-box;
      }

      .kpi-row {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
        margin-bottom: 14px;
      }

      @media (max-width: 900px) {
        .kpi-row {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      .kpi-card {
        background: var(--bg-card);
        border: 1px solid var(--border-color);
        border-radius: 12px;
        padding: 12px 14px;
        box-shadow: var(--shadow-sm);
        min-width: 0;
      }

      .kpi-label {
        font-size: 11px;
        font-weight: 700;
        color: var(--text-muted);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }

      .kpi-val {
        font-size: 20px;
        font-weight: 800;
        margin-top: 3px;
        word-break: break-word;
      }

      .reminder-stack {
        display: flex;
        flex-direction: column;
        gap: 10px;
        margin-bottom: 14px;
      }

      .reminder-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        flex-wrap: wrap;
        padding: 12px 16px;
        border-radius: 14px;
        border: 2px solid var(--border-color);
        background: var(--bg-card);
        box-shadow: var(--shadow-sm);
      }

      .reminder-banner.due {
        background: var(--status-danger-bg);
        border-color: var(--status-danger);
        animation: pulseBorder 1.8s ease-in-out infinite;
      }

      .reminder-banner.soon {
        background: var(--status-planned-bg);
        border-color: var(--status-planned);
      }

      .reminder-banner.ok {
        background: var(--brand-soft);
        border-color: var(--brand-primary);
      }

      .reminder-banner.lid-due {
        background: var(--status-planned-bg);
        border-color: #d97706;
        animation: pulseAmber 1.8s ease-in-out infinite;
      }

      .reminder-banner.lid-done {
        background: var(--status-active-bg);
        border-color: var(--status-active-border);
      }

      @keyframes pulseBorder {
        0%,
        100% {
          box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.25);
        }
        50% {
          box-shadow: 0 0 0 8px rgba(220, 38, 38, 0);
        }
      }

      @keyframes pulseAmber {
        0%,
        100% {
          box-shadow: 0 0 0 0 rgba(217, 119, 6, 0.28);
        }
        50% {
          box-shadow: 0 0 0 8px rgba(217, 119, 6, 0);
        }
      }

      .reminder-left {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
        flex: 1;
      }

      .reminder-icon {
        width: 40px;
        height: 40px;
        border-radius: 10px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 18px;
        flex-shrink: 0;
        background: var(--bg-card);
        border: 1px solid var(--border-color);
      }

      .lid-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 9px;
        border-radius: 8px;
        background: var(--bg-card);
        border: 1px solid var(--border-color);
        font-size: 12px;
        font-weight: 700;
      }

      .lid-change-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 700;
        background: var(--status-planned-bg);
        color: var(--status-planned);
        border: 1px solid var(--status-planned-border);
      }

      .main-grid {
        display: grid;
        grid-template-columns: 1.15fr 1fr;
        gap: 14px;
        align-items: start;
      }

      @media (max-width: 980px) {
        .main-grid {
          grid-template-columns: 1fr;
        }
      }

      .col-stack {
        display: flex;
        flex-direction: column;
        gap: 14px;
        min-width: 0;
      }

      .sequence-card {
        background: var(--bg-card);
        border: 1px solid var(--border-color);
        border-radius: 16px;
        box-shadow: var(--shadow-sm);
        overflow: hidden;
        min-width: 0;
      }

      .sequence-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 14px 18px;
        border-bottom: 1px solid var(--border-color);
        background: var(--bg-card);
      }

      .sequence-header h3 {
        margin: 0;
        font-size: 16px;
        font-weight: 800;
        color: var(--text-primary);
      }

      .sequence-body {
        padding: 14px 16px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .finished-viewport {
        position: relative;
        max-height: 152px;
        overflow-y: auto;
        display: flex;
        flex-direction: column-reverse;
        scrollbar-width: thin;
      }

      .finished-viewport.has-fade {
        -webkit-mask-image: linear-gradient(
          to bottom,
          rgba(0, 0, 0, 0.12) 0%,
          rgba(0, 0, 0, 0.65) 38%,
          #000000 85%
        );
        mask-image: linear-gradient(
          to bottom,
          rgba(0, 0, 0, 0.12) 0%,
          rgba(0, 0, 0, 0.65) 38%,
          #000000 85%
        );
      }

      .finished-stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .finished-row {
        border: 1px solid var(--border-color);
        border-radius: 12px;
        padding: 10px 14px;
        background: var(--bg-subtle);
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
      }

      .finished-title {
        font-weight: 700;
        font-size: 14px;
        color: var(--text-primary);
        line-height: 1.35;
      }

      .finished-sub {
        font-size: 12px;
        color: var(--text-muted);
        margin-top: 2px;
      }

      .finished-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 700;
        background: var(--status-done-bg);
        color: var(--status-done);
        border: 1px solid var(--status-done-border);
        white-space: nowrap;
        flex-shrink: 0;
      }

      .seq-divider-btn {
        background: transparent;
        border: none;
        color: var(--text-muted);
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 6px;
        font-family: inherit;
      }

      .seq-divider-btn:hover {
        color: var(--brand-primary);
        background: #f1f5f9;
      }

      .active-batch-banner {
        background: var(--status-active-bg);
        border: 2px solid var(--status-active);
        border-radius: 14px;
        padding: 15px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .active-progress-row {
        display: flex;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
        font-size: 13px;
      }

      .active-progress-track {
        flex: 1;
        min-width: 140px;
        height: 8px;
        background: var(--border-color);
        border-radius: 999px;
        overflow: hidden;
      }

      .active-progress-fill {
        height: 100%;
        background: var(--status-active);
        border-radius: 999px;
        transition: width 0.3s ease;
      }

      .idle-batch-slot {
        border: 1.5px dashed var(--border-color);
        border-radius: 12px;
        padding: 14px 16px;
        background: var(--bg-subtle);
        color: var(--text-muted);
        font-size: 13px;
        text-align: center;
      }

      .batch-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 2px;
      }

      .seq-footer {
        display: flex;
        justify-content: center;
        padding-top: 4px;
      }

      .section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 12px;
        flex-wrap: wrap;
      }

      .section-head h3 {
        margin: 0;
        font-size: 16px;
        font-weight: 800;
        display: inline-flex;
        align-items: center;
        gap: 7px;
      }

      .list-stack {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .order-row {
        border: 1.5px solid var(--border-color);
        border-radius: 12px;
        padding: 12px 14px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        background: var(--bg-card);
        flex-wrap: wrap;
      }

      .order-row.next-up {
        border-color: var(--brand-primary);
        background: var(--brand-soft);
      }

      .order-row.queued-locked {
        opacity: 0.85;
      }

      .queue-pos {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 8px 12px;
        border-radius: 8px;
        background: var(--status-done-bg);
        color: var(--text-muted);
        border: 1px solid var(--border-color);
        font-size: 12px;
        font-weight: 700;
        white-space: nowrap;
      }

      .row-actions {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }

      .info-icon-btn {
        width: 40px;
        height: 40px;
        padding: 0;
        border-radius: 10px;
        border: 1.5px solid var(--border-color);
        background: var(--bg-card);
        color: var(--brand-primary);
        font-size: 17px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: background 0.14s ease, border-color 0.14s ease;
        flex-shrink: 0;
      }

      .info-icon-btn:hover {
        background: var(--brand-soft);
        border-color: var(--brand-primary);
      }

      .info-icon-btn.sm {
        width: 32px;
        height: 32px;
        font-size: 14px;
        border-radius: 8px;
      }

      .play-icon-btn {
        width: 44px;
        height: 40px;
        padding: 0;
        border-radius: 10px;
        font-size: 15px;
        flex-shrink: 0;
      }

      .order-meta {
        flex: 1;
        min-width: 200px;
      }

      .progress-track {
        height: 6px;
        background: var(--border-color);
        border-radius: 999px;
        overflow: hidden;
        margin-top: 7px;
      }

      .progress-fill {
        height: 100%;
        background: var(--brand-primary);
        border-radius: 999px;
      }

      .log-item {
        border: 1px solid var(--border-color);
        border-radius: 10px;
        padding: 10px 12px;
        background: var(--bg-subtle);
        display: flex;
        flex-direction: column;
        gap: 5px;
        font-size: 13px;
      }

      .log-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }

      .toast {
        position: fixed;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%);
        background: #0f172a;
        color: #ffffff;
        padding: 12px 18px;
        border-radius: 10px;
        font-size: 14px;
        font-weight: 600;
        box-shadow: var(--shadow-lg);
        z-index: 1200;
        max-width: 92vw;
      }

      .crew-chip-list {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 12px;
      }

      .crew-chip {
        padding: 3px 8px;
        border-radius: 8px;
        background: var(--bg-subtle);
        border: 1px solid var(--border-color);
        color: var(--text-secondary);
        font-weight: 600;
      }
    `,
  ];

  @property({ type: String }) selectedLine: LineId = "B01";
  @property({ type: String }) userEmail = "";
  @property({ type: String }) userRole = "";
  @property({ type: String }) defaultSign = "";

  @state() private lineState: Record<string, any> | null = null;
  @state() private shiftDoc: Record<string, any> | null = null;
  @state() private activeBatch: Record<string, any> | null = null;
  @state() private shiftBatches: Array<Record<string, any>> = [];
  @state() private controls: Array<Record<string, any>> = [];
  @state() private stops: Array<Record<string, any>> = [];
  @state() private lineOrders: PlannedOrder[] = [];
  @state() private completedOrders: PlannedOrder[] = [];
  @state() private lidIcons: Record<string, string> = {};
  @state() private ordersWeek: number | null = null;
  @state() private machines: LineMachine[] = [];
  @state() private telemetry: LineTelemetry | null = null;
  @state() private telemetrySeries: BatchTelemetrySeries | null = null;

  @state() private loadingOrders = false;
  @state() private now = new Date();
  @state() private soundMuted = false;
  @state() private toastMsg = "";

  // Modaler
  @state() private startModalOpen = false;
  @state() private startModalOrder: PlannedOrder | null = null;
  @state() private finishModalOpen = false;
  @state() private finishModalHandover = false;
  @state() private controlModalOpen = false;
  @state() private editingControl: Record<string, any> | null = null;
  @state() private stopModalOpen = false;
  @state() private editingStop: Record<string, any> | null = null;
  @state() private stopModalAutoTriggered = false;
  @state() private deviationModalOpen = false;
  @state() private editingDeviation: ShiftDeviationItem | null = null;
  @state() private endShiftModalOpen = false;
  @state() private endingShift = false;
  @state() private endShiftError = "";
  @state() private crewModalOpen = false;
  @state() private bomModalTarget: BomModalInput | null = null;
  @state() private showAllPlanned = false;

  private unsubLine?: Unsubscribe;
  private unsubShift?: Unsubscribe;
  private unsubStops?: Unsubscribe;
  private unsubBatches?: Unsubscribe;
  private unsubActiveBatch?: Unsubscribe;
  private unsubControls?: Unsubscribe;
  private unsubTelemetry?: Unsubscribe;
  private unsubSeries?: Unsubscribe;
  private unsubPlanning?: Unsubscribe;
  private clockTimer?: number;
  private toastTimer?: number;
  private alertedDueKey = "";
  private promptedAutoStopIds = new Set<string>();

  connectedCallback(): void {
    super.connectedCallback();
    this.soundMuted = localStorage.getItem("substrum_control_muted") === "1";
    this.subscribeLine(this.selectedLine);
    this.clockTimer = window.setInterval(() => {
      this.now = new Date();
      this.checkControlReminderNotification();
    }, 10_000);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.cleanupSubscriptions();
    if (this.clockTimer !== undefined) clearInterval(this.clockTimer);
    if (this.toastTimer !== undefined) clearTimeout(this.toastTimer);
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has("selectedLine") && changed.get("selectedLine") !== undefined) {
      this.subscribeLine(this.selectedLine);
    }
  }

  private cleanupSubscriptions(): void {
    this.unsubLine?.();
    this.unsubShift?.();
    this.unsubStops?.();
    this.unsubBatches?.();
    this.unsubActiveBatch?.();
    this.unsubControls?.();
    this.unsubTelemetry?.();
    this.unsubSeries?.();
    this.unsubPlanning?.();
  }

  private subscribeLine(line: LineId): void {
    this.cleanupSubscriptions();
    this.lineState = null;
    this.shiftDoc = null;
    this.activeBatch = null;
    this.shiftBatches = [];
    this.controls = [];
    this.stops = [];
    this.telemetry = null;
    this.telemetrySeries = null;

    this.unsubLine = onSnapshot(doc(db, "lines", line), (snap) => {
      const prevShiftId = this.lineState?.activeShiftId ?? null;
      const prevBatchId = this.lineState?.activeBatchId ?? null;
      const data = snap.exists() ? snap.data() : {};
      this.lineState = data;

      const nextShiftId: string | null = data?.activeShiftId ?? null;
      const nextBatchId: string | null = data?.activeBatchId ?? null;

      if (nextShiftId !== prevShiftId) {
        this.subscribeShift(nextShiftId);
      }
      if (nextBatchId !== prevBatchId) {
        this.subscribeActiveBatch(nextBatchId);
        void this.loadLineOrders(line);
      }
    });

    this.unsubTelemetry = onSnapshot(doc(db, "linjestatus", line), (snap) => {
      this.telemetry = snap.exists() ? (snap.data() as LineTelemetry) : null;
    });

    // Realtidslyssning på Produktionsplaneringens publicering (så ändrad ordning slår igenom direkt i Batchsekvens)
    const nowDate = new Date();
    const tmpUtc = new Date(Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()));
    const dayNum = tmpUtc.getUTCDay() || 7;
    tmpUtc.setUTCDate(tmpUtc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmpUtc.getUTCFullYear(), 0, 1));
    const curWeek = Math.ceil(((tmpUtc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    let initialPlanSnap = true;
    this.unsubPlanning = onSnapshot(
      doc(db, "planering_live", `${tmpUtc.getUTCFullYear()}-${curWeek}`),
      () => {
        if (initialPlanSnap) {
          initialPlanSnap = false;
          return;
        }
        void this.loadLineOrders(line);
      }
    );

    void this.loadLineOrders(line);
    void this.loadLineMachines(line);
  }

  private subscribeShift(shiftId: string | null): void {
    this.unsubShift?.();
    this.unsubStops?.();
    this.unsubBatches?.();
    this.shiftDoc = null;
    this.stops = [];
    this.shiftBatches = [];

    if (!shiftId) return;

    this.unsubShift = onSnapshot(doc(db, "shifts", shiftId), (snap) => {
      this.shiftDoc = snap.exists() ? { id: snap.id, ...snap.data() } : null;
    });

    this.unsubStops = onSnapshot(
      collection(db, "shifts", shiftId, "stops"),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as Array<
          Record<string, any>
        >;
        list.sort((a, b) => {
          const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
          const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
          return tb - ta;
        });
        this.stops = list;

        // Auto-öppna Stopp-modalen vid nytt oklassificerat Node-RED auto-stopp
        const unclassified = list.find((s) => s.needsClassification);
        if (
          unclassified &&
          !this.stopModalOpen &&
          !this.promptedAutoStopIds.has(String(unclassified.id))
        ) {
          this.promptedAutoStopIds.add(String(unclassified.id));
          this.editingStop = unclassified;
          this.stopModalAutoTriggered = true;
          this.stopModalOpen = true;
        }
      }
    );

    const qBatches = query(collection(db, "batches"), where("shiftId", "==", shiftId));
    this.unsubBatches = onSnapshot(qBatches, (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as Array<
        Record<string, any>
      >;
      list.sort((a, b) => {
        const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
        const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
        return tb - ta;
      });
      this.shiftBatches = list;
    });
  }

  private subscribeActiveBatch(batchId: string | null): void {
    this.unsubActiveBatch?.();
    this.unsubControls?.();
    this.unsubSeries?.();
    this.activeBatch = null;
    this.controls = [];
    this.telemetrySeries = null;
    this.alertedDueKey = "";

    if (!batchId) return;

    requestNotificationPermissionIfNeeded();

    this.unsubActiveBatch = onSnapshot(doc(db, "batches", batchId), (snap) => {
      this.activeBatch = snap.exists() ? { id: snap.id, ...snap.data() } : null;
      this.checkControlReminderNotification();
    });

    this.unsubControls = onSnapshot(
      collection(db, "batches", batchId, "controls"),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as Array<
          Record<string, any>
        >;
        list.sort((a, b) => {
          const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
          const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
          return tb - ta;
        });
        this.controls = list;
        this.checkControlReminderNotification();
      }
    );

    this.unsubSeries = onSnapshot(doc(db, "telemetri_serier", batchId), (snap) => {
      this.telemetrySeries = snap.exists() ? (snap.data() as BatchTelemetrySeries) : null;
    });
  }

  private checkControlReminderNotification(): void {
    if (!this.activeBatch) return;
    const rem = calculateQualityControlReminder({
      batch: this.activeBatch,
      controls: this.controls,
      now: this.now,
    });
    if (rem.status === "due") {
      const key = `${this.activeBatch.id}_${rem.controlNumber}`;
      if (this.alertedDueKey !== key) {
        this.alertedDueKey = key;
        if (!this.soundMuted) {
          triggerControlReminderAlert(
            String(this.activeBatch.batchId || ""),
            rem.controlNumber,
            rem.nextDueTime
          );
        }
      }
    }
  }

  private toggleSoundMuted(): void {
    this.soundMuted = !this.soundMuted;
    localStorage.setItem("substrum_control_muted", this.soundMuted ? "1" : "0");
    this.showToast(
      this.soundMuted
        ? "Ljudpåminnelser för timkontroll avstängda."
        : "Ljudpåminnelser för timkontroll aktiverade."
    );
  }

  private async loadLineOrders(line: LineId): Promise<void> {
    this.loadingOrders = true;
    try {
      const res = await callFn<{
        ok: boolean;
        week?: number;
        year?: number;
        orders: PlannedOrder[];
        completedOrders?: PlannedOrder[];
        lidIcons?: Record<string, string>;
      }>("getLineOrders", {
        line,
        includeCompleted: true,
      });
      this.ordersWeek = typeof res.week === "number" ? res.week : null;
      this.lineOrders = res.orders ?? [];
      this.completedOrders = res.completedOrders ?? [];
      if (res.lidIcons) this.lidIcons = res.lidIcons;
    } catch (err) {
      console.error("Kunde inte hämta linjeordrar:", err);
      this.lineOrders = [];
      this.completedOrders = [];
    } finally {
      this.loadingOrders = false;
    }
  }

  private async loadLineMachines(line: LineId): Promise<void> {
    try {
      const res = await callFn<{ ok: boolean; machines: LineMachine[] }>("getLineMachines", {
        line,
      });
      this.machines = res.machines ?? [];
    } catch {
      this.machines = [];
    }
  }

  private handleLineSelect(next: LineId): void {
    if (this.activeBatch) return;
    this.dispatchEvent(
      new CustomEvent("line-change", {
        detail: { line: next },
        bubbles: true,
        composed: true,
      })
    );
    this.subscribeLine(next);
  }

  private showToast(msg: string): void {
    this.toastMsg = msg;
    if (this.toastTimer !== undefined) clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastMsg = "";
    }, 4000);
  }

  private openedRecipeBancoArts = new Set<string>();

  private async markProductSheetOk(
    batchDocId: string,
    opts?: { force?: boolean; silent?: boolean }
  ): Promise<void> {
    if (!batchDocId) return;
    if (
      !opts?.force &&
      this.activeBatch?.id === batchDocId &&
      this.activeBatch?.startupChecks?.productSheet === "OK"
    ) {
      return;
    }
    try {
      await callFn("updateBatchReport", {
        batchDocId,
        startupChecks: { productSheet: "OK" },
      });
      if (!opts?.silent) {
        this.showToast("Kontroll Produktblad satt till OK i KVA-03-01.");
      }
    } catch (err: any) {
      if (!opts?.silent) {
        this.showToast(err?.message ?? "Kunde inte uppdatera Kontroll Produktblad.");
      }
    }
  }

  private async handleToggleLidAcknowledged(ack: boolean): Promise<void> {
    if (!this.activeBatch?.id) return;
    try {
      await callFn("updateBatchReport", {
        batchDocId: this.activeBatch.id,
        lidChangeAcknowledged: ack,
      });
      this.showToast(
        ack ? "Lockbyte kvitterat som utfört!" : "Lockbytespåminnelse återaktiverad."
      );
    } catch (err: any) {
      this.showToast(err?.message ?? "Kunde inte uppdatera lockbyte.");
    }
  }

  private async handleCloseActiveStop(stop: Record<string, any>): Promise<void> {
    if (!this.shiftDoc?.id) return;
    try {
      if (this.lineState?.activeStop?.id === stop.id) {
        await callFn("endStop", { line: this.selectedLine });
      } else {
        const now = new Date();
        const hm = `${String(now.getHours()).padStart(2, "0")}:${String(
          now.getMinutes()
        ).padStart(2, "0")}`;
        await callFn("saveStop", {
          line: this.selectedLine,
          shiftId: this.shiftDoc.id,
          stopId: stop.id,
          stop: hm,
        });
      }
      this.showToast("Stopp avslutat!");
    } catch (err: any) {
      this.showToast(err?.message ?? "Kunde inte avsluta stoppet.");
    }
  }

  private async handleEndShift(): Promise<void> {
    if (this.activeBatch) return;
    this.endingShift = true;
    this.endShiftError = "";
    try {
      const res = await callFn<{ ok: boolean; flushedStops?: number }>("endShift", {
        line: this.selectedLine,
      });
      this.endShiftModalOpen = false;
      this.showToast(
        `Skift avslutat och ${res.flushedStops ?? 0} stopp sparade i Firestore.`
      );
    } catch (err: any) {
      this.endShiftError = err?.message ?? "Kunde inte avsluta skiftet.";
    } finally {
      this.endingShift = false;
    }
  }

  private get latestFinishedBatchStopTime(): string {
    let latest = "";
    for (const b of this.shiftBatches) {
      if (b.finished && b.stopTime && String(b.stopTime) > latest) {
        latest = String(b.stopTime);
      }
    }
    return latest;
  }

  private renderSubBar() {
    if (!this.shiftDoc) return nothing;
    return html`
      <div class="sub-bar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="badge badge-active">
            ${faIcon("industry")}
            ${this.shiftDoc.shiftRef || `${this.selectedLine} ${this.shiftDoc.shift}`}
          </span>
          ${this.activeBatch
            ? html`
                <span class="badge badge-info">
                  ${faIcon("lock")} Batch ${this.activeBatch.batchId}
                </span>
              `
            : nothing}
        </div>
        <button
          type="button"
          class="btn btn-sm btn-secondary"
          title=${this.soundMuted ? "Aktivera timkontroll-ljud" : "Stäng av timkontroll-ljud"}
          @click=${() => this.toggleSoundMuted()}
        >
          ${faIcon(this.soundMuted ? "volumeXmark" : "volumeHigh")}
          ${this.soundMuted ? "Ljud av" : "Timkontroll-ljud på"}
        </button>
      </div>
    `;
  }

  private renderDashboard() {
    const shift = this.shiftDoc!;
    const line = this.selectedLine;
    const activeBatch = this.activeBatch;
    const finishedBatches = this.shiftBatches.filter((b) => b.finished);
    const deviations: ShiftDeviationItem[] = Array.isArray(shift.avvikelser)
      ? shift.avvikelser
      : [];

    const totalProduced = this.shiftBatches.reduce((sum, b) => {
      const sc = Number(b.startCount ?? 0);
      const ec = Number(b.stopCount ?? b.orderResult ?? 0);
      if (ec > sc) return sum + (ec - sc);
      return sum + Math.max(0, Number(b.orderResult ?? 0));
    }, 0);

    const totalStopMinutes = this.stops.reduce(
      (sum, s) => sum + Math.max(0, Number(s.durationMin ?? 0)),
      0
    );

    const activeOrder = activeBatch
      ? this.lineOrders.find((o) => o.id === activeBatch.orderId)
      : undefined;

    // Nästa planerade order på samma linje (för 8 000-burkars lockbytespåminnelse)
    const nextOrder = activeBatch
      ? this.lineOrders.find(
          (o) => o.id !== activeBatch.orderId && o.Status !== "Klar"
        )
      : undefined;

    const unclassifiedStop = this.stops.find((s) => s.needsClassification);

    const qcReminder = activeBatch
      ? calculateQualityControlReminder({
          batch: activeBatch,
          controls: this.controls,
          now: this.now,
        })
      : null;

    const lidReminder = activeBatch
      ? calculateLidChangeReminder({
          activeBatch,
          activeOrder,
          nextOrder,
          batchControls: this.controls,
          liveUnitsCount: this.telemetry?.unitsCount,
        })
      : null;

    const brixNominalRaw = activeBatch?.receptBomSnapshot?.Brix_Nominal;
    const brixNominal =
      brixNominalRaw !== undefined &&
      brixNominalRaw !== null &&
      !Number.isNaN(Number(brixNominalRaw))
        ? Number(brixNominalRaw)
        : undefined;

    const activeRecipeUrl = buildDriveRecipeUrl(
      activeBatch?.receptBomSnapshot?.Recepie_file || activeOrder?.Recepie_file
    );

    const liveEditingStop = this.editingStop
      ? this.stops.find((s) => s.id === this.editingStop?.id) || this.editingStop
      : null;

    const crewEntries = [
      shift.bemanning?.p01 ? `P01: ${shift.bemanning.p01}` : "",
      shift.bemanning?.p02 ? `P02: ${shift.bemanning.p02}` : "",
      shift.bemanning?.p03 ? `P03: ${shift.bemanning.p03}` : "",
      shift.bemanning?.p04 ? `P04: ${shift.bemanning.p04}` : "",
      shift.bemanning?.warehouse ? `Truck: ${shift.bemanning.warehouse}` : "",
      shift.bemanning?.mixer ? `Blandare: ${shift.bemanning.mixer}` : "",
    ].filter(Boolean);

    const lineDisplayName =
      line === "B01"
        ? "B01 (Burk 1)"
        : line === "B02"
          ? "B02 (Burk 2)"
          : "P01 (PET 1)";

    // Slutförd sekvens (Produktionsplaneringens Klar-ordrar + skiftets utförda batcher i kronologisk ordning)
    const finishedChrono = [...finishedBatches].reverse();
    const finishedOrderIds = new Set(
      finishedChrono.map((b) => String(b.orderId || "")).filter(Boolean)
    );
    const completedHistoryItems: Array<{
      key: string;
      title: string;
      sub: string;
      pill: string;
      bomTarget: BomModalInput | null;
    }> = [];

    for (const co of this.completedOrders) {
      if (finishedOrderIds.has(co.id)) continue;
      const prod = Number(co.Result ?? co.Amount ?? 0);
      completedHistoryItems.push({
        key: `ord_${co.id}`,
        title: `${co.Banco_Art ? `${co.Banco_Art} – ` : ""}${co.Name}`,
        sub: `${co.Week ? `V.${co.Week}` : "Utförd"}${prod > 0 ? ` · ${prod.toLocaleString("sv-SE")} st` : ""}`,
        pill: prod > 0 ? `Utförd · ${prod.toLocaleString("sv-SE")} st` : "Utförd",
        bomTarget: co.Banco_Art
          ? {
              bancoArt: String(co.Banco_Art),
              name: co.Name,
              productType: co.Product_Type,
              comment: co.comment,
              bom: co,
            }
          : null,
      });
    }
    for (const b of finishedChrono) {
      const sc = Number(b.startCount ?? 0);
      const ec = Number(b.stopCount ?? 0);
      const prod = ec > sc ? ec - sc : Number(b.orderResult ?? 0);
      completedHistoryItems.push({
        key: `bat_${b.id}`,
        title: `${b.batchId} – ${b.bancoArt ?? ""} ${b.name}`,
        sub: `${b.startTime || "–"}–${b.stopTime || "–"}${prod > 0 ? ` · ${prod.toLocaleString("sv-SE")} st` : ""}`,
        pill: b.handoverToNextShift
          ? "Överlämnad"
          : prod > 0
            ? `Utförd · ${prod.toLocaleString("sv-SE")} st`
            : "Utförd",
        bomTarget: b.bancoArt
          ? {
              bancoArt: String(b.bancoArt),
              name: String(b.name || ""),
              productType: b.productType ?? null,
              comment: b.comment ?? null,
              bom: b.receptBomSnapshot ?? null,
            }
          : null,
      });
    }

    const canManualBatch = this.userRole === "admin" || this.userRole === "planner";

    // Kommande planerade ordrar (exkludera den order som redan körs i aktiv batch)
    const queuedOrders = this.lineOrders.filter((o) => o.id !== activeBatch?.orderId);
    const visibleQueued = this.showAllPlanned ? queuedOrders : queuedOrders.slice(0, 3);
    const hiddenQueuedCount = Math.max(0, queuedOrders.length - visibleQueued.length);

    // Live framsteg för aktiv batch
    const activeTargetAmount = Number(
      activeOrder?.Amount ?? activeBatch?.orderAmount ?? 0
    );
    const maxControlCount = this.controls.reduce(
      (max, c) => Math.max(max, Number(c.curAmount) || 0),
      0
    );
    const activeCurrentProduced = activeBatch
      ? Math.max(
          Number(activeOrder?.Result || 0),
          Number(activeBatch.orderResult || 0),
          maxControlCount,
          typeof this.telemetry?.unitsCount === "number" ? this.telemetry.unitsCount : 0
        )
      : 0;
    const activePct =
      activeTargetAmount > 0
        ? Math.min(100, Math.round((activeCurrentProduced / activeTargetAmount) * 100))
        : 0;

    return html`
      <!-- SMART PÅMINNELSESTACK -->
      <div class="reminder-stack">
        ${unclassifiedStop
          ? html`
              <div class="reminder-banner due">
                <div class="reminder-left">
                  <div class="reminder-icon" style="color:var(--status-danger);">
                    ${faIcon("circleStop")}
                  </div>
                  <div>
                    <strong style="color:var(--status-danger);">
                      Stillestånd ≥ 2 min sedan kl ${unclassifiedStop.start} saknar anledning!
                    </strong>
                    <div class="muted">
                      Registrerat automatiskt från Node-RED · Komplettera maskin och stopporsak.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  class="btn btn-danger"
                  @click=${() => {
                    this.editingStop = unclassifiedStop;
                    this.stopModalAutoTriggered = true;
                    this.stopModalOpen = true;
                  }}
                >
                  ${faIcon("penToSquare")} Ange anledning nu
                </button>
              </div>
            `
          : nothing}

        ${qcReminder
          ? html`
              <div class="reminder-banner ${qcReminder.status}">
                <div class="reminder-left">
                  <div
                    class="reminder-icon"
                    style="color:${qcReminder.status === "due"
                      ? "var(--status-danger)"
                      : qcReminder.status === "soon"
                        ? "var(--status-planned)"
                        : "var(--brand-primary)"};"
                  >
                    ${faIcon("flask")}
                  </div>
                  <div>
                    <strong>
                      ${qcReminder.isInitialCheck
                        ? "Startkontroll #1 krävs direkt vid batchstart!"
                        : qcReminder.status === "due"
                          ? `Timkontroll #${qcReminder.controlNumber} ska utföras nu${
                              qcReminder.overdueMinutes > 0
                                ? ` (${qcReminder.overdueMinutes} min sen)`
                                : ""
                            }`
                          : qcReminder.status === "soon"
                            ? `Timkontroll #${qcReminder.controlNumber} om ${qcReminder.minutesUntilDue} min (kl ${qcReminder.nextDueTime})`
                            : `Nästa timkontroll #${qcReminder.controlNumber}: kl ${qcReminder.nextDueTime} (om ${qcReminder.minutesUntilDue} min)`}
                    </strong>
                    <div class="muted">
                      Batch ${activeBatch?.batchId} · ${this.controls.length} utförda kontroller
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  class="btn ${qcReminder.status === "due" ? "btn-danger" : "btn-primary"}"
                  @click=${() => {
                    this.editingControl = null;
                    this.controlModalOpen = true;
                  }}
                >
                  ${faIcon("plus")} Gör kontroll nu
                </button>
              </div>
            `
          : nothing}

        ${lidReminder && lidReminder.status !== "none"
          ? html`
              <div
                class="reminder-banner ${lidReminder.status === "due"
                  ? "lid-due"
                  : lidReminder.status === "acknowledged"
                    ? "lid-done"
                    : "ok"}"
              >
                <div class="reminder-left">
                  <div
                    class="reminder-icon"
                    style="color:${lidReminder.status === "due"
                      ? "#d97706"
                      : lidReminder.status === "acknowledged"
                        ? "var(--status-active)"
                        : "var(--brand-primary)"};"
                  >
                    ${faIcon(lidReminder.status === "acknowledged" ? "circleCheck" : "arrowsRotate")}
                  </div>
                  <div>
                    <strong>
                      ${lidReminder.status === "due"
                        ? `LOCKBYTE NU! Endast ${lidReminder.remainingCans.toLocaleString("sv-SE")} burkar kvar av batchen`
                        : lidReminder.status === "acknowledged"
                          ? "Lockbyte utfört inför nästa order"
                          : `Kommande lockbyte vid ca ${lidReminder.changeAtCount.toLocaleString("sv-SE")} burkar (8 000 före slut)`}
                    </strong>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;">
                      <span class="lid-chip" style="display:inline-flex;align-items:center;gap:6px;">
                        ${renderLidAvatar(lidReminder.currentLid, this.lidIcons, 32)}
                        <span>${lidReminder.currentLid}</span>
                      </span>
                      ${faIcon("arrowRight", { size: "0.9em" })}
                      <span
                        class="lid-chip"
                        style="display:inline-flex;align-items:center;gap:6px;border-color:#d97706;background:#fffbeb;color:#78350f;font-weight:700;"
                      >
                        ${renderLidAvatar(lidReminder.nextLid, this.lidIcons, 32, true)}
                        <span>${lidReminder.nextLid}</span>
                      </span>
                      <span class="muted">
                        Nästa: ${lidReminder.nextOrder?.Banco_Art ?? ""} ${lidReminder.nextOrder?.Name ?? ""}
                      </span>
                    </div>
                  </div>
                </div>
                ${lidReminder.status === "acknowledged"
                  ? html`
                      <button
                        type="button"
                        class="btn btn-sm btn-secondary"
                        @click=${() => void this.handleToggleLidAcknowledged(false)}
                      >
                        ${faIcon("rotateLeft")} Ångra
                      </button>
                    `
                  : html`
                      <button
                        type="button"
                        class="btn ${lidReminder.status === "due" ? "btn-success" : "btn-secondary"}"
                        @click=${() => void this.handleToggleLidAcknowledged(true)}
                      >
                        ${faIcon("check")} Lockbyte utfört
                      </button>
                    `}
              </div>
            `
          : nothing}
      </div>

      <!-- 4-KORTS KPI-RAD -->
      <div class="kpi-row">
        <div class="kpi-card">
          <div class="kpi-label">Aktivt skift</div>
          <div class="kpi-val">${line} · ${shift.shift}</div>
          <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
            <button
              type="button"
              class="btn btn-sm btn-danger"
              @click=${() => {
                this.endShiftError = "";
                this.endShiftModalOpen = true;
              }}
            >
              ${faIcon("flagCheckered")} Avsluta skift
            </button>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Aktiv batch</div>
          <div class="kpi-val" style="font-size:17px;">
            ${activeBatch ? activeBatch.batchId : "Ingen aktiv"}
          </div>
          <div class="muted">
            ${activeBatch
              ? `${activeBatch.bancoArt ?? ""} · Start ${activeBatch.startTime || "–"}`
              : "Välj order nedan för att starta"}
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Producerat (skiftet)</div>
          <div class="kpi-val">${totalProduced.toLocaleString("sv-SE")} st</div>
          <div class="muted">${this.shiftBatches.length} batch(er) på skiftet</div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Stopptid & Avvikelser</div>
          <div class="kpi-val">${totalStopMinutes} min</div>
          <div class="muted">
            ${this.stops.length} stopp · ${deviations.length} avvikelse(r)
          </div>
        </div>
      </div>

      <!-- BEMANNINGSCHIPS (KOMPAKT ÖVERBLICK) -->
      <div class="card" style="margin-bottom:14px;padding:10px 14px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div class="crew-chip-list">
            <span style="font-weight:700;color:var(--text-primary);display:inline-flex;align-items:center;gap:5px;">
              ${faIcon("users")} Bemanning:
            </span>
            ${crewEntries.length > 0
              ? crewEntries.map((c) => html`<span class="crew-chip">${c}</span>`)
              : html`<span class="muted">Ingen bemanning angiven</span>`}
            ${shift.bemanning?.absent
              ? html`<span class="badge badge-danger">Frånvarande: ${shift.bemanning.absent}</span>`
              : nothing}
          </div>
          <button
            type="button"
            class="btn btn-sm btn-secondary"
            @click=${() => (this.crewModalOpen = true)}
          >
            ${faIcon("penToSquare")} Ändra övrig personal
          </button>
        </div>
      </div>

      <!-- LIVE NODE-RED TELEMETRI -->
      <sub-line-telemetry-card
        .line=${line}
        .activeBatch=${activeBatch}
        .brixNominal=${brixNominal}
        .telemetry=${this.telemetry}
        .series=${this.telemetrySeries}
      ></sub-line-telemetry-card>

      <!-- HUVUDGRID: VÄNSTER (BATCH & ORDRAR) / HÖGER (KONTROLLER, STOPP, AVVIKELSER) -->
      <div class="main-grid">
        <!-- VÄNSTER KOLUMN: KONSOLIDERAD BATCHSEKVENS -->
        <div class="col-stack">
          <div class="sequence-card">
            <div class="sequence-header">
              <h3>
                ${lineDisplayName} · Batchsekvens${this.ordersWeek ? ` · V.${this.ordersWeek}` : ""}
              </h3>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button
                  type="button"
                  class="btn btn-sm btn-secondary"
                  ?disabled=${this.loadingOrders}
                  @click=${() => void this.loadLineOrders(line)}
                >
                  ${faIcon("arrowsRotate")} Uppdatera
                </button>
                ${canManualBatch
                  ? html`
                      <button
                        type="button"
                        class="btn btn-sm btn-secondary"
                        ?disabled=${Boolean(activeBatch)}
                        @click=${() => {
                          this.startModalOrder = null;
                          this.startModalOpen = true;
                        }}
                      >
                        ${faIcon("plus")} Manuell batch
                      </button>
                    `
                  : nothing}
              </div>
            </div>

            <div class="sequence-body">
              <!-- 1. UTFÖRDA BATCHER / ORDRAR (GLIDER UPP & FADAR UT I ÖVERKANT) -->
              ${completedHistoryItems.length > 0
                ? html`
                    <div
                      class="finished-viewport ${completedHistoryItems.length >= 2 ? "has-fade" : ""}"
                    >
                      <div class="finished-stack">
                        ${completedHistoryItems.map(
                          (item) => html`
                            <div class="finished-row">
                              <div style="min-width:0;">
                                <div class="finished-title">${item.title}</div>
                                <div class="finished-sub">${item.sub}</div>
                              </div>
                              <div class="row-actions">
                                ${item.bomTarget
                                  ? html`
                                      <button
                                        type="button"
                                        class="info-icon-btn sm"
                                        title="Visa BOM & recept"
                                        aria-label="Visa BOM & recept"
                                        @click=${() => (this.bomModalTarget = item.bomTarget)}
                                      >
                                        ${faIcon("circleInfo")}
                                      </button>
                                    `
                                  : nothing}
                                <span class="finished-pill">
                                  ${faIcon("check")} ${item.pill}
                                </span>
                              </div>
                            </div>
                          `
                        )}
                      </div>
                    </div>
                  `
                : nothing}

              <!-- 2. AKTIV BATCH (FOKUSKORT I MITTEN) -->
              ${activeBatch
                ? html`
                    <div class="active-batch-banner">
                      <div
                        style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;"
                      >
                        <div style="min-width:0;flex:1;">
                          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <span class="badge badge-active">
                              ${faIcon("play")} Aktiv batch
                            </span>
                            <span
                              style="font-size:12px;font-weight:800;letter-spacing:0.04em;color:var(--status-active);"
                            >
                              PÅGÅENDE
                            </span>
                          </div>

                          <h3 style="margin:7px 0 3px;font-size:17px;line-height:1.3;">
                            ${activeBatch.batchId} – ${activeBatch.bancoArt ?? ""} ${activeBatch.name}
                          </h3>

                          <div class="muted">
                            Start: <strong>${activeBatch.startTime || "–"}</strong> · Bäst före:
                            <strong>${activeBatch.bb || "–"}</strong> · Lock:
                            <strong>${activeBatch.receptBomSnapshot?.Lid || "–"}</strong>
                            ${activeBatch.lidBatchNo ? ` (Lockbatch: ${activeBatch.lidBatchNo})` : ""}
                          </div>

                          ${activeBatch.receptBomSnapshot
                            ? html`
                                <div class="muted" style="margin-top:3px;">
                                  Riktvärden: Brix
                                  <strong>${activeBatch.receptBomSnapshot.Brix_Nominal ?? "–"}</strong>
                                  | CO2
                                  <strong>${activeBatch.receptBomSnapshot.co2_Nominal ?? "–"}</strong>
                                  g/l | Pastör
                                  <strong>${activeBatch.receptBomSnapshot.Pasteur_Temp ?? "–"}</strong>
                                  °C
                                </div>
                              `
                            : nothing}
                        </div>

                        <div class="row-actions">
                          ${activeBatch.bancoArt
                            ? html`
                                <button
                                  type="button"
                                  class="info-icon-btn"
                                  title="Visa hela BOM & recept"
                                  aria-label="Visa BOM & recept"
                                  @click=${() =>
                                    (this.bomModalTarget = {
                                      bancoArt: String(activeBatch.bancoArt),
                                      name: String(activeBatch.name || ""),
                                      productType: activeBatch.productType ?? null,
                                      comment: activeBatch.comment ?? activeOrder?.comment ?? null,
                                      bom: activeBatch.receptBomSnapshot ?? activeOrder ?? null,
                                    })}
                                >
                                  ${faIcon("circleInfo")}
                                </button>
                              `
                            : nothing}
                          ${activeRecipeUrl
                            ? html`
                                <a
                                  href=${activeRecipeUrl}
                                  target="_blank"
                                  rel="noopener"
                                  class="btn btn-sm btn-secondary"
                                  title=${activeBatch.startupChecks?.productSheet === "OK"
                                    ? "Produktblad kontrollerat (OK i KVA-03-01)"
                                    : "Öppna recept-PDF (sätter Kontroll Produktblad till OK)"}
                                  @click=${() => void this.markProductSheetOk(activeBatch.id)}
                                >
                                  ${activeBatch.startupChecks?.productSheet === "OK"
                                    ? faIcon("check", { color: "#16a34a" })
                                    : faIcon("filePdf")}
                                  Recept-PDF
                                </a>
                              `
                            : nothing}
                        </div>
                      </div>

                      ${activeTargetAmount > 0
                        ? html`
                            <div class="active-progress-row">
                              <span>
                                Antal:
                                <strong>
                                  ${activeCurrentProduced.toLocaleString("sv-SE")} /
                                  ${activeTargetAmount.toLocaleString("sv-SE")} st
                                </strong>
                                (${activePct}%)
                              </span>
                              <div class="active-progress-track">
                                <div
                                  class="active-progress-fill"
                                  style="width:${activePct}%;"
                                ></div>
                              </div>
                            </div>
                          `
                        : nothing}

                      <div class="batch-actions">
                        <button
                          type="button"
                          class="btn btn-primary"
                          @click=${() => {
                            this.editingControl = null;
                            this.controlModalOpen = true;
                          }}
                        >
                          ${faIcon("flask")} Kontroll
                        </button>
                        <button
                          type="button"
                          class="btn btn-danger"
                          @click=${() => {
                            this.editingStop = null;
                            this.stopModalAutoTriggered = false;
                            this.stopModalOpen = true;
                          }}
                        >
                          ${faIcon("circleStop")} Stopp
                        </button>
                        <button
                          type="button"
                          class="btn btn-secondary"
                          @click=${() => {
                            this.editingDeviation = null;
                            this.deviationModalOpen = true;
                          }}
                        >
                          ${faIcon("warning")} Avvikelse
                        </button>
                        <button
                          type="button"
                          class="btn btn-secondary"
                          @click=${() => {
                            this.finishModalHandover = true;
                            this.finishModalOpen = true;
                          }}
                        >
                          ${faIcon("arrowsRotate")} Överlämna
                        </button>
                        <button
                          type="button"
                          class="btn btn-success"
                          @click=${() => {
                            this.finishModalHandover = false;
                            this.finishModalOpen = true;
                          }}
                        >
                          ${faIcon("check")} Slutför batch
                        </button>
                      </div>
                    </div>
                  `
                : html`
                    <div class="idle-batch-slot">
                      Ingen aktiv batch just nu – tryck <strong>Starta</strong> på nästa order i kön nedan.
                    </div>
                  `}

              <!-- 3. PLANERADE ORDRAR I KÖ -->
              ${this.loadingOrders
                ? html`<div class="muted" style="padding:8px 4px;">Hämtar planerade ordrar från stage_produktion...</div>`
                : queuedOrders.length === 0
                  ? html`
                      <div class="muted" style="padding:6px 4px;">
                        Inga fler planerade ordrar i kö för ${line}. Använd "Manuell batch" vid behov.
                      </div>
                    `
                  : html`
                      <div class="list-stack">
                        ${visibleQueued.map((o, idx) => {
                          const amount = Number(o.Amount ?? 0);
                          const result = Number(o.Result ?? 0);
                          const pct =
                            amount > 0 ? Math.min(100, Math.round((result / amount) * 100)) : 0;

                          const prevLid =
                            idx === 0
                              ? String(activeBatch?.receptBomSnapshot?.Lid || "")
                              : String(queuedOrders[idx - 1]?.Lid || "");
                          const requiresLidChange = Boolean(
                            prevLid &&
                              o.Lid &&
                              normalizeLidKey(prevLid) !== normalizeLidKey(o.Lid)
                          );

                          const isNextInQueue = idx === 0;
                          const statusLabel = isNextInQueue
                            ? `${o.Status || "Planerad"} (Nästa)`
                            : o.Status || "Planerad";

                          return html`
                            <div class="order-row ${isNextInQueue ? "next-up" : "queued-locked"}">
                              <div class="order-meta">
                                <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                                  <strong style="font-size:14px;">
                                    ${o.Banco_Art ? `${o.Banco_Art} – ` : ""}${o.Name}
                                  </strong>
                                  <span
                                    class="badge ${isNextInQueue
                                      ? "badge-info"
                                      : o.Status === "Pågående"
                                        ? "badge-info"
                                        : "badge-done"}"
                                  >
                                    ${statusLabel}
                                  </span>
                                  ${requiresLidChange
                                    ? html`
                                        <span
                                          class="lid-change-badge"
                                          title="Lockbyte från ${prevLid} till ${o.Lid}"
                                        >
                                          ${faIcon("arrowsRotate")} Lockbyte
                                        </span>
                                      `
                                    : nothing}
                                </div>
                                <div class="muted" style="margin-top:3px;">
                                  Antal:
                                  <strong>
                                    ${result.toLocaleString("sv-SE")} /
                                    ${amount.toLocaleString("sv-SE")}
                                  </strong>
                                  (${pct}%)
                                  ${o.Lid
                                    ? html` ·
                                        <span style="display:inline-flex;align-items:center;gap:4px;vertical-align:middle;">
                                          Lock: ${renderLidAvatar(o.Lid, this.lidIcons, 20, requiresLidChange)}
                                          <strong>${o.Lid}</strong>
                                        </span>`
                                    : nothing}
                                  ${o.Week ? ` · V.${o.Week}` : ""}
                                </div>
                                ${o.comment
                                  ? html`<div class="muted" style="font-style:italic;margin-top:2px;">
                                      "${o.comment}"
                                    </div>`
                                  : nothing}
                                ${amount > 0
                                  ? html`
                                      <div class="progress-track">
                                        <div class="progress-fill" style="width:${pct}%;"></div>
                                      </div>
                                    `
                                  : nothing}
                              </div>

                              <div class="row-actions">
                                ${o.Banco_Art
                                  ? html`
                                      <button
                                        type="button"
                                        class="info-icon-btn"
                                        title="Visa hela BOM & recept"
                                        aria-label="Visa BOM & recept"
                                        @click=${() =>
                                          (this.bomModalTarget = {
                                            bancoArt: String(o.Banco_Art),
                                            name: o.Name,
                                            productType: o.Product_Type,
                                            comment: o.comment,
                                            bom: o,
                                          })}
                                      >
                                        ${faIcon("circleInfo")}
                                      </button>
                                    `
                                  : nothing}
                                ${isNextInQueue
                                  ? html`
                                      <button
                                        type="button"
                                        class="btn btn-primary play-icon-btn"
                                        ?disabled=${Boolean(activeBatch)}
                                        aria-label="Starta nästa batch"
                                        title=${activeBatch
                                          ? "Slutför aktiv batch innan nästa i sekvensen kan startas"
                                          : "Starta nästa batch i sekvensen"}
                                        @click=${() => {
                                          this.startModalOrder = o;
                                          this.startModalOpen = true;
                                        }}
                                      >
                                        ${faIcon("play")}
                                      </button>
                                    `
                                  : html`
                                      <span
                                        class="queue-pos"
                                        title="Körs i den ordning som satts i Produktionsplaneringen"
                                      >
                                        ${faIcon("lock", { size: "0.85em" })} I kö (#${idx + 1})
                                      </span>
                                    `}
                              </div>
                            </div>
                          `;
                        })}
                      </div>

                      ${hiddenQueuedCount > 0 || this.showAllPlanned
                        ? html`
                            <div class="seq-footer">
                              <button
                                type="button"
                                class="seq-divider-btn"
                                @click=${() => (this.showAllPlanned = !this.showAllPlanned)}
                              >
                                ${faIcon(this.showAllPlanned ? "arrowUp" : "arrowDown")}
                                ${this.showAllPlanned
                                  ? "Visa färre ordrar"
                                  : `Planerade ordrar i kö (${hiddenQueuedCount} st till)`}
                              </button>
                            </div>
                          `
                        : nothing}
                    `}
            </div>
          </div>
        </div>

        <!-- HÖGER KOLUMN: KONTROLLER, STOPP, AVVIKELSER -->
        <div class="col-stack">
          <div class="card">
            <div class="section-head">
              <h3>
                ${faIcon("flask")} Kvalitetskontroller
                ${activeBatch ? `(${activeBatch.batchId})` : ""}
              </h3>
              <button
                type="button"
                class="btn btn-sm btn-primary"
                ?disabled=${!activeBatch}
                @click=${() => {
                  this.editingControl = null;
                  this.controlModalOpen = true;
                }}
              >
                ${faIcon("plus")} Ny kontroll
              </button>
            </div>

            ${this.controls.length === 0
              ? html`<div class="muted">Inga stickprovskontroller registrerade på aktiv batch än.</div>`
              : html`
                  <div class="list-stack">
                    ${this.controls.map(
                      (c) => html`
                        <div class="log-item">
                          <div class="log-top">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <strong>
                                ${c.time || "–"} ·
                                ${Number(c.curAmount ?? 0).toLocaleString("sv-SE")} burk
                              </strong>
                              ${c.markingCheck === true || c.markingCheck === false
                                ? html`
                                    <span
                                      class="badge ${c.markingCheck ? "badge-active" : "badge-danger"}"
                                    >
                                      Märkning: ${c.markingCheck ? "OK" : "EJ OK"}
                                      ${c.markingMatchPercentage
                                        ? ` (${c.markingMatchPercentage}%)`
                                        : ""}
                                    </span>
                                  `
                                : nothing}
                            </div>
                            <button
                              type="button"
                              class="btn btn-sm btn-secondary"
                              @click=${() => {
                                this.editingControl = c;
                                this.controlModalOpen = true;
                              }}
                            >
                              ${faIcon("penToSquare")} Redigera
                            </button>
                          </div>
                          <div>
                            Brix: <strong>${c.brix ?? "–"}</strong> | CO2:
                            <strong>${c.co2 ?? "–"}</strong> | Pastör:
                            <strong>${c.pasteurReading ?? "–"} °C</strong> | pH:
                            <strong>${c.pH ?? "–"}</strong>
                          </div>
                          <div class="muted">
                            Smak: ${c.taste || "–"} · Lukt: ${c.aroma || "–"} · Utseende:
                            ${c.appearence || "–"} · Fyllnivå: ${c.fillLevel || "–"}
                          </div>
                          ${c.reasoning
                            ? html`
                                <div
                                  class="muted"
                                  style="color:${c.markingCheck === false
                                    ? "var(--status-danger)"
                                    : "var(--status-active)"};"
                                >
                                  AI: ${c.reasoning}
                                </div>
                              `
                            : nothing}
                        </div>
                      `
                    )}
                  </div>
                `}
          </div>

          <div class="card">
            <div class="section-head">
              <h3>${faIcon("circleStop")} Produktionsstopp (${line})</h3>
              <button
                type="button"
                class="btn btn-sm btn-danger"
                @click=${() => {
                  this.editingStop = null;
                  this.stopModalAutoTriggered = false;
                  this.stopModalOpen = true;
                }}
              >
                ${faIcon("plus")} Registrera stopp
              </button>
            </div>

            ${this.stops.length === 0
              ? html`<div class="muted">Inga produktionsstopp registrerade på skiftet.</div>`
              : html`
                  <div class="list-stack">
                    ${this.stops.map(
                      (s) => html`
                        <div
                          class="log-item"
                          style=${s.needsClassification
                            ? "border:2px solid var(--status-planned);background:#fffbeb;"
                            : ""}
                        >
                          <div class="log-top">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <strong>${s.start || "–"}–${s.stop || "pågår"}</strong>
                              <span
                                class="badge ${s.needsClassification
                                  ? "badge-planned"
                                  : s.type === "Sortbyte"
                                    ? "badge-info"
                                    : s.stop
                                      ? "badge-done"
                                      : "badge-danger"}"
                              >
                                ${s.type || "Annat"}${s.stop
                                  ? ` (${s.durationMin ?? 0} min)`
                                  : " (Pågår)"}
                              </span>
                              ${s.autoSource === "node-red"
                                ? html`<span class="badge badge-info">Node-RED</span>`
                                : nothing}
                            </div>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                              ${s.needsClassification
                                ? html`
                                    <button
                                      type="button"
                                      class="btn btn-sm btn-primary"
                                      @click=${() => {
                                        this.editingStop = s;
                                        this.stopModalAutoTriggered = true;
                                        this.stopModalOpen = true;
                                      }}
                                    >
                                      ${faIcon("penToSquare")} Komplettera orsak
                                    </button>
                                  `
                                : html`
                                    <button
                                      type="button"
                                      class="btn btn-sm btn-secondary"
                                      @click=${() => {
                                        this.editingStop = s;
                                        this.stopModalAutoTriggered = false;
                                        this.stopModalOpen = true;
                                      }}
                                    >
                                      ${faIcon("penToSquare")} Redigera
                                    </button>
                                  `}
                              ${!s.stop
                                ? html`
                                    <button
                                      type="button"
                                      class="btn btn-sm btn-success"
                                      @click=${() => void this.handleCloseActiveStop(s)}
                                    >
                                      Avsluta nu
                                    </button>
                                  `
                                : nothing}
                            </div>
                          </div>
                          ${s.machine
                            ? html`<div style="font-weight:600;">Maskin: ${s.machine}</div>`
                            : nothing}
                          <div>
                            ${s.cause ||
                            html`
                              <span
                                class="muted"
                                style="color:${s.needsClassification
                                  ? "var(--status-planned)"
                                  : "inherit"};"
                              >
                                ${s.needsClassification
                                  ? "Auto-registrerat stillestånd (≥2 min) – komplettera maskin och orsak."
                                  : "Ingen orsak angiven"}
                              </span>
                            `}
                          </div>
                          <div class="muted">
                            ${s.date || ""} · Batch: ${s.batchCode || "–"}
                          </div>
                        </div>
                      `
                    )}
                  </div>
                `}
          </div>

          <div class="card">
            <div class="section-head">
              <h3>${faIcon("warning")} Avvikelser (skiftet)</h3>
              <button
                type="button"
                class="btn btn-sm btn-secondary"
                @click=${() => {
                  this.editingDeviation = null;
                  this.deviationModalOpen = true;
                }}
              >
                ${faIcon("plus")} Avvikelse
              </button>
            </div>

            ${deviations.length === 0
              ? html`<div class="muted">Inga avvikelser registrerade på skiftet.</div>`
              : html`
                  <div class="list-stack">
                    ${deviations.map(
                      (d) => html`
                        <div class="log-item">
                          <div class="log-top">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                              <strong>${d.bancoArt || "Skiftavvikelse"}</strong>
                              ${d.amount != null
                                ? html`<span class="badge badge-danger">
                                    ${Number(d.amount).toLocaleString("sv-SE")} burk
                                  </span>`
                                : nothing}
                            </div>
                            <button
                              type="button"
                              class="btn btn-sm btn-secondary"
                              @click=${() => {
                                this.editingDeviation = d;
                                this.deviationModalOpen = true;
                              }}
                            >
                              ${faIcon("penToSquare")} Redigera
                            </button>
                          </div>
                          <div>${d.fault}</div>
                          <div class="muted">Sign: ${d.signedBy || "–"}</div>
                        </div>
                      `
                    )}
                  </div>
                `}
          </div>
        </div>
      </div>

      <!-- MODALER -->
      ${this.startModalOpen
        ? html`
            <sub-batch-start-modal
              .line=${line}
              .order=${this.startModalOrder}
              .liveUnitsCount=${this.telemetry?.unitsCount}
              .prevBatchStopTime=${this.latestFinishedBatchStopTime}
              @close=${() => {
                this.startModalOpen = false;
                this.startModalOrder = null;
              }}
              @started=${(
                e: CustomEvent<{
                  appsheetId?: string;
                  bancoArt?: string;
                  recipeOpened?: boolean;
                  autoSortbyteMin?: number | null;
                }>
              ) => {
                const bancoArt = String(
                  e.detail?.bancoArt ?? this.startModalOrder?.Banco_Art ?? ""
                ).trim();
                const shouldMarkProductSheet =
                  Boolean(e.detail?.recipeOpened) ||
                  (bancoArt !== "" && this.openedRecipeBancoArts.has(bancoArt));
                if (bancoArt) this.openedRecipeBancoArts.delete(bancoArt);

                this.startModalOpen = false;
                this.startModalOrder = null;

                if (shouldMarkProductSheet && e.detail?.appsheetId) {
                  void this.markProductSheetOk(e.detail.appsheetId, {
                    force: true,
                    silent: true,
                  });
                }

                const baseMsg = e.detail?.autoSortbyteMin
                  ? `Batch startad och automatiskt Sortbyte-stopp (${e.detail.autoSortbyteMin} min) bokfört!`
                  : "Batch startad!";
                this.showToast(
                  shouldMarkProductSheet
                    ? `${baseMsg} Kontroll Produktblad satt till OK.`
                    : baseMsg
                );
              }}
            ></sub-batch-start-modal>
          `
        : nothing}

      ${this.finishModalOpen && activeBatch
        ? html`
            <sub-batch-finish-modal
              .line=${line}
              .batch=${activeBatch}
              .handoverMode=${this.finishModalHandover}
              .liveUnitsCount=${this.telemetry?.unitsCount}
              @close=${() => (this.finishModalOpen = false)}
              @finished=${() => {
                const wasHandover = this.finishModalHandover;
                this.finishModalOpen = false;
                this.showToast(
                  wasHandover
                    ? "Batch överlämnad och kontroller sparade i Firestore!"
                    : "Batch slutförd, kontroller sparade i Firestore och order uppdaterad!"
                );
              }}
            ></sub-batch-finish-modal>
          `
        : nothing}

      ${this.controlModalOpen && (activeBatch || this.editingControl)
        ? html`
            <sub-control-modal
              .line=${line}
              .batch=${activeBatch}
              .existingControl=${this.editingControl}
              .liveUnitsCount=${this.telemetry?.unitsCount}
              .liveBrix=${this.telemetry?.brix}
              .defaultSign=${this.defaultSign}
              @close=${() => {
                this.controlModalOpen = false;
                this.editingControl = null;
              }}
              @saved=${() => {
                const wasEdit = Boolean(this.editingControl);
                this.controlModalOpen = false;
                this.editingControl = null;
                this.showToast(
                  wasEdit ? "Kvalitetskontroll uppdaterad!" : "Kvalitetskontroll sparad!"
                );
              }}
              @deleted=${() => {
                this.controlModalOpen = false;
                this.editingControl = null;
                this.showToast("Kvalitetskontroll borttagen.");
              }}
            ></sub-control-modal>
          `
        : nothing}

      ${this.stopModalOpen
        ? html`
            <sub-stop-modal
              .line=${line}
              .shiftId=${shift.id}
              .batch=${activeBatch}
              .existingStop=${liveEditingStop}
              .machines=${this.machines}
              .autoTriggered=${this.stopModalAutoTriggered}
              @close=${() => {
                this.stopModalOpen = false;
                this.editingStop = null;
                this.stopModalAutoTriggered = false;
              }}
              @saved=${() => {
                const wasAuto = Boolean(
                  this.stopModalAutoTriggered || liveEditingStop?.needsClassification
                );
                const wasEdit = Boolean(liveEditingStop);
                this.stopModalOpen = false;
                this.editingStop = null;
                this.stopModalAutoTriggered = false;
                this.showToast(
                  wasAuto
                    ? "Produktionsstopp kompletterat och kvitterat!"
                    : wasEdit
                      ? "Produktionsstopp uppdaterat!"
                      : "Produktionsstopp registrerat!"
                );
              }}
              @deleted=${() => {
                this.stopModalOpen = false;
                this.editingStop = null;
                this.stopModalAutoTriggered = false;
                this.showToast("Produktionsstopp borttaget.");
              }}
            ></sub-stop-modal>
          `
        : nothing}

      ${this.deviationModalOpen
        ? html`
            <sub-deviation-modal
              .line=${line}
              .shiftId=${shift.id}
              .batch=${activeBatch}
              .existingList=${deviations}
              .existingDeviation=${this.editingDeviation}
              .defaultSign=${this.defaultSign}
              @close=${() => {
                this.deviationModalOpen = false;
                this.editingDeviation = null;
              }}
              @saved=${() => {
                const wasEdit = Boolean(this.editingDeviation);
                this.deviationModalOpen = false;
                this.editingDeviation = null;
                this.showToast(wasEdit ? "Avvikelse uppdaterad!" : "Avvikelse registrerad!");
              }}
              @deleted=${() => {
                this.deviationModalOpen = false;
                this.editingDeviation = null;
                this.showToast("Avvikelse borttagen.");
              }}
            ></sub-deviation-modal>
          `
        : nothing}

      ${this.bomModalTarget
        ? html`
            <sub-bom-info-modal
              .target=${this.bomModalTarget}
              @recipe-opened=${(e: CustomEvent<{ bancoArt?: string }>) => {
                const openedArt = String(e.detail?.bancoArt ?? "").trim();
                if (openedArt) this.openedRecipeBancoArts.add(openedArt);
                if (
                  activeBatch?.id &&
                  (!openedArt || openedArt === String(activeBatch.bancoArt ?? "").trim())
                ) {
                  void this.markProductSheetOk(activeBatch.id);
                }
              }}
              @close=${() => (this.bomModalTarget = null)}
            ></sub-bom-info-modal>
          `
        : nothing}

      ${this.crewModalOpen
        ? html`
            <sub-crew-edit-modal
              .shift=${shift}
              .userRole=${this.userRole}
              @close=${() => (this.crewModalOpen = false)}
              @saved=${() => {
                this.crewModalOpen = false;
                this.showToast("Bemanning uppdaterad och speglad till Tappningsrapport!");
              }}
            ></sub-crew-edit-modal>
          `
        : nothing}

      ${this.endShiftModalOpen
        ? html`
            <div
              class="modal-backdrop"
              @click=${(e: Event) =>
                e.target === e.currentTarget && (this.endShiftModalOpen = false)}
            >
              <div class="modal-sheet" style="max-width:520px;">
                <div class="modal-header">
                  <h2>Avsluta skift (${line} – ${shift.shift})</h2>
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost"
                    @click=${() => (this.endShiftModalOpen = false)}
                  >
                    ${faIcon("xmark")}
                  </button>
                </div>
                <div class="modal-body">
                  ${this.endShiftError
                    ? html`<div class="alert alert-danger">${this.endShiftError}</div>`
                    : nothing}
                  ${activeBatch
                    ? html`
                        <div class="alert alert-danger">
                          Batch <strong>${activeBatch.batchId}</strong> är fortfarande aktiv!
                          Slutför eller överlämna batchen innan du avslutar skiftet.
                        </div>
                      `
                    : html`
                        <p style="margin:0;">
                          Du är på väg att avsluta skiftet för
                          <strong>${line} (${shift.shift})</strong>. Totalt producerat:
                          <strong>${totalProduced.toLocaleString("sv-SE")} st</strong>.
                        </p>
                        <div class="alert alert-info">
                          Alla skiftets stopp ligger sparade i Firestore och
                          Tappningsrapporten finns klar för PDF-utskrift i Formulärvyn.
                        </div>
                      `}
                </div>
                <div class="modal-footer">
                  <div class="modal-footer-right">
                    <button
                      type="button"
                      class="btn btn-secondary"
                      @click=${() => (this.endShiftModalOpen = false)}
                    >
                      Avbryt
                    </button>
                    <button
                      type="button"
                      class="btn btn-success"
                      ?disabled=${Boolean(activeBatch) || this.endingShift}
                      @click=${() => void this.handleEndShift()}
                    >
                      ${faIcon("check")}
                      ${this.endingShift ? "Avslutar skift..." : "Bekräfta & avsluta skift"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          `
        : nothing}
    `;
  }

  render() {
    return html`
      <div class="shell">
        ${this.renderSubBar()}
        ${this.shiftDoc
          ? this.renderDashboard()
          : html`
              <sub-shift-setup-wizard
                .line=${this.selectedLine}
                .userRole=${this.userRole}
                @line-change=${(e: CustomEvent<{ line: LineId }>) =>
                  this.handleLineSelect(e.detail.line)}
                @shift-started=${() => this.showToast("Skift startat!")}
              ></sub-shift-setup-wizard>
            `}
      </div>

      ${this.toastMsg ? html`<div class="toast">${this.toastMsg}</div>` : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mobile-operator": MobileOperator;
  }
}
