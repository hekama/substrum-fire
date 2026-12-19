import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import { formatTimeHHMM, LineId } from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";
import "../../components/sub-material-flag-input";
import type { MaterialFlagChangeDetail } from "../../components/sub-material-flag-input";
import "../../components/sub-signature-pad";

type TriState = "OK" | "EJ OK" | "-" | "";

export interface PackagingControlRecord {
  id: string;
  controlId: string;
  parentBatchId?: string;
  slotIndex: number;
  slotType: "startup" | "hourly";
  time: string;
  cartonBatchNo: string;
  cartonArticleNo: string;
  cartonScanId: string;
  cartonImagePath: string;
  canLabelOk: TriState;
  canLabelBatchNo: string;
  canLabelArticleNo: string;
  canLabelScanId: string;
  canLabelImagePath: string;
  gluedCartonOk: TriState;
  shrinkFilmBatchNo: string;
  shrinkFilmArticleNo: string;
  shrinkFilmScanId: string;
  shrinkFilmImagePath: string;
  casesPerPallet: number | null;
  wrappedPalletOk: TriState;
  palletMarkingArticleNo: string;
  palletMarkingBatchNo: string;
  palletMarkingScanId: string;
  palletMarkingImagePath: string;
  palletMarkingMatch: boolean | null;
  palletsProduced: number | null;
  trayOrCartonLabelOk: TriState;
  signature: string;
  signatureImage: string;
  createdAt?: any;
}

