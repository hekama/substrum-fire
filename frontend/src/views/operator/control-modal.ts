import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import {
  CheckResult,
  formatTimeHHMM,
  isOutsideTarget,
  LineId,
  parseNum,
} from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";
import "../../components/sub-camera-input";
import "../../components/sub-signature-pad";

@customElement("sub-control-modal")
export class SubControlModal extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      .sensory-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }

      @media (max-width: 560px) {
        .sensory-grid {
          grid-template-columns: 1fr;
        }
      }

      .sensory-item {
        border: 1.5px solid var(--border-color);
        border-radius: 10px;
        padding: 11px 13px;
        background: var(--bg-subtle);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        cursor: pointer;
        user-select: none;
        transition: border-color 0.15s ease, background 0.15s ease;
      }

      .sensory-item.is-ok {
        border-color: var(--status-active-border);
        background: var(--status-active-bg);
      }

      .sensory-item.is-ejok {
        border-color: var(--status-danger-border);
        background: var(--status-danger-bg);
      }

      .slider-right {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        flex-shrink: 0;
      }

      .slider-state {
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.02em;
      }

      .slider-state.ok {
        color: var(--status-active);
      }

      .slider-state.ejok {
        color: var(--status-danger);
      }

      .slider-state.unset {
        color: var(--text-muted);
      }

      .toggle-track {
        width: 52px;
        height: 28px;
        border-radius: 999px;
        background: #cbd5e1;
        position: relative;
        flex-shrink: 0;
        transition: background 0.18s ease;
      }

      .toggle-track.on {
        background: var(--status-active);
      }

      .toggle-track.off-danger {
        background: var(--status-danger);
      }

      .toggle-thumb {
        position: absolute;
        top: 3px;
        left: 3px;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
        transition: transform 0.18s ease;
      }

      .toggle-track.on .toggle-thumb {
        transform: translateX(24px);
      }
    `,
  ];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: Object }) batch: Record<string, any> | null = null;
  @property({ type: Object }) existingControl: Record<string, any> | null = null;
  @property({ type: Number }) liveUnitsCount?: number;
  @property({ type: Number }) liveBrix?: number;
  @property({ type: String }) defaultSign = "";

  @state() private time = formatTimeHHMM();
  @state() private curAmount = 0;
  @state() private taste: CheckResult = "OK";
  @state() private aroma: CheckResult = "OK";
  @state() private appearance: CheckResult = "OK";
  @state() private fillLevel: CheckResult = "OK";
  @state() private brix = "";
  @state() private co2 = "";
  @state() private pasteurReading = "";
  @state() private ph = "";
  @state() private markingImage = "";
  @state() private markingCheck?: CheckResult;
  @state() private markingMatchPercentage?: number;
  @state() private reasoning = "";
  @state() private aiStatus: "idle" | "analyzing" | CheckResult = "idle";
  @state() private signatureImage = "";
  @state() private marksShiftChange = false;
  @state() private saving = false;
  @state() private deleting = false;
  @state() private error = "";

  connectedCallback(): void {
    super.connectedCallback();
    if (this.existingControl) {
      const c = this.existingControl;
      this.time = String(c.time || formatTimeHHMM()).slice(0, 5);
      this.curAmount = Number(c.curAmount ?? 0);
      this.taste = c.taste === "EJ OK" ? "EJ OK" : "OK";
      this.aroma = c.aroma === "EJ OK" ? "EJ OK" : "OK";
      this.appearance = c.appearence === "EJ OK" ? "EJ OK" : "OK";
      this.fillLevel = c.fillLevel === "EJ OK" ? "EJ OK" : "OK";
      this.brix = c.brix != null ? String(c.brix) : "";
      this.co2 = c.co2 != null ? String(c.co2) : "";
      this.pasteurReading = c.pasteurReading != null ? String(c.pasteurReading) : "";
      this.ph = c.pH != null ? String(c.pH) : "";
      this.markingImage = String(c.markingImage || "");
      this.markingCheck =
        c.markingCheck === true ? "OK" : c.markingCheck === false ? "EJ OK" : undefined;
      this.markingMatchPercentage =
        c.markingMatchPercentage !== undefined && c.markingMatchPercentage !== ""
          ? Number(String(c.markingMatchPercentage).replace("%", ""))
          : undefined;
      this.reasoning = String(c.reasoning || "");
      this.aiStatus = this.markingCheck || "idle";
      this.signatureImage = String(c.signatureImage || "");
      this.marksShiftChange = Boolean(c.marksShiftChange);
      return;
    }

    if (this.batch) {
      const startCount = Number(this.batch.startCount || 0);
      this.curAmount =
        typeof this.liveUnitsCount === "number" && this.liveUnitsCount >= startCount
          ? this.liveUnitsCount
          : startCount;
      if (typeof this.liveBrix === "number" && Number.isFinite(this.liveBrix)) {
        this.brix = this.liveBrix.toFixed(2);
      }
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async runAiValidation(dataUrl: string): Promise<void> {
    if (!dataUrl) return;
    const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!match) return;

    this.aiStatus = "analyzing";
    try {
      const res = await callFn<{
        ok: boolean;
        configured: boolean;
        status: CheckResult;
        matchPercentage: number;
        reasoning: string;
      }>("validateMarking", {
        mimeType: match[1],
        imageBase64: match[2],
        expectedBatchId: String(this.batch?.batchId || ""),
        expectedBbDate: String(this.batch?.bb || ""),
      });

      this.markingCheck = res.configured ? res.status : this.markingCheck;
      this.markingMatchPercentage = res.configured ? res.matchPercentage : undefined;
      this.reasoning = res.reasoning || "";
      this.aiStatus = res.configured ? res.status : "EJ OK";
    } catch (err: any) {
      this.reasoning = err?.message ?? "AI-validering misslyckades – bedöm märkningen manuellt.";
      this.aiStatus = "EJ OK";
    }
  }

  private async handleSave(): Promise<void> {
    const phNum = parseNum(this.ph);
    if (phNum !== null && (phNum < 0 || phNum > 13)) {
      this.error = "pH måste ligga mellan 0.0 och 13.0.";
      return;
    }

    this.error = "";
    this.saving = true;
    try {
      await callFn("logControl", {
        line: this.line,
        batchDocId: this.batch?.id || this.existingControl?.parentBatchId,
        controlId: this.existingControl?.id || this.existingControl?.controlId || undefined,
        time: this.time,
        curAmount: this.curAmount,
        taste: this.taste,
        aroma: this.aroma,
        appearence: this.appearance,
        fillLevel: this.fillLevel,
        brix: parseNum(this.brix),
        co2: parseNum(this.co2),
        pasteurReading: parseNum(this.pasteurReading),
        pH: phNum,
        markingImage: this.markingImage || null,
        markingCheck:
          this.markingCheck === "OK" ? true : this.markingCheck === "EJ OK" ? false : null,
        markingMatchPercentage:
          this.markingMatchPercentage !== undefined ? String(this.markingMatchPercentage) : null,
        reasoning: this.reasoning || null,
        signature: this.defaultSign || "",
        signatureImage: this.signatureImage || null,
        marksShiftChange: this.marksShiftChange,
      });

      this.dispatchEvent(new CustomEvent("saved", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte spara kontrollen.";
    } finally {
      this.saving = false;
    }
  }

  private async handleDelete(): Promise<void> {
    if (!this.existingControl) return;
    const batchDocId = this.batch?.id || this.existingControl.parentBatchId;
    const controlId = this.existingControl.id || this.existingControl.controlId;
    if (!batchDocId || !controlId) return;
    if (!window.confirm("Vill du ta bort denna kvalitetskontroll?")) return;

    this.deleting = true;
    try {
      await callFn("deleteControl", { batchDocId, controlId });
      this.dispatchEvent(new CustomEvent("deleted", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte ta bort kontrollen.";
    } finally {
      this.deleting = false;
    }
  }

  private renderSensory(
    label: string,
    current: CheckResult | undefined,
    onChange: (val: CheckResult) => void
  ) {
    const isOk = current === "OK";
    const isEjOk = current === "EJ OK";
    const nextVal: CheckResult = isOk ? "EJ OK" : "OK";

    return html`
      <div
        class="sensory-item ${isOk ? "is-ok" : isEjOk ? "is-ejok" : ""}"
        role="switch"
        tabindex="0"
        aria-checked=${isOk ? "true" : "false"}
        @click=${() => onChange(nextVal)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            onChange(nextVal);
          }
        }}
      >
        <span style="font-weight:700;font-size:14px;">${label}</span>
        <div class="slider-right">
          <span class="slider-state ${isOk ? "ok" : isEjOk ? "ejok" : "unset"}">
            ${isOk ? "OK" : isEjOk ? "EJ OK" : "Ej bedömd"}
          </span>
          <div class="toggle-track ${isOk ? "on" : isEjOk ? "off-danger" : ""}">
            <div class="toggle-thumb"></div>
          </div>
        </div>
      </div>
    `;
  }

  render() {
    const snap = this.batch?.receptBomSnapshot ?? {};
    const batchLabel = String(this.batch?.batchId || "–");
    const bbDate = String(this.batch?.bb || "–");

    const brixWarn = isOutsideTarget(parseNum(this.brix), snap.Brix_Nominal, 0.25, 0.25);
    const co2Warn = isOutsideTarget(parseNum(this.co2), snap.co2_Nominal, 0.4, 0.4);
    const pasteurWarn = isOutsideTarget(parseNum(this.pasteurReading), snap.Pasteur_Temp, 2, 2);

    return html`
      <div class="modal-backdrop" @click=${(e: Event) => e.target === e.currentTarget && this.close()}>
        <div class="modal-sheet">
          <div class="modal-header">
            <div>
              <h2>
                ${this.existingControl
                  ? "Redigera kvalitetskontroll"
                  : "Ny kvalitetskontroll (Stickprov)"}
              </h2>
              <div class="muted">
                Batch ${batchLabel}${this.batch?.bancoArt ? ` – ${this.batch.bancoArt} (Bäst före: ${bbDate})` : ""}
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
                <label>Tidpunkt</label>
                <input
                  type="time"
                  .value=${this.time}
                  @input=${(e: Event) => (this.time = (e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>Antal burkar (räknarställning)</label>
                <input
                  type="number"
                  min="0"
                  step="500"
                  .value=${String(this.curAmount)}
                  @input=${(e: Event) =>
                    (this.curAmount = Number((e.target as HTMLInputElement).value) || 0)}
                />
              </div>
            </div>

            <div class="field">
              <label>Sensorisk & visuell kontroll</label>
              <div class="sensory-grid">
                ${this.renderSensory("Smak", this.taste, (v) => (this.taste = v))}
                ${this.renderSensory("Lukt", this.aroma, (v) => (this.aroma = v))}
                ${this.renderSensory("Utseende", this.appearance, (v) => (this.appearance = v))}
                ${this.renderSensory("Fyllnivå", this.fillLevel, (v) => (this.fillLevel = v))}
              </div>
            </div>

            <div class="grid-2">
              <div class="field">
                <label>
                  Brix
                  ${snap.Brix_Nominal != null
                    ? html`<span class="target-hint">[ Riktvärde: ${snap.Brix_Nominal} ]</span>`
                    : nothing}
                </label>
                <input
                  type="number"
                  step="0.01"
                  class=${brixWarn ? "warn-input" : ""}
                  placeholder=${snap.Brix_Nominal != null ? String(snap.Brix_Nominal) : "t.ex. 1.40"}
                  .value=${this.brix}
                  @input=${(e: Event) => (this.brix = (e.target as HTMLInputElement).value)}
                />
              </div>

              <div class="field">
                <label>
                  CO2 (g/l)
                  ${snap.co2_Nominal != null
                    ? html`<span class="target-hint">[ Riktvärde: ${snap.co2_Nominal} g/l ]</span>`
                    : nothing}
                </label>
                <input
                  type="number"
                  step="0.01"
                  class=${co2Warn ? "warn-input" : ""}
                  placeholder=${snap.co2_Nominal != null ? String(snap.co2_Nominal) : "t.ex. 5.20"}
                  .value=${this.co2}
                  @input=${(e: Event) => (this.co2 = (e.target as HTMLInputElement).value)}
                />
              </div>

              <div class="field">
                <label>
                  Pastör (°C)
                  ${snap.Pasteur_Temp != null
                    ? html`<span class="target-hint">[ Riktvärde: ${snap.Pasteur_Temp} °C ]</span>`
                    : nothing}
                </label>
                <input
                  type="number"
                  step="0.1"
                  class=${pasteurWarn ? "warn-input" : ""}
                  placeholder=${snap.Pasteur_Temp != null ? String(snap.Pasteur_Temp) : "74.0"}
                  .value=${this.pasteurReading}
                  @input=${(e: Event) =>
                    (this.pasteurReading = (e.target as HTMLInputElement).value)}
                />
              </div>

              <div class="field">
                <label>pH (0.0 – 13.0)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="13"
                  placeholder="t.ex. 3.45"
                  .value=${this.ph}
                  @input=${(e: Event) => (this.ph = (e.target as HTMLInputElement).value)}
                />
              </div>
            </div>

            <sub-camera-input
              label="Märkning foto (Bäst före: ${bbDate} | Batch: ${batchLabel})"
              enableAiValidation
              .value=${this.markingImage}
              .aiStatus=${this.aiStatus}
              .aiPercentage=${this.markingMatchPercentage}
              .aiReasoning=${this.reasoning}
              @photo-captured=${(e: CustomEvent<{ dataUrl: string }>) => {
                this.markingImage = e.detail.dataUrl;
                if (e.detail.dataUrl) {
                  void this.runAiValidation(e.detail.dataUrl);
                } else {
                  this.aiStatus = "idle";
                  this.markingCheck = undefined;
                  this.markingMatchPercentage = undefined;
                  this.reasoning = "";
                }
              }}
              @validate-ai=${(e: CustomEvent<{ dataUrl: string }>) =>
                void this.runAiValidation(e.detail.dataUrl)}
            ></sub-camera-input>

            ${this.renderSensory(
              "Manuell bedömning märkning",
              this.markingCheck,
              (v) => (this.markingCheck = v)
            )}

            <label style="display:flex;align-items:center;gap:8px;font-size:14px;cursor:pointer;">
              <input
                type="checkbox"
                .checked=${this.marksShiftChange}
                @change=${(e: Event) =>
                  (this.marksShiftChange = (e.target as HTMLInputElement).checked)}
              />
              Markera som kontroll vid skiftbyte
            </label>

            <sub-signature-pad
              label="Signatur kontrollant"
              .value=${this.signatureImage}
              @signature-change=${(e: CustomEvent<{ dataUrl: string }>) =>
                (this.signatureImage = e.detail.dataUrl)}
            ></sub-signature-pad>
          </div>

          <div class="modal-footer">
            ${this.existingControl
              ? html`
                  <button
                    type="button"
                    class="btn btn-sm btn-danger"
                    ?disabled=${this.deleting || this.saving}
                    @click=${() => void this.handleDelete()}
                  >
                    ${faIcon("trash")} Ta bort
                  </button>
                `
              : nothing}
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
                ${faIcon("check")}
                ${this.saving
                  ? "Sparar..."
                  : this.existingControl
                    ? "Spara ändringar"
                    : "Spara kontroll"}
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
    "sub-control-modal": SubControlModal;
  }
}
