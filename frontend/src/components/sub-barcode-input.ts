import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import "./sub-barcode-scanner";

/**
 * Tunn adapter kring befintliga <sub-barcode-scanner> så alla operatörsmodaler
 * kan binda .expectedValue och @value-change enhetligt.
 */
@customElement("sub-barcode-input")
export class SubBarcodeInput extends LitElement {
  @property({ type: String }) label = "Streckkod";
  @property({ type: String }) value = "";
  @property({ type: String }) expectedValue = "";
  @property({ type: String }) placeholder = "Skanna eller skriv kod...";
  @property({ type: Boolean }) required = false;

  render() {
    return html`
      <sub-barcode-scanner
        .label=${this.required ? `${this.label} *` : this.label}
        .value=${this.value}
        .expected=${this.expectedValue}
        .placeholder=${this.placeholder}
        ?allowOverride=${Boolean(this.expectedValue)}
        @code-change=${(e: CustomEvent<{ value: string }>) => {
          this.value = e.detail.value;
          this.dispatchEvent(
            new CustomEvent("value-change", {
              detail: { value: e.detail.value },
              bubbles: true,
              composed: true,
            })
          );
        }}
      ></sub-barcode-scanner>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sub-barcode-input": SubBarcodeInput;
  }
}
