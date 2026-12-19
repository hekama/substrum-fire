import { LitElement, css, html, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { operatorSharedStyles } from "../styles/operator-styles";
import type { CheckResult } from "../utils/operator-calculations";
import { faIcon } from "../utils/icons";

/**
 * Live bakre kamera + systemkamera fallback + JPEG-komprimering +
 * integrerad Gemini AI-validering av burkmärkning.
 */
@customElement("sub-camera-input")
export class SubCameraInput extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      :host {
        display: block;
      }

      .actions-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }

      .camera-preview {
        margin-top: 8px;
        border-radius: 12px;
        overflow: hidden;
        border: 2px solid var(--brand-primary);
        background: #0f172a;
      }

      .camera-preview video {
        width: 100%;
        max-height: 300px;
        object-fit: cover;
        display: block;
      }

      .camera-controls {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 12px;
        background: #1e293b;
      }

      .photo-card {
        margin-top: 8px;
        border: 1.5px solid var(--border-color);
        border-radius: 12px;
        overflow: hidden;
        background: var(--bg-subtle);
      }

      .photo-card img {
        width: 100%;
        max-height: 260px;
        object-fit: contain;
        background: #0f172a;
        display: block;
      }

      .photo-footer {
        padding: 10px 12px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .ai-box {
        margin-top: 8px;
        padding: 10px 12px;
        border-radius: 10px;
        font-size: 13px;
        border: 1px solid var(--border-color);
      }

      .ai-box.ok {
        background: var(--status-active-bg);
        border-color: var(--status-active-border);
        color: #065f46;
      }

      .ai-box.ejok {
        background: var(--status-danger-bg);
        border-color: var(--status-danger-border);
        color: #991b1b;
      }

      .ai-box.analyzing {
        background: var(--brand-soft);
        border-color: #7dd3fc;
        color: #075985;
      }

      .hidden-input {
        display: none;
      }
    `,
  ];

  @property({ type: String }) label = "Foto";
  @property({ type: String }) value = "";
  @property({ type: Boolean }) required = false;
  @property({ type: Number }) maxWidth = 1280;
  @property({ type: Number }) quality = 0.8;
  @property({ type: Boolean }) enableAiValidation = false;
  @property({ type: String }) aiStatus: "idle" | "analyzing" | CheckResult = "idle";
  @property({ type: Number }) aiPercentage?: number;
  @property({ type: String }) aiReasoning = "";

  @state() private liveOpen = false;
  @state() private errorMsg = "";

  @query("video") private videoEl?: HTMLVideoElement;
  @query('input[type="file"]') private fileInputEl?: HTMLInputElement;

  private stream: MediaStream | null = null;

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.closeLiveCamera();
  }

  private async openLiveCamera(): Promise<void> {
    this.errorMsg = "";
    if (!navigator.mediaDevices?.getUserMedia) {
      this.fileInputEl?.click();
      return;
    }

    this.liveOpen = true;
    await this.updateComplete;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
        audio: false,
      });
      if (this.videoEl) {
        this.videoEl.srcObject = this.stream;
        await this.videoEl.play();
      }
    } catch {
      this.closeLiveCamera();
      this.fileInputEl?.click();
    }
  }

  private closeLiveCamera(): void {
    this.liveOpen = false;
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }

  private captureFromVideo(): void {
    const video = this.videoEl;
    if (!video || !video.videoWidth) return;
    const dataUrl = this.compressToDataUrl(video, video.videoWidth, video.videoHeight);
    this.closeLiveCamera();
    this.emitPhoto(dataUrl);
  }

  private async handleFileSelected(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    input.value = "";

    try {
      const bitmapUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Kunde inte läsa bilden"));
        reader.readAsDataURL(file);
      });

      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Ogiltig bildfil"));
        el.src = bitmapUrl;
      });

      const compressed = this.compressToDataUrl(img, img.naturalWidth, img.naturalHeight);
      this.emitPhoto(compressed);
    } catch (err) {
      this.errorMsg = err instanceof Error ? err.message : "Kunde inte behandla bilden.";
    }
  }

  private compressToDataUrl(
    source: CanvasImageSource,
    srcW: number,
    srcH: number
  ): string {
    const scale = srcW > this.maxWidth ? this.maxWidth / srcW : 1;
    const width = Math.round(srcW * scale);
    const height = Math.round(srcH * scale);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(source, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", this.quality);
  }

  private emitPhoto(dataUrl: string): void {
    this.value = dataUrl;
    this.dispatchEvent(
      new CustomEvent("photo-captured", {
        detail: { dataUrl },
        bubbles: true,
        composed: true,
      })
    );
  }

  private requestAiCheck(): void {
    if (!this.value) return;
    this.dispatchEvent(
      new CustomEvent("validate-ai", {
        detail: { dataUrl: this.value },
        bubbles: true,
        composed: true,
      })
    );
  }

  render() {
    return html`
      <div class="field">
        <label>
          ${this.label}
          ${this.required ? html`<span style="color:var(--status-danger)">*</span>` : nothing}
        </label>

        <input
          class="hidden-input"
          type="file"
          accept="image/*"
          capture="environment"
          @change=${(e: Event) => void this.handleFileSelected(e)}
        />

        ${!this.liveOpen
          ? html`
              <div class="actions-row">
                <button type="button" class="btn btn-primary" @click=${() => void this.openLiveCamera()}>
                  ${faIcon("camera")} Ta foto
                </button>
                <button type="button" class="btn btn-secondary" @click=${() => this.fileInputEl?.click()}>
                  ${faIcon("image")} Systemkamera / Fil
                </button>
                ${this.value && this.enableAiValidation
                  ? html`
                      <button
                        type="button"
                        class="btn btn-success"
                        ?disabled=${this.aiStatus === "analyzing"}
                        @click=${() => this.requestAiCheck()}
                      >
                        ${faIcon("sparkles")}
                        ${this.aiStatus === "analyzing"
                          ? "Analyserar med Gemini..."
                          : "Validera märkning (AI)"}
                      </button>
                    `
                  : nothing}
              </div>
            `
          : nothing}

        ${this.errorMsg ? html`<div class="alert alert-danger">${this.errorMsg}</div>` : nothing}

        ${this.liveOpen
          ? html`
              <div class="camera-preview">
                <video playsinline muted></video>
                <div class="camera-controls">
                  <button type="button" class="btn btn-secondary btn-sm" @click=${() => this.closeLiveCamera()}>
                    Avbryt
                  </button>
                  <button type="button" class="btn btn-success" @click=${() => this.captureFromVideo()}>
                    ${faIcon("camera")} Knäpp foto
                  </button>
                </div>
              </div>
            `
          : nothing}

        ${this.value
          ? html`
              <div class="photo-card">
                <img src=${this.value} alt=${this.label} />
                <div class="photo-footer">
                  <span class="muted">Bild sparad & komprimerad</span>
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost"
                    @click=${() => this.emitPhoto("")}
                  >
                    ${faIcon("trash")} Ta bort bild
                  </button>
                </div>
              </div>
            `
          : nothing}

        ${this.aiStatus !== "idle"
          ? html`
              <div
                class="ai-box ${this.aiStatus === "analyzing"
                  ? "analyzing"
                  : this.aiStatus === "OK"
                    ? "ok"
                    : "ejok"}"
              >
                ${this.aiStatus === "analyzing"
                  ? html`<strong>Gemini analyserar burkmärkningen...</strong>`
                  : html`
                      <strong>
                        Gemini validering: ${this.aiStatus}
                        ${this.aiPercentage !== undefined ? `(${this.aiPercentage}%)` : ""}
                      </strong>
                      ${this.aiReasoning
                        ? html`<div style="margin-top:4px">${this.aiReasoning}</div>`
                        : nothing}
                    `}
              </div>
            `
          : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sub-camera-input": SubCameraInput;
  }
}
