import { LitElement, html, css, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { callFn } from "../firebase";
import { faIcon } from "../utils/icons";

interface ExtractResponse {
  ok: boolean;
  configured: boolean;
  value: string | null;
  matchedLabel: string | null;
  detectedLanguage: string | null;
  confidence: number;
  reasoning: string;
  storageSaved: boolean;
  storagePath: string | null;
  scanId: string | null;
}

const boolAttrConverter = {
  fromAttribute(value: string | null): boolean {
    if (value === null) return false;
    const normalized = value.trim().toLowerCase();
    if (normalized === "" || normalized === "true" || normalized === "1" || normalized === "yes") {
      return true;
    }
    return false;
  },
  toAttribute(value: boolean): string | null {
    return value ? "true" : null;
  },
};

/**
 * Återanvändbar Lit-komponent för flerspråkig foto-OCR via Gemini (`extractDocumentField`).
 * Exempel:
 *   <sub-doc-ocr-input
 *     label="Batchnummer lock"
 *     search-for="Batchnummer lock"
 *     saveimage="true"
 *     production-batch="261219-B01-27557"
 *     field-tag="lid_batch"
 *   ></sub-doc-ocr-input>
 */
@customElement("sub-doc-ocr-input")
export class SubDocOcrInput extends LitElement {
  @property({ type: String }) label = "";
  @property({ type: String, attribute: "search-for" }) searchFor = "";
  @property({ type: String }) value = "";
  @property({ type: String }) placeholder = "Ta foto eller skriv manuellt...";
  @property({ type: String }) hint = "";
  @property({ attribute: "saveimage", converter: boolAttrConverter }) saveImage = false;
  @property({ type: String, attribute: "production-batch" }) productionBatchId = "";
  @property({ type: String, attribute: "field-tag" }) fieldTag = "";
  @property({ type: String }) line = "";
  @property({ type: Boolean }) disabled = false;

  @state() private busy = false;
  @state() private statusMsg = "";
  @state() private statusKind: "idle" | "ok" | "warn" | "err" = "idle";
  @state() private previewUrl = "";

  @query('input[type="file"]') private fileInput?: HTMLInputElement;

  static styles = css`
    :host {
      display: block;
      margin-bottom: 0.75rem;
    }

    label {
      display: block;
      font-size: 0.84rem;
      font-weight: 700;
      color: #334155;
      margin-bottom: 0.3rem;
    }

    :host-context([data-theme="dark"]) label {
      color: #cbd5e1;
    }

    .row {
      display: flex;
      gap: 0.45rem;
      align-items: stretch;
    }

    input[type="text"] {
      flex: 1;
      min-width: 0;
      padding: 0.62rem 0.75rem;
      border-radius: 9px;
      border: 1px solid #cbd5e1;
      background: #fff;
      color: #0f172a;
      font-size: 0.96rem;
      font-family: inherit;
      box-sizing: border-box;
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
      padding: 0 0.85rem;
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
      align-items: flex-start;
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
      width: 38px;
      height: 38px;
      object-fit: cover;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      flex-shrink: 0;
    }

    :host-context([data-theme="dark"]) .thumb {
      border-color: #334155;
    }

    .hidden-file {
      display: none;
    }
  `;

  private emitValue(next: string) {
    this.value = next;
    this.dispatchEvent(
      new CustomEvent("value-change", {
        detail: { value: next },
        bubbles: true,
        composed: true,
      })
    );
  }

  private async compressImage(file: File): Promise<{ base64: string; mimeType: string; dataUrl: string }> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Kunde inte läsa bildfilen."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Ogiltigt bildformat."));
        img.onload = () => {
          const maxDim = 1600;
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
          const dataUrl = canvas.toDataURL(mimeType, 0.85);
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

    const target = this.searchFor.trim() || this.label.trim();
    if (!target) {
      this.statusKind = "err";
      this.statusMsg = "Attributet 'search-for' saknas på komponenten.";
      return;
    }

    this.busy = true;
    this.statusKind = "idle";
    this.statusMsg = "Läser av dokumentfoto med Gemini...";

    try {
      const { base64, mimeType, dataUrl } = await this.compressImage(file);
      this.previewUrl = dataUrl;

      const res = await callFn<ExtractResponse>("extractDocumentField", {
        imageBase64: base64,
        mimeType,
        searchFor: target,
        hint: this.hint,
        saveImage: this.saveImage,
        productionBatchId: this.productionBatchId,
        fieldTag: this.fieldTag,
        line: this.line,
      });

      if (!res.ok) {
        this.statusKind = "err";
        this.statusMsg = res.reasoning || "Kunde inte tolka bilden.";
        return;
      }

      if (res.value) {
        this.emitValue(res.value);
        const parts: string[] = [];
        if (res.matchedLabel) parts.push(`Hittade '${res.matchedLabel}'`);
        if (res.detectedLanguage) parts.push(res.detectedLanguage);
        if (res.confidence) parts.push(`${res.confidence}%`);
        if (res.storageSaved) {
          parts.push(
            this.productionBatchId
              ? `bild sparad (${this.productionBatchId})`
              : "bild sparad"
          );
        } else if (this.saveImage) {
          parts.push("bild kunde ej sparas i Storage");
        }
        this.statusKind = res.confidence >= 80 ? "ok" : "warn";
        this.statusMsg = parts.length ? parts.join(" · ") : "Värde extraherat.";
      } else {
        this.statusKind = "warn";
        this.statusMsg =
          res.reasoning || `Hittade inget värde för '${target}'. Skriv manuellt eller ta ett tydligare foto.`;
      }

      this.dispatchEvent(
        new CustomEvent("ocr-extracted", {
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

  render() {
    return html`
      ${this.label ? html`<label>${this.label}</label>` : nothing}
      <div class="row">
        <input
          type="text"
          .value=${this.value}
          placeholder=${this.placeholder}
          ?disabled=${this.disabled || this.busy}
          @input=${(e: Event) => this.emitValue((e.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="cam-btn"
          ?disabled=${this.disabled || this.busy}
          title="Fotografera dokument / pallflagga och läs av med AI"
          @click=${() => this.fileInput?.click()}
        >
          ${faIcon(this.busy ? "arrowsRotate" : "camera")}
          <span>${this.busy ? "Läser..." : "Foto"}</span>
        </button>
      </div>

      <input
        class="hidden-file"
        type="file"
        accept="image/*"
        capture="environment"
        @change=${(e: Event) => void this.handleFileSelected(e)}
      />

      ${this.statusMsg || this.previewUrl
        ? html`
            <div class="meta ${this.statusKind}">
              ${this.previewUrl
                ? html`<img class="thumb" src=${this.previewUrl} alt="Skannad bild" />`
                : nothing}
              <span>
                ${this.statusKind === "ok"
                  ? faIcon("circleCheck", { marginRight: "4px" })
                  : this.statusKind === "warn" || this.statusKind === "err"
                  ? faIcon("warning", { marginRight: "4px" })
                  : nothing}
                ${this.statusMsg}
              </span>
            </div>
          `
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sub-doc-ocr-input": SubDocOcrInput;
  }
}
