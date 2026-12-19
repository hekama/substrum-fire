import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import {
  buildDriveRecipeUrl,
  formatTimeHHMM,
  LineId,
  PlannedOrder,
  validateGtin,
} from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";
import "../../components/sub-barcode-input";
import "../../components/sub-doc-ocr-input";
import "../../components/sub-voice-input";

@customElement("sub-batch-start-modal")
export class SubBatchStartModal extends LitElement {
  static styles = [operatorSharedStyles];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: Object }) order: PlannedOrder | null = null;
  @property({ type: Number }) liveUnitsCount?: number;
  @property({ type: String }) prevBatchStopTime = "";

  @state() private manualBancoArt = "";
  @state() private manualName = "";
  @state() private batchId = "";
  @state() private gtin = "";
  @state() private lidBatchNo = "";
  @state() private palletType = "EUR";
  @state() private bbDate = "";
  @state() private start = formatTimeHHMM();
  @state() private startCount = 0;
  @state() private comment = "";
  @state() private articleInfo: Record<string, any> | null = null;
  @state() private loadingArticle = false;
  @state() private error = "";
  @state() private saving = false;
  @state() private recipeOpened = false;

  connectedCallback(): void {
    super.connectedCallback();
    void this.initFromOrder();
  }

  private async initFromOrder(): Promise<void> {
    this.start = formatTimeHHMM();
    const bancoArt = this.order?.Banco_Art?.trim() || "";
    if (!bancoArt) {
      this.palletType = "EUR";
      this.startCount = 0;
      return;
    }

    this.loadingArticle = true;
    try {
      const res = await callFn<{
        ok: boolean;
        article: Record<string, any> | null;
        suggestedBatchId: string;
        suggestedBB: string;
        suggestedStartCount: number;
      }>("getArticleInfo", {
        bancoArt,
        orderId: this.order?.id ?? null,
      });

      this.articleInfo = res.article ?? null;
      this.batchId = res.suggestedBatchId || `${bancoArt}`;
      this.bbDate = res.suggestedBB || "";
      this.palletType = res.article?.Pallet_Type || this.order?.Pallet_Type || "EUR";
      this.startCount =
        typeof this.liveUnitsCount === "number" && this.liveUnitsCount > (res.suggestedStartCount || 0)
          ? this.liveUnitsCount
          : res.suggestedStartCount || 0;
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte hämta artikelinformation.";
    } finally {
      this.loadingArticle = false;
    }
  }

  private async lookupManualArticle(): Promise<void> {
    const art = this.manualBancoArt.trim();
    if (!art) return;
    this.loadingArticle = true;
    this.error = "";
    try {
      const res = await callFn<{
        ok: boolean;
        article: Record<string, any> | null;
        suggestedBatchId: string;
        suggestedBB: string;
      }>("getArticleInfo", { bancoArt: art });
      this.articleInfo = res.article ?? null;
      if (res.article?.Name && !this.manualName) this.manualName = String(res.article.Name);
      if (res.suggestedBatchId) this.batchId = res.suggestedBatchId;
      if (res.suggestedBB) this.bbDate = res.suggestedBB;
      if (res.article?.Pallet_Type) this.palletType = String(res.article.Pallet_Type);
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte slå upp artikeln.";
    } finally {
      this.loadingArticle = false;
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private async handleSave(): Promise<void> {
    const bancoArt = this.order?.Banco_Art?.trim() || this.manualBancoArt.trim() || null;
    const name = this.order?.Name || this.manualName.trim() || this.articleInfo?.Name || "";
    const expectedGtin = String(this.articleInfo?.GTIN || this.order?.GTIN || "").trim();

    if (!bancoArt && !name) {
      this.error = "Ange artikelnummer (Banco_Art) eller produktnamn.";
      return;
    }
    if (expectedGtin) {
      const check = validateGtin(this.gtin, expectedGtin);
      if (!check.valid) {
        this.error = check.message;
        return;
      }
    }
    if (!this.batchId.trim()) {
      this.error = "BatchID krävs.";
      return;
    }

    this.error = "";
    this.saving = true;
    try {
      const res = await callFn<{
        ok: boolean;
        appsheetId: string;
        batchId: string;
        autoSortbyteMin?: number | null;
      }>("startBatch", {
        line: this.line,
        orderId: this.order?.id ?? null,
        bancoArt,
        name: name || undefined,
        productType: this.order?.Product_Type ?? this.articleInfo?.Product_Type ?? null,
        orderAmount: this.order?.Amount ?? null,
        batchId: this.batchId.trim(),
        gtin: this.gtin.trim() || null,
        verifyGtin: Boolean(expectedGtin),
        lidBatchNo: this.lidBatchNo.trim() || null,
        palletType: this.palletType,
        bb: this.bbDate.trim() || null,
        startTime: this.start,
        startCount: Number(this.startCount) || 0,
        comment: this.comment.trim() || null,
      });

      this.dispatchEvent(
        new CustomEvent("started", {
          detail: { ...res, bancoArt, recipeOpened: this.recipeOpened },
          bubbles: true,
          composed: true,
        })
      );
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte starta batchen.";
    } finally {
      this.saving = false;
    }
  }

  render() {
    const expectedGtin = String(this.articleInfo?.GTIN || this.order?.GTIN || "").trim();
    const lid = this.articleInfo?.Lid || this.order?.Lid || "";
    const can = this.articleInfo?.Can || this.order?.Can || "";
    const size = this.articleInfo?.Product_Size || this.order?.Product_Size || "";
    const tray = this.articleInfo?.DFP_Tray || this.order?.DFP_Tray || "";
    const dfpSize = this.articleInfo?.DFP_Size || this.order?.DFP_Size || "";
    const dfpsPerPallet = this.articleInfo?.DFPs_Per_Pallet || this.order?.DFPs_Per_Pallet || "";
    const brixNom = this.articleInfo?.Brix_Nominal ?? this.order?.Brix_Nominal;
    const co2Nom = this.articleInfo?.co2_Nominal ?? this.order?.co2_Nominal;
    const pasteur = this.articleInfo?.Pasteur_Temp ?? this.order?.Pasteur_Temp;
    const recipeUrl = buildDriveRecipeUrl(
      this.articleInfo?.Recepie_file || this.order?.Recepie_file
    );

    return html`
      <div class="modal-backdrop" @click=${(e: Event) => e.target === e.currentTarget && this.close()}>
        <div class="modal-sheet">
          <div class="modal-header">
            <div>
              <h2>
                ${this.order
                  ? `Starta batch – ${this.order.Banco_Art ?? ""}`
                  : `Starta manuell batch (${this.line})`}
              </h2>
              <div class="muted">
                ${this.order ? this.order.Name : "Fyll i artikelnummer och streckkod"}
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" @click=${() => this.close()}>
              ${faIcon("xmark")}
            </button>
          </div>

          <div class="modal-body">
            ${!this.order
              ? html`
                  <div class="grid-2">
                    <div class="field">
                      <label>Banco Art.nr *</label>
                      <div style="display:flex;gap:8px;">
                        <input
                          type="text"
                          placeholder="t.ex. 27889"
                          .value=${this.manualBancoArt}
                          @input=${(e: Event) =>
                            (this.manualBancoArt = (e.target as HTMLInputElement).value)}
                        />
                        <button
                          type="button"
                          class="btn btn-secondary"
                          ?disabled=${this.loadingArticle}
                          @click=${() => void this.lookupManualArticle()}
                        >
                          ${faIcon("magnifyingGlass")}
                        </button>
                      </div>
                    </div>
                    <div class="field">
                      <label>Produktnamn</label>
                      <input
                        type="text"
                        placeholder="Hämtas automatiskt..."
                        .value=${this.manualName}
                        @input=${(e: Event) =>
                          (this.manualName = (e.target as HTMLInputElement).value)}
                      />
                    </div>
                  </div>
                `
              : nothing}

            ${lid || can || brixNom != null
              ? html`
                  <div
                    class="card"
                    style="background:var(--bg-subtle);padding:12px;font-size:13px;line-height:1.55;"
                  >
                    <div>
                      <strong>Lock:</strong> ${lid || "–"} &nbsp;|&nbsp;
                      <strong>Burk:</strong> ${can || "–"}${size ? ` (${size} ml)` : ""}
                    </div>
                    ${tray || dfpSize
                      ? html`
                          <div>
                            <strong>Tråg:</strong> ${tray || "–"}
                            ${dfpSize ? `(${dfpSize} st/tråg${dfpsPerPallet ? `, ${dfpsPerPallet} tråg/pall` : ""})` : ""}
                          </div>
                        `
                      : nothing}
                    <div>
                      <strong>Riktvärden:</strong>
                      Brix ${brixNom ?? "–"} | CO2 ${co2Nom ?? "–"} g/l | Pastör ${pasteur ?? "–"} °C
                    </div>
                    ${recipeUrl
                      ? html`
                          <div style="margin-top:6px;">
                            <a
                              href=${recipeUrl}
                              target="_blank"
                              rel="noopener"
                              class="btn btn-sm btn-secondary"
                              style="min-height:32px;"
                              @click=${() => {
                                this.recipeOpened = true;
                              }}
                            >
                              ${faIcon(this.recipeOpened ? "check" : "filePdf", this.recipeOpened ? { color: "#16a34a" } : undefined)}
                              Öppna recept-PDF (Google Drive)
                            </a>
                          </div>
                        `
                      : nothing}
                  </div>
                `
              : nothing}

            ${this.prevBatchStopTime
              ? html`
                  <div class="alert alert-info">
                    <strong>Automatiskt Sortbyte:</strong> Eventuell tidslucka sedan föregående batch
                    (avslutad kl ${this.prevBatchStopTime}) bokförs automatiskt som
                    <em>Sortbyte</em>-stopp när batchen startas.
                  </div>
                `
              : nothing}

            ${this.error ? html`<div class="alert alert-danger">${this.error}</div>` : nothing}

            <sub-barcode-input
              label="EAN / GTIN (Burkens streckkod)"
              ?required=${Boolean(expectedGtin)}
              .value=${this.gtin}
              .expectedValue=${expectedGtin}
              placeholder="Skanna burkens GTIN eller ange 0000"
              @value-change=${(e: CustomEvent<{ value: string }>) => (this.gtin = e.detail.value)}
            ></sub-barcode-input>

            <sub-doc-ocr-input
              label="Batchnummer lock (foto på pallflagga eller skriv)"
              search-for="Batchnummer lock"
              field-tag="lid_batch"
              saveimage="true"
              production-batch=${this.batchId}
              line=${this.line}
              .value=${this.lidBatchNo}
              placeholder="Fotografera pallflaggan eller skriv lockets batchnummer"
              @value-change=${(e: CustomEvent<{ value: string }>) =>
                (this.lidBatchNo = e.detail.value)}
            ></sub-doc-ocr-input>

            <div class="grid-2">
              <div class="field">
                <label>BatchID *</label>
                <input
                  type="text"
                  .value=${this.batchId}
                  @input=${(e: Event) => (this.batchId = (e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>Bäst före (YYYY-MM-DD)</label>
                <input
                  type="date"
                  .value=${this.bbDate}
                  @input=${(e: Event) => (this.bbDate = (e.target as HTMLInputElement).value)}
                />
              </div>
            </div>

            <div class="grid-3">
              <div class="field">
                <label>Starttid</label>
                <input
                  type="time"
                  .value=${this.start}
                  @input=${(e: Event) => (this.start = (e.target as HTMLInputElement).value)}
                />
              </div>
              <div class="field">
                <label>Starträknare (tappmaskin)</label>
                <input
                  type="number"
                  min="0"
                  step="100"
                  .value=${String(this.startCount)}
                  @input=${(e: Event) =>
                    (this.startCount = Number((e.target as HTMLInputElement).value) || 0)}
                />
              </div>
              <div class="field">
                <label>Palltyp</label>
                <select
                  .value=${this.palletType}
                  @change=${(e: Event) =>
                    (this.palletType = (e.target as HTMLSelectElement).value)}
                >
                  <option value="EUR">EUR</option>
                  <option value="CHEP">CHEP</option>
                  <option value="Engångs">Engångs</option>
                </select>
              </div>
            </div>

            <sub-voice-input
              label="Kommentar (valfri – tala eller skriv)"
              rows="2"
              .value=${this.comment}
              @value-change=${(e: CustomEvent<{ value: string }>) => (this.comment = e.detail.value)}
            ></sub-voice-input>
          </div>

          <div class="modal-footer">
            <div class="modal-footer-right">
              <button type="button" class="btn btn-secondary" @click=${() => this.close()}>
                Avbryt
              </button>
              <button
                type="button"
                class="btn btn-success"
                ?disabled=${this.saving || this.loadingArticle}
                @click=${() => void this.handleSave()}
              >
                ${faIcon("play")} ${this.saving ? "Startar..." : "Starta batch"}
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
    "sub-batch-start-modal": SubBatchStartModal;
  }
}
