import { LitElement, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { faIcon } from "../utils/icons";

@customElement("sub-photo-capture")
export class SubPhotoCapture extends LitElement {
  @property({ type: String }) label = "Foto";
  @property({ type: String }) value = "";
  @property({ type: Boolean }) disabled = false;
  @property({ type: Number }) maxWidth = 860;
  @property({ type: Number }) quality = 0.72;

  @query('input[type="file"]') private fileInput!: HTMLInputElement;
  @state() private processing = false;
  @state() private errorMsg = "";

  static styles = css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
    }

    label.title {
      display: block;
      font-size: 0.82rem;
      font-weight: 700;
      color: #334155;
      margin-bottom: 6px;
    }

    input[type="file"] {
      display: none;
    }

    .capture-btn {
      width: 100%;
      min-height: 52px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border-radius: 12px;
      border: 2px dashed #94a3b8;
      background: #f8fafc;
      color: #0f172a;
      font-size: 0.94rem;
      font-weight: 700;
      cursor: pointer;
    }

    .capture-btn:active {
      background: #e2e8f0;
    }

    .preview-card {
      border: 1px solid #cbd5e1;
      border-radius: 12px;
      overflow: hidden;
      background: #0f172a;
    }

    .preview-card img {
      display: block;
      width: 100%;
      max-height: 220px;
      object-fit: cover;
    }

    .preview-actions {
      display: flex;
      gap: 8px;
      padding: 8px;
      background: #f8fafc;
    }

    .preview-actions button {
      flex: 1;
      padding: 8px 10px;
      border-radius: 8px;
      border: none;
      font-size: 0.82rem;
      font-weight: 700;
      cursor: pointer;
    }

    .btn-retake {
      background: #0f172a;
      color: #fff;
    }

    .btn-remove {
      background: #fee2e2;
      color: #991b1b;
    }

    .err {
      margin-top: 6px;
      color: #b91c1c;
      font-size: 0.8rem;
      font-weight: 600;
    }
  `;

  private triggerCapture() {
    if (this.disabled || this.processing) return;
    this.fileInput?.click();
  }

  private async handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    this.processing = true;
    this.errorMsg = "";
    try {
      const dataUrl = await this.compressImage(file);
      this.value = dataUrl;
      this.dispatchEvent(
        new CustomEvent("photo-change", {
          detail: { dataUrl },
          bubbles: true,
          composed: true,
        })
      );
    } catch (err) {
      console.error("Kunde inte komprimera foto:", err);
      this.errorMsg = "Kunde inte läsa bilden. Försök igen.";
    } finally {
      this.processing = false;
    }
  }

  private compressImage(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("FileReader error"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Image decode error"));
        img.onload = () => {
          const scale = img.width > this.maxWidth ? this.maxWidth / img.width : 1;
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Canvas context missing"));
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", this.quality));
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  private removePhoto() {
    this.value = "";
    this.dispatchEvent(
      new CustomEvent("photo-change", {
        detail: { dataUrl: "" },
        bubbles: true,
        composed: true,
      })
    );
  }

  render() {
    return html`
      <label class="title">${faIcon("camera")} ${this.label}</label>
      <input
        type="file"
        accept="image/*"
        capture="environment"
        @change=${this.handleFileChange}
      />

      ${this.value
        ? html`
            <div class="preview-card">
              <img src=${this.value} alt=${this.label} />
              ${!this.disabled
                ? html`
                    <div class="preview-actions">
                      <button type="button" class="btn-retake" @click=${this.triggerCapture}>
                        ${faIcon("camera")} Ta om foto
                      </button>
                      <button type="button" class="btn-remove" @click=${this.removePhoto}>
                        ${faIcon("trash")} Ta bort
                      </button>
                    </div>
                  `
                : ""}
            </div>
          `
        : html`
            <button
              type="button"
              class="capture-btn"
              ?disabled=${this.disabled || this.processing}
              @click=${this.triggerCapture}
            >
              ${this.processing ? "Komprimerar foto..." : html`${faIcon("camera")} Ta foto med kamera`}
            </button>
          `}

      ${this.errorMsg ? html`<div class="err">${faIcon("warning")} ${this.errorMsg}</div>` : ""}
    `;
  }
}
