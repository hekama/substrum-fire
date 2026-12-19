import { LitElement, html, css, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  collection,
  doc,
  onSnapshot,
  query,
  Unsubscribe,
  where,
} from "firebase/firestore";
import { db, callFn } from "../firebase";
import { faIcon } from "../utils/icons";
import { loadScanImageDataUrl } from "../utils/scan-image-cache";
import "./operator/packaging-control-modal";
import type { PackagingControlRecord } from "./operator/packaging-control-modal";

interface ShiftDoc {
  shiftId: string;
  shiftRef?: string;
  date?: string;
  line: string;
  shift: string;
  bemanning?: { p02?: string; p01?: string };
  packagingMeta?: {
    headerSign?: string;
    assuranceSign?: string;
    assuranceSignatureImage?: string;
  };
  startedAt?: any;
}

interface ShiftBatchDoc {
  id: string;
  batchId: string;
  bancoArt?: string | null;
  name: string;
  startTime?: string;
  stopTime?: string;
  finished?: boolean;
  receptBomSnapshot?: Record<string, any> | null;
  packagingSummary?: Record<string, any> | null;
  createdAt?: any;
}

interface BatchScanSummary {
  scanId: string;
  batchDocId: string;
  batchCode: string;
  materialType: string;
  extractedBatch: string;
  extractedArticle: string;
  imageReused: boolean;
  storagePath: string;
  createdAtIso: string;
}

function escapeHtml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  return `${Number(m[3])}/${Number(m[2])}-${m[1].slice(-2)}`;
}

function getRow10Label(batch: ShiftBatchDoc): string {
  const tray = String(batch.receptBomSnapshot?.DFP_Tray ?? "").toLowerCase();
  if (tray.includes("tråg") || tray.includes("tray")) return "Trågetikett OK";
  if (tray.includes("kartong") || tray.includes("box")) return "Kartongetikett OK";
  return "Tråg-/Kartongetikett OK";
}

function formatPalletMarkingCell(c: PackagingControlRecord): string {
  if (c.palletMarkingArticleNo && c.palletMarkingBatchNo) {
    return `${c.palletMarkingArticleNo} / ${c.palletMarkingBatchNo}`;
  }
  return c.palletMarkingArticleNo || c.palletMarkingBatchNo || "";
}

function formatCanLabelCell(c: PackagingControlRecord): string {
  if (c.canLabelOk === "-") return "-";
  if (c.canLabelOk && c.canLabelBatchNo) return `${c.canLabelOk} ${c.canLabelBatchNo}`;
  return c.canLabelBatchNo || c.canLabelOk || "";
}

const MAT_NAMES: Record<string, string> = {
  carton: "Kartong",
  shrink_film: "Krympplast",
  can_label: "Burketikett",
  pallet_label: "Pallflagga",
};

@customElement("kartongvikare-report")
export class KartongvikareReport extends LitElement {
  @property({ type: String }) shiftId = "";
  @property({ type: Boolean }) readonly = false;
  @property({ type: String }) defaultSign = "";

  @state() private shiftDoc: ShiftDoc | null = null;
  @state() private batches: ShiftBatchDoc[] = [];
  @state() private controlsByBatch: Record<string, PackagingControlRecord[]> = {};
  @state() private scansByBatch: Record<string, BatchScanSummary[]> = {};
  @state() private loading = true;
  @state() private syncStatus: "idle" | "saving" | "saved" | "error" = "idle";
  @state() private syncError = "";
  @state() private headerSign = "";
  @state() private assuranceSign = "";
  @state() private modalBatch: ShiftBatchDoc | null = null;
  @state() private modalControl: PackagingControlRecord | null = null;
  @state() private modalSlotIndex = 0;
  @state() private lightboxUrl = "";
  @state() private lightboxCaption = "";
  @state() private loadingImgPath = "";

  private unsubShift?: Unsubscribe;
  private unsubBatches?: Unsubscribe;
  private batchSubUnsubs = new Map<string, Unsubscribe[]>();
  private dirtyMeta = false;
  private metaInFlight = 0;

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

    /* A4 liggande ark */
    .sheet {
      width: 297mm;
      min-height: 195mm;
      margin: 0 auto;
      background: #fff;
      padding: 14mm 12mm 10mm;
      box-shadow: 0 4px 20px rgba(15, 23, 42, 0.16);
      border-radius: 4px;
      color: #111;
    }

    .doc-header {
      display: grid;
      grid-template-columns: 150px 1fr 150px;
      align-items: start;
      margin-bottom: 10px;
      gap: 8px;
    }

    .doc-meta-left {
      font-size: 10.5px;
      line-height: 1.4;
      color: #111;
    }

    .doc-center {
      text-align: center;
    }

    .doc-approved-line {
      font-size: 10px;
      margin-bottom: 4px;
      display: flex;
      justify-content: center;
      gap: 28px;
    }

    .doc-kval {
      font-size: 11px;
      font-weight: 600;
    }

    .doc-title {
      font-size: 15px;
      font-weight: 800;
      margin: 2px 0;
    }

