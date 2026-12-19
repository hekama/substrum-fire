import { LitElement, css, html, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import {
  calculateStopDurationMinutes,
  formatTimeHHMM,
  LineId,
  LineMachine,
  StopType,
} from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";
import "../../components/sub-voice-input";
import "../../components/sub-camera-input";

const STOP_TYPES: StopType[] = ["Tekniskt", "Operativt", "Sortbyte", "Planerat", "Annat"];

@customElement("sub-stop-modal")
export class SubStopModal extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      .chip-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }

      .chip {
        min-height: 40px;
        padding: 8px 12px;
        border-radius: 10px;
        border: 1.5px solid var(--border-color);
        background: var(--bg-card);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        font-family: inherit;
        color: var(--text-primary);
      }

      .chip.selected {
        border-color: var(--brand-primary);
        background: var(--brand-soft);
        color: var(--brand-primary);
      }
    `,
  ];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: String }) shiftId = "";
  @property({ type: Object }) batch: Record<string, any> | null = null;
  @property({ type: Object }) existingStop: Record<string, any> | null = null;
  @property({ type: Array }) machines: LineMachine[] = [];
  @property({ type: Boolean }) autoTriggered = false;

  @state() private start = formatTimeHHMM();
  @state() private stop = "";
  @state() private selectedMachineNames: string[] = [];
  @state() private type: StopType = "Operativt";
  @state() private cause = "";
  @state() private image = "";
  @state() private saving = false;
  @state() private deleting = false;
  @state() private error = "";

  private syncedStopId: string | null = null;

  private syncFromProps(force = false): void {
    if (this.existingStop) {
      const id = String(this.existingStop.id || this.existingStop.stopId || "");
      if (force || this.syncedStopId !== id) {
        this.syncedStopId = id;
        this.start = String(this.existingStop.start || formatTimeHHMM()).slice(0, 5);
        this.stop = String(this.existingStop.stop || "").slice(0, 5);
        const rawMachine = String(this.existingStop.machine || "").trim();
        this.selectedMachineNames = rawMachine
          ? rawMachine
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
        const rawType = String(this.existingStop.type || "Tekniskt") as StopType;
        this.type = rawType === "Oklassificerat" ? "Tekniskt" : rawType;
        this.cause = String(this.existingStop.cause || "");
        this.image = String(this.existingStop.image || "");
      } else if (!this.stop && this.existingStop.stop) {
        this.stop = String(this.existingStop.stop).slice(0, 5);
      }
    } else if (force) {
      this.syncedStopId = null;
      this.start = formatTimeHHMM();
      this.stop = "";
      this.selectedMachineNames = [];
      this.type = this.autoTriggered ? "Tekniskt" : "Operativt";
      this.cause = "";
      this.image = "";
    }
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.syncFromProps(true);
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("existingStop")) {
      this.syncFromProps(false);
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private toggleMachine(label: string): void {
    const exists = this.selectedMachineNames.includes(label);
    const next = exists
      ? this.selectedMachineNames.filter((m) => m !== label)
      : [...this.selectedMachineNames, label];
    this.selectedMachineNames = next;
    if (next.length > 0) {
      this.type = "Tekniskt";
    }
  }

  private get isReasonRequired(): boolean {
    return Boolean(this.autoTriggered || this.existingStop?.needsClassification);
  }

  private async handleSave(): Promise<void> {
    if (!this.start) {
      this.error = "Ange starttid för stoppet.";
      return;
    }
    if (this.isReasonRequired && !this.cause.trim()) {
      this.error = "Ange en anledning/orsak till produktionsstoppet innan du sparar.";
      return;
    }

    this.error = "";
    this.saving = true;
    try {
      const machineStr = this.selectedMachineNames.join(", ");
      const stopId = this.existingStop
        ? String(this.existingStop.id || this.existingStop.stopId || "")
        : undefined;

      if (!this.existingStop && !this.stop) {
        // Starta pågående stopp
        await callFn("startStop", {
          line: this.line,
          type: this.type,
          machine: machineStr || null,
          cause: this.cause.trim() || null,
          image: this.image || null,
        });
      } else {
        await callFn("saveStop", {
          line: this.line,
          shiftId: this.shiftId || undefined,
          stopId,
          type: this.type,
          machine: machineStr || null,
          cause: this.cause.trim() || null,
          image: this.image || null,
          start: this.start,
          stop: this.stop || "",
          bancoArt: this.batch?.bancoArt ?? null,
          needsClassification: false,
        });
      }

      this.dispatchEvent(new CustomEvent("saved", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte spara stoppet.";
    } finally {
      this.saving = false;
    }
  }

  private async handleDelete(): Promise<void> {
    if (!this.existingStop || !this.shiftId) return;
    const stopId = String(this.existingStop.id || this.existingStop.stopId || "");
    if (!stopId) return;
    if (!window.confirm("Vill du ta bort detta produktionsstopp?")) return;

    this.deleting = true;
    try {
      await callFn("deleteStop", { shiftId: this.shiftId, stopId, line: this.line });
      this.dispatchEvent(new CustomEvent("deleted", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte ta bort stoppet.";
    } finally {
      this.deleting = false;
    }
  }

  render() {
    const duration = calculateStopDurationMinutes(this.start, this.stop || undefined);
    const mustExplain = this.isReasonRequired;

    return html`
      <div
        class="modal-backdrop"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget && !mustExplain) {
            this.close();
          }
        }}
      >
        <div class="modal-sheet">
          <div class="modal-header">
            <div>
              <h2>
                ${mustExplain
                  ? "Registrera stopp – Stillestånd ≥ 2 min"
                  : this.existingStop
                    ? "Redigera produktionsstopp"
                    : "Registrera produktionsstopp"}
              </h2>
              <div class="muted">
                Linje ${this.line}
                ${this.batch?.batchId
                  ? ` · Batch ${this.batch.batchId}`
                  : this.existingStop?.batchCode
                    ? ` · Batch ${this.existingStop.batchCode}`
                    : ""}
              </div>
            </div>
            ${!mustExplain
              ? html`
                  <button type="button" class="btn btn-sm btn-ghost" @click=${() => this.close()}>
                    ${faIcon("xmark")}
                  </button>
                `
              : nothing}
          </div>

          <div class="modal-body">
            ${mustExplain
              ? html`
                  <div class="alert alert-danger">
                    <strong>
                      ${faIcon("circleStop")} Linje ${this.line} har stått still i minst 2 minuter
                      (sedan kl ${this.start}).
                    </strong>
                    <br />
                    Starttiden har fyllts i automatiskt. Ange maskin och anledning nedan.
                  </div>
                `
              : nothing}

            ${this.error ? html`<div class="alert alert-danger">${this.error}</div>` : nothing}

            <div class="grid-2">
              <div class="field">
                <label>Starttid *</label>
                <input
                  type="time"
                  .value=${this.start}
                  @input=${(e: Event) => (this.start = (e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>Stopptid (lämna tom om stoppet pågår)</label>
                <div style="display:flex;gap:8px;">
                  <input
                    type="time"
                    .value=${this.stop}
                    @input=${(e: Event) => (this.stop = (e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class="btn btn-sm btn-secondary"
                    @click=${() => (this.stop = formatTimeHHMM())}
                  >
                    Nu
                  </button>
                </div>
                ${this.stop
                  ? html`<span class="muted">Varaktighet: <strong>${duration} min</strong></span>`
                  : html`<span class="muted">Pågående stopp – avslutas med 1 klick från listan.</span>`}
              </div>
            </div>

            ${this.machines.length > 0
              ? html`
                  <div class="field">
                    <label>Berörd maskin på linje ${this.line} (sätter automatiskt typ = Tekniskt)</label>
                    <div class="chip-grid">
                      ${this.machines.map((m) => {
                        const label = m.name || m.id;
                        return html`
                          <button
                            type="button"
                            class="chip ${this.selectedMachineNames.includes(label) ? "selected" : ""}"
                            @click=${() => this.toggleMachine(label)}
                          >
                            ${m.id && m.id !== m.name ? `${m.id} – ${m.name}` : label}
                          </button>
                        `;
                      })}
                    </div>
                  </div>
                `
              : nothing}

            <div class="field">
              <label>Stopptyp</label>
              <div class="chip-grid">
                ${STOP_TYPES.map(
                  (t) => html`
                    <button
                      type="button"
                      class="chip ${this.type === t ? "selected" : ""}"
                      @click=${() => (this.type = t)}
                    >
                      ${t}
                    </button>
                  `
                )}
              </div>
            </div>

            <sub-voice-input
              label=${mustExplain
                ? "Orsak / Anledning * (obligatorisk – tala in på svenska eller skriv)"
                : "Orsak (tala in på svenska eller skriv)"}
              ?required=${mustExplain}
              maxLength="500"
              .value=${this.cause}
              placeholder="T.ex. Fastklämd burk i stjärnhjul vid förslutaren..."
              @value-change=${(e: CustomEvent<{ value: string }>) => {
                this.cause = e.detail.value;
                if (this.error && this.cause.trim()) this.error = "";
              }}
            ></sub-voice-input>

            <sub-camera-input
              label="Bild av felet (frivilligt)"
              .value=${this.image}
              @photo-captured=${(e: CustomEvent<{ dataUrl: string }>) =>
                (this.image = e.detail.dataUrl)}
            ></sub-camera-input>
          </div>

          <div class="modal-footer">
            ${this.existingStop && !mustExplain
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
                ${mustExplain ? "Skjut upp" : "Avbryt"}
              </button>
              <button
                type="button"
                class="btn btn-danger"
                ?disabled=${this.saving}
                @click=${() => void this.handleSave()}
              >
                ${faIcon("circleStop")}
                ${this.saving
                  ? "Sparar..."
                  : mustExplain
                    ? "Spara & kvittera stopp"
                    : this.existingStop
                      ? "Spara ändringar"
                      : "Spara stopp"}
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
    "sub-stop-modal": SubStopModal;
  }
}
