import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import { LineId } from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";
import "../../components/sub-voice-input";
import "../../components/sub-camera-input";
import "../../components/sub-signature-pad";

export interface ShiftDeviationItem {
  id: string;
  bancoArt: string;
  fault: string;
  amount: number | null;
  signedBy: string;
  signatureImage?: string;
  image?: string;
  createdAt?: string;
}

@customElement("sub-deviation-modal")
export class SubDeviationModal extends LitElement {
  static styles = [operatorSharedStyles];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: String }) shiftId = "";
  @property({ type: Object }) batch: Record<string, any> | null = null;
  @property({ type: Array }) existingList: ShiftDeviationItem[] = [];
  @property({ type: Object }) existingDeviation: ShiftDeviationItem | null = null;
  @property({ type: String }) defaultSign = "";

  @state() private bancoArt = "";
  @state() private fault = "";
  @state() private amount = 0;
  @state() private image = "";
  @state() private signatureImage = "";
  @state() private saving = false;
  @state() private deleting = false;
  @state() private error = "";

  connectedCallback(): void {
    super.connectedCallback();
    if (this.existingDeviation) {
      this.bancoArt = this.existingDeviation.bancoArt || "";
      this.fault = this.existingDeviation.fault || "";
      this.amount = Number(this.existingDeviation.amount || 0);
      this.image = this.existingDeviation.image || "";
      this.signatureImage = this.existingDeviation.signatureImage || "";
    } else {
      this.bancoArt = String(this.batch?.bancoArt || "");
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async handleSave(): Promise<void> {
    if (!this.fault.trim()) {
      this.error = "Beskriv orsaken till avvikelsen (tala eller skriv).";
      return;
    }
    if (!this.shiftId) {
      this.error = "Saknar aktivt skift.";
      return;
    }

    this.error = "";
    this.saving = true;
    try {
      const nextItem: ShiftDeviationItem = {
        id:
          this.existingDeviation?.id ||
          (typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `dev_${Date.now()}`),
        bancoArt: this.bancoArt.trim(),
        fault: this.fault.trim(),
        amount: Math.max(0, Number(this.amount) || 0),
        signedBy: this.existingDeviation?.signedBy || this.defaultSign || "",
        signatureImage: this.signatureImage || "",
        image: this.image || "",
        createdAt: this.existingDeviation?.createdAt || new Date().toISOString(),
      };

      const nextList = this.existingDeviation
        ? this.existingList.map((d) => (d.id === nextItem.id ? nextItem : d))
        : [...this.existingList, nextItem];

      await callFn("updateShiftReport", {
        shiftId: this.shiftId,
        avvikelser: nextList,
      });

      this.dispatchEvent(new CustomEvent("saved", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte spara avvikelsen.";
    } finally {
      this.saving = false;
    }
  }

  private async handleDelete(): Promise<void> {
    if (!this.existingDeviation || !this.shiftId) return;
    if (!window.confirm("Vill du ta bort denna avvikelse?")) return;

    this.deleting = true;
    try {
      const nextList = this.existingList.filter((d) => d.id !== this.existingDeviation!.id);
      await callFn("updateShiftReport", {
        shiftId: this.shiftId,
        avvikelser: nextList,
      });
      this.dispatchEvent(new CustomEvent("deleted", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte ta bort avvikelsen.";
    } finally {
      this.deleting = false;
    }
  }

  render() {
    return html`
      <div class="modal-backdrop" @click=${(e: Event) => e.target === e.currentTarget && this.close()}>
        <div class="modal-sheet">
          <div class="modal-header">
            <div>
              <h2>${this.existingDeviation ? "Redigera avvikelse" : "Registrera avvikelse"}</h2>
              <div class="muted">
                Linje ${this.line}
                ${this.batch?.batchId ? ` · Batch ${this.batch.batchId}` : ""}
                (speglas till Tappningsrapporten)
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
                <label>Artikelnummer (Banco_Art)</label>
                <input
                  type="text"
                  placeholder="t.ex. 27889"
                  .value=${this.bancoArt}
                  @input=${(e: Event) => (this.bancoArt = (e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>Antal berörda burkar / flaskor</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  .value=${String(this.amount)}
                  @input=${(e: Event) =>
                    (this.amount = Number((e.target as HTMLInputElement).value) || 0)}
                />
              </div>
            </div>

            <sub-voice-input
              label="Orsak till avvikelse"
              required
              maxLength="255"
              .value=${this.fault}
              placeholder="Tala in eller skriv vad som avvek..."
              @value-change=${(e: CustomEvent<{ value: string }>) => (this.fault = e.detail.value)}
            ></sub-voice-input>

            <sub-camera-input
              label="Bild av avvikelsen (ej obligatorisk)"
              .value=${this.image}
              @photo-captured=${(e: CustomEvent<{ dataUrl: string }>) =>
                (this.image = e.detail.dataUrl)}
            ></sub-camera-input>

            <sub-signature-pad
              label="Signatur"
              .value=${this.signatureImage}
              @signature-change=${(e: CustomEvent<{ dataUrl: string }>) =>
                (this.signatureImage = e.detail.dataUrl)}
            ></sub-signature-pad>
          </div>

          <div class="modal-footer">
            ${this.existingDeviation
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
                class="btn btn-primary"
                ?disabled=${this.saving}
                @click=${() => void this.handleSave()}
              >
                ${faIcon("warning")}
                ${this.saving
                  ? "Sparar..."
                  : this.existingDeviation
                    ? "Spara ändringar"
                    : "Spara avvikelse"}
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
    "sub-deviation-modal": SubDeviationModal;
  }
}
