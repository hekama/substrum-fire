import { LitElement, html, css, PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { faIcon } from "../utils/icons";

@customElement("sub-signature-pad")
export class SubSignaturePad extends LitElement {
  @property({ type: String }) label = "Signatur";
  @property({ type: String }) value = "";
  @property({ type: Boolean }) disabled = false;
  @property({ type: Number }) height = 130;

  @query("canvas") private canvas!: HTMLCanvasElement;
  @state() private hasStroke = false;

  private drawing = false;
  private lastX = 0;
  private lastY = 0;
  private ctx: CanvasRenderingContext2D | null = null;

  static styles = css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
    }

    .top-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 6px;
    }

    label {
      font-size: 0.82rem;
      font-weight: 700;
      color: #334155;
    }

    .clear-btn {
      background: #f1f5f9;
      color: #475569;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 4px 10px;
      font-size: 0.78rem;
      font-weight: 700;
      cursor: pointer;
    }

    .clear-btn:active {
      background: #e2e8f0;
    }

    .pad-wrap {
      position: relative;
      border: 2px dashed #94a3b8;
      border-radius: 12px;
      background: #ffffff;
      overflow: hidden;
      touch-action: none;
    }

    .pad-wrap.signed {
      border-style: solid;
      border-color: #16a34a;
      background: #f8fafc;
    }

    canvas {
      display: block;
      width: 100%;
      cursor: crosshair;
      touch-action: none;
    }

    .placeholder {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      color: #94a3b8;
      font-size: 0.88rem;
      font-weight: 600;
    }

    .baseline {
      position: absolute;
      left: 16px;
      right: 16px;
      bottom: 24px;
      height: 1px;
      background: #e2e8f0;
      pointer-events: none;
    }
  `;

  protected firstUpdated() {
    this.setupCanvas();
    if (this.value && this.value.startsWith("data:image/")) {
      this.drawExistingDataUrl(this.value);
    }
  }

  protected updated(changed: PropertyValues) {
    if (changed.has("value") && this.canvas) {
      if (!this.value) {
        this.clearCanvasOnly();
      } else if (this.value.startsWith("data:image/") && !this.drawing) {
        this.drawExistingDataUrl(this.value);
      }
    }
  }

  private setupCanvas() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(rect.width || 340, 260);
    const cssH = this.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.canvas.style.height = `${cssH}px`;

    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = "#0f172a";
    this.ctx = ctx;
  }

  private drawExistingDataUrl(url: string) {
    if (!this.ctx || !this.canvas) return;
    const img = new Image();
    img.onload = () => {
      if (!this.ctx || !this.canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.ctx.clearRect(0, 0, this.canvas.width / dpr, this.canvas.height / dpr);
      this.ctx.drawImage(img, 0, 0, this.canvas.width / dpr, this.canvas.height / dpr);
      this.hasStroke = true;
    };
    img.src = url;
  }

  private getPoint(e: PointerEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  private onPointerDown(e: PointerEvent) {
    if (this.disabled) return;
    if (!this.ctx) this.setupCanvas();
    this.canvas.setPointerCapture(e.pointerId);
    const pt = this.getPoint(e);
    this.drawing = true;
    this.lastX = pt.x;
    this.lastY = pt.y;
    this.ctx?.beginPath();
    this.ctx?.moveTo(pt.x, pt.y);
    // Rita punkt även vid enkelt tryck
    this.ctx?.lineTo(pt.x + 0.1, pt.y + 0.1);
    this.ctx?.stroke();
    this.hasStroke = true;
  }

  private onPointerMove(e: PointerEvent) {
    if (!this.drawing || this.disabled || !this.ctx) return;
    const pt = this.getPoint(e);
    this.ctx.beginPath();
    this.ctx.moveTo(this.lastX, this.lastY);
    this.ctx.lineTo(pt.x, pt.y);
    this.ctx.stroke();
    this.lastX = pt.x;
    this.lastY = pt.y;
  }

  private onPointerUp(e: PointerEvent) {
    if (!this.drawing) return;
    this.drawing = false;
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    this.exportSignature();
  }

  private exportSignature() {
    if (!this.canvas || !this.hasStroke) return;
    // Exportera kompakt 360px bred transparent PNG (ca 3–8 KB)
    const out = document.createElement("canvas");
    out.width = 360;
    out.height = Math.round((360 * this.height) / Math.max(this.canvas.getBoundingClientRect().width, 260));
    const octx = out.getContext("2d");
    if (!octx) return;
    octx.drawImage(this.canvas, 0, 0, out.width, out.height);
    const dataUrl = out.toDataURL("image/png");
    this.value = dataUrl;
    this.dispatchEvent(
      new CustomEvent("signature-change", {
        detail: { dataUrl },
        bubbles: true,
        composed: true,
      })
    );
  }

  private clearCanvasOnly() {
    if (this.ctx && this.canvas) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.ctx.clearRect(0, 0, this.canvas.width / dpr, this.canvas.height / dpr);
    }
    this.hasStroke = false;
  }

  public clear() {
    this.clearCanvasOnly();
    this.value = "";
    this.dispatchEvent(
      new CustomEvent("signature-change", {
        detail: { dataUrl: "" },
        bubbles: true,
        composed: true,
      })
    );
  }

  render() {
    return html`
      <div class="top-row">
        <label>${faIcon("signature")} ${this.label}</label>
        ${this.hasStroke && !this.disabled
          ? html`<button type="button" class="clear-btn" @click=${this.clear}>Rensa</button>`
          : ""}
      </div>
      <div class="pad-wrap ${this.hasStroke ? "signed" : ""}">
        <canvas
          @pointerdown=${this.onPointerDown}
          @pointermove=${this.onPointerMove}
          @pointerup=${this.onPointerUp}
          @pointercancel=${this.onPointerUp}
        ></canvas>
        <div class="baseline"></div>
        ${!this.hasStroke
          ? html`<div class="placeholder">Skriv din signatur här med fingret</div>`
          : ""}
      </div>
    `;
  }
}