    .doc-sub {
      font-size: 10.5px;
    }

    .doc-version {
      font-size: 9.5px;
      color: #334155;
      margin-top: 2px;
    }

    .doc-right {
      text-align: right;
      font-size: 11px;
      font-weight: 600;
    }

    .shift-bar {
      display: grid;
      grid-template-columns: 1fr 180px 140px;
      border: 1.5px solid #111;
      margin-bottom: 8px;
    }

    .shift-cell {
      display: flex;
      align-items: center;
      border-right: 1px solid #111;
      min-height: 24px;
    }

    .shift-cell:last-child {
      border-right: none;
    }

    .shift-lbl {
      background: #d1d5db;
      font-weight: 700;
      padding: 4px 8px;
      font-size: 10.5px;
      border-right: 1px solid #111;
      white-space: nowrap;
      height: 100%;
      display: flex;
      align-items: center;
    }

    .shift-val {
      flex: 1;
      padding: 2px 8px;
      font-weight: 700;
      color: #1e3a8a;
      font-size: 11px;
    }

    .shift-cell input {
      width: 100%;
      border: none;
      background: transparent;
      padding: 3px 8px;
      font: inherit;
      font-weight: 700;
      color: #1e3a8a;
    }

    .shift-cell input:focus {
      outline: 2px solid #0f766e;
      outline-offset: -2px;
      background: #f0fdfa;
    }

    .batch-block {
      margin-bottom: 12px;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }

    th,
    td {
      border: 1px solid #111;
      padding: 0;
      height: 23px;
      vertical-align: middle;
      font-size: 10.5px;
    }

    .sort-bar th {
      background: #d1d5db;
      text-align: left;
      padding: 3px 7px;
      font-weight: 700;
      font-size: 10.5px;
    }

    .sort-bar td {
      padding: 3px 7px;
      font-weight: 700;
      color: #1e3a8a;
      background: #f8fafc;
    }

    .col-hdr th {
      background: #cbd5e1;
      text-align: center;
      font-weight: 700;
      font-size: 10px;
      padding: 3px 4px;
    }

    .col-hdr th.clickable {
      cursor: pointer;
    }

    .col-hdr th.clickable:hover {
      background: #bae6fd;
    }

