import { LitElement, html, css, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { callFn } from "../firebase";
import { faIcon } from "../utils/icons";
import { loadScanImageDataUrl, rememberScanImageDataUrl } from "../utils/scan-image-cache";

export type PackagingMaterialType =
  | "carton"
  | "shrink_film"
  | "can_label"
  | "pallet_label";

export interface MaterialScanResponse {
  ok: boolean;
  configured: boolean;
  materialType: PackagingMaterialType;
  batchCode: string | null;
  articleNo: string | null;
  matchedLabel: string | null;
  detectedLanguage: string | null;
  confidence: number;
  reasoning: string;
  storageSaved: boolean;
  imageReused: boolean;
  storagePath: string | null;
  scanId: string | null;
  originalScanId: string | null;
  dedupKey: string | null;
  matchesExpectedBatch: boolean | null;
}

export interface MaterialFlagChangeDetail {
  batchCode: string;
  articleNo: string;
  scanId: string;
  imagePath: string;
  imageReused?: boolean;
  matchesExpectedBatch?: boolean | null;
}

/**
 * Återanvändbar foto-OCR-komponent för P02 material- och pallflaggor (`scanMaterialFlag`).
 * Extraherar både batchkod och artikelnummer samt visar tydligt om bilden sparades på nytt
 * eller återanvändes via deduplicering för samma materialbatch.
 */
@customElement("sub-material-flag-input")
export class SubMaterialFlagInput extends LitElement {
  @property({ type: String }) label = "";
  @property({ type: String, attribute: "material-type" })
  materialType: PackagingMaterialType = "carton";
  @property({ type: String, attribute: "batch-code" }) batchCode = "";
  @property({ type: String, attribute: "article-no" }) articleNo = "";
  @property({ type: String, attribute: "image-path" }) imagePath = "";
  @property({ type: String, attribute: "scan-id" }) scanId = "";
  @property({ type: String, attribute: "batch-doc-id" }) batchDocId = "";
  @property({ type: String, attribute: "production-batch" }) productionBatchId = "";
  @property({ type: String, attribute: "expected-article" }) expectedArticleNo = "";
  @property({ type: String, attribute: "expected-batch" }) expectedBatchId = "";
  @property({ type: String }) line = "";
  @property({ type: String }) hint = "";
  @property({ type: Boolean, attribute: "show-article" }) showArticle = true;
  @property({ type: String, attribute: "batch-placeholder" }) batchPlaceholder = "Batchnr...";
  @property({ type: String, attribute: "article-placeholder" }) articlePlaceholder = "Art.nr...";
  @property({ type: Boolean }) disabled = false;

  @state() private busy = false;
  @state() private statusMsg = "";
  @state() private statusKind: "idle" | "ok" | "reused" | "warn" | "err" = "idle";
  @state() private localThumb = "";
  @state() private lightboxUrl = "";
  @state() private loadingImg = false;

  @query('input[type="file"]') private fileInput?: HTMLInputElement;

  static styles = css`
    :host {
      display: block;
      margin-bottom: 0.7rem;
    }

    .head-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 0.3rem;
    }

    label {
      font-size: 0.84rem;
      font-weight: 700;
      color: #334155;
    }

    :host-context([data-theme="dark"]) label {
      color: #cbd5e1;
    }

    .view-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid #93c5fd;
      background: #eff6ff;
      color: #1d4ed8;
      font-size: 0.72rem;
      font-weight: 700;
      cursor: pointer;
    }

    :host-context([data-theme="dark"]) .view-btn {
      background: rgba(56, 189, 248, 0.14);
      border-color: #0284c7;
      color: #38bdf8;
    }

    .inputs-row {
      display: flex;
      gap: 0.45rem;
      align-items: stretch;
      flex-wrap: wrap;
    }

    input[type="text"] {
      flex: 1 1 130px;
      min-width: 0;
      padding: 0.58rem 0.7rem;
      border-radius: 9px;
      border: 1px solid #cbd5e1;
      background: #fff;
      color: #0f172a;
      font-size: 0.94rem;
      font-family: inherit;
      box-sizing: border-box;
    }

    input.art-input {
      flex: 0.75 1 100px;
    }

    :host-context([data-theme="dark"]) input[type="text"] {
      background: #0f172a;
      color: #f8fafc;
      border-color: #334155;
    }

    input[type="text"]:focus {
      outline: none;
      border-color: #0284c7;
      box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.16);
    }

    .cam-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.35rem;
      padding: 0 0.9rem;
      min-height: 40px;
      border-radius: 9px;
      border: 1px solid #0284c7;
      background: #0284c7;
      color: #fff;
      font-size: 0.84rem;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.12s;
    }

    .cam-btn:hover:not(:disabled) {
      background: #0369a1;
    }

    .cam-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .meta {
      margin-top: 0.35rem;
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.76rem;
      line-height: 1.35;
      color: #475569;
    }

    :host-context([data-theme="dark"]) .meta {
      color: #94a3b8;
    }

    .meta.ok {
      color: #166534;
    }
    :host-context([data-theme="dark"]) .meta.ok {
      color: #4ade80;
    }

    .meta.reused {
      color: #0369a1;
    }
    :host-context([data-theme="dark"]) .meta.reused {
      color: #38bdf8;
    }

    .meta.warn {
      color: #92400e;
    }
    :host-context([data-theme="dark"]) .meta.warn {
      color: #fbbf24;
    }

    .meta.err {
      color: #b91c1c;
    }
    :host-context([data-theme="dark"]) .meta.err {
      color: #f87171;
    }

    .thumb {
      width: 36px;
      height: 36px;
      object-fit: cover;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      cursor: pointer;
      flex-shrink: 0;
    }

    .hidden-file {
      display: none;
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
      padding: 12px;
      max-width: 92vw;
      max-height: 90vh;
      display: flex;
      flex-direction: column;
      gap: 10px;
      align-items: center;
    }

    .lightbox-box img {
      max-width: 100%;
      max-height: 75vh;
      border-radius: 8px;
      display: block;
    }

    .close-btn {
      padding: 6px 16px;
      border-radius: 8px;
      border: none;
      background: #1e293b;
      color: #fff;
      font-weight: 700;
      cursor: pointer;
    }
  `;

  private emitChange(extra?: Partial<MaterialFlagChangeDetail>) {
    const detail: MaterialFlagChangeDetail = {
      batchCode: extra?.batchCode ?? this.batchCode,
      articleNo: extra?.articleNo ?? this.articleNo,
      scanId: extra?.scanId ?? this.scanId,
      imagePath: extra?.imagePath ?? this.imagePath,
      imageReused: extra?.imageReused,
      matchesExpectedBatch: extra?.matchesExpectedBatch,
    };
    this.batchCode = detail.batchCode;
    this.articleNo = detail.articleNo;
    this.scanId = detail.scanId;
    this.imagePath = detail.imagePath;
    this.dispatchEvent(
      new CustomEvent("flag-change", {
        detail,
        bubbles: true,
        composed: true,
      })
    );
  }

  private async compressImage(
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
          if (!ctx) {
            reject(new Error("Kunde inte initiera canvas."));
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const mimeType = "image/jpeg";
          const dataUrl = canvas.toDataURL(mimeType, 0.84);
          const base64 = dataUrl.split(",")[1] || "";
          resolve({ base64, mimeType, dataUrl });
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  private async handleFileSelected(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    this.busy = true;
    this.statusKind = "idle";
    this.statusMsg = "Analyserar pallflagga med Gemini AI...";

    try {
      const { base64, mimeType, dataUrl } = await this.compressImage(file);
      this.localThumb = dataUrl;

      const res = await callFn<MaterialScanResponse>("scanMaterialFlag", {
        imageBase64: base64,
        mimeType,
        materialType: this.materialType,
        batchDocId: this.batchDocId,
        productionBatchId: this.productionBatchId,
        expectedArticleNo: this.expectedArticleNo,
        expectedBatchId: this.expectedBatchId,
        line: this.line,
        hint: this.hint,
      });

      if (!res.ok) {
        this.statusKind = "err";
        this.statusMsg = res.reasoning || "Kunde inte tolka pallflaggan.";
        return;
      }

      if (res.storagePath && !res.imageReused) {
        rememberScanImageDataUrl(res.storagePath, dataUrl);
      }

      const nextBatch = res.batchCode || this.batchCode;
      const nextArt = res.articleNo || this.articleNo;
      const nextScanId = res.scanId || this.scanId;
      const nextPath = res.storagePath || this.imagePath;

      this.emitChange({
        batchCode: nextBatch,
        articleNo: nextArt,
        scanId: nextScanId,
        imagePath: nextPath,
        imageReused: res.imageReused,
        matchesExpectedBatch: res.matchesExpectedBatch,
      });

      const parts: string[] = [];
      if (res.batchCode) parts.push(`Batch: ${res.batchCode}`);
      if (res.articleNo) parts.push(`Art: ${res.articleNo}`);
      if (res.detectedLanguage) parts.push(res.detectedLanguage);
      if (res.confidence) parts.push(`${res.confidence}%`);

      if (res.imageReused) {
        parts.push("samma materialbatch – befintlig bild återanvänd");
        this.statusKind = res.matchesExpectedBatch === false ? "warn" : "reused";
      } else if (res.storageSaved) {
        parts.push("ny pallflaggebild sparad");
        this.statusKind =
          res.matchesExpectedBatch === false
            ? "warn"
            : res.confidence >= 75
            ? "ok"
            : "warn";
      } else {
        this.statusKind = "warn";
      }

      if (res.matchesExpectedBatch === false) {
        parts.push("OBS: Matchar ej aktiv batch!");
      }

      this.statusMsg = parts.length
        ? parts.join(" · ")
        : res.reasoning || "Kunde inte läsa batchkod – kontrollera manuellt.";

      this.dispatchEvent(
        new CustomEvent("flag-scanned", {
          detail: res,
          bubbles: true,
          composed: true,
        })
      );
    } catch (err: any) {
      this.statusKind = "err";
      this.statusMsg = err?.message ?? "Fel vid bildanalys.";
    } finally {
      this.busy = false;
    }
  }

  private async openStoredImage() {
    if (!this.imagePath) {
      if (this.localThumb) this.lightboxUrl = this.localThumb;
      return;
    }
    this.loadingImg = true;
    try {
      this.lightboxUrl = await loadScanImageDataUrl(this.imagePath);
    } catch (err: any) {
      this.statusKind = "err";
      this.statusMsg = err?.message ?? "Kunde inte visa lagrad pallflagga.";
    } finally {
      this.loadingImg = false;
    }
  }

  render() {
    const isPalletLabel = this.materialType === "pallet_label";
    return html`
      ${this.label || this.imagePath
        ? html`
            <div class="head-row">
              ${this.label ? html`<label>${this.label}</label>` : html`<span></span>`}
              ${this.imagePath
                ? html`
                    <button
                      type="button"
                      class="view-btn"
                      ?disabled=${this.loadingImg}
                      @click=${() => void this.openStoredImage()}
                    >
                      ${faIcon(this.loadingImg ? "arrowsRotate" : "image")}
                      ${this.loadingImg ? "Laddar..." : "Visa pallflagga"}
                    </button>
                  `
                : nothing}
            </div>
          `
        : nothing}

      <div class="inputs-row">
        ${isPalletLabel && this.showArticle
          ? html`
              <input
                type="text"
                class="art-input"
                .value=${this.articleNo}
                placeholder=${this.articlePlaceholder}
                ?disabled=${this.disabled || this.busy}
                @input=${(e: Event) =>
                  this.emitChange({ articleNo: (e.target as HTMLInputElement).value })}
              />
            `
          : nothing}

        <input
          type="text"
          .value=${this.batchCode}
          placeholder=${this.batchPlaceholder}
          ?disabled=${this.disabled || this.busy}
          @input=${(e: Event) =>
            this.emitChange({ batchCode: (e.target as HTMLInputElement).value })}
        />

        ${!isPalletLabel && this.showArticle
          ? html`
              <input
                type="text"
                class="art-input"
                .value=${this.articleNo}
                placeholder=${this.articlePlaceholder}
                ?disabled=${this.disabled || this.busy}
                @input=${(e: Event) =>
                  this.emitChange({ articleNo: (e.target as HTMLInputElement).value })}
              />
            `
          : nothing}

        <button
          type="button"
          class="cam-btn"
          ?disabled=${this.disabled || this.busy}
          title="Fotografera pallflagga – extrahera batchkod & art.nr med AI"
          @click=${() => this.fileInput?.click()}
        >
          ${faIcon(this.busy ? "arrowsRotate" : "camera")}
          <span>${this.busy ? "Läser..." : "Fota flagga"}</span>
        </button>
      </div>

      <input
        class="hidden-file"
        type="file"
        accept="image/*"
        capture="environment"
        @change=${(e: Event) => void this.handleFileSelected(e)}
      />

      ${this.statusMsg || this.localThumb
        ? html`
            <div class="meta ${this.statusKind}">
              ${this.localThumb
                ? html`<img
                    class="thumb"
                    src=${this.localThumb}
                    alt="Pallflagga"
                    @click=${() => void this.openStoredImage()}
                  />`
                : nothing}
              <span>
                ${this.statusKind === "ok" || this.statusKind === "reused"
                  ? faIcon("circleCheck", { marginRight: "4px" })
                  : this.statusKind === "warn" || this.statusKind === "err"
                  ? faIcon("warning", { marginRight: "4px" })
                  : nothing}
                ${this.statusMsg}
              </span>
            </div>
          `
        : nothing}

      ${this.lightboxUrl
        ? html`
            <div class="lightbox" @click=${() => (this.lightboxUrl = "")}>
              <div class="lightbox-box" @click=${(e: Event) => e.stopPropagation()}>
                <img src=${this.lightboxUrl} alt="Sparad pallflagga" />
                <button
                  type="button"
                  class="close-btn"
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
    "sub-material-flag-input": SubMaterialFlagInput;
  }
}
