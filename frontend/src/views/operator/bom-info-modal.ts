import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import { buildDriveRecipeUrl } from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";

export interface BomModalInput {
  bancoArt: string;
  name: string;
  productType?: string | null;
  comment?: string | null;
  /** Redan inläst BOM-data från LEFT JOIN Artiklar eller receptBomSnapshot */
  bom?: Record<string, any> | null;
}

@customElement("sub-bom-info-modal")
export class SubBomInfoModal extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      .bom-section {
        border: 1px solid var(--border-color);
        border-radius: 12px;
        padding: 12px 14px;
        background: var(--bg-subtle);
      }

      .bom-section-title {
        font-size: 12px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-muted);
        margin-bottom: 10px;
        display: flex;
        align-items: center;
        gap: 6px;
      }

      .bom-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px 14px;
      }

      @media (max-width: 560px) {
        .bom-grid {
          grid-template-columns: 1fr;
        }
      }

      .bom-item {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      .bom-label {
        font-size: 11px;
        font-weight: 700;
        color: var(--text-muted);
      }

      .bom-val {
        font-size: 14px;
        font-weight: 700;
        color: var(--text-primary);
        word-break: break-word;
      }

      .bom-val.mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 13px;
      }

      .recipe-card {
        border: 1.5px solid var(--brand-primary);
        background: var(--brand-soft);
        border-radius: 12px;
        padding: 12px 14px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
    `,
  ];

  @property({ type: Object }) target!: BomModalInput;

  @state() private data: Record<string, any> = {};
  @state() private loading = false;
  @state() private error = "";

  connectedCallback(): void {
    super.connectedCallback();
    this.data = { ...(this.target?.bom ?? {}) };
    if (this.target?.bancoArt && !this.hasDetailedBom(this.data)) {
      void this.fetchFullBom(this.target.bancoArt);
    }
  }

  private hasDetailedBom(obj: Record<string, any>): boolean {
    return (
      obj.Lid != null ||
      obj.Can != null ||
      obj.GTIN != null ||
      obj.Brix_Nominal != null ||
      obj.Recepie_file != null
    );
  }

  private async fetchFullBom(bancoArt: string): Promise<void> {
    this.loading = true;
    this.error = "";
    try {
      const res = await callFn<{ ok: boolean; article: Record<string, any> | null }>(
        "getArticleInfo",
        { bancoArt }
      );
      if (res.article) {
        this.data = { ...this.data, ...res.article };
      }
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte hämta artikelns BOM från Firestore.";
    } finally {
      this.loading = false;
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private val(v: unknown, suffix = ""): string {
    if (v === null || v === undefined || String(v).trim() === "") return "–";
    return `${String(v).trim()}${suffix}`;
  }

  private renderItem(label: string, value: string, mono = false) {
    return html`
      <div class="bom-item">
        <span class="bom-label">${label}</span>
        <span class="bom-val ${mono ? "mono" : ""}">${value}</span>
      </div>
    `;
  }

  render() {
    const d = this.data;
    const recipeUrl = buildDriveRecipeUrl(d.Recepie_file);
    const hasLabel = d.Has_Can_Label === 1 || d.Has_Can_Label === true;
    const totalPerPallet =
      d.DFP_Size && d.DFPs_Per_Pallet
        ? Number(d.DFP_Size) * Number(d.DFPs_Per_Pallet)
        : null;

    const hasLine1 =
      d.co2_Setting_L1 != null || d.Mixer_Setting_L1 != null;
    const hasLine2 =
      d.co2_Setting_L2 != null ||
      d.Mixer_Setting_L2 != null ||
      d.Mixer_Water_Setting_L2 != null;

    return html`
      <div
        class="modal-backdrop"
        @click=${(e: Event) => e.target === e.currentTarget && this.close()}
      >
        <div class="modal-sheet">
          <div class="modal-header">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:2px;">
                <span class="badge badge-info">${faIcon("circleInfo")} BOM & Recept</span>
                ${this.target.bancoArt
                  ? html`<span class="badge badge-done">Art. ${this.target.bancoArt}</span>`
                  : nothing}
                ${d.Brand
                  ? html`<span class="badge badge-done">${d.Brand}</span>`
                  : nothing}
                ${this.target.productType
                  ? html`<span class="badge badge-done">${this.target.productType}</span>`
                  : nothing}
              </div>
              <h2>${this.target.name || d.Name || "Artikelinformation"}</h2>
              ${d.Name_Print && d.Name_Print !== this.target.name
                ? html`<div class="muted">Etikettnamn: ${d.Name_Print}</div>`
                : nothing}
            </div>
            <button type="button" class="btn btn-sm btn-ghost" @click=${() => this.close()}>
              ${faIcon("xmark")}
            </button>
          </div>

          <div class="modal-body">
            ${this.loading
              ? html`<div class="muted">Hämtar komplett BOM från Artiklar...</div>`
              : nothing}
            ${this.error ? html`<div class="alert alert-danger">${this.error}</div>` : nothing}

            ${this.target.comment
              ? html`
                  <div class="alert alert-warning">
                    <strong>${faIcon("comment")} Planerarkommentar:</strong> ${this.target.comment}
                  </div>
                `
              : nothing}

            <!-- RECEPT -->
            <div class="recipe-card">
              <div>
                <div style="font-weight:800;font-size:14px;display:flex;align-items:center;gap:7px;">
                  ${faIcon("filePdf", { color: "#dc2626" })} Tapprecept (PDF)
                </div>
                <div class="muted">
                  ${recipeUrl
                    ? "Öppnas direkt från Google Drive i ny flik"
                    : "Ingen receptfil kopplad till artikeln"}
                </div>
              </div>
              ${recipeUrl
                ? html`
                    <a
                      href=${recipeUrl}
                      target="_blank"
                      rel="noopener"
                      class="btn btn-primary"
                      @click=${() =>
                        this.dispatchEvent(
                          new CustomEvent("recipe-opened", {
                            detail: { bancoArt: this.target?.bancoArt },
                            bubbles: true,
                            composed: true,
                          })
                        )}
                    >
                      ${faIcon("upRightFromSquare")} Öppna recept
                    </a>
                  `
                : html`<span class="badge badge-done">Saknas</span>`}
            </div>

            <!-- FÖRPACKNING & BOM -->
            <div class="bom-section">
              <div class="bom-section-title">${faIcon("boxOpen")} Förpackning & BOM</div>
              <div class="bom-grid">
                ${this.renderItem("Burk / Flaska", this.val(d.Can))}
                ${this.renderItem("Lock / Kork", this.val(d.Lid))}
                ${this.renderItem("Storlek", this.val(d.Product_Size, " ml"))}
                ${this.renderItem("Tråg / DFP", this.val(d.DFP_Tray))}
                ${this.renderItem("Antal per tråg", this.val(d.DFP_Size, " st"))}
                ${this.renderItem(
                  "Tråg per pall",
                  d.DFPs_Per_Pallet
                    ? `${d.DFPs_Per_Pallet} tråg${totalPerPallet ? ` (${totalPerPallet.toLocaleString("sv-SE")} st/pall)` : ""}`
                    : "–"
                )}
                ${this.renderItem("Palltyp", this.val(d.Pallet_Type))}
                ${this.renderItem(
                  "Burketikett",
                  hasLabel ? `Ja${d.Can_Label_Name ? ` (${d.Can_Label_Name})` : ""}` : "Nej"
                )}
                ${this.renderItem("Bäst före-dagar", this.val(d.BB, " dagar"))}
                ${this.renderItem("Batchprefix", this.val(d.Batch), true)}
                ${this.renderItem("Kundartikel", this.val(d.Customer_Art), true)}
              </div>
            </div>

            <!-- RIKTVÄRDEN & MASKININSTÄLLNINGAR -->
            <div class="bom-section">
              <div class="bom-section-title">${faIcon("flask")} Riktvärden & Maskininställningar</div>
              <div class="bom-grid">
                ${this.renderItem("Brix (nominellt)", this.val(d.Brix_Nominal))}
                ${this.renderItem("CO2 (nominellt)", this.val(d.co2_Nominal, " g/l"))}
                ${this.renderItem("Pastörtemp", this.val(d.Pasteur_Temp, " °C"))}
              </div>

              ${hasLine1 || hasLine2
                ? html`
                    <div
                      class="bom-grid"
                      style="margin-top:10px;padding-top:10px;border-top:1px solid #e2e8f0;"
                    >
                      ${hasLine1
                        ? this.renderItem(
                            "B01 / L1 – CO2 & Mixer",
                            `CO2: ${this.val(d.co2_Setting_L1)} · Mixer: ${this.val(d.Mixer_Setting_L1)}`
                          )
                        : nothing}
                      ${hasLine2
                        ? this.renderItem(
                            "B02 / L2 – CO2, Mixer & Vatten",
                            `CO2: ${this.val(d.co2_Setting_L2)} · Mixer: ${this.val(d.Mixer_Setting_L2)} · Vatten: ${this.val(d.Mixer_Water_Setting_L2)}`
                          )
                        : nothing}
                    </div>
                  `
                : nothing}
            </div>

            <!-- STRECKKODER -->
            <div class="bom-section">
              <div class="bom-section-title">${faIcon("barcode")} Streckkoder (GTIN)</div>
              <div class="bom-grid">
                ${this.renderItem("GTIN (Burk/Flaska)", this.val(d.GTIN), true)}
                ${this.renderItem("GTIN DFP (Tråg)", this.val(d.GTIN_DFP), true)}
                ${this.renderItem("GTIN Pall", this.val(d.GTIN_Pallet), true)}
              </div>
            </div>
          </div>

          <div class="modal-footer">
            <div class="modal-footer-right">
              <button type="button" class="btn btn-secondary" @click=${() => this.close()}>
                Stäng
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
    "sub-bom-info-modal": SubBomInfoModal;
  }
}