    .row-lbl {
      background: #e5e7eb;
      font-weight: 700;
      padding: 3px 7px;
      font-size: 10px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .cell-btn {
      width: 100%;
      height: 100%;
      border: none;
      background: transparent;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      padding: 2px 4px;
      font: inherit;
      font-size: 10.5px;
      font-weight: 600;
      color: #1e3a8a;
      text-align: center;
    }

    .cell-btn:hover:not(:disabled) {
      background: #f0fdfa;
    }

    .cell-btn:disabled {
      cursor: default;
      color: #111;
    }

    .cell-btn.ej-ok {
      background: #fee2e2;
      color: #991b1b;
      font-weight: 800;
    }

    .cell-btn.warn {
      background: #fef3c7;
      color: #92400e;
    }

    .img-dot {
      color: #0284c7;
      font-size: 10px;
      cursor: pointer;
      border: none;
      background: none;
      padding: 0 2px;
      flex-shrink: 0;
    }

    .empty-slot-btn {
      width: 100%;
      height: 100%;
      border: none;
      background: transparent;
      color: #94a3b8;
      cursor: pointer;
      font-size: 11px;
    }

    .empty-slot-btn:hover {
      background: #eff6ff;
      color: #0284c7;
    }

    .assurance-box {
      margin-top: 10px;
      border: 1.5px solid #111;
      display: flex;
      align-items: center;
      min-height: 28px;
      padding: 0 8px;
      gap: 10px;
      font-weight: 700;
      font-size: 10.5px;
    }

    .assurance-box input {
      flex: 1;
      border: none;
      border-bottom: 1px dashed #94a3b8;
      background: transparent;
      font: inherit;
      font-weight: 700;
      color: #1e3a8a;
      padding: 3px 6px;
    }

    .scans-card {
      max-width: 297mm;
      margin: 12px auto 0;
      background: #fff;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 12px 16px;
      color: #0f172a;
    }

    .scans-list {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 8px;
    }

    .scan-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 8px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      color: #0f172a;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }

    .scan-pill:hover {
      background: #e0f2fe;
      border-color: #0284c7;
    }

    .reused-tag {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 999px;
      background: #e0f2fe;
      color: #0369a1;
      font-weight: 700;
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
      max-height: 75vh;
      border-radius: 8px;
      display: block;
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
        padding: 6mm 0 0;
        box-shadow: none;
      }
    }
  `;

  protected updated(changed: PropertyValues): void {
    if (changed.has("shiftId")) {
      this.subscribeShift();
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.cleanup();
  }

  private cleanup(): void {
    this.unsubShift?.();
    this.unsubBatches?.();
    for (const unsubs of this.batchSubUnsubs.values()) {
      for (const u of unsubs) u();
    }
    this.batchSubUnsubs.clear();
  }

  private subscribeShift(): void {
    this.cleanup();
    this.shiftDoc = null;
    this.batches = [];
    this.controlsByBatch = {};
    this.scansByBatch = {};
    this.dirtyMeta = false;

    if (!this.shiftId) {
      this.loading = false;
      return;
    }

    this.loading = true;
    const sid = this.shiftId;

    this.unsubShift = onSnapshot(doc(db, "shifts", sid), (snap) => {
      if (snap.exists()) {
        const data = snap.data() as Omit<ShiftDoc, "shiftId">;
        this.shiftDoc = { shiftId: snap.id, ...data };
        if (!this.dirtyMeta && this.metaInFlight === 0) {
          this.headerSign =
            data.packagingMeta?.headerSign || data.bemanning?.p02 || this.defaultSign || "";
          this.assuranceSign =
            data.packagingMeta?.assuranceSign || data.packagingMeta?.headerSign || "";
        }
      } else {
        this.shiftDoc = null;
      }
      this.loading = false;
    });

    this.unsubBatches = onSnapshot(
      query(collection(db, "batches"), where("shiftId", "==", sid)),
      (snap) => {
        const list: ShiftBatchDoc[] = [];
        const currentIds = new Set<string>();
        snap.forEach((d) => {
          currentIds.add(d.id);
          const data = d.data();
          list.push({
            id: d.id,
            batchId: String(data.batchId ?? d.id),
            bancoArt: data.bancoArt ?? null,
            name: String(data.name ?? ""),
            startTime: String(data.startTime ?? ""),
            stopTime: String(data.stopTime ?? ""),
            finished: Boolean(data.finished),
            receptBomSnapshot: data.receptBomSnapshot ?? null,
            packagingSummary: data.packagingSummary ?? null,
            createdAt: data.createdAt,
          });
        });

        list.sort((a, b) => {
          const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
          const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
          if (ta !== tb) return ta - tb;
          return (a.startTime ?? "").localeCompare(b.startTime ?? "");
        });
        this.batches = list;

        // Rensa bort sub-lyssnare för batcher som inte längre finns
        for (const [bid, unsubs] of this.batchSubUnsubs.entries()) {
          if (!currentIds.has(bid)) {
            unsubs.forEach((u) => u());
            this.batchSubUnsubs.delete(bid);
          }
        }

        // Lägg till realtidslyssnare på varje batchs packaging_controls & packaging_scans
        for (const b of list) {
          if (!this.batchSubUnsubs.has(b.id)) {
            const uCtrl = onSnapshot(
              collection(db, "batches", b.id, "packaging_controls"),
              (cSnap) => {
                const rows: PackagingControlRecord[] = [];
                cSnap.forEach((cd) => {
                  const cdData = cd.data();
                  rows.push({
                    id: cd.id,
                    controlId: cd.id,
                    parentBatchId: b.id,
                    slotIndex: Number(cdData.slotIndex ?? 0),
                    slotType:
                      cdData.slotType === "startup" || cdData.slotIndex === 0
                        ? "startup"
                        : "hourly",
                    time: String(cdData.time ?? ""),
                    cartonBatchNo: String(cdData.cartonBatchNo ?? ""),
                    cartonArticleNo: String(cdData.cartonArticleNo ?? ""),
                    cartonScanId: String(cdData.cartonScanId ?? ""),
                    cartonImagePath: String(cdData.cartonImagePath ?? ""),
                    canLabelOk: (cdData.canLabelOk ?? "") as any,
                    canLabelBatchNo: String(cdData.canLabelBatchNo ?? ""),
                    canLabelArticleNo: String(cdData.canLabelArticleNo ?? ""),
                    canLabelScanId: String(cdData.canLabelScanId ?? ""),
                    canLabelImagePath: String(cdData.canLabelImagePath ?? ""),
                    gluedCartonOk: (cdData.gluedCartonOk ?? "") as any,
                    shrinkFilmBatchNo: String(cdData.shrinkFilmBatchNo ?? ""),
                    shrinkFilmArticleNo: String(cdData.shrinkFilmArticleNo ?? ""),
                    shrinkFilmScanId: String(cdData.shrinkFilmScanId ?? ""),
                    shrinkFilmImagePath: String(cdData.shrinkFilmImagePath ?? ""),
                    casesPerPallet:
                      cdData.casesPerPallet != null ? Number(cdData.casesPerPallet) : null,
                    wrappedPalletOk: (cdData.wrappedPalletOk ?? "") as any,
                    palletMarkingArticleNo: String(cdData.palletMarkingArticleNo ?? ""),
                    palletMarkingBatchNo: String(cdData.palletMarkingBatchNo ?? ""),
                    palletMarkingScanId: String(cdData.palletMarkingScanId ?? ""),
                    palletMarkingImagePath: String(cdData.palletMarkingImagePath ?? ""),
                    palletMarkingMatch: cdData.palletMarkingMatch ?? null,
                    palletsProduced:
                      cdData.palletsProduced != null ? Number(cdData.palletsProduced) : null,
                    trayOrCartonLabelOk: (cdData.trayOrCartonLabelOk ?? "") as any,
                    signature: String(cdData.signature ?? ""),
                    signatureImage: String(cdData.signatureImage ?? ""),
                    createdAt: cdData.createdAt,
                  });
                });
                rows.sort((x, y) => x.slotIndex - y.slotIndex || x.time.localeCompare(y.time));
                this.controlsByBatch = { ...this.controlsByBatch, [b.id]: rows };
              }
            );

            const uScans = onSnapshot(
              collection(db, "batches", b.id, "packaging_scans"),
              (sSnap) => {
                const sRows: BatchScanSummary[] = [];
                sSnap.forEach((sd) => {
                  const sdData = sd.data();
                  if (!sdData.storagePath) return;
                  sRows.push({
                    scanId: sd.id,
                    batchDocId: b.id,
                    batchCode: b.batchId,
                    materialType: String(sdData.materialType ?? ""),
                    extractedBatch: String(sdData.batchCode ?? ""),
                    extractedArticle: String(sdData.articleNo ?? ""),
                    imageReused: Boolean(sdData.imageReused),
                    storagePath: String(sdData.storagePath ?? ""),
                    createdAtIso: String(sdData.createdAtIso ?? ""),
                  });
                });
                sRows.sort((x, y) => x.createdAtIso.localeCompare(y.createdAtIso));
                this.scansByBatch = { ...this.scansByBatch, [b.id]: sRows };
              }
            );

            this.batchSubUnsubs.set(b.id, [uCtrl, uScans]);
          }
        }
      }
    );
  }

  private async saveShiftMeta(): Promise<void> {
    if (this.readonly || !this.shiftId || !this.dirtyMeta) return;
    this.dirtyMeta = false;
    this.metaInFlight++;
    this.syncStatus = "saving";
    this.syncError = "";
    try {
      await callFn("updateShiftPackagingMeta", {
        shiftId: this.shiftId,
        headerSign: this.headerSign,
        assuranceSign: this.assuranceSign,
      });
      this.syncStatus = "saved";
    } catch (err: any) {
      this.dirtyMeta = true;
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte spara signatur.";
    } finally {
      this.metaInFlight = Math.max(0, this.metaInFlight - 1);
    }
  }

  private async openImage(storagePath: string, caption: string, e?: Event): Promise<void> {
    e?.stopPropagation();
    if (!storagePath) return;
    this.loadingImgPath = storagePath;
    try {
      this.lightboxUrl = await loadScanImageDataUrl(storagePath);
      this.lightboxCaption = caption;
    } catch (err: any) {
      this.syncStatus = "error";
      this.syncError = err?.message ?? "Kunde inte hämta pallflaggebilden.";
    } finally {
      this.loadingImgPath = "";
    }
  }

  private openCellEditor(
    batch: ShiftBatchDoc,
    slotIndex: number,
    existing: PackagingControlRecord | null
  ): void {
    if (this.readonly) return;
    this.modalBatch = batch;
    this.modalControl = existing;
    this.modalSlotIndex = slotIndex;
  }

  private getLineSubtitle(): string {
    const line = this.shiftDoc?.line || "";
    return line === "P01" ? "Kartongvikare PET" : "Kartongvikare Burk";
  }

  private getEffectiveDate(): string {
    if (this.shiftDoc?.date) return this.shiftDoc.date;
    if (this.shiftDoc?.startedAt?.toDate) {
      return (this.shiftDoc.startedAt.toDate() as Date).toISOString().slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
  }

  private getSlotColumnsForBatch(controls: PackagingControlRecord[]): number[] {
    const maxSlot = controls.reduce((m, c) => Math.max(m, c.slotIndex), 0);
    const totalCols = Math.max(8, maxSlot + 1); // Uppstart (0) + 1..7 (minst 8 kolumner)
    return Array.from({ length: totalCols }, (_, i) => i);
  }

  private handlePrintPdf(): void {
    if (!this.shiftDoc) return;
    const line = this.shiftDoc.line || "B01";
    const dateStr = formatShortDate(this.getEffectiveDate());
    const shiftStr = this.shiftDoc.shift || "";
    const subtitle = this.getLineSubtitle();

    const blocksHtml = (
      this.batches.length > 0
        ? this.batches
        : [{ id: "empty", batchId: "", bancoArt: "", name: "", receptBomSnapshot: null }]
    )
      .map((b) => {
        const ctrls = this.controlsByBatch[b.id] ?? [];
        const bySlot = new Map(ctrls.map((c) => [c.slotIndex, c]));
        const cols = this.getSlotColumnsForBatch(ctrls);
        const row10Lbl = getRow10Label(b);

        const cellFor = (
          fn: (c: PackagingControlRecord, prev?: PackagingControlRecord) => string
        ) => {
          let prev: PackagingControlRecord | undefined;
          return cols
            .map((slot) => {
              const c = bySlot.get(slot);
              if (!c) return `<td></td>`;
              const val = fn(c, prev);
              prev = c;
              return `<td class="c">${escapeHtml(val)}</td>`;
            })
            .join("");
        };

        return `
          <table class="grid">
            <colgroup>
              <col style="width:165px;" />
              ${cols.map(() => `<col />`).join("")}
            </colgroup>
            <tr class="sort-row">
              <th class="lbl">Sort</th>
              <td colspan="${Math.max(1, cols.length - 3)}" class="val">${escapeHtml(b.name)}</td>
              <th class="lbl">Artikelnr</th>
              <td colspan="2" class="val c">${escapeHtml(b.bancoArt ?? "")}</td>
            </tr>
            <tr class="hdr-row">
              <th></th>
              ${cols.map((s) => `<th>${s === 0 ? "Uppstart" : s}</th>`).join("")}
            </tr>
            <tr><td class="lbl">Kontrolltider</td>${cellFor((c) => c.time)}</tr>
            <tr><td class="lbl">Kartong Batchnr</td>${cellFor((c, p) =>
              p && c.cartonBatchNo && c.cartonBatchNo === p.cartonBatchNo
                ? "-''-"
                : c.cartonBatchNo
            )}</tr>
            <tr><td class="lbl">Burketikett OK + Batchnr</td>${cellFor((c) =>
              formatCanLabelCell(c)
            )}</tr>
            <tr><td class="lbl">Limmad kartong OK</td>${cellFor((c) => c.gluedCartonOk)}</tr>
            <tr><td class="lbl">Krympplast Batchnr</td>${cellFor((c, p) =>
              p && c.shrinkFilmBatchNo && c.shrinkFilmBatchNo === p.shrinkFilmBatchNo
                ? "-''-"
                : c.shrinkFilmBatchNo
            )}</tr>
            <tr><td class="lbl">Rätt antal kolli/pall</td>${cellFor((c) =>
              c.casesPerPallet != null ? String(c.casesPerPallet) : ""
            )}</tr>
            <tr><td class="lbl">Plastad pall OK</td>${cellFor((c) => c.wrappedPalletOk)}</tr>
            <tr><td class="lbl">Pallmärk. Artikel Batchnr</td>${cellFor((c, p) => {
              const cur = formatPalletMarkingCell(c);
              const prv = p ? formatPalletMarkingCell(p) : "";
              return p && cur && cur === prv ? "-''-" : cur;
            })}</tr>
            <tr><td class="lbl">Antal körda pall</td>${cellFor((c) =>
              c.palletsProduced != null ? String(c.palletsProduced) : ""
            )}</tr>
            <tr><td class="lbl">${escapeHtml(row10Lbl)}</td>${cellFor(
              (c) => c.trayOrCartonLabelOk
            )}</tr>
          </table>
        `;
      })
      .join("");

    const docHtml = `<!DOCTYPE html>
<html lang="sv">
<head>
<meta charset="utf-8" />
<title>Kvalitetskontroll ${escapeHtml(line)} – ${escapeHtml(subtitle)} (${escapeHtml(dateStr)})</title>
<style>
  @page { size: A4 landscape; margin: 10mm 10mm 8mm; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 10.5px; color: #111; margin: 0; background: #fff; }
  .head { display: grid; grid-template-columns: 140px 1fr 140px; align-items: start; margin-bottom: 8px; }
  .head-c { text-align: center; }
  .head-r { text-align: right; font-weight: 600; }
  .title { font-size: 14px; font-weight: 800; margin: 2px 0; }
  .shift-bar { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
  .shift-bar th, .shift-bar td { border: 1.5px solid #111; padding: 3px 7px; font-size: 10.5px; }
  .shift-bar th { background: #d1d5db; text-align: left; width: 70px; }
  .grid { width: 100%; border-collapse: collapse; table-layout: fixed; margin-bottom: 10px; page-break-inside: avoid; }
  .grid th, .grid td { border: 1px solid #111; padding: 2px 5px; height: 20px; font-size: 10px; }
  .grid .lbl { background: #e5e7eb; font-weight: 700; text-align: left; }
  .grid .hdr-row th { background: #cbd5e1; text-align: center; font-weight: 700; }
  .grid .val { font-weight: 700; }
  .c { text-align: center; }
  .footer-box { border: 1.5px solid #111; padding: 5px 10px; font-weight: 700; font-size: 10.5px; margin-top: 6px; }
</style>
</head>
<body>
  <div class="head">
    <div>Dokument<br/>Import AB<br/>Banco</div>
    <div class="head-c">
      <div style="font-size:9.5px;">Upprättat av Fredrik, Morgan &nbsp;&nbsp;&nbsp;&nbsp; Godkänt av:</div>
      <div style="font-weight:700;margin-top:2px;">Kvalitetskontroll ${escapeHtml(line)}</div>
      <div class="title">${escapeHtml(subtitle)}</div>
      <div>Kontroll 1 gång per timme &nbsp;·&nbsp; Version 1.1. Gäller ifrån 20210610</div>
    </div>
    <div class="head-r">13:e Protein</div>
  </div>

  <table class="shift-bar">
    <tr>
      <th>Sign.</th>
      <td><strong>${escapeHtml(this.headerSign)}</strong></td>
      <th>Datum</th>
      <td style="width:120px;"><strong>${escapeHtml(dateStr)}</strong></td>
      <th>Skift</th>
      <td style="width:90px;"><strong>${escapeHtml(shiftStr)}</strong></td>
    </tr>
  </table>

  ${blocksHtml}

  <div class="footer-box">
    Jag försäkrar att jag har utfört dessa kontroller enligt gällande rutiner:
    &nbsp;&nbsp;&nbsp; ${escapeHtml(this.assuranceSign)}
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

    const win = iframe.contentWindow;
    const docObj = win?.document;
    if (!win || !docObj) {
      iframe.remove();
      return;
    }
    docObj.open();
    docObj.write(docHtml);
    docObj.close();

    window.setTimeout(() => {
      win.focus();
      win.print();
      window.setTimeout(() => iframe.remove(), 1500);
    }, 250);
  }

  private renderBatchTable(batch: ShiftBatchDoc) {
    const controls = this.controlsByBatch[batch.id] ?? [];
    const bySlot = new Map(controls.map((c) => [c.slotIndex, c]));
    const cols = this.getSlotColumnsForBatch(controls);
    const bomCases =
      batch.receptBomSnapshot?.DFPs_Per_Pallet != null
        ? Number(batch.receptBomSnapshot.DFPs_Per_Pallet)
        : null;
    const row10Lbl = getRow10Label(batch);

    const renderValueCell = (
      slot: number,
      value: string,
      opts?: { imagePath?: string; imgCaption?: string; isEjOk?: boolean; isWarn?: boolean }
    ) => {
      const ctrl = bySlot.get(slot) ?? null;
      if (!ctrl) {
        return html`
          <td>
            ${!this.readonly
              ? html`<button
                  type="button"
                  class="empty-slot-btn"
                  title="Klicka för att logga kontroll i denna kolumn"
                  @click=${() => this.openCellEditor(batch, slot, null)}
                ></button>`
              : nothing}
          </td>
        `;
      }

      return html`
        <td>
          <div style="display:flex;align-items:center;height:100%;">
            <button
              type="button"
              class="cell-btn ${opts?.isEjOk ? "ej-ok" : opts?.isWarn ? "warn" : ""}"
              ?disabled=${this.readonly}
              title=${this.readonly ? "" : "Klicka för att redigera kontrollkolumn"}
              @click=${() => this.openCellEditor(batch, slot, ctrl)}
            >
              <span>${value}</span>
            </button>
            ${opts?.imagePath
              ? html`
                  <button
                    type="button"
                    class="img-dot no-print"
                    title="Visa sparad pallflagga"
                    @click=${(e: Event) =>
                      void this.openImage(
                        opts.imagePath!,
                        opts.imgCaption || "Sparad pallflagga",
                        e
                      )}
                  >
                    ${faIcon(this.loadingImgPath === opts.imagePath ? "arrowsRotate" : "camera")}
                  </button>
                `
              : nothing}
          </div>
        </td>
      `;
    };

    const prevMap = new Map<number, PackagingControlRecord | undefined>();
    let lastSeen: PackagingControlRecord | undefined;
    for (const s of cols) {
      prevMap.set(s, lastSeen);
      const cur = bySlot.get(s);
      if (cur) lastSeen = cur;
    }

    return html`
      <div class="batch-block">
        <table>
          <colgroup>
            <col style="width:170px;" />
            ${cols.map(() => html`<col />`)}
          </colgroup>
          <thead>
            <tr class="sort-bar">
              <th>Sort</th>
              <td colspan=${Math.max(1, cols.length - 3)}>
                ${batch.name || "–"}
                <span style="font-weight:400;font-size:9.5px;color:#475569;margin-left:6px;">
                  (${batch.batchId})
                </span>
              </td>
              <th>Artikelnr</th>
              <td colspan="2" style="text-align:center;">${batch.bancoArt || "–"}</td>
            </tr>
            <tr class="col-hdr">
              <th style="text-align:left;padding-left:7px;">
                ${!this.readonly
                  ? html`
                      <button
                        type="button"
                        class="no-print"
                        style="background:#0f766e;color:#fff;border:none;border-radius:4px;padding:2px 7px;font-size:10px;font-weight:700;cursor:pointer;"
                        @click=${() => {
                          const nextSlot =
                            controls.length === 0
                              ? 0
                              : Math.max(...controls.map((c) => c.slotIndex)) + 1;
                          this.openCellEditor(batch, nextSlot, null);
                        }}
                      >
                        + Ny kolumn
                      </button>
                    `
                  : ""}
              </th>
              ${cols.map((slot) => {
                const existing = bySlot.get(slot) ?? null;
                return html`
                  <th
                    class=${!this.readonly ? "clickable" : ""}
                    title=${!this.readonly
                      ? existing
                        ? "Redigera kontroll"
                        : "Lägg till kontroll i kolumn"
                      : ""}
                    @click=${() => this.openCellEditor(batch, slot, existing)}
                  >
                    ${slot === 0 ? "Uppstart" : slot}
                  </th>
                `;
              })}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="row-lbl">Kontrolltider</td>
              ${cols.map((s) => renderValueCell(s, bySlot.get(s)?.time ?? ""))}
            </tr>
            <tr>
              <td class="row-lbl">Kartong Batchnr</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                const p = prevMap.get(s);
                const disp =
                  c && p && c.cartonBatchNo && c.cartonBatchNo === p.cartonBatchNo
                    ? "-''-"
                    : c?.cartonBatchNo ?? "";
                return renderValueCell(s, disp, {
                  imagePath: c?.cartonImagePath,
                  imgCaption: `Kartong Batch ${c?.cartonBatchNo || "–"}${
                    c?.cartonArticleNo ? ` (Art ${c.cartonArticleNo})` : ""
                  }`,
                });
              })}
            </tr>
            <tr>
              <td class="row-lbl">Burketikett OK + Batchnr</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                return renderValueCell(s, c ? formatCanLabelCell(c) : "", {
                  imagePath: c?.canLabelImagePath,
                  imgCaption: `Burketikett Batch ${c?.canLabelBatchNo || "–"}`,
                  isEjOk: c?.canLabelOk === "EJ OK",
                });
              })}
            </tr>
            <tr>
              <td class="row-lbl">Limmad kartong OK</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                return renderValueCell(s, c?.gluedCartonOk ?? "", {
                  isEjOk: c?.gluedCartonOk === "EJ OK",
                });
              })}
            </tr>
            <tr>
              <td class="row-lbl">Krympplast Batchnr</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                const p = prevMap.get(s);
                const disp =
                  c && p && c.shrinkFilmBatchNo && c.shrinkFilmBatchNo === p.shrinkFilmBatchNo
                    ? "-''-"
                    : c?.shrinkFilmBatchNo ?? "";
                return renderValueCell(s, disp, {
                  imagePath: c?.shrinkFilmImagePath,
                  imgCaption: `Krympplast Batch ${c?.shrinkFilmBatchNo || "–"}${
                    c?.shrinkFilmArticleNo ? ` (Art ${c.shrinkFilmArticleNo})` : ""
                  }`,
                });
              })}
            </tr>
            <tr>
              <td class="row-lbl">Rätt antal kolli/pall</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                const mismatch =
                  bomCases !== null &&
                  c?.casesPerPallet != null &&
                  c.casesPerPallet !== bomCases;
                return renderValueCell(
                  s,
                  c?.casesPerPallet != null ? String(c.casesPerPallet) : "",
                  { isWarn: mismatch }
                );
              })}
            </tr>
            <tr>
              <td class="row-lbl">Plastad pall OK</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                return renderValueCell(s, c?.wrappedPalletOk ?? "", {
                  isEjOk: c?.wrappedPalletOk === "EJ OK",
                });
              })}
            </tr>
            <tr>
              <td class="row-lbl">Pallmärk. Artikel Batchnr</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                const p = prevMap.get(s);
                const curTxt = c ? formatPalletMarkingCell(c) : "";
                const prevTxt = p ? formatPalletMarkingCell(p) : "";
                const disp = p && curTxt && curTxt === prevTxt ? "-''-" : curTxt;
                return renderValueCell(s, disp, {
                  imagePath: c?.palletMarkingImagePath,
                  imgCaption: `Pallflagga ${curTxt || "–"} (${batch.name})`,
                  isWarn: c?.palletMarkingMatch === false,
                });
              })}
            </tr>
            <tr>
              <td class="row-lbl">Antal körda pall</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                return renderValueCell(
                  s,
                  c?.palletsProduced != null ? String(c.palletsProduced) : ""
                );
              })}
            </tr>
            <tr>
              <td class="row-lbl">${row10Lbl}</td>
              ${cols.map((s) => {
                const c = bySlot.get(s);
                return renderValueCell(s, c?.trayOrCartonLabelOk ?? "", {
                  isEjOk: c?.trayOrCartonLabelOk === "EJ OK",
                });
              })}
            </tr>
          </tbody>
        </table>
      </div>
    `;
  }

  render() {
    if (this.loading) {
      return html`<div class="loading-box">Laddar Kartongvikare-formulär...</div>`;
    }
    if (!this.shiftDoc) {
      return html`<div class="loading-box">Inget skift valt eller hittat.</div>`;
    }

    const line = this.shiftDoc.line || "B01";
    const dateStr = formatShortDate(this.getEffectiveDate());
    const allScans = Object.values(this.scansByBatch).flat();

    return html`
      <div class="toolbar no-print">
        <strong>
          ${faIcon("clipboardCheck")} Kvalitetskontroll ${line} – ${this.getLineSubtitle()}
        </strong>
        <span class="spacer"></span>
        ${this.syncStatus !== "idle"
          ? html`
              <span class="sync-pill ${this.syncStatus}">
                ${this.syncStatus === "saving"
                  ? "Sparar..."
                  : this.syncStatus === "saved"
                  ? "Sparat i Firestore"
                  : this.syncError || "Sparfel"}
              </span>
            `
          : nothing}
        <button type="button" @click=${() => this.handlePrintPdf()}>
          ${faIcon("print")} Skriv ut / PDF (A4)
        </button>
      </div>

      <div class="sheet-scroll">
        <div class="sheet">
          <div class="doc-header">
            <div class="doc-meta-left">
              <div>Dokument</div>
              <div>Import AB</div>
              <div>Banco</div>
            </div>

            <div class="doc-center">
              <div class="doc-approved-line">
                <span>Upprättat av Fredrik, Morgan</span>
                <span>Godkänt av:</span>
              </div>
              <div class="doc-kval">Kvalitetskontroll ${line}</div>
              <div class="doc-title">${this.getLineSubtitle()}</div>
              <div class="doc-sub">Kontroll 1 gång per timme</div>
              <div class="doc-version">Version 1.1. Gäller ifrån 20210610</div>
            </div>

            <div class="doc-right">13:e Protein</div>
          </div>

          <div class="shift-bar">
            <div class="shift-cell">
              <span class="shift-lbl">Sign.</span>
              <input
                type="text"
                ?readonly=${this.readonly}
                placeholder="t.ex. AE / RW"
                .value=${this.headerSign}
                @input=${(e: Event) => {
                  this.headerSign = (e.target as HTMLInputElement).value;
                  this.dirtyMeta = true;
                }}
                @blur=${() => void this.saveShiftMeta()}
              />
            </div>
            <div class="shift-cell">
              <span class="shift-lbl">Datum</span>
              <span class="shift-val">${dateStr}</span>
            </div>
            <div class="shift-cell">
              <span class="shift-lbl">Skift</span>
              <span class="shift-val">${this.shiftDoc.shift}</span>
            </div>
          </div>

          ${this.batches.length === 0
            ? html`
                <div
                  style="border:1px dashed #94a3b8;padding:24px;text-align:center;color:#64748b;margin:12px 0;"
                >
                  Inga batcher har startats under detta skift ännu.
                </div>
              `
            : this.batches.map((b) => this.renderBatchTable(b))}

          <div class="assurance-box">
            <span>Jag försäkrar att jag har utfört dessa kontroller enligt gällande rutiner</span>
            <input
              type="text"
              ?readonly=${this.readonly}
              placeholder="Signatur (t.ex. AE / RA)"
              .value=${this.assuranceSign}
              @input=${(e: Event) => {
                this.assuranceSign = (e.target as HTMLInputElement).value;
                this.dirtyMeta = true;
              }}
              @blur=${() => void this.saveShiftMeta()}
            />
          </div>
        </div>
      </div>

      ${allScans.length > 0
        ? html`
            <div class="scans-card no-print">
              <strong style="font-size:12.5px;">
                ${faIcon("image")} Sparade pallflaggebilder under skiftet (${allScans.length} loggade skanningar)
              </strong>
              <div class="scans-list">
                ${allScans.map(
                  (s) => html`
                    <button
                      type="button"
                      class="scan-pill"
                      @click=${(e: Event) =>
                        void this.openImage(
                          s.storagePath,
                          `${MAT_NAMES[s.materialType] ?? s.materialType} · Batch ${
                            s.extractedBatch || "–"
                          }${s.extractedArticle ? ` · Art ${s.extractedArticle}` : ""} (${
                            s.batchCode
                          })`,
                          e
                        )}
                    >
                      ${faIcon(this.loadingImgPath === s.storagePath ? "arrowsRotate" : "camera")}
                      <span>
                        <strong>${MAT_NAMES[s.materialType] ?? s.materialType}:</strong>
                        ${s.extractedBatch || s.extractedArticle || "Foto"}
                        ${s.extractedBatch && s.extractedArticle ? ` (${s.extractedArticle})` : ""}
                      </span>
                      ${s.imageReused
                        ? html`<span class="reused-tag">Återanvänd bild</span>`
                        : nothing}
                    </button>
                  `
                )}
              </div>
            </div>
          `
        : nothing}

      ${this.modalBatch
        ? html`
            <sub-packaging-control-modal
              .line=${(this.shiftDoc.line as any) || "B01"}
              .batch=${this.modalBatch}
              .existingControl=${this.modalControl}
              .inheritedDefaults=${(this.controlsByBatch[this.modalBatch.id] ?? []).slice(-1)[0] ??
              null}
              .nextSlotIndex=${this.modalSlotIndex}
              .defaultSign=${this.defaultSign}
              @close=${() => {
                this.modalBatch = null;
                this.modalControl = null;
              }}
              @saved=${() => {
                this.modalBatch = null;
                this.modalControl = null;
              }}
              @deleted=${() => {
                this.modalBatch = null;
                this.modalControl = null;
              }}
            ></sub-packaging-control-modal>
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
                  style="padding:7px 16px;border-radius:8px;border:none;background:#1e293b;color:#fff;font-weight:700;cursor:pointer;"
                  @click=${() => (this.lightboxUrl = "")}
                >
                  Stäng
                </button>
              </div>
            </div>
          `
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "kartongvikare-report": KartongvikareReport;
  }
}
