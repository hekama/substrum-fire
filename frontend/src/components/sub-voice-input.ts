import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { operatorSharedStyles } from "../styles/operator-styles";
import { faIcon } from "../utils/icons";

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/**
 * Svensk röstinmatning (sv-SE) med Web Speech API för fabriksgolvet
 * (Stopporsak, Avvikelser, Batchkommentarer och Överlämning).
 */
@customElement("sub-voice-input")
export class SubVoiceInput extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      :host {
        display: block;
      }

      .label-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .lang-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        font-weight: 700;
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--brand-soft);
        color: var(--brand-primary);
      }

      .editor-wrap {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      textarea {
        resize: vertical;
        min-height: 82px;
        line-height: 1.45;
      }

      .voice-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .mic-btn {
        min-height: 44px;
        padding: 8px 16px;
        font-size: 14px;
      }

      .mic-btn.listening {
        background: var(--status-danger);
        color: #ffffff;
        animation: pulseMic 1.2s ease-in-out infinite;
      }

      @keyframes pulseMic {
        0%,
        100% {
          box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.45);
        }
        50% {
          box-shadow: 0 0 0 10px rgba(220, 38, 38, 0);
        }
      }

      .interim-box {
        padding: 8px 12px;
        border-radius: 8px;
        background: #fef2f2;
        border: 1px dashed #f87171;
        color: #991b1b;
        font-size: 14px;
        font-style: italic;
      }
    `,
  ];

  @property({ type: String }) label = "Beskrivning";
  @property({ type: String }) value = "";
  @property({ type: String }) placeholder =
    "Skriv eller tryck på mikrofonen för att tala på svenska...";
  @property({ type: Number }) rows = 3;
  @property({ type: Number }) maxLength = 500;
  @property({ type: String }) lang = "sv-SE";
  @property({ type: Boolean }) required = false;

  @state() private listening = false;
  @state() private interimText = "";
  @state() private errorMessage = "";
  @state() private supported = Boolean(getSpeechRecognitionCtor());

  private recognition: SpeechRecognitionLike | null = null;

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopListening();
  }

  private emitValue(next: string): void {
    const trimmedMax = this.maxLength > 0 ? next.slice(0, this.maxLength) : next;
    this.value = trimmedMax;
    this.dispatchEvent(
      new CustomEvent("value-change", {
        detail: { value: trimmedMax },
        bubbles: true,
        composed: true,
      })
    );
  }

  private appendTranscript(chunk: string): void {
    const clean = chunk.trim();
    if (!clean) return;
    const base = this.value.trimEnd();
    const formatted =
      !base || /[.!?]$/.test(base)
        ? clean.charAt(0).toUpperCase() + clean.slice(1)
        : clean;
    const separator = base ? " " : "";
    this.emitValue(`${base}${separator}${formatted}`);
  }

  private startListening(): void {
    this.errorMessage = "";
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.supported = false;
      this.errorMessage =
        "Röstinmatning stöds inte i denna webbläsare (använd Chrome, Edge eller Safari).";
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = this.lang || "sv-SE";
      rec.continuous = true;
      rec.interimResults = true;

      rec.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const text = res[0]?.transcript || "";
          if (res.isFinal) {
            this.appendTranscript(text);
          } else {
            interim += text;
          }
        }
        this.interimText = interim;
      };

      rec.onerror = (ev) => {
        if (ev.error === "not-allowed") {
          this.errorMessage =
            "Mikrofonbehörighet nekades. Tillåt mikrofon i webbläsarens inställningar.";
        } else if (ev.error === "no-speech") {
          this.errorMessage = "Inget tal uppfattades. Försök igen närmare mikrofonen.";
        } else if (ev.error !== "aborted") {
          this.errorMessage = `Röstfel: ${ev.error}`;
        }
        this.listening = false;
        this.interimText = "";
      };

      rec.onend = () => {
        this.listening = false;
        this.interimText = "";
      };

      this.recognition = rec;
      this.listening = true;
      rec.start();
    } catch (err) {
      this.listening = false;
      this.errorMessage =
        err instanceof Error ? err.message : "Kunde inte starta röstinmatning.";
    }
  }

  private stopListening(): void {
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // redan stoppad
      }
      this.recognition = null;
    }
    this.listening = false;
    this.interimText = "";
  }

  render() {
    return html`
      <div class="field">
        <div class="label-row">
          <label>
            ${this.label}
            ${this.required ? html`<span style="color:var(--status-danger)">*</span>` : nothing}
          </label>
          <span class="lang-pill">${faIcon("microphone")} Svenska</span>
        </div>

        <div class="editor-wrap">
          <textarea
            rows=${this.rows}
            maxlength=${this.maxLength}
            placeholder=${this.placeholder}
            .value=${this.value}
            @input=${(e: Event) => this.emitValue((e.target as HTMLTextAreaElement).value)}
          ></textarea>

          ${this.interimText
            ? html`<div class="interim-box">Lyssnar: "${this.interimText}..."</div>`
            : nothing}

          <div class="voice-toolbar">
            <button
              type="button"
              class="btn mic-btn ${this.listening ? "listening" : "btn-primary"}"
              ?disabled=${!this.supported}
              @click=${() => (this.listening ? this.stopListening() : this.startListening())}
            >
              ${faIcon(this.listening ? "stop" : "microphone")}
              ${this.listening ? "Stoppa röstinmatning" : "Tala in (svenska)"}
            </button>

            <div style="display:flex;align-items:center;gap:10px;">
              ${this.value
                ? html`
                    <button
                      type="button"
                      class="btn btn-sm btn-ghost"
                      @click=${() => this.emitValue("")}
                    >
                      Rensa
                    </button>
                  `
                : nothing}
              <span class="muted">${this.value.length} / ${this.maxLength}</span>
            </div>
          </div>

          ${!this.supported
            ? html`<div class="alert alert-warning">
                Webbläsaren saknar Web Speech API. Skriv texten manuellt eller använd Chrome/Safari.
              </div>`
            : nothing}

          ${this.errorMessage
            ? html`<div class="alert alert-danger">${this.errorMessage}</div>`
            : nothing}
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sub-voice-input": SubVoiceInput;
  }
}
