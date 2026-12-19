import { LitElement, css, html, nothing, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { operatorSharedStyles } from "../styles/operator-styles";
import type {
  BatchTelemetrySeries,
  LineId,
  LineTelemetry,
} from "../utils/operator-calculations";
import { faIcon } from "../utils/icons";

/**
 * Live Linjestatus-kort kopplat till Node-RED-telemetri i Firestore:
 * - Tappmaskinens status (Kör burkar / Står still + live stilleståndstimer upp till 2 min)
 * - Live antal enheter (PLC) — matar räkneverk & 8 000-burkars lockbytespåminnelse
 * - Live Brix + SVG-mätseriegraf mot artikelns riktvärde + JSON-export
 */
@customElement("sub-line-telemetry-card")
export class SubLineTelemetryCard extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      :host {
        display: block;
        margin-bottom: 14px;
      }

      .telemetry-card {
        background: var(--bg-card);
        border: 1.5px solid var(--border-color);
        border-radius: 14px;
        padding: 14px 16px;
        box-shadow: var(--shadow-sm);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .telemetry-card.stopped {
        border-color: var(--status-danger-border);
        background: var(--status-danger-bg);
      }

      .head-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }

      .state-pill {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 5px 12px;
        border-radius: 999px;
        font-size: 13px;
        font-weight: 800;
      }

      .state-running {
        background: var(--status-active-bg);
        color: var(--status-active);
        border: 1.5px solid var(--status-active-border);
      }

      .state-stopped {
        background: var(--status-danger-bg);
        color: var(--status-danger);
        border: 1.5px solid var(--status-danger-border);
      }

      .state-offline {
        background: var(--status-done-bg);
        color: var(--status-done);
        border: 1.5px solid var(--status-done-border);
      }

      .metrics-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr)) 1.5fr;
        gap: 10px;
        align-items: center;
      }

      @media (max-width: 900px) {
        .metrics-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      .metric-box {
        background: var(--bg-subtle);
        border: 1px solid var(--border-color);
        border-radius: 10px;
        padding: 10px 12px;
      }

      .metric-label {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--text-muted);
      }

      .metric-val {
        font-size: 20px;
        font-weight: 800;
        margin-top: 2px;
      }

      .chart-box {
        background: var(--bg-subtle);
        border: 1px solid var(--border-color);
        border-radius: 10px;
        padding: 8px 10px;
      }

      .chart-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        color: var(--text-muted);
        margin-bottom: 4px;
      }

      .sparkline {
        width: 100%;
        height: 52px;
        display: block;
      }
    `,
  ];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: Object }) activeBatch: Record<string, any> | null = null;
  @property({ type: Number }) brixNominal?: number;
  @property({ type: Object }) telemetry?: LineTelemetry | null;
  @property({ type: Object }) series?: BatchTelemetrySeries | null;

  @state() private now = new Date();
  private clockTimer?: number;

  connectedCallback(): void {
    super.connectedCallback();
    this.clockTimer = window.setInterval(() => {
      this.now = new Date();
    }, 1000);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.clockTimer !== undefined) {
      clearInterval(this.clockTimer);
      this.clockTimer = undefined;
    }
  }

  private downloadSeriesJson(): void {
    if (!this.series) return;
    const blob = new Blob([JSON.stringify(this.series, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `BrixSerie_${this.series.batchId}_${this.line}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private renderBrixSparkline() {
    const pts = (this.series?.points || []).filter((p) => typeof p.brix === "number");
    if (pts.length < 2) {
      return html`
        <div class="muted" style="font-size:12px;padding:12px 0;text-align:center;">
          Väntar på Brix-mätserie (${pts.length} punkt${pts.length === 1 ? "" : "er"})...
        </div>
      `;
    }

    const w = 260;
    const h = 52;
    const pad = 6;
    const nominal = this.brixNominal ?? this.series?.brixNominal;
    const vals = pts.map((p) => p.brix as number);
    const allVals = nominal !== undefined ? [...vals, nominal] : vals;
    const min = Math.min(...allVals) - 0.1;
    const max = Math.max(...allVals) + 0.1;
    const span = Math.max(0.1, max - min);

    const toY = (v: number) => h - pad - ((v - min) / span) * (h - pad * 2);
    const polyPoints = pts
      .map((p, i) => {
        const x = pad + (i / (pts.length - 1)) * (w - pad * 2);
        return `${x.toFixed(1)},${toY(p.brix as number).toFixed(1)}`;
      })
      .join(" ");

    const nomY = nominal !== undefined ? toY(nominal) : null;

    return svg`
      <svg class="sparkline" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        ${
          nomY !== null
            ? svg`<line x1=${pad} y1=${nomY} x2=${w - pad} y2=${nomY} stroke="#94a3b8" stroke-width="1" stroke-dasharray="4 3" />`
            : nothing
        }
        <polyline
          fill="none"
          stroke="#0284c7"
          stroke-width="2"
          stroke-linejoin="round"
          stroke-linecap="round"
          points=${polyPoints}
        />
      </svg>
    `;
  }

  render() {
    const t = this.telemetry;
    const hasSignal = Boolean(t?.updatedAt);
    const isRunning = t?.fillerRunning ?? false;
    const ageSec = hasSignal
      ? Math.max(0, Math.floor((this.now.getTime() - new Date(t!.updatedAt).getTime()) / 1000))
      : null;
    const stoppedSec =
      hasSignal && !isRunning && t?.stoppedSince
        ? Math.max(0, Math.floor((this.now.getTime() - new Date(t.stoppedSince).getTime()) / 1000))
        : 0;
    const stoppedMin = Math.floor(stoppedSec / 60);
    const stoppedRemSec = stoppedSec % 60;

    const nominal = this.brixNominal;
    const brixDelta =
      t?.brix !== undefined && nominal !== undefined ? Math.abs(t.brix - nominal) : 0;
    const brixColor =
      brixDelta > 0.25
        ? "var(--status-danger)"
        : brixDelta > 0.1
          ? "var(--status-planned)"
          : "var(--status-active)";

    return html`
      <div class="telemetry-card ${hasSignal && !isRunning ? "stopped" : ""}">
        <div class="head-row">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <strong style="font-size:14px;">
              ${faIcon("gears")} Live Linjestatus (${this.line} · Node-RED)
            </strong>
            ${hasSignal
              ? html`
                  <span class="state-pill ${isRunning ? "state-running" : "state-stopped"}">
                    ${faIcon(isRunning ? "circle" : "circleStop", { size: "0.85em" })}
                    ${isRunning
                      ? `Kör burkar${t?.cansPerMinute ? ` (${t.cansPerMinute} /min)` : ""}`
                      : `Står still${
                          stoppedSec > 0
                            ? stoppedSec < 120
                              ? ` (${stoppedMin}m ${String(stoppedRemSec).padStart(2, "0")}s / 2m 00s)`
                              : ` (${stoppedMin}m ${String(stoppedRemSec).padStart(2, "0")}s)`
                            : ""
                        }`}
                  </span>
                `
              : html`
                  <span class="state-pill state-offline">
                    ${faIcon("circle", { size: "0.7em" })} Väntar på PLC / Node-RED
                  </span>
                `}
          </div>
          <span class="muted" style="font-size:12px;">
            ${ageSec !== null
              ? ageSec < 120
                ? `Senaste signal: ${ageSec}s sedan`
                : `Signal gammal (${Math.floor(ageSec / 60)} min sedan)`
              : "Redo för POST /ingestTelemetry"}
          </span>
        </div>

        ${hasSignal || this.series
          ? html`
              <div class="metrics-grid">
                <div class="metric-box">
                  <div class="metric-label">Körda enheter (PLC)</div>
                  <div class="metric-val">${(t?.unitsCount ?? 0).toLocaleString("sv-SE")}</div>
                  <div class="muted" style="font-size:11px;">Förfyller kontroller & lockbyte</div>
                </div>

                <div class="metric-box">
                  <div class="metric-label">Live Brix</div>
                  <div class="metric-val" style="color:${t?.brix !== undefined ? brixColor : "inherit"};">
                    ${t?.brix !== undefined ? t.brix.toFixed(2) : "–"}
                  </div>
                  <div class="muted" style="font-size:11px;">
                    ${nominal !== undefined ? `Riktvärde: ${nominal.toFixed(2)}` : "Inget riktvärde"}
                  </div>
                </div>

                <div class="metric-box">
                  <div class="metric-label">Brix-serie</div>
                  <div class="metric-val" style="font-size:16px;">
                    ${this.series ? `${this.series.sampleCount} pkt` : "0 pkt"}
                  </div>
                  <div class="muted" style="font-size:11px;">
                    ${this.series?.brixAvg !== undefined
                      ? `Snitt ${this.series.brixAvg} (${this.series.brixMin}–${this.series.brixMax})`
                      : "Loggas vid aktiv batch"}
                  </div>
                </div>

                <div class="chart-box">
                  <div class="chart-head">
                    <span>Brix-trend ${this.activeBatch?.batchId ? `(${this.activeBatch.batchId})` : ""}</span>
                    ${this.series
                      ? html`
                          <button
                            type="button"
                            class="btn btn-sm btn-ghost"
                            style="min-height:24px;padding:2px 6px;font-size:11px;"
                            @click=${() => this.downloadSeriesJson()}
                          >
                            ${faIcon("download")} JSON
                          </button>
                        `
                      : nothing}
                  </div>
                  ${this.renderBrixSparkline()}
                </div>
              </div>
            `
          : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sub-line-telemetry-card": SubLineTelemetryCard;
  }
}
