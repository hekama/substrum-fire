import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import {
  calculateEmptiesCount,
  calculateProductCount,
  EMPTIES_PRESETS,
  formatTimeHHMM,
  LineId,
} from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";
import "../../components/sub-barcode-input";
import "../../components/sub-voice-input";
import "../../components/sub-signature-pad";

@customElement("sub-batch-finish-modal")
export class SubBatchFinishModal extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      .calc-box {
        background: var(--bg-subtle);
        border: 1px solid var(--border-color);
        border-radius: 10px;
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .calc-total {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding-top: 8px;
        border-top: 1px solid var(--border-color);
        font-weight: 700;
        color: var(--brand-primary);
      }

      .toggle-yn {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }

      .toggle-yn button {
        min-height: 46px;
        border-radius: 8px;
        border: 2px solid var(--border-color);
        background: var(--bg-card);
        color: var(--text-primary);
        font-weight: 700;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        font-family: inherit;
      }

      .toggle-yn button.active {
        border-color: var(--brand-primary);
        background: var(--brand-soft);
        color: var(--brand-primary);
      }
    `,
  ];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: Object }) batch!: Record<string, any>;
  @property({ type: Boolean }) handoverMode = false;
  @property({ type: Number }) liveUnitsCount?: number;

  @state() private stop = formatTimeHHMM();
  @state() private stopCount = 0;
  @state() private orderFinished = true;
  @state() private lidBatchNo = "";
  @state() private liquidAmount = "";
  @state() private emptiesPresetId = "alu330";
  @state() private emptiesPallets = 0;
  @state() private emptiesLayers = 0;
  @state() private dfpPerPallet = 114;
  @state() private productPallets = 0;
  @state() private productDfps = 0;
  @state() private signatureImage = "";
  @state() private handoverNote = "";
  @state() private saving = false;
  @state() private error = "";

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.batch) return;
    const snap = this.batch.receptBomSnapshot ?? {};
    const size = Number(snap.Product_Size || 330);
    const isPet = String(this.batch.productType || snap.Product_Type || "").toUpperCase() === "PET";
    const matching =
      EMPTIES_PRESETS.find((p) => p.productType === (isPet ? "PET" : "ALU") && p.size === size) ??
      EMPTIES_PRESETS[0];

    const startCount = Number(this.batch.startCount || 0);
    this.stop =
      this.handoverMode && this.batch.shift === "FM" ? "14:30" : formatTimeHHMM();
    this.stopCount =
      typeof this.liveUnitsCount === "number" && this.liveUnitsCount > startCount
        ? this.liveUnitsCount
        : Number(this.batch.stopCount || startCount);
    this.lidBatchNo = String(this.batch.lidBatchNo || "");
    this.emptiesPresetId = String(this.batch.emptiesPreset || matching.id);
    this.emptiesPallets = Number(this.batch.emptiesPallets || 0);
    this.emptiesLayers = Number(this.batch.emptiesLayers || 0);
    this.dfpPerPallet = Number(snap.DFPs_Per_Pallet || 114);
    this.productPallets = Number(this.batch.productPallets || 0);
    this.productDfps = Number(this.batch.productDfps || 0);
    this.liquidAmount =
      this.batch.liquidAmount != null ? String(this.batch.liquidAmount) : "";
    this.signatureImage = String(this.batch.signatureImage || "");
    const orderAmount = Number(this.batch.orderAmount || 0);
    this.orderFinished = !this.handoverMode && (orderAmount <= 0 || this.stopCount >= orderAmount);
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private onStopCountInput(val: number): void {
    this.stopCount = Math.max(0, val);
    if (!this.handoverMode) {
      const orderAmount = Number(this.batch?.orderAmount || 0);
      if (orderAmount > 0) {
        this.orderFinished = this.stopCount >= orderAmount;
      }
    }
  }

  private async handleSubmit(): Promise<void> {
    const startCount = Number(this.batch.startCount || 0);
    if (this.stopCount < startCount) {
      this.error = `Stoppräkning (${this.stopCount}) kan inte vara lägre än starträkning (${startCount}).`;
      return;
    }

    this.error = "";
    this.saving = true;
    try {
      const preset = EMPTIES_PRESETS.find((p) => p.id === this.emptiesPresetId);
      const producedThisBatch = Math.max(0, this.stopCount - startCount);

      if (!this.handoverMode && this.lidBatchNo.trim() !== String(this.batch.lidBatchNo || "")) {
        await callFn("updateBatchReport", {
          batchDocId: this.batch.id,
          lidBatchNo: this.lidBatchNo.trim(),
        });
      }

      const res = await callFn<{ ok: boolean; handover: boolean; flushedControls: number }>(
        "finishBatch",
        {
          line: this.line,
          stopTime: this.stop,
          stopCount: this.stopCount,
          orderResult: producedThisBatch,
          orderFinished: this.handoverMode ? false : this.orderFinished,
          handover: this.handoverMode,
          comment: this.handoverMode ? this.handoverNote.trim() || undefined : undefined,
          emptiesPreset: this.handoverMode ? undefined : this.emptiesPresetId,
          emptiesPallets: this.handoverMode ? undefined : this.emptiesPallets,
          emptiesLayers: this.handoverMode ? undefined : this.emptiesLayers,
          emptiesCansPerLayer: this.handoverMode ? undefined : preset?.cansPerLayer ?? null,
          emptiesLayersPerPallet: this.handoverMode ? undefined : preset?.layersPerPallet ?? null,
          productPallets: this.handoverMode ? undefined : this.productPallets,
          productDfps: this.handoverMode ? undefined : this.productDfps,
          liquidAmount:
            !this.handoverMode && this.line === "B01" && this.liquidAmount.trim() !== ""
              ? Number(this.liquidAmount.replace(",", "."))
              : undefined,
          signatureImage: this.signatureImage || undefined,
        }
      );

      this.dispatchEvent(
        new CustomEvent("finished", { detail: res, bubbles: true, composed: true })
      );
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte avsluta batchen.";
    } finally {
      this.saving = false;
    }
  }

  render() {
    const startCount = Number(this.batch.startCount || 0);
    const orderAmount = Number(this.batch.orderAmount || 0);
    const snap = this.batch.receptBomSnapshot ?? {};
    const dfpSize = Number(snap.DFP_Size || 24);
    const preset = EMPTIES_PRESETS.find((p) => p.id === this.emptiesPresetId);
    const emptiesCount = calculateEmptiesCount(this.emptiesPallets, this.emptiesLayers, preset);
    const productCount = calculateProductCount(
      this.dfpPerPallet,
      this.productPallets,
      this.productDfps,
      dfpSize
    );
    const producedThisBatch = Math.max(0, this.stopCount - startCount);

    return html`
      <div class="modal-backdrop" @click=${(e: Event) => e.target === e.currentTarget && this.close()}>
        <div class="modal-sheet">
          <div class="modal-header">
            <div>
              <h2>
                ${this.handoverMode ? "Överlämna batch till nästa skift" : "Slutför batch"} –
                ${this.batch.batchId}
              </h2>
              <div class="muted">
                ${this.batch.bancoArt ?? ""} ${this.batch.name} (Linje ${this.line})
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" @click=${() => this.close()}>
              ${faIcon("xmark")}
            </button>
          </div>

