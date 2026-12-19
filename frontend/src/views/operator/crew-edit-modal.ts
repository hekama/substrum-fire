import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import { StaffOption } from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";

interface CrewFields {
  p01: string;
  p02: string;
  p03: string;
  p04: string;
  warehouse: string;
  mixer: string;
}

@customElement("sub-crew-edit-modal")
export class SubCrewEditModal extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      .locked-field-box {
        min-height: 44px;
        padding: 10px 12px;
        border-radius: var(--radius-sm);
        border: 1.5px solid var(--border-color);
        background: var(--status-done-bg);
        color: var(--text-primary);
        font-size: 15px;
        font-weight: 700;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .sub-hint {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
        color: var(--status-planned);
        font-weight: 600;
      }

      .link-btn {
        background: transparent;
        border: none;
        padding: 0;
        color: var(--brand-primary);
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        text-decoration: underline;
        font-family: inherit;
      }

      .absent-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        max-height: 150px;
        overflow-y: auto;
        padding: 4px 0;
      }

      .absent-chip {
        min-height: 36px;
        padding: 6px 12px;
        border-radius: 999px;
        border: 1.5px solid var(--border-color);
        background: var(--bg-card);
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        color: var(--text-primary);
      }

      .absent-chip.selected {
        background: var(--status-danger-bg);
        border-color: var(--status-danger);
        color: var(--status-danger);
      }
    `,
  ];

  @property({ type: Object }) shift!: Record<string, any>;
  @property({ type: String }) userRole = "";

  @state() private staff: StaffOption[] = [];
  @state() private loading = false;
  @state() private saving = false;
  @state() private error = "";
  @state() private showAllAbsentStaff = false;

  @state() private planned: CrewFields = {
    p01: "",
    p02: "",
    p03: "",
    p04: "",
    warehouse: "",
    mixer: "",
  };
  @state() private p01 = "";
  @state() private p02 = "";
  @state() private p03 = "";
  @state() private p04 = "";
  @state() private warehouse = "";
  @state() private mixer = "";
  @state() private absentNames: string[] = [];

  private get isPrivileged(): boolean {
    return this.userRole === "admin" || this.userRole === "planner";
  }

  connectedCallback(): void {
    super.connectedCallback();
    const b = this.shift?.bemanning ?? {};
    const p = this.shift?.plannedBemanning ?? b;
    this.planned = {
      p01: String(p.p01 ?? ""),
      p02: String(p.p02 ?? ""),
      p03: String(p.p03 ?? ""),
      p04: String(p.p04 ?? ""),
      warehouse: String(p.warehouse ?? ""),
      mixer: String(p.mixer ?? ""),
    };
    this.p01 = String(b.p01 ?? "");
    this.p02 = String(b.p02 ?? "");
    this.p03 = String(b.p03 ?? "");
    this.p04 = String(b.p04 ?? "");
    this.warehouse = String(b.warehouse ?? "");
    this.mixer = String(b.mixer ?? "");
    this.absentNames = String(b.absent ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    void this.loadStaff();
  }

  private async loadStaff(): Promise<void> {
    this.loading = true;
    try {
      const res = await callFn<{ ok: boolean; staff?: StaffOption[] }>("getShiftSetupData", {
        line: this.shift?.line,
        shift: this.shift?.shift,
      });
      this.staff = res.staff ?? [];
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte hämta personallistan.";
    } finally {
      this.loading = false;
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private toggleAbsent(name: string): void {
    if (this.absentNames.includes(name)) {
      this.absentNames = this.absentNames.filter((n) => n !== name);
    } else {
      this.absentNames = [...this.absentNames, name];
    }
  }

  private async handleSave(): Promise<void> {
    if (!this.shift?.id) return;
    this.saving = true;
    this.error = "";
    try {
      await callFn("updateShiftReport", {
        shiftId: this.shift.id,
        bemanning: {
          p01: this.isPrivileged || !this.planned.p01 ? this.p01 : this.planned.p01,
          p02: this.p02,
          p03: this.p03,
          p04: this.p04,
          warehouse: this.warehouse,
          mixer: this.mixer,
          absent: this.absentNames.join(", "),
        },
      });
      this.dispatchEvent(new CustomEvent("saved", { bubbles: true, composed: true }));
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte uppdatera bemanningen.";
    } finally {
      this.saving = false;
    }
  }

  private get plannedMemberNames(): string[] {
    const set = new Set<string>();
    const rawValues = [
      this.planned.p01,
      this.planned.p02,
      this.planned.p03,
      this.planned.p04,
      this.planned.warehouse,
      this.planned.mixer,
      ...this.absentNames,
    ];
    for (const raw of rawValues) {
      for (const name of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
        set.add(name);
      }
    }
    return [...set];
  }

  private renderCrewSelect(
    label: string,
    value: string,
    plannedValue: string,
    onChange: (v: string) => void
  ) {
    const hasCustomValue = Boolean(value && !this.staff.some((s) => s.name === value));
    const isChanged = value !== plannedValue;

    return html`
      <div class="field">
        <label>${label}</label>
        <select
          .value=${value}
          @change=${(e: Event) => onChange((e.target as HTMLSelectElement).value)}
        >
          <option value="">– Ej tilldelad –</option>
          ${hasCustomValue
            ? html`<option value=${value} selected>${value} (planerad)</option>`
            : nothing}
          ${this.staff.map(
            (s) => html`
              <option value=${s.name} ?selected=${s.name === value}>
                ${s.name}${s.shiftTeam ? ` (${s.shiftTeam})` : ""}
              </option>
            `
          )}
        </select>
        ${isChanged
          ? html`
              <div class="sub-hint">
                <span>Vikarie / ändrad (planerat: ${plannedValue || "tom"})</span>
                <button
                  type="button"
                  class="link-btn"
                  @click=${() => onChange(plannedValue)}
                >
                  Återställ
                </button>
              </div>
            `
          : nothing}
      </div>
    `;
  }

  render() {
    const lockP01 = !this.isPrivileged && Boolean(this.planned.p01);
    const teamNames = this.plannedMemberNames;
    const absentPool =
      this.showAllAbsentStaff || teamNames.length === 0
        ? this.staff.map((s) => s.name)
        : teamNames;

    return html`
      <div class="modal-backdrop" @click=${(e: Event) => e.target === e.currentTarget && this.close()}>
        <div class="modal-sheet">
          <div class="modal-header">
            <div>
              <h2>Ändra bemanning / vikarie</h2>
              <div class="muted">
                ${this.shift?.line} · ${this.shift?.shift}
                ${this.shift?.teamName ? ` (${this.shift.teamName})` : ""}
                – speglas direkt till Tappningsrapporten
              </div>
            </div>
            <button type="button" class="btn btn-sm btn-ghost" @click=${() => this.close()}>
              ${faIcon("xmark")}
            </button>
          </div>

          <div class="modal-body">
            ${this.error ? html`<div class="alert alert-danger">${this.error}</div>` : nothing}
            ${this.loading ? html`<div class="muted">Hämtar personallista...</div>` : nothing}

            <div class="grid-2">
              ${lockP01
                ? html`
                    <div class="field">
                      <label>
                        P01 – Tappförare
                        <span style="color:var(--brand-primary);font-weight:700;margin-left:4px;">
                          ${faIcon("lock", { size: "0.85em" })} Personalplanering
                        </span>
                      </label>
                      <div class="locked-field-box">
                        <span>${this.p01}</span>
                        <span class="badge badge-info">${faIcon("userCheck")} Tappförare</span>
                      </div>
                    </div>
                  `
                : this.renderCrewSelect(
                    "P01 – Tappförare",
                    this.p01,
                    this.planned.p01,
                    (v) => (this.p01 = v)
                  )}
              ${this.renderCrewSelect("P02 – Trågpackare", this.p02, this.planned.p02, (v) => (this.p02 = v))}
              ${this.renderCrewSelect("P03 – Avrymmare / Pallstaplare", this.p03, this.planned.p03, (v) => (this.p03 = v))}
              ${this.renderCrewSelect("P04 – Extra / Hjälpreda", this.p04, this.planned.p04, (v) => (this.p04 = v))}
              ${this.renderCrewSelect("Truck & lager", this.warehouse, this.planned.warehouse, (v) => (this.warehouse = v))}
              ${this.renderCrewSelect("Blandare", this.mixer, this.planned.mixer, (v) => (this.mixer = v))}
            </div>

            ${absentPool.length > 0
              ? html`
                  <div class="field">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <label>Frånvarande (tryck för att markera)</label>
                      ${teamNames.length > 0
                        ? html`
                            <button
                              type="button"
                              class="link-btn"
                              @click=${() => (this.showAllAbsentStaff = !this.showAllAbsentStaff)}
                            >
                              ${this.showAllAbsentStaff ? "Visa endast dagens lag" : "Visa all personal"}
                            </button>
                          `
                        : nothing}
                    </div>
                    <div class="absent-chips">
                      ${absentPool.map(
                        (name) => html`
                          <button
                            type="button"
                            class="absent-chip ${this.absentNames.includes(name) ? "selected" : ""}"
                            @click=${() => this.toggleAbsent(name)}
                          >
                            ${name}
                          </button>
                        `
                      )}
                    </div>
                  </div>
                `
              : nothing}
          </div>

          <div class="modal-footer">
            <div class="modal-footer-right">
              <button type="button" class="btn btn-secondary" @click=${() => this.close()}>
                Avbryt
              </button>
              <button
                type="button"
                class="btn btn-success"
                ?disabled=${this.saving}
                @click=${() => void this.handleSave()}
              >
                ${faIcon("check")} ${this.saving ? "Sparar..." : "Spara bemanning"}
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
    "sub-crew-edit-modal": SubCrewEditModal;
  }
}