@customElement("sub-packaging-control-modal")
export class SubPackagingControlModal extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      .tri-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 10px 12px;
        border: 1.5px solid var(--border-color);
        border-radius: 10px;
        background: var(--bg-subtle);
      }

      .tri-row.ok {
        border-color: var(--status-active-border);
        background: var(--status-active-bg);
      }

      .tri-row.ejok {
        border-color: var(--status-danger-border);
        background: var(--status-danger-bg);
      }

      .tri-label {
        font-weight: 700;
        font-size: 13.5px;
        color: var(--text-primary);
      }

      .tri-btns {
        display: inline-flex;
        gap: 6px;
      }

      .tri-btn {
        min-width: 56px;
        min-height: 36px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1.5px solid var(--border-color);
        background: var(--bg-card);
        color: var(--text-secondary);
        font-weight: 800;
        font-size: 12.5px;
        cursor: pointer;
        font-family: inherit;
      }

      .tri-btn.active-ok {
        background: var(--status-active);
        border-color: var(--status-active);
        color: #fff;
      }

      .tri-btn.active-ejok {
        background: var(--status-danger);
        border-color: var(--status-danger);
        color: #fff;
      }

      .tri-btn.active-na {
        background: #475569;
        border-color: #475569;
        color: #fff;
      }

      .section-box {
        border: 1px solid var(--border-color);
        border-radius: 12px;
        padding: 12px 14px;
        background: var(--bg-subtle);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .section-title {
        font-size: 12px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-muted);
        display: flex;
        align-items: center;
        gap: 6px;
      }

      .target-warn {
        border-color: var(--status-danger) !important;
        background: var(--status-danger-bg) !important;
      }
    `,
  ];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: Object }) batch: Record<string, any> | null = null;
  @property({ type: Object }) existingControl: PackagingControlRecord | null = null;
  @property({ type: Object }) inheritedDefaults: Partial<PackagingControlRecord> | null = null;
  @property({ type: Number }) nextSlotIndex = 0;
  @property({ type: String }) defaultSign = "";

  @state() private slotIndex = 0;
  @state() private time = formatTimeHHMM();
  @state() private cartonBatchNo = "";
  @state() private cartonArticleNo = "";
  @state() private cartonScanId = "";
  @state() private cartonImagePath = "";
  @state() private canLabelOk: TriState = "-";
  @state() private canLabelBatchNo = "";
  @state() private canLabelArticleNo = "";
  @state() private canLabelScanId = "";
  @state() private canLabelImagePath = "";
  @state() private gluedCartonOk: TriState = "OK";
  @state() private shrinkFilmBatchNo = "";
  @state() private shrinkFilmArticleNo = "";
  @state() private shrinkFilmScanId = "";
  @state() private shrinkFilmImagePath = "";
  @state() private casesPerPallet = "";
  @state() private wrappedPalletOk: TriState = "OK";
  @state() private palletMarkingArticleNo = "";
  @state() private palletMarkingBatchNo = "";
  @state() private palletMarkingScanId = "";
  @state() private palletMarkingImagePath = "";
  @state() private palletMarkingMatch: boolean | null = null;
  @state() private palletsProduced = "";
  @state() private trayOrCartonLabelOk: TriState = "OK";
  @state() private signature = "";
  @state() private signatureImage = "";
  @state() private saving = false;
  @state() private deleting = false;
  @state() private error = "";

  connectedCallback(): void {
    super.connectedCallback();
    const snap = this.batch?.receptBomSnapshot ?? {};
    const hasCanLabel = Boolean(Number(snap.Has_Can_Label ?? 0));
    const bomCasesPerPallet = snap.DFPs_Per_Pallet != null ? String(snap.DFPs_Per_Pallet) : "";

    if (this.existingControl) {
      const c = this.existingControl;
      this.slotIndex = Number(c.slotIndex ?? 0);
      this.time = String(c.time || formatTimeHHMM()).slice(0, 5);
      this.cartonBatchNo = c.cartonBatchNo || "";
      this.cartonArticleNo = c.cartonArticleNo || "";
      this.cartonScanId = c.cartonScanId || "";
      this.cartonImagePath = c.cartonImagePath || "";
      this.canLabelOk = c.canLabelOk || (hasCanLabel ? "OK" : "-");
      this.canLabelBatchNo = c.canLabelBatchNo || "";
      this.canLabelArticleNo = c.canLabelArticleNo || "";
      this.canLabelScanId = c.canLabelScanId || "";
      this.canLabelImagePath = c.canLabelImagePath || "";
      this.gluedCartonOk = c.gluedCartonOk || "OK";
      this.shrinkFilmBatchNo = c.shrinkFilmBatchNo || "";
      this.shrinkFilmArticleNo = c.shrinkFilmArticleNo || "";
      this.shrinkFilmScanId = c.shrinkFilmScanId || "";
      this.shrinkFilmImagePath = c.shrinkFilmImagePath || "";
      this.casesPerPallet = c.casesPerPallet != null ? String(c.casesPerPallet) : bomCasesPerPallet;
      this.wrappedPalletOk = c.wrappedPalletOk || "OK";
      this.palletMarkingArticleNo = c.palletMarkingArticleNo || "";
      this.palletMarkingBatchNo = c.palletMarkingBatchNo || "";
      this.palletMarkingScanId = c.palletMarkingScanId || "";
      this.palletMarkingImagePath = c.palletMarkingImagePath || "";
      this.palletMarkingMatch = c.palletMarkingMatch ?? null;
      this.palletsProduced = c.palletsProduced != null ? String(c.palletsProduced) : "";
      this.trayOrCartonLabelOk = c.trayOrCartonLabelOk || "OK";
      this.signature = c.signature || this.defaultSign;
      this.signatureImage = c.signatureImage || "";
      return;
    }

    const inh = this.inheritedDefaults ?? {};
    const pkgSum = this.batch?.packagingSummary ?? {};
    this.slotIndex = this.nextSlotIndex;
    this.time = formatTimeHHMM();
    this.cartonBatchNo = inh.cartonBatchNo || pkgSum.cartonBatchNo || "";
    this.cartonArticleNo = inh.cartonArticleNo || pkgSum.cartonArticleNo || "";
    this.cartonScanId = inh.cartonScanId || "";
    this.cartonImagePath = inh.cartonImagePath || pkgSum.cartonImagePath || "";
    this.canLabelOk = inh.canLabelOk || (hasCanLabel ? "OK" : "-");
    this.canLabelBatchNo = inh.canLabelBatchNo || pkgSum.canLabelBatchNo || "";
    this.canLabelArticleNo = inh.canLabelArticleNo || pkgSum.canLabelArticleNo || "";
    this.canLabelScanId = inh.canLabelScanId || "";
    this.canLabelImagePath = inh.canLabelImagePath || pkgSum.canLabelImagePath || "";
    this.gluedCartonOk = this.slotIndex === 0 ? "OK" : inh.gluedCartonOk || "OK";
    this.shrinkFilmBatchNo = inh.shrinkFilmBatchNo || pkgSum.shrinkFilmBatchNo || "";
    this.shrinkFilmArticleNo = inh.shrinkFilmArticleNo || pkgSum.shrinkFilmArticleNo || "";
    this.shrinkFilmScanId = inh.shrinkFilmScanId || "";
    this.shrinkFilmImagePath = inh.shrinkFilmImagePath || pkgSum.shrinkFilmImagePath || "";
    this.casesPerPallet =
      inh.casesPerPallet != null ? String(inh.casesPerPallet) : bomCasesPerPallet;
    this.wrappedPalletOk = "OK";
    this.palletMarkingArticleNo =
      inh.palletMarkingArticleNo ||
      pkgSum.palletMarkingArticleNo ||
      String(this.batch?.bancoArt ?? "");
    this.palletMarkingBatchNo = inh.palletMarkingBatchNo || pkgSum.palletMarkingBatchNo || "";
    this.palletMarkingScanId = inh.palletMarkingScanId || "";
    this.palletMarkingImagePath =
      inh.palletMarkingImagePath || pkgSum.palletMarkingImagePath || "";
    this.palletsProduced =
      this.slotIndex === 0
        ? "0"
        : inh.palletsProduced != null
        ? String(inh.palletsProduced)
        : pkgSum.palletsProduced != null
        ? String(pkgSum.palletsProduced)
        : "";
    this.trayOrCartonLabelOk = "OK";
    this.signature = this.defaultSign;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private getTrayLabelTitle(): string {
    const tray = String(this.batch?.receptBomSnapshot?.DFP_Tray ?? "").toLowerCase();
    if (tray.includes("tråg") || tray.includes("tray")) return "Trågetikett OK";
    if (tray.includes("kartong") || tray.includes("box")) return "Kartongetikett OK";
    return "Tråg-/Kartongetikett OK";
  }

  private renderTriState(label: string, val: TriState, onChange: (v: TriState) => void) {
    return html`
      <div class="tri-row ${val === "OK" ? "ok" : val === "EJ OK" ? "ejok" : ""}">
        <span class="tri-label">${label}</span>
        <div class="tri-btns">
          <button
            type="button"
            class="tri-btn ${val === "OK" ? "active-ok" : ""}"
            @click=${() => onChange("OK")}
          >
            OK
          </button>
          <button
            type="button"
            class="tri-btn ${val === "EJ OK" ? "active-ejok" : ""}"
            @click=${() => onChange("EJ OK")}
          >
            EJ OK
          </button>
          <button
            type="button"
            class="tri-btn ${val === "-" ? "active-na" : ""}"
            @click=${() => onChange("-")}
          >
            –
          </button>
        </div>
      </div>
    `;
  }

  private async handleSave(): Promise<void> {
    const batchDocId = this.batch?.id || this.existingControl?.parentBatchId;
    if (!batchDocId) {
      this.error = "Ingen batch kopplad till kontrollen.";
      return;
    }

    this.error = "";
    this.saving = true;
    try {
      await callFn("logPackagingControl", {
        batchDocId,
        line: this.line,
        controlId: this.existingControl?.id || this.existingControl?.controlId || undefined,
        slotIndex: this.slotIndex,
        slotType: this.slotIndex === 0 ? "startup" : "hourly",
        time: this.time,
        cartonBatchNo: this.cartonBatchNo,
        cartonArticleNo: this.cartonArticleNo,
        cartonScanId: this.cartonScanId,
        cartonImagePath: this.cartonImagePath,
        canLabelOk: this.canLabelOk,
        canLabelBatchNo: this.canLabelBatchNo,
        canLabelArticleNo: this.canLabelArticleNo,
        canLabelScanId: this.canLabelScanId,
        canLabelImagePath: this.canLabelImagePath,
        gluedCartonOk: this.gluedCartonOk,
        shrinkFilmBatchNo: this.shrinkFilmBatchNo,
        shrinkFilmArticleNo: this.shrinkFilmArticleNo,
        shrinkFilmScanId: this.shrinkFilmScanId,
        shrinkFilmImagePath: this.shrinkFilmImagePath,
        casesPerPallet: this.casesPerPallet.trim() ? Number(this.casesPerPallet.replace(",", ".")) : null,
        wrappedPalletOk: this.wrappedPalletOk,
        palletMarkingArticleNo: this.palletMarkingArticleNo,
        palletMarkingBatchNo: this.palletMarkingBatchNo,
        palletMarkingScanId: this.palletMarkingScanId,
        palletMarkingImagePath: this.palletMarkingImagePath,
        palletMarkingMatch: this.palletMarkingMatch,
        palletsProduced: this.palletsProduced.trim()
          ? Number(this.palletsProduced.replace(",", "."))
          : null,
        trayOrCartonLabelOk: this.trayOrCartonLabelOk,
        signature: this.signature || this.defaultSign,
        signatureImage: this.signatureImage || "",
      });

      this.dispatchEvent(new CustomEvent("saved", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte spara P02-kontrollen.";
    } finally {
      this.saving = false;
    }
  }

  private async handleDelete(): Promise<void> {
    if (!this.existingControl) return;
    const batchDocId = this.batch?.id || this.existingControl.parentBatchId;
    const controlId = this.existingControl.id || this.existingControl.controlId;
    if (!batchDocId || !controlId) return;
    if (!window.confirm("Ta bort denna kartongvikare-kontroll?")) return;

    this.deleting = true;
    try {
      await callFn("deletePackagingControl", { batchDocId, controlId });
      this.dispatchEvent(new CustomEvent("deleted", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte ta bort kontrollen.";
    } finally {
      this.deleting = false;
    }
  }

  render() {
    const snap = this.batch?.receptBomSnapshot ?? {};
    const hasCanLabel = Boolean(Number(snap.Has_Can_Label ?? 0));
    const expectedCases = snap.DFPs_Per_Pallet != null ? Number(snap.DFPs_Per_Pallet) : null;
    const enteredCases = this.casesPerPallet.trim() ? Number(this.casesPerPallet) : null;
    const casesMismatch =
      expectedCases !== null &&
      enteredCases !== null &&
      !Number.isNaN(enteredCases) &&
      enteredCases !== expectedCases;

    const batchDocId = String(this.batch?.id ?? "");
    const batchCode = String(this.batch?.batchId ?? "");
    const bancoArt = String(this.batch?.bancoArt ?? "");
    const slotTitle = this.slotIndex === 0 ? "Uppstartskontroll" : `Timkontroll #${this.slotIndex}`;

    return html`
      <div class="modal-backdrop" @click=${(e: Event) => e.target === e.currentTarget && this.close()}>
        <div class="modal-sheet">
          <div class="modal-header">
            <div>
              <h2>
                ${this.existingControl ? `Redigera ${slotTitle}` : `Ny ${slotTitle} (P02)`}
              </h2>
              <div class="muted">
                ${this.batch?.name || "Batch"} · Art.nr ${bancoArt || "–"} · Batch ${batchCode || "–"}
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" @click=${() => this.close()}>
              ${faIcon("xmark")}
            </button>
          </div>

          <div class="modal-body">
            ${this.error ? html`<div class="alert alert-danger">${this.error}</div>` : nothing}

            <div class="grid-2">
              <div class="field">
                <label>Kontrolltid</label>
                <input
                  type="time"
                  .value=${this.time}
                  @input=${(e: Event) => (this.time = (e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>Kolumn</label>
                <select
                  .value=${String(this.slotIndex)}
                  @change=${(e: Event) =>
                    (this.slotIndex = Number((e.target as HTMLSelectElement).value))}
                >
                  <option value="0" ?selected=${this.slotIndex === 0}>Uppstart</option>
                  ${Array.from({ length: 12 }, (_, i) => i + 1).map(
                    (n) => html`<option value=${String(n)} ?selected=${this.slotIndex === n}>
                      Timme ${n}
                    </option>`
                  )}
                </select>
              </div>
            </div>

            <div class="section-box">
              <div class="section-title">${faIcon("camera")} Materialbatcher & Pallflaggor (AI-OCR)</div>

              <sub-material-flag-input
                label="Kartong / Tråg – Batchnr & Art.nr"
                material-type="carton"
                batch-placeholder="Kartong Batchnr..."
                article-placeholder="Kartong Art.nr"
                .batchCode=${this.cartonBatchNo}
                .articleNo=${this.cartonArticleNo}
                .scanId=${this.cartonScanId}
                .imagePath=${this.cartonImagePath}
                batch-doc-id=${batchDocId}
                production-batch=${batchCode}
                line=${this.line}
                @flag-change=${(e: CustomEvent<MaterialFlagChangeDetail>) => {
                  this.cartonBatchNo = e.detail.batchCode;
                  this.cartonArticleNo = e.detail.articleNo;
                  this.cartonScanId = e.detail.scanId;
                  this.cartonImagePath = e.detail.imagePath;
                }}
              ></sub-material-flag-input>

              <sub-material-flag-input
                label="Krympplast – Batchnr & Art.nr"
                material-type="shrink_film"
                batch-placeholder="Krympplast Batchnr..."
                article-placeholder="Film Art.nr"
                .batchCode=${this.shrinkFilmBatchNo}
                .articleNo=${this.shrinkFilmArticleNo}
                .scanId=${this.shrinkFilmScanId}
                .imagePath=${this.shrinkFilmImagePath}
                batch-doc-id=${batchDocId}
                production-batch=${batchCode}
                line=${this.line}
                @flag-change=${(e: CustomEvent<MaterialFlagChangeDetail>) => {
                  this.shrinkFilmBatchNo = e.detail.batchCode;
                  this.shrinkFilmArticleNo = e.detail.articleNo;
                  this.shrinkFilmScanId = e.detail.scanId;
                  this.shrinkFilmImagePath = e.detail.imagePath;
                }}
              ></sub-material-flag-input>

              ${this.renderTriState(
                hasCanLabel
                  ? `Burketikett OK (${snap.Can_Label_Name || "Etikett enligt BOM"})`
                  : "Burketikett OK (ej burketikett enligt BOM)",
                this.canLabelOk,
                (v) => (this.canLabelOk = v)
              )}

              ${this.canLabelOk !== "-"
                ? html`
                    <sub-material-flag-input
                      label="Burketikett – Batchnr & Art.nr"
                      material-type="can_label"
                      batch-placeholder="Burketikett Batchnr..."
                      article-placeholder="Etikett Art.nr"
                      .batchCode=${this.canLabelBatchNo}
                      .articleNo=${this.canLabelArticleNo}
                      .scanId=${this.canLabelScanId}
                      .imagePath=${this.canLabelImagePath}
                      batch-doc-id=${batchDocId}
                      production-batch=${batchCode}
                      line=${this.line}
                      @flag-change=${(e: CustomEvent<MaterialFlagChangeDetail>) => {
                        this.canLabelBatchNo = e.detail.batchCode;
                        this.canLabelArticleNo = e.detail.articleNo;
                        this.canLabelScanId = e.detail.scanId;
                        this.canLabelImagePath = e.detail.imagePath;
                      }}
                    ></sub-material-flag-input>
                  `
                : nothing}
            </div>

            <div class="section-box">
              <div class="section-title">${faIcon("clipboardCheck")} Pall- & Kartongkontroller</div>

              ${this.renderTriState("Limmad kartong OK", this.gluedCartonOk, (v) => (this.gluedCartonOk = v))}
              ${this.renderTriState("Plastad pall OK", this.wrappedPalletOk, (v) => (this.wrappedPalletOk = v))}
              ${this.renderTriState(
                this.getTrayLabelTitle(),
                this.trayOrCartonLabelOk,
                (v) => (this.trayOrCartonLabelOk = v)
              )}

              <div class="grid-2">
                <div class="field">
                  <label>
                    Rätt antal kolli/pall
                    ${expectedCases !== null ? html`<span class="muted">(BOM: ${expectedCases})</span>` : nothing}
                  </label>
                  <input
                    type="number"
                    inputmode="numeric"
                    class=${casesMismatch ? "target-warn" : ""}
                    placeholder=${expectedCases !== null ? String(expectedCases) : "t.ex. 60"}
                    .value=${this.casesPerPallet}
                    @input=${(e: Event) =>
                      (this.casesPerPallet = (e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="field">
                  <label>Antal körda pall (totalt)</label>
                  <input
                    type="number"
                    inputmode="numeric"
                    min="0"
                    placeholder="t.ex. 18"
                    .value=${this.palletsProduced}
                    @input=${(e: Event) =>
                      (this.palletsProduced = (e.target as HTMLInputElement).value)}
                  />
                </div>
              </div>

              <sub-material-flag-input
                label="Pallmärk. Artikel & Batchnr (färdig pallflagga)"
                material-type="pallet_label"
                article-placeholder="Art.nr (t.ex. 19194)"
                batch-placeholder="Batchnr på pallflagga..."
                .articleNo=${this.palletMarkingArticleNo}
                .batchCode=${this.palletMarkingBatchNo}
                .scanId=${this.palletMarkingScanId}
                .imagePath=${this.palletMarkingImagePath}
                batch-doc-id=${batchDocId}
                production-batch=${batchCode}
                expected-article=${bancoArt}
                expected-batch=${batchCode}
                line=${this.line}
                @flag-change=${(e: CustomEvent<MaterialFlagChangeDetail>) => {
                  this.palletMarkingArticleNo = e.detail.articleNo;
                  this.palletMarkingBatchNo = e.detail.batchCode;
                  this.palletMarkingScanId = e.detail.scanId;
                  this.palletMarkingImagePath = e.detail.imagePath;
                  if (e.detail.matchesExpectedBatch !== undefined) {
                    this.palletMarkingMatch = e.detail.matchesExpectedBatch;
                  }
                }}
              ></sub-material-flag-input>
            </div>

            <div class="grid-2">
              <div class="field">
                <label>Signatur (initialer)</label>
                <input
                  type="text"
                  maxlength="12"
                  placeholder="t.ex. AE"
                  .value=${this.signature}
                  @input=${(e: Event) =>
                    (this.signature = (e.target as HTMLInputElement).value.toUpperCase())}
                />
              </div>
              <div>
                <sub-signature-pad
                  label="Handskriven signatur (valfri)"
                  .value=${this.signatureImage}
                  @signature-change=${(e: CustomEvent<{ dataUrl: string }>) =>
                    (this.signatureImage = e.detail.dataUrl)}
                ></sub-signature-pad>
              </div>
            </div>
          </div>

          <div class="modal-footer">
            <div>
              ${this.existingControl
                ? html`
                    <button
                      type="button"
                      class="btn btn-danger btn-sm"
                      ?disabled=${this.deleting || this.saving}
                      @click=${() => void this.handleDelete()}
                    >
                      ${faIcon("trash")} ${this.deleting ? "Tar bort..." : "Ta bort"}
                    </button>
                  `
                : nothing}
            </div>
            <div class="modal-footer-right">
              <button type="button" class="btn btn-secondary" @click=${() => this.close()}>
                Avbryt
              </button>
              <button
                type="button"
                class="btn btn-success"
                ?disabled=${this.saving}
                @click=${() => void this.handleSave()}
              >
                ${faIcon("floppyDisk")} ${this.saving ? "Sparar..." : "Spara kontroll"}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sub-packaging-control-modal": SubPackagingControlModal;
  }
}