          <div class="modal-body">
            ${this.handoverMode
              ? html`
                  <div class="alert alert-info">
                    Avslutar innevarande skifts batch i Firestore och behåller ordern
                    som <strong>Pågående</strong> så nästa skift kan ta vid direkt.
                  </div>
                `
              : nothing}

            ${this.error ? html`<div class="alert alert-danger">${this.error}</div>` : nothing}

            <div class="grid-2">
              <div class="field">
                <label>Stopptid</label>
                <input
                  type="time"
                  .value=${this.stop}
                  @input=${(e: Event) => (this.stop = (e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>
                  Antal vid stopp (start: ${startCount.toLocaleString("sv-SE")})
                </label>
                <input
                  type="number"
                  min=${startCount}
                  step="500"
                  .value=${String(this.stopCount)}
                  @input=${(e: Event) =>
                    this.onStopCountInput(Number((e.target as HTMLInputElement).value) || 0)}
                />
                <span class="muted">
                  Denna batch: <strong>${producedThisBatch.toLocaleString("sv-SE")} st</strong>
                  ${orderAmount > 0 ? ` (Ordermål: ${orderAmount.toLocaleString("sv-SE")} st)` : ""}
                </span>
              </div>
            </div>

            ${this.handoverMode
              ? html`
                  <sub-voice-input
                    label="Överlämningsnotering till nästa skift"
                    rows="2"
                    .value=${this.handoverNote}
                    @value-change=${(e: CustomEvent<{ value: string }>) =>
                      (this.handoverNote = e.detail.value)}
                  ></sub-voice-input>
                `
              : html`
                  <div class="field">
                    <label>Ordern är färdigproducerad</label>
                    <div class="toggle-yn">
                      <button
                        type="button"
                        class=${this.orderFinished ? "active" : ""}
                        @click=${() => (this.orderFinished = true)}
                      >
                        ${faIcon("check")} Ja – Markera Klar
                      </button>
                      <button
                        type="button"
                        class=${!this.orderFinished ? "active" : ""}
                        @click=${() => (this.orderFinished = false)}
                      >
                        Nej – Fortsätter senare
                      </button>
                    </div>
                  </div>

                  <div class="grid-2">
                    <sub-barcode-input
                      label="Batchnummer lock"
                      .value=${this.lidBatchNo}
                      @value-change=${(e: CustomEvent<{ value: string }>) =>
                        (this.lidBatchNo = e.detail.value)}
                    ></sub-barcode-input>

                    ${this.line === "B01"
                      ? html`
                          <div class="field">
                            <label>HL till tank (endast linje B01)</label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="t.ex. 120.50"
                              .value=${this.liquidAmount}
                              @input=${(e: Event) =>
                                (this.liquidAmount = (e.target as HTMLInputElement).value)}
                            />
                          </div>
                        `
                      : nothing}
                  </div>

                  <div class="calc-box">
                    <div style="font-weight:700;font-size:14px;">Förbrukning tomburk / tomflaska</div>
                    <div class="field">
                      <label>Palltyp tomburk</label>
                      <select
                        .value=${this.emptiesPresetId}
                        @change=${(e: Event) =>
                          (this.emptiesPresetId = (e.target as HTMLSelectElement).value)}
                      >
                        ${EMPTIES_PRESETS.map(
                          (pm) => html`
                            <option value=${pm.id} ?selected=${pm.id === this.emptiesPresetId}>
                              ${pm.label}
                            </option>
                          `
                        )}
                      </select>
                    </div>
                    <div class="grid-2">
                      <div class="field">
                        <label>Fulla pallar tomburk</label>
                        <input
                          type="number"
                          min="0"
                          .value=${String(this.emptiesPallets)}
                          @input=${(e: Event) =>
                            (this.emptiesPallets = Number((e.target as HTMLInputElement).value) || 0)}
                        />
                      </div>
                      <div class="field">
                        <label>Extra lager tomburk</label>
                        <input
                          type="number"
                          min="0"
                          .value=${String(this.emptiesLayers)}
                          @input=${(e: Event) =>
                            (this.emptiesLayers = Number((e.target as HTMLInputElement).value) || 0)}
                        />
                      </div>
                    </div>
                    <div class="calc-total">
                      <span>Beräknat antal tomburk:</span>
                      <span>${emptiesCount.toLocaleString("sv-SE")} st</span>
                    </div>
                  </div>

                  <div class="calc-box">
                    <div style="font-weight:700;font-size:14px;">Producerat fullgods</div>
                    <div class="grid-3">
                      <div class="field">
                        <label>Tråg per pall</label>
                        <input
                          type="number"
                          min="1"
                          .value=${String(this.dfpPerPallet)}
                          @input=${(e: Event) =>
                            (this.dfpPerPallet = Number((e.target as HTMLInputElement).value) || 0)}
                        />
                      </div>
                      <div class="field">
                        <label>Antal pallar</label>
                        <input
                          type="number"
                          min="0"
                          .value=${String(this.productPallets)}
                          @input=${(e: Event) =>
                            (this.productPallets = Number((e.target as HTMLInputElement).value) || 0)}
                        />
                      </div>
                      <div class="field">
                        <label>Lösa tråg (${dfpSize} st/tråg)</label>
                        <input
                          type="number"
                          min="0"
                          .value=${String(this.productDfps)}
                          @input=${(e: Event) =>
                            (this.productDfps = Number((e.target as HTMLInputElement).value) || 0)}
                        />
                      </div>
                    </div>
                    <div class="calc-total">
                      <span>Beräknat fullgods:</span>
                      <span>${productCount.toLocaleString("sv-SE")} st</span>
                    </div>
                  </div>
                `}

            <sub-signature-pad
              label="Operatörssignatur"
              .value=${this.signatureImage}
              @signature-change=${(e: CustomEvent<{ dataUrl: string }>) =>
                (this.signatureImage = e.detail.dataUrl)}
            ></sub-signature-pad>
          </div>

          <div class="modal-footer">
            <div class="modal-footer-right">
              <button type="button" class="btn btn-secondary" @click=${() => this.close()}>
                Avbryt
              </button>
              <button
                type="button"
                class="btn btn-success"
                ?disabled=${this.saving}
                @click=${() => void this.handleSubmit()}
              >
                ${faIcon(this.handoverMode ? "arrowsRotate" : "check")}
                ${this.saving
                  ? "Sparar..."
                  : this.handoverMode
                    ? "Bekräfta överlämning"
                    : "Slutför batch"}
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
    "sub-batch-finish-modal": SubBatchFinishModal;
  }
}
