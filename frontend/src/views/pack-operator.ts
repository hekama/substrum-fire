import { LitElement, css, html, nothing, PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import {
  collection,
  doc,
  onSnapshot,
  query as fsQuery,
  Unsubscribe,
  where,
} from "firebase/firestore";
import { callFn, db } from "../firebase";
import { operatorSharedStyles } from "../styles/operator-styles";
import { faIcon } from "../utils/icons";
import {
  computeControlTimer,
  formatCountdown,
  requestNotificationPermissionIfNeeded,
  triggerControlReminderAlert,
} from "../utils/control-timer";
import { LineId } from "../utils/operator-calculations";
import { loadScanImageDataUrl, rememberScanImageDataUrl } from "../utils/scan-image-cache";
import type {
  MaterialScanResponse,
  PackagingMaterialType,
} from "../components/sub-material-flag-input";
import "./operator/packaging-control-modal";
import type { PackagingControlRecord } from "./operator/packaging-control-modal";
import "./operator/bom-info-modal";
import type { BomModalInput } from "./operator/bom-info-modal";

interface PackagingScanDoc {
  scanId: string;
  originalScanId?: string;
  materialType: PackagingMaterialType;
  batchCode: string | null;
  articleNo: string | null;
  confidence: number;
  detectedLanguage?: string | null;
  imageReused?: boolean;
  storageSaved?: boolean;
  storagePath?: string | null;
  matchesExpectedBatch?: boolean | null;
  createdBy?: string;
  createdAtIso?: string;
}

const MATERIAL_META: Record<
  PackagingMaterialType,
  { title: string; short: string; icon: "boxOpen" | "sliders" | "tag" | "flagCheckered" }
> = {
  carton: { title: "Kartong / Tråg", short: "Kartong", icon: "boxOpen" },
  shrink_film: { title: "Krympplast", short: "Krympplast", icon: "sliders" },
  can_label: { title: "Burketikett", short: "Burketikett", icon: "tag" },
  pallet_label: { title: "Pallmärkning", short: "Pallflagga", icon: "flagCheckered" },
};

@customElement("pack-operator")
export class PackOperator extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      :host {
        display: block;
        color: var(--text-primary);
      }

      .shell {
        max-width: 1240px;
        margin: 0 auto;
        padding: 4px 0 28px;
      }

      .top-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        margin-bottom: 12px;
      }

      .batch-strip {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-bottom: 14px;
      }

      .batch-chip {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 8px 13px;
        border-radius: 10px;
        border: 1.5px solid var(--border-color);
        background: var(--bg-card);
        color: var(--text-primary);
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        font-family: inherit;
      }

      .batch-chip.active {
        border-color: var(--brand-primary);
        background: var(--brand-soft);
      }

      .batch-chip.live {
        border-color: var(--status-active);
      }

      .live-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--status-active);
        display: inline-block;
      }

      .active-banner {
        background: var(--status-active-bg);
        border: 2px solid var(--status-active);
        border-radius: 14px;
        padding: 14px 16px;
        margin-bottom: 14px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }

      .active-banner.finished {
        background: var(--bg-card);
        border-color: var(--border-color);
      }

      .reminder-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding: 12px 15px;
        border-radius: 14px;
        border: 2px solid var(--border-color);
        background: var(--bg-card);
        margin-bottom: 14px;
      }

      .reminder-banner.due {
        background: var(--status-danger-bg);
        border-color: var(--status-danger);
      }

      .reminder-banner.soon {
        background: var(--status-planned-bg);
        border-color: var(--status-planned);
      }

      .reminder-banner.ok {
        background: var(--brand-soft);
        border-color: var(--brand-primary);
      }

      .materials-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
        margin-bottom: 16px;
      }

      @media (max-width: 1024px) {
        .materials-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      @media (max-width: 560px) {
        .materials-grid {
          grid-template-columns: 1fr;
        }
      }

      .mat-card {
        background: var(--bg-card);
        border: 1px solid var(--border-color);
        border-radius: 14px;
        padding: 13px 14px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 10px;
        box-shadow: var(--shadow-sm);
      }

      .mat-card.muted-card {
        opacity: 0.72;
      }

      .mat-title {
        font-size: 12px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-muted);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }

      .mat-code {
        font-size: 18px;
        font-weight: 800;
        color: var(--text-primary);
        word-break: break-word;
      }

      .mat-sub {
        font-size: 12px;
        color: var(--text-muted);
      }

      .mat-actions {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }

      .main-grid {
        display: grid;
        grid-template-columns: 1.35fr 1fr;
        gap: 14px;
        align-items: start;
      }

      @media (max-width: 960px) {
        .main-grid {
          grid-template-columns: 1fr;
        }
      }

      .panel {
        background: var(--bg-card);
        border: 1px solid var(--border-color);
        border-radius: 16px;
        box-shadow: var(--shadow-sm);
        overflow: hidden;
      }

      .panel-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 13px 16px;
        border-bottom: 1px solid var(--border-color);
      }

      .panel-head h3 {
        margin: 0;
        font-size: 15.5px;
        font-weight: 800;
        display: inline-flex;
        align-items: center;
        gap: 7px;
      }

      .panel-body {
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .ctrl-row {
        border: 1.5px solid var(--border-color);
        border-radius: 12px;
        padding: 11px 13px;
        background: var(--bg-subtle);
        cursor: pointer;
        transition: border-color 0.12s;
      }

      .ctrl-row:hover {
        border-color: var(--brand-primary);
      }

      .ctrl-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 6px;
      }

      .ctrl-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 12px;
        font-size: 12.5px;
        color: var(--text-secondary);
      }

      .pill-ok {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 700;
        background: var(--status-active-bg);
        color: var(--status-active);
      }

      .pill-err {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 700;
        background: var(--status-danger-bg);
        color: var(--status-danger);
      }

      .pill-info {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 700;
        background: var(--brand-soft);
        color: var(--brand-primary);
      }

      .scan-row {
        border: 1px solid var(--border-color);
        border-radius: 10px;
        padding: 10px 12px;
        background: var(--bg-subtle);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }

      .toast {
        padding: 10px 14px;
        border-radius: 10px;
        margin-bottom: 12px;
        font-size: 13px;
        font-weight: 700;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }

      .toast.ok {
        background: var(--status-active-bg);
        color: var(--status-active);
        border: 1px solid var(--status-active-border);
      }

      .toast.info {
        background: var(--brand-soft);
        color: var(--brand-primary);
        border: 1px solid var(--brand-primary);
      }

      .toast.err {
        background: var(--status-danger-bg);
        color: var(--status-danger);
        border: 1px solid var(--status-danger-border);
      }

      .lightbox {
        position: fixed;
        inset: 0;
        z-index: 1200;
        background: rgba(15, 23, 42, 0.78);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 18px;
      }

      .lightbox-box {
        background: #fff;
        color: #0f172a;
        border-radius: 12px;
        padding: 14px;
        max-width: 92vw;
        max-height: 90vh;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
      }

      .lightbox-box img {
        max-width: 100%;
        max-height: 74vh;
        border-radius: 8px;
        display: block;
      }

      .hidden-file {
        display: none;
      }
    `,
  ];

  @property({ type: String }) selectedLine: LineId = "B01";
  @property({ type: String }) defaultSign = "";

  @state() private lineState: Record<string, any> | null = null;
  @state() private shiftBatches: Array<Record<string, any>> = [];
  @state() private selectedBatchId = "";
  @state() private controls: PackagingControlRecord[] = [];
  @state() private scans: PackagingScanDoc[] = [];
  @state() private editingControl: PackagingControlRecord | null = null;
  @state() private showControlModal = false;
  @state() private bomModalTarget: BomModalInput | null = null;
  @state() private reminderEnabled = true;
  @state() private tick = 0;
  @state() private quickScanningType: PackagingMaterialType | null = null;
  @state() private toastMsg = "";
  @state() private toastKind: "ok" | "info" | "err" = "ok";
  @state() private lightboxUrl = "";
  @state() private lightboxCaption = "";
  @state() private loadingImgPath = "";

  @query('input[type="file"]') private quickFileInput?: HTMLInputElement;

  private pendingQuickMaterial: PackagingMaterialType | null = null;
  private unsubLine?: Unsubscribe;
  private unsubShiftBatches?: Unsubscribe;
  private unsubControls?: Unsubscribe;
  private unsubScans?: Unsubscribe;
  private tickerId?: number;
  private lastAlertedSlotKey = "";
  private activeShiftSubId = "";
  private activeBatchSubId = "";

  connectedCallback(): void {
    super.connectedCallback();
    this.subscribeLine();
    this.tickerId = window.setInterval(() => {
      const b = this.currentBatch;
      if (b && !b.finished) {
        this.tick++;
        if (this.reminderEnabled) {
          const t = computeControlTimer(b, this.controls as any);
          if (t && t.status === "due") {
            const key = `${b.id}_${t.slotIndex}`;
            if (this.lastAlertedSlotKey !== key) {
              this.lastAlertedSlotKey = key;
              triggerControlReminderAlert(String(b.batchId || ""), t.slotIndex, t.dueHm);
            }
          }
        }
      }
    }, 1000);
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has("selectedLine")) {
      this.selectedBatchId = "";
      this.subscribeLine();
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubLine?.();
    this.unsubShiftBatches?.();
    this.unsubControls?.();
    this.unsubScans?.();
    if (this.tickerId) window.clearInterval(this.tickerId);
  }

  private get currentBatch(): Record<string, any> | null {
    if (this.selectedBatchId) {
      const found = this.shiftBatches.find((b) => b.id === this.selectedBatchId);
      if (found) return found;
    }
    const activeId = this.lineState?.activeBatchId;
    if (activeId) {
      const active = this.shiftBatches.find((b) => b.id === activeId);
      if (active) return active;
    }
    return this.shiftBatches[this.shiftBatches.length - 1] ?? null;
  }

  private subscribeLine(): void {
    this.unsubLine?.();
    this.unsubShiftBatches?.();
    this.unsubControls?.();
    this.unsubScans?.();
    this.activeShiftSubId = "";
    this.activeBatchSubId = "";
    this.shiftBatches = [];
    this.controls = [];
    this.scans = [];

    this.unsubLine = onSnapshot(doc(db, "lines", this.selectedLine), (snap) => {
      const data = snap.exists() ? snap.data() : {};
      this.lineState = data;
      const shiftId = String(data?.activeShiftId ?? "");
      if (shiftId !== this.activeShiftSubId) {
        this.subscribeShiftBatches(shiftId);
      }
      const activeBatchId = String(data?.activeBatchId ?? "");
      if (activeBatchId && !this.selectedBatchId) {
        this.selectedBatchId = activeBatchId;
        this.subscribeBatchDetails(activeBatchId);
      }
    });
  }

  private subscribeShiftBatches(shiftId: string): void {
    this.unsubShiftBatches?.();
    this.activeShiftSubId = shiftId;
    this.shiftBatches = [];

    if (!shiftId) {
      this.subscribeBatchDetails("");
      return;
    }

    this.unsubShiftBatches = onSnapshot(
      fsQuery(collection(db, "batches"), where("shiftId", "==", shiftId)),
      (snap) => {
        const list: Array<Record<string, any>> = [];
        snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
        list.sort((a, b) => {
          const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
          const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
          if (ta !== tb) return ta - tb;
          return String(a.startTime ?? "").localeCompare(String(b.startTime ?? ""));
        });
        this.shiftBatches = list;

        const targetId =
          (this.selectedBatchId && list.some((b) => b.id === this.selectedBatchId)
            ? this.selectedBatchId
            : "") ||
          (this.lineState?.activeBatchId &&
          list.some((b) => b.id === this.lineState?.activeBatchId)
            ? String(this.lineState.activeBatchId)
            : "") ||
          (list.length > 0 ? String(list[list.length - 1].id) : "");

        this.selectedBatchId = targetId;
        if (targetId !== this.activeBatchSubId) {
          this.subscribeBatchDetails(targetId);
        }
      }
    );
  }

  private subscribeBatchDetails(batchDocId: string): void {
    this.unsubControls?.();
    this.unsubScans?.();
    this.activeBatchSubId = batchDocId;
    this.controls = [];
    this.scans = [];
    this.lastAlertedSlotKey = "";

    if (!batchDocId) return;

    this.unsubControls = onSnapshot(
      collection(db, "batches", batchDocId, "packaging_controls"),
      (snap) => {
        const list: PackagingControlRecord[] = [];
        snap.forEach((d) => {
          const data = d.data();
          list.push({
            id: d.id,
            controlId: d.id,
            parentBatchId: batchDocId,
            slotIndex: Number(data.slotIndex ?? 0),
            slotType: data.slotType === "startup" || data.slotIndex === 0 ? "startup" : "hourly",
            time: String(data.time ?? ""),
            cartonBatchNo: String(data.cartonBatchNo ?? ""),
            cartonArticleNo: String(data.cartonArticleNo ?? ""),
            cartonScanId: String(data.cartonScanId ?? ""),
            cartonImagePath: String(data.cartonImagePath ?? ""),
            canLabelOk: (data.canLabelOk ?? "") as any,
            canLabelBatchNo: String(data.canLabelBatchNo ?? ""),
            canLabelArticleNo: String(data.canLabelArticleNo ?? ""),
            canLabelScanId: String(data.canLabelScanId ?? ""),
            canLabelImagePath: String(data.canLabelImagePath ?? ""),
            gluedCartonOk: (data.gluedCartonOk ?? "") as any,
            shrinkFilmBatchNo: String(data.shrinkFilmBatchNo ?? ""),
            shrinkFilmArticleNo: String(data.shrinkFilmArticleNo ?? ""),
            shrinkFilmScanId: String(data.shrinkFilmScanId ?? ""),
            shrinkFilmImagePath: String(data.shrinkFilmImagePath ?? ""),
            casesPerPallet: data.casesPerPallet != null ? Number(data.casesPerPallet) : null,
            wrappedPalletOk: (data.wrappedPalletOk ?? "") as any,
            palletMarkingArticleNo: String(data.palletMarkingArticleNo ?? ""),
            palletMarkingBatchNo: String(data.palletMarkingBatchNo ?? ""),
            palletMarkingScanId: String(data.palletMarkingScanId ?? ""),
            palletMarkingImagePath: String(data.palletMarkingImagePath ?? ""),
            palletMarkingMatch: data.palletMarkingMatch ?? null,
            palletsProduced: data.palletsProduced != null ? Number(data.palletsProduced) : null,
            trayOrCartonLabelOk: (data.trayOrCartonLabelOk ?? "") as any,
            signature: String(data.signature ?? ""),
            signatureImage: String(data.signatureImage ?? ""),
            createdAt: data.createdAt,
          });
        });
        list.sort((a, b) => a.slotIndex - b.slotIndex || a.time.localeCompare(b.time));
        this.controls = list;
      }
    );

    this.unsubScans = onSnapshot(
      collection(db, "batches", batchDocId, "packaging_scans"),
      (snap) => {
        const list: PackagingScanDoc[] = [];
        snap.forEach((d) => list.push({ scanId: d.id, ...(d.data() as any) }));
        list.sort((a, b) =>
          String(b.createdAtIso ?? "").localeCompare(String(a.createdAtIso ?? ""))
        );
        this.scans = list;
      }
    );
  }

  private triggerQuickScan(materialType: PackagingMaterialType): void {
    if (!this.currentBatch || this.quickScanningType) return;
    this.pendingQuickMaterial = materialType;
    this.quickFileInput?.click();
  }

  private async compressFile(
    file: File
  ): Promise<{ base64: string; mimeType: string; dataUrl: string }> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Kunde inte läsa bildfilen."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Ogiltigt bildformat."));
        img.onload = () => {
          const maxDim = 1500;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) return reject(new Error("Canvas saknas."));
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.84);
          resolve({ base64: dataUrl.split(",")[1] || "", mimeType: "image/jpeg", dataUrl });
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  private async handleQuickFileChange(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    const materialType = this.pendingQuickMaterial;
    this.pendingQuickMaterial = null;
    const batch = this.currentBatch;
    if (!file || !materialType || !batch) return;

    this.quickScanningType = materialType;
    this.toastMsg = "";
    try {
      const { base64, mimeType, dataUrl } = await this.compressFile(file);
      const res = await callFn<MaterialScanResponse>("scanMaterialFlag", {
        imageBase64: base64,
        mimeType,
        materialType,
        batchDocId: batch.id,
        productionBatchId: String(batch.batchId ?? ""),
        expectedArticleNo: String(batch.bancoArt ?? ""),
        expectedBatchId: String(batch.batchId ?? ""),
        line: this.selectedLine,
      });

      if (!res.ok) {
        this.toastKind = "err";
        this.toastMsg = res.reasoning || "Kunde inte tolka pallflaggan.";
        return;
      }

      if (res.storagePath && !res.imageReused) {
        rememberScanImageDataUrl(res.storagePath, dataUrl);
      }

      const label = MATERIAL_META[materialType].title;
      const codeStr = [
        res.batchCode ? `Batch ${res.batchCode}` : "",
        res.articleNo ? `Art ${res.articleNo}` : "",
      ]
        .filter(Boolean)
        .join(" · ");

      if (res.imageReused) {
        this.toastKind = "info";
        this.toastMsg = `${label}: ${codeStr || "Skannad"} – samma materialbatch, befintlig pallflaggebild återanvänd (ingen dubblett sparad).`;
      } else {
        this.toastKind = res.matchesExpectedBatch === false ? "err" : "ok";
        this.toastMsg = `${label}: ${codeStr || "Bild sparad"} – ny pallflaggebild loggad på batch ${batch.batchId}.${
          res.matchesExpectedBatch === false ? " OBS: Matchar inte aktiv batch!" : ""
        }`;
      }
    } catch (err: any) {
      this.toastKind = "err";
      this.toastMsg = err?.message ?? "Fel vid skanning av pallflagga.";
    } finally {
      this.quickScanningType = null;
    }
  }

  private async openImage(storagePath: string, caption: string): Promise<void> {
    if (!storagePath) return;
    this.loadingImgPath = storagePath;
    try {
      this.lightboxUrl = await loadScanImageDataUrl(storagePath);
      this.lightboxCaption = caption;
    } catch (err: any) {
      this.toastKind = "err";
      this.toastMsg = err?.message ?? "Kunde inte visa pallflaggebilden.";
    } finally {
      this.loadingImgPath = "";
    }
  }

  private get latestControl(): PackagingControlRecord | null {
    return this.controls.length > 0 ? this.controls[this.controls.length - 1] : null;
  }

  private get nextSlotIndex(): number {
    if (this.controls.length === 0) return 0;
    return Math.max(...this.controls.map((c) => c.slotIndex)) + 1;
  }

  private renderMaterialCard(
    type: PackagingMaterialType,
    batchCode: string,
    articleNo: string,
    imagePath: string,
    mutedNote = ""
  ) {
    const meta = MATERIAL_META[type];
    const isBusy = this.quickScanningType === type;
    const isLoadingImg = Boolean(imagePath && this.loadingImgPath === imagePath);

    return html`
      <div class="mat-card ${mutedNote ? "muted-card" : ""}">
        <div>
          <div class="mat-title">
            <span>${faIcon(meta.icon)} ${meta.title}</span>
            ${imagePath ? html`<span class="pill-info">${faIcon("image")} Bild</span>` : nothing}
          </div>
          <div class="mat-code" style="margin-top:6px;">
            ${batchCode || (mutedNote ? "–" : "Ej skannad")}
          </div>
          <div class="mat-sub">
            ${articleNo ? `Art.nr: ${articleNo}` : mutedNote || "Fota pallflagga vid uppstart/byte"}
          </div>
        </div>
        <div class="mat-actions">
          <button
            type="button"
            class="btn btn-primary btn-sm"
            style="flex:1;"
            ?disabled=${Boolean(this.quickScanningType)}
            @click=${() => this.triggerQuickScan(type)}
          >
            ${faIcon(isBusy ? "arrowsRotate" : "camera")}
            ${isBusy ? "Läser..." : "Fota flagga"}
          </button>
          ${imagePath
            ? html`
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  ?disabled=${isLoadingImg}
                  title="Visa sparad pallflagga"
                  @click=${() =>
                    void this.openImage(
                      imagePath,
                      `${meta.title}${batchCode ? ` – Batch ${batchCode}` : ""}${
                        articleNo ? ` (Art ${articleNo})` : ""
                      }`
                    )}
                >
                  ${faIcon(isLoadingImg ? "arrowsRotate" : "eye")}
                </button>
              `
            : nothing}
        </div>
      </div>
    `;
  }

  render() {
    void this.tick;
    const batch = this.currentBatch;
    const shiftId = String(this.lineState?.activeShiftId ?? "");
    const shiftRef = String(this.lineState?.activeShiftRef ?? "");
    const activeBatchId = String(this.lineState?.activeBatchId ?? "");
    const snap = batch?.receptBomSnapshot ?? {};
    const pkgSum = batch?.packagingSummary ?? {};
    const latest = this.latestControl;
    const hasCanLabel = Boolean(Number(snap.Has_Can_Label ?? 0));

    const cartonBatch = latest?.cartonBatchNo || pkgSum.cartonBatchNo || "";
    const cartonArt = latest?.cartonArticleNo || pkgSum.cartonArticleNo || "";
    const cartonImg = latest?.cartonImagePath || pkgSum.cartonImagePath || "";
    const filmBatch = latest?.shrinkFilmBatchNo || pkgSum.shrinkFilmBatchNo || "";
    const filmArt = latest?.shrinkFilmArticleNo || pkgSum.shrinkFilmArticleNo || "";
    const filmImg = latest?.shrinkFilmImagePath || pkgSum.shrinkFilmImagePath || "";
    const labelBatch = latest?.canLabelBatchNo || pkgSum.canLabelBatchNo || "";
    const labelArt = latest?.canLabelArticleNo || pkgSum.canLabelArticleNo || "";
    const labelImg = latest?.canLabelImagePath || pkgSum.canLabelImagePath || "";
    const palletArt = latest?.palletMarkingArticleNo || pkgSum.palletMarkingArticleNo || "";
    const palletBatch = latest?.palletMarkingBatchNo || pkgSum.palletMarkingBatchNo || "";
    const palletImg = latest?.palletMarkingImagePath || pkgSum.palletMarkingImagePath || "";
    const palletsCount = latest?.palletsProduced ?? pkgSum.palletsProduced ?? null;

    const timer = batch && !batch.finished ? computeControlTimer(batch, this.controls as any) : null;

    return html`
      <div class="shell">
        <div class="top-bar">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge badge-active">
              ${faIcon("industry")} Linje ${this.selectedLine}
            </span>
            ${shiftRef
              ? html`<span class="pill-info">${faIcon("clock")} Skift ${shiftRef}</span>`
              : nothing}
          </div>

          ${shiftId
            ? html`
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  @click=${() =>
                    this.dispatchEvent(
                      new CustomEvent("open-pack-form", { bubbles: true, composed: true })
                    )}
                >
                  ${faIcon("fileLines")} Öppna Formulärvy / PDF
                </button>
              `
            : nothing}
        </div>

        ${this.toastMsg
          ? html`
              <div class="toast ${this.toastKind}">
                <span>${this.toastMsg}</span>
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  @click=${() => (this.toastMsg = "")}
                >
                  ${faIcon("xmark")}
                </button>
              </div>
            `
          : nothing}

        ${!shiftId
          ? html`
              <div class="card" style="text-align:center;padding:2rem;">
                <h2 style="margin-top:0;">Inget aktivt skift på ${this.selectedLine}</h2>
                <p class="muted">
                  Väntar på att P01 startar skift och batch på linje ${this.selectedLine}. Vyn
                  uppdateras automatiskt i realtid så snart en batch startas.
                </p>
              </div>
            `
          : this.shiftBatches.length === 0
          ? html`
              <div class="card" style="text-align:center;padding:2rem;">
                <h2 style="margin-top:0;">Skift ${shiftRef} aktivt – väntar på batch</h2>
                <p class="muted">
                  Så snart P01 startar en batch på ${this.selectedLine} dyker den upp här för P02
                  kartongvikare- och materialkontroll.
                </p>
              </div>
            `
          : html`
              ${this.shiftBatches.length > 1
                ? html`
                    <div class="batch-strip">
                      ${this.shiftBatches.map((b) => {
                        const isLive = b.id === activeBatchId;
                        const isSel = b.id === batch?.id;
                        return html`
                          <button
                            type="button"
                            class="batch-chip ${isSel ? "active" : ""} ${isLive ? "live" : ""}"
                            @click=${() => {
                              this.selectedBatchId = b.id;
                              this.subscribeBatchDetails(b.id);
                            }}
                          >
                            ${isLive
                              ? html`<span class="live-dot"></span>`
                              : faIcon("circleCheck", { color: "#64748b" })}
                            <span>${b.bancoArt || "–"} · ${b.name}</span>
                            <span class="muted" style="font-size:11px;">(${b.startTime || "–"})</span>
                          </button>
                        `;
                      })}
                    </div>
                  `
                : nothing}

              ${batch
                ? html`
                    <div class="active-banner ${batch.finished ? "finished" : ""}">
                      <div>
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                          <strong style="font-size:16px;">
                            ${batch.bancoArt ? `${batch.bancoArt} – ` : ""}${batch.name}
                          </strong>
                          <span class=${batch.id === activeBatchId ? "pill-ok" : "pill-info"}>
                            ${batch.id === activeBatchId ? "Aktiv batch på linjen" : "Avslutad i skiftet"}
                          </span>
                        </div>
                        <div class="muted" style="margin-top:4px;font-size:13px;">
                          BatchID: <strong>${batch.batchId}</strong> · Kolli/pall (BOM):
                          <strong>${snap.DFPs_Per_Pallet ?? "–"}</strong> · Tråg/DFP:
                          <strong>${snap.DFP_Tray || "–"}</strong> · Körda pall:
                          <strong>${palletsCount ?? "–"}</strong>
                        </div>
                      </div>
                      <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        ${batch.bancoArt
                          ? html`
                              <button
                                type="button"
                                class="btn btn-secondary btn-sm"
                                @click=${() => {
                                  this.bomModalTarget = {
                                    bancoArt: String(batch.bancoArt),
                                    name: String(batch.name ?? ""),
                                    productType: batch.productType,
                                    comment: batch.comment,
                                    bom: snap,
                                  };
                                }}
                              >
                                ${faIcon("circleInfo")} BOM
                              </button>
                            `
                          : nothing}
                        <button
                          type="button"
                          class="btn btn-primary"
                          @click=${() => {
                            this.editingControl = null;
                            this.showControlModal = true;
                          }}
                        >
                          ${faIcon("plus")}
                          ${this.controls.length === 0
                            ? "Logga Uppstart"
                            : `Ny timkontroll (#${this.nextSlotIndex})`}
                        </button>
                      </div>
                    </div>

                    ${timer
                      ? html`
                          <div class="reminder-banner ${timer.status}">
                            <div style="display:flex;align-items:center;gap:10px;">
                              ${faIcon(timer.status === "due" ? "bell" : "stopwatch")}
                              <div>
                                <div style="font-weight:800;font-size:14px;">
                                  ${timer.status === "due"
                                    ? `Dags för timkontroll #${timer.slotIndex} (kl ${timer.dueHm})`
                                    : `Nästa timkontroll #${timer.slotIndex} kl ${timer.dueHm} (om ${formatCountdown(
                                        timer.remainingMs
                                      )})`}
                                </div>
                                <div class="muted" style="font-size:12px;">
                                  Kartongvikare kontrolleras 1 gång per timme under aktiv batch.
                                </div>
                              </div>
                            </div>
                            <div style="display:flex;gap:8px;align-items:center;">
                              <button
                                type="button"
                                class="btn btn-sm btn-secondary"
                                @click=${() => {
                                  this.reminderEnabled = !this.reminderEnabled;
                                  if (this.reminderEnabled) void requestNotificationPermissionIfNeeded();
                                }}
                              >
                                ${faIcon(this.reminderEnabled ? "bell" : "bellSlash")}
                                ${this.reminderEnabled ? "Påminnelse på" : "Tystad"}
                              </button>
                              <button
                                type="button"
                                class="btn btn-sm btn-primary"
                                @click=${() => {
                                  this.editingControl = null;
                                  this.showControlModal = true;
                                }}
                              >
                                Logga nu
                              </button>
                            </div>
                          </div>
                        `
                      : nothing}

                    <div class="materials-grid">
                      ${this.renderMaterialCard("carton", cartonBatch, cartonArt, cartonImg)}
                      ${this.renderMaterialCard("shrink_film", filmBatch, filmArt, filmImg)}
                      ${this.renderMaterialCard(
                        "can_label",
                        labelBatch,
                        labelArt,
                        labelImg,
                        hasCanLabel ? "" : "Ej burketikett enligt BOM"
                      )}
                      ${this.renderMaterialCard(
                        "pallet_label",
                        palletBatch || palletArt,
                        palletBatch && palletArt ? palletArt : "",
                        palletImg
                      )}
                    </div>

                    <div class="main-grid">
                      <section class="panel">
                        <div class="panel-head">
                          <h3>${faIcon("clipboardCheck")} Kartongvikare-kontroller (${this.controls.length})</h3>
                          <button
                            type="button"
                            class="btn btn-primary btn-sm"
                            @click=${() => {
                              this.editingControl = null;
                              this.showControlModal = true;
                            }}
                          >
                            ${faIcon("plus")} ${this.controls.length === 0 ? "Uppstart" : "Ny timkontroll"}
                          </button>
                        </div>
                        <div class="panel-body">
                          ${this.controls.length === 0
                            ? html`<p class="muted" style="margin:6px 0;">
                                Inga kontroller loggade på denna batch ännu. Klicka på
                                <strong>Logga Uppstart</strong> för att registrera första kontrollen.
                              </p>`
                            : this.controls.map(
                                (c) => html`
                                  <div
                                    class="ctrl-row"
                                    @click=${() => {
                                      this.editingControl = c;
                                      this.showControlModal = true;
                                    }}
                                  >
                                    <div class="ctrl-top">
                                      <strong>
                                        ${c.slotIndex === 0 ? "Uppstart" : `Timme ${c.slotIndex}`} ·
                                        kl ${c.time || "–"}
                                      </strong>
                                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                        ${c.palletsProduced != null
                                          ? html`<span class="pill-info"
                                              >${c.palletsProduced} pall</span
                                            >`
                                          : nothing}
                                        ${[
                                          c.gluedCartonOk,
                                          c.wrappedPalletOk,
                                          c.trayOrCartonLabelOk,
                                          c.canLabelOk,
                                        ].includes("EJ OK")
                                          ? html`<span class="pill-err">Avvikelse (EJ OK)</span>`
                                          : html`<span class="pill-ok">OK</span>`}
                                        ${c.signature
                                          ? html`<span class="muted" style="font-weight:700;"
                                              >${c.signature}</span
                                            >`
                                          : nothing}
                                      </div>
                                    </div>
                                    <div class="ctrl-grid">
                                      <span>Kartong: <strong>${c.cartonBatchNo || "–"}</strong></span>
                                      <span>Krympplast: <strong>${c.shrinkFilmBatchNo || "–"}</strong></span>
                                      <span>Kolli/pall: <strong>${c.casesPerPallet ?? "–"}</strong></span>
                                      <span
                                        >Pallmärk.:
                                        <strong>
                                          ${[c.palletMarkingArticleNo, c.palletMarkingBatchNo]
                                            .filter(Boolean)
                                            .join(" / ") || "–"}
                                        </strong></span
                                      >
                                    </div>
                                  </div>
                                `
                              )}
                        </div>
                      </section>

                      <section class="panel">
                        <div class="panel-head">
                          <h3>${faIcon("image")} Loggade pallflaggor (${this.scans.length})</h3>
                        </div>
                        <div class="panel-body">
                          ${this.scans.length === 0
                            ? html`<p class="muted" style="margin:6px 0;">
                                Fotografera en pallflagga ovan för att extrahera batchkod + art.nr
                                med AI. Samma materialbatch återanvänder originalbilden utan dubbletter.
                              </p>`
                            : this.scans.map((s) => {
                                const meta = MATERIAL_META[s.materialType] ?? MATERIAL_META.carton;
                                const isLoading =
                                  Boolean(s.storagePath) && this.loadingImgPath === s.storagePath;
                                return html`
                                  <div class="scan-row">
                                    <div style="min-width:0;">
                                      <div
                                        style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"
                                      >
                                        <strong>${meta.short}</strong>
                                        <span class=${s.imageReused ? "pill-info" : "pill-ok"}>
                                          ${s.imageReused ? "Återanvänd bild" : "Ny bild"}
                                        </span>
                                        ${s.matchesExpectedBatch === false
                                          ? html`<span class="pill-err">Matchar ej batch!</span>`
                                          : nothing}
                                      </div>
                                      <div style="font-size:13px;margin-top:3px;">
                                        Batch: <strong>${s.batchCode || "–"}</strong>
                                        ${s.articleNo
                                          ? html` · Art: <strong>${s.articleNo}</strong>`
                                          : nothing}
                                      </div>
                                      <div class="muted" style="font-size:11.5px;margin-top:2px;">
                                        ${s.createdAtIso ? s.createdAtIso.slice(11, 16) : ""}
                                        ${s.detectedLanguage ? ` · ${s.detectedLanguage}` : ""}
                                        ${s.confidence ? ` · ${s.confidence}%` : ""}
                                      </div>
                                    </div>
                                    ${s.storagePath
                                      ? html`
                                          <button
                                            type="button"
                                            class="btn btn-secondary btn-sm"
                                            ?disabled=${isLoading}
                                            @click=${() =>
                                              void this.openImage(
                                                s.storagePath!,
                                                `${meta.title} · Batch ${s.batchCode || "–"}${
                                                  s.articleNo ? ` · Art ${s.articleNo}` : ""
                                                }`
                                              )}
                                          >
                                            ${faIcon(isLoading ? "arrowsRotate" : "eye")} Visa
                                          </button>
                                        `
                                      : nothing}
                                  </div>
                                `;
                              })}
                        </div>
                      </section>
                    </div>
                  `
                : nothing}
            `}

        <input
          class="hidden-file"
          type="file"
          accept="image/*"
          capture="environment"
          @change=${(e: Event) => void this.handleQuickFileChange(e)}
        />

        ${this.showControlModal && batch
          ? html`
              <sub-packaging-control-modal
                .line=${this.selectedLine}
                .batch=${batch}
                .existingControl=${this.editingControl}
                .inheritedDefaults=${this.latestControl}
                .nextSlotIndex=${this.nextSlotIndex}
                .defaultSign=${this.defaultSign}
                @close=${() => {
                  this.showControlModal = false;
                  this.editingControl = null;
                }}
                @saved=${() => {
                  this.showControlModal = false;
                  this.editingControl = null;
                }}
                @deleted=${() => {
                  this.showControlModal = false;
                  this.editingControl = null;
                }}
              ></sub-packaging-control-modal>
            `
          : nothing}

        ${this.bomModalTarget
          ? html`
              <sub-bom-info-modal
                .target=${this.bomModalTarget}
                @close=${() => (this.bomModalTarget = null)}
              ></sub-bom-info-modal>
            `
          : nothing}

        ${this.lightboxUrl
          ? html`
              <div class="lightbox" @click=${() => (this.lightboxUrl = "")}>
                <div class="lightbox-box" @click=${(e: Event) => e.stopPropagation()}>
                  <div style="font-weight:800;font-size:14px;">${this.lightboxCaption}</div>
                  <img src=${this.lightboxUrl} alt="Pallflagga" />
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm"
                    @click=${() => (this.lightboxUrl = "")}
                  >
                    Stäng
                  </button>
                </div>
              </div>
            `
          : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "pack-operator": PackOperator;
  }
}
