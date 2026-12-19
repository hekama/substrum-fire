import { LitElement, css, html, nothing, PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { callFn } from "../../firebase";
import { operatorSharedStyles } from "../../styles/operator-styles";
import {
  detectDefaultShiftType,
  LineId,
  ShiftType,
  StaffOption,
} from "../../utils/operator-calculations";
import { faIcon } from "../../utils/icons";

interface ChecklistDef {
  key: "cipCheck" | "desFiller" | "fillLevel" | "dateMarker" | "rinserType" | "refractometer";
  label: string;
  desc: string;
}

interface CrewFields {
  p01: string;
  p02: string;
  p03: string;
  p04: string;
  warehouse: string;
  mixer: string;
}

interface UserAssignmentInfo {
  line: LineId;
  shift: ShiftType;
  teamCode: string | null;
  teamName: string;
  teamColor: string;
  matchedRole: "P01" | "MEMBER" | null;
}

interface TodayAssignmentSummary {
  line: LineId;
  shift: ShiftType;
  teamCode: string | null;
  teamName: string;
  teamColor: string;
  p01: string;
  isUserP01: boolean;
  isUserMember: boolean;
}

const CHECKLIST_ITEMS: ChecklistDef[] = [
  { key: "cipCheck", label: "CIP genomförd och verifierad", desc: "Rengöring/sterilisering godkänd" },
  { key: "desFiller", label: "Tappmaskin klorskummad & sköljd", desc: "Desinficering klar" },
  { key: "fillLevel", label: "Fyllhöjdskontroll OK", desc: "Inställd för aktuell burk/flaska" },
  { key: "dateMarker", label: "Datummärkare kontrollerad", desc: "Lasermärkning / bläckstråle OK" },
  { key: "rinserType", label: "Rinsertyp rätt inställd", desc: "Rätt sköljmedel / joniserad luft" },
  {
    key: "refractometer",
    label: "Brixmätare / refraktometer kalibrerad",
    desc: "Nollställd mot vatten före skiftstart",
  },
];

const SHIFT_TIME_LABELS: Record<ShiftType, string> = {
  FM: "06:00–14:30",
  DAG: "07:00–15:30",
  EM: "14:30–23:00",
};

const LINE_LABELS: Record<LineId, string> = {
  B01: "Aluburk 1",
  B02: "Aluburk 2",
  P01: "PET 1",
};

@customElement("sub-shift-setup-wizard")
export class SubShiftSetupWizard extends LitElement {
  static styles = [
    operatorSharedStyles,
    css`
      :host {
        display: block;
      }

      .wizard-shell {
        max-width: 840px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }

      .stepper {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }

      .step-pill {
        padding: 12px 14px;
        border-radius: 12px;
        border: 2px solid var(--border-color);
        background: var(--bg-card);
        color: var(--text-primary);
        display: flex;
        align-items: center;
        gap: 10px;
        font-weight: 700;
        font-size: 14px;
        cursor: pointer;
        text-align: left;
      }

      .step-pill.active {
        border-color: var(--brand-primary);
        background: var(--brand-soft);
        color: var(--brand-primary);
      }

      .step-pill.done {
        border-color: var(--status-active-border);
        background: var(--status-active-bg);
        color: var(--status-active);
      }

      .step-num {
        width: 28px;
        height: 28px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--bg-subtle);
        font-size: 13px;
        font-weight: 800;
        flex-shrink: 0;
      }

      .step-pill.active .step-num {
        background: var(--brand-primary);
        color: #ffffff;
      }

      .step-pill.done .step-num {
        background: var(--status-active);
        color: #ffffff;
      }

      .schedule-banner {
        border-radius: 14px;
        border: 2px solid var(--brand-primary);
        background: var(--brand-soft);
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 8px;
      }

      .schedule-top-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }

      .schedule-banner.unscheduled {
        border-color: var(--status-planned-border);
        background: var(--status-planned-bg);
      }

      .schedule-title {
        font-size: 18px;
        font-weight: 800;
        color: var(--text-primary);
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }

      .team-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        color: #ffffff;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.01em;
      }

      .today-list {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 8px;
      }

      .today-chip {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 8px 12px;
        border-radius: 10px;
        border: 1.5px solid var(--border-color);
        background: var(--bg-card);
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
        color: var(--text-primary);
        font-family: inherit;
      }

      .today-chip.selected {
        border-color: var(--brand-primary);
        background: var(--brand-soft);
        color: var(--brand-primary);
      }

      .team-dot {
        width: 10px;
        height: 10px;
        border-radius: 999px;
        flex-shrink: 0;
      }

      .seg-row {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 8px;
      }

      .seg-btn {
        min-height: 48px;
        border-radius: 10px;
        border: 2px solid var(--border-color);
        background: var(--bg-card);
        font-weight: 800;
        font-size: 15px;
        cursor: pointer;
        color: var(--text-primary);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        line-height: 1.2;
      }

      .seg-btn small {
        font-size: 11px;
        font-weight: 600;
        color: var(--text-muted);
      }

      .seg-btn.selected {
        border-color: var(--brand-primary);
        background: var(--brand-soft);
        color: var(--brand-primary);
      }

      .seg-btn.selected small {
        color: var(--brand-primary);
      }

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

      .check-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 10px;
        border: 1.5px solid var(--border-color);
        background: var(--bg-subtle);
        cursor: pointer;
        transition: border-color 0.15s ease, background 0.15s ease;
      }

      .check-row.checked {
        border-color: var(--status-active-border);
        background: var(--status-active-bg);
      }

      .toggle-track {
        width: 54px;
        height: 30px;
        border-radius: 999px;
        background: #cbd5e1;
        position: relative;
        flex-shrink: 0;
        transition: background 0.18s ease;
      }

      .toggle-track.on {
        background: var(--status-active);
      }

      .toggle-thumb {
        position: absolute;
        top: 3px;
        left: 3px;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
        transition: transform 0.18s ease;
      }

      .toggle-track.on .toggle-thumb {
        transform: translateX(24px);
      }

      .action-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        margin-top: 6px;
      }
    `,
  ];

  @property({ type: String }) line: LineId = "B01";
  @property({ type: String }) userRole = "";

  @state() private step: 1 | 2 = 1;
  @state() private selectedLine: LineId = "B01";
  @state() private shiftType: ShiftType = detectDefaultShiftType();
  @state() private scheduleDate = "";
  @state() private hasSchedule = false;
  @state() private teamCode: string | null = null;
  @state() private teamName = "";
  @state() private teamColor = "#2563eb";
  @state() private userAssignment: UserAssignmentInfo | null = null;
  @state() private todayAssignments: TodayAssignmentSummary[] = [];
  @state() private staff: StaffOption[] = [];
  @state() private loadingSetup = false;
  @state() private starting = false;
  @state() private error = "";
  @state() private showManualSelector = false;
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

  @state() private checklist: Record<ChecklistDef["key"], boolean> = {
    cipCheck: false,
    desFiller: false,
    fillLevel: false,
    dateMarker: false,
    rinserType: false,
    refractometer: false,
  };

  private initialResolved = false;

  private get isPrivileged(): boolean {
    return this.userRole === "admin" || this.userRole === "planner";
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.selectedLine = this.line;
    void this.loadSetupPreview(true);
  }

  protected updated(changed: PropertyValues): void {
    if (
      changed.has("line") &&
      this.initialResolved &&
      this.line !== this.selectedLine
    ) {
      this.selectedLine = this.line;
      void this.loadSetupPreview(false);
    }
  }

  private async loadSetupPreview(autoDetect: boolean): Promise<void> {
    this.loadingSetup = true;
    this.error = "";
    try {
      const payload = autoDetect
        ? {}
        : { line: this.selectedLine, shift: this.shiftType };

      const res = await callFn<{
        ok: boolean;
        date?: string;
        line?: LineId;
        shift?: ShiftType;
        hasSchedule?: boolean;
        teamCode?: string | null;
        teamName?: string;
        teamColor?: string;
        bemanning?: Partial<CrewFields>;
        plannedBemanning?: Partial<CrewFields>;
        userAssignment?: UserAssignmentInfo | null;
        todayAssignments?: TodayAssignmentSummary[];
        staff?: StaffOption[];
      }>("getShiftSetupData", payload);

      this.initialResolved = true;
      this.scheduleDate = res.date ?? "";
      this.hasSchedule = Boolean(res.hasSchedule);
      this.teamCode = res.teamCode ?? null;
      this.teamName = res.teamName ?? "";
      this.teamColor = res.teamColor || "#2563eb";
      this.userAssignment = res.userAssignment ?? null;
      this.todayAssignments = res.todayAssignments ?? [];
      this.staff = res.staff ?? [];

      if (autoDetect && res.line && res.shift) {
        const nextLine = res.line;
        const nextShift = res.shift;
        this.shiftType = nextShift;
        if (nextLine !== this.selectedLine) {
          this.selectedLine = nextLine;
          this.dispatchEvent(
            new CustomEvent("line-change", {
              detail: { line: nextLine },
              bubbles: true,
              composed: true,
            })
          );
        }
      }

      const b = res.plannedBemanning ?? res.bemanning ?? {};
      this.planned = {
        p01: b.p01 ?? "",
        p02: b.p02 ?? "",
        p03: b.p03 ?? "",
        p04: b.p04 ?? "",
        warehouse: b.warehouse ?? "",
        mixer: b.mixer ?? "",
      };
      this.p01 = this.planned.p01;
      this.p02 = this.planned.p02;
      this.p03 = this.planned.p03;
      this.p04 = this.planned.p04;
      this.mixer = this.planned.mixer;
      this.warehouse = this.planned.warehouse;
      this.absentNames = [];
    } catch (err: any) {
      this.error =
        err?.message ?? "Kunde inte hämta dagens schema från Personalplaneringen.";
    } finally {
      this.loadingSetup = false;
    }
  }

  private selectLine(next: LineId): void {
    this.selectedLine = next;
    this.dispatchEvent(
      new CustomEvent("line-change", {
        detail: { line: next },
        bubbles: true,
        composed: true,
      })
    );
    void this.loadSetupPreview(false);
  }

  private selectShiftType(next: ShiftType): void {
    this.shiftType = next;
    void this.loadSetupPreview(false);
  }

  private selectTodayAssignment(a: TodayAssignmentSummary): void {
    this.selectedLine = a.line;
    this.shiftType = a.shift;
    this.dispatchEvent(
      new CustomEvent("line-change", {
        detail: { line: a.line },
        bubbles: true,
        composed: true,
      })
    );
    void this.loadSetupPreview(false);
  }

  private toggleAbsent(name: string): void {
    if (this.absentNames.includes(name)) {
      this.absentNames = this.absentNames.filter((n) => n !== name);
    } else {
      this.absentNames = [...this.absentNames, name];
    }
  }

  private toggleCheck(key: ChecklistDef["key"]): void {
    this.checklist = { ...this.checklist, [key]: !this.checklist[key] };
  }

  private markAllChecks(): void {
    const allChecked = CHECKLIST_ITEMS.every((c) => this.checklist[c.key]);
    const next = { ...this.checklist };
    for (const c of CHECKLIST_ITEMS) {
      next[c.key] = !allChecked;
    }
    this.checklist = next;
  }

  private async handleStartShift(): Promise<void> {
    this.starting = true;
    this.error = "";
    try {
      const res = await callFn<{ ok: boolean; shiftId: string; shiftRef: string }>(
        "startShift",
        {
          line: this.selectedLine,
          shift: this.shiftType,
          bemanning: {
            p01: this.p01,
            p02: this.p02,
            p03: this.p03,
            p04: this.p04,
            mixer: this.mixer,
            warehouse: this.warehouse,
            absent: this.absentNames.join(", "),
          },
          checklist: {
            cipCheck: this.checklist.cipCheck ? "OK" : "",
            desFiller: this.checklist.desFiller ? "OK" : "",
            fillLevel: this.checklist.fillLevel ? "OK" : "",
            dateMarker: this.checklist.dateMarker ? "OK" : "",
            rinserType: this.checklist.rinserType ? "OK" : "",
            refractometer: this.checklist.refractometer ? "OK" : "",
          },
        }
      );
      this.dispatchEvent(
        new CustomEvent("shift-started", {
          detail: { ...res, line: this.selectedLine, shift: this.shiftType },
          bubbles: true,
          composed: true,
        })
      );
    } catch (err: any) {
      this.error = err?.message ?? "Kunde inte starta skiftet.";
    } finally {
      this.starting = false;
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
                <span>
                  Vikarie / ändrad (planerat: ${plannedValue || "tom"})
                </span>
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

  private renderP01Field() {
    const lockP01 = !this.isPrivileged && Boolean(this.planned.p01);
    if (lockP01) {
      return html`
        <div class="field">
          <label>
            P01 – Tappförare
            <span style="color:var(--brand-primary);font-weight:700;margin-left:6px;">
              ${faIcon("lock", { size: "0.85em" })} Styrd från Personalplanering
            </span>
          </label>
          <div class="locked-field-box">
            <span>${this.p01}</span>
            <span class="badge badge-info">${faIcon("userCheck")} Tappförare</span>
          </div>
        </div>
      `;
    }
    return this.renderCrewSelect(
      "P01 – Tappförare",
      this.p01,
      this.planned.p01,
      (v) => (this.p01 = v)
    );
  }

  private renderScheduleSummary() {
    const lockedToUserPlan = Boolean(this.userAssignment && !this.showManualSelector);
    const timeLabel = SHIFT_TIME_LABELS[this.shiftType];
    const lineLabel = LINE_LABELS[this.selectedLine];

    if (this.loadingSetup && !this.initialResolved) {
      return html`
        <div class="schedule-banner">
          <span class="muted">Hämtar dagens linje, skift & bemanning från Personalplaneringen...</span>
        </div>
      `;
    }

    return html`
      <div class="schedule-banner ${!this.hasSchedule ? "unscheduled" : ""}">
        <div class="schedule-top-row">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge ${this.hasSchedule ? "badge-info" : "badge-planned"}" style="white-space:nowrap;">
              ${faIcon("calendarDays")}
              Personalplanering${this.scheduleDate ? ` · ${this.scheduleDate}` : ""}
            </span>
            ${this.hasSchedule && this.teamName
              ? html`
                  <span class="team-pill" style="background:${this.teamColor};">
                    ${this.teamName}
                  </span>
                `
              : nothing}
            ${this.userAssignment?.matchedRole === "P01" &&
            this.userAssignment.line === this.selectedLine &&
            this.userAssignment.shift === this.shiftType
              ? html`
                  <span class="badge badge-active">
                    ${faIcon("lock")} Ditt pass som P01
                  </span>
                `
              : nothing}
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button
              type="button"
              class="btn btn-sm btn-secondary"
              ?disabled=${this.loadingSetup}
              @click=${() => void this.loadSetupPreview(false)}
            >
              ${faIcon("arrowsRotate")} Uppdatera
            </button>
            ${this.isPrivileged || !this.userAssignment
              ? html`
                  <button
                    type="button"
                    class="btn btn-sm btn-secondary"
                    @click=${() => (this.showManualSelector = !this.showManualSelector)}
                  >
                    ${faIcon("sliders")}
                    ${this.showManualSelector ? "Dölj val" : "Byt linje/skift"}
                  </button>
                `
              : nothing}
          </div>
        </div>

        <div style="min-width:0;">
          <div class="schedule-title">
            <span>${this.selectedLine} (${lineLabel}) · ${this.shiftType}</span>
            <small style="font-size:13px;font-weight:600;color:var(--text-muted);">
              ${timeLabel}
            </small>
          </div>

          <div class="muted" style="margin-top:3px;">
            ${this.userAssignment
              ? this.userAssignment.matchedRole === "P01"
                ? "Linje, skift och bemanning är direkt inlästa från ditt schema idag. Nedan kan du ändra övrig personal vid frånvaro/vikarie."
                : "Inläst från ditt schema idag i Personalplaneringen. Nedan kan du ändra övrig personal vid frånvaro/vikarie."
              : this.hasSchedule
                ? "Visar schemalagt lag för vald linje och skift idag."
                : "Du är inte inplanerad på någon linje idag i Personalplaneringen."}
          </div>

          ${!this.userAssignment && this.todayAssignments.length > 0
            ? html`
                <div class="today-list">
                  ${this.todayAssignments.map(
                    (a) => html`
                      <button
                        type="button"
                        class="today-chip ${a.line === this.selectedLine && a.shift === this.shiftType
                          ? "selected"
                          : ""}"
                        @click=${() => this.selectTodayAssignment(a)}
                      >
                        <span class="team-dot" style="background:${a.teamColor};"></span>
                        <span>${a.line} · ${a.shift}</span>
                        <span class="muted">(${a.teamName}${a.p01 ? ` – ${a.p01}` : ""})</span>
                      </button>
                    `
                  )}
                </div>
              `
            : nothing}
        </div>
      </div>

      ${(!lockedToUserPlan && !this.userAssignment && this.todayAssignments.length === 0) ||
      this.showManualSelector
        ? html`
            <div style="display:flex;flex-direction:column;gap:14px;padding-top:4px;">
              <div class="field">
                <label>Produktionslinje</label>
                <div class="seg-row">
                  ${(["B01", "B02", "P01"] as LineId[]).map(
                    (ln) => html`
                      <button
                        type="button"
                        class="seg-btn ${this.selectedLine === ln ? "selected" : ""}"
                        @click=${() => this.selectLine(ln)}
                      >
                        <span>${ln}</span>
                        <small>${LINE_LABELS[ln]}</small>
                      </button>
                    `
                  )}
                </div>
              </div>

              <div class="field">
                <label>Skifttyp</label>
                <div class="seg-row">
                  ${(["FM", "DAG", "EM"] as ShiftType[]).map(
                    (sh) => html`
                      <button
                        type="button"
                        class="seg-btn ${this.shiftType === sh ? "selected" : ""}"
                        @click=${() => this.selectShiftType(sh)}
                      >
                        <span>${sh}</span>
                        <small>${SHIFT_TIME_LABELS[sh]}</small>
                      </button>
                    `
                  )}
                </div>
              </div>
            </div>
          `
        : nothing}
    `;
  }

  render() {
    const checkedCount = CHECKLIST_ITEMS.filter((c) => this.checklist[c.key]).length;
    const allChecked = checkedCount === CHECKLIST_ITEMS.length;
    const teamMemberNames = this.plannedMemberNames;
    const absentPool =
      this.showAllAbsentStaff || teamMemberNames.length === 0
        ? this.staff.map((s) => s.name)
        : teamMemberNames;

    return html`
      <div class="wizard-shell">
        <div class="stepper">
          <button
            type="button"
            class="step-pill ${this.step === 1 ? "active" : "done"}"
            @click=${() => (this.step = 1)}
          >
            <span class="step-num">${this.step > 1 ? faIcon("check") : "1"}</span>
            <span>Linje, Skift & Bemanning</span>
          </button>
          <button
            type="button"
            class="step-pill ${this.step === 2 ? "active" : ""}"
            @click=${() => (this.step = 2)}
          >
            <span class="step-num">2</span>
            <span>Checklista (${checkedCount}/${CHECKLIST_ITEMS.length})</span>
          </button>
        </div>

        ${this.error ? html`<div class="alert alert-danger">${this.error}</div>` : nothing}

        ${this.step === 1
          ? html`
              <div class="card" style="display:flex;flex-direction:column;gap:16px;">
                ${this.renderScheduleSummary()}

                <div>
                  <div
                    style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;flex-wrap:wrap;"
                  >
                    <strong style="font-size:14px;">
                      ${faIcon("users")} Bemanning (ändra övrig personal vid frånvaro / vikarie)
                    </strong>
                    ${this.loadingSetup
                      ? html`<span class="muted">Synkar med Personalplaneringen...</span>`
                      : nothing}
                  </div>
                  <div class="grid-2">
                    ${this.renderP01Field()}
                    ${this.renderCrewSelect("P02 – Trågpackare", this.p02, this.planned.p02, (v) => (this.p02 = v))}
                    ${this.renderCrewSelect("P03 – Avrymmare / Pallstaplare", this.p03, this.planned.p03, (v) => (this.p03 = v))}
                    ${this.renderCrewSelect("P04 – Extra / Hjälpreda", this.p04, this.planned.p04, (v) => (this.p04 = v))}
                    ${this.renderCrewSelect("Truck & lager", this.warehouse, this.planned.warehouse, (v) => (this.warehouse = v))}
                    ${this.renderCrewSelect("Blandare", this.mixer, this.planned.mixer, (v) => (this.mixer = v))}
                  </div>
                </div>

                ${absentPool.length > 0
                  ? html`
                      <div class="field">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                          <label>Frånvarande (tryck för att markera)</label>
                          ${teamMemberNames.length > 0
                            ? html`
                                <button
                                  type="button"
                                  class="link-btn"
                                  @click=${() => (this.showAllAbsentStaff = !this.showAllAbsentStaff)}
                                >
                                  ${this.showAllAbsentStaff
                                    ? "Visa endast dagens lag"
                                    : "Visa all personal"}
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

                <div class="action-bar">
                  <span class="muted">
                    Linje <strong>${this.selectedLine}</strong> · Skift <strong>${this.shiftType}</strong>
                  </span>
                  <button type="button" class="btn btn-primary" @click=${() => (this.step = 2)}>
                    Nästa: Checklista ${faIcon("arrowRight")}
                  </button>
                </div>
              </div>
            `
          : html`
              <div class="card" style="display:flex;flex-direction:column;gap:12px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <div>
                    <strong style="font-size:15px;">
                      ${faIcon("clipboardCheck")} Uppstartschecklista (${this.selectedLine} · ${this.shiftType})
                    </strong>
                    <div class="muted">Speglas direkt till skiftets Tappningsrapport och KVA-03-01</div>
                  </div>
                  <button
                    type="button"
                    class="btn btn-sm btn-secondary"
                    @click=${() => this.markAllChecks()}
                  >
                    ${faIcon("checkDouble")} ${allChecked ? "Avmarkera alla" : "Markera alla"}
                  </button>
                </div>

                ${CHECKLIST_ITEMS.map((item) => {
                  const on = this.checklist[item.key];
                  return html`
                    <div
                      class="check-row ${on ? "checked" : ""}"
                      @click=${() => this.toggleCheck(item.key)}
                    >
                      <div>
                        <div style="font-weight:700;font-size:14px;">${item.label}</div>
                        <div class="muted" style="font-size:12px;">${item.desc}</div>
                      </div>
                      <div class="toggle-track ${on ? "on" : ""}">
                        <div class="toggle-thumb"></div>
                      </div>
                    </div>
                  `;
                })}

                <div class="action-bar">
                  <button type="button" class="btn btn-secondary" @click=${() => (this.step = 1)}>
                    ${faIcon("arrowLeft")} Tillbaka
                  </button>
                  <button
                    type="button"
                    class="btn btn-success"
                    ?disabled=${this.starting}
                    @click=${() => void this.handleStartShift()}
                  >
                    ${faIcon("play")}
                    ${this.starting
                      ? "Startar skift..."
                      : `Starta skift (${this.selectedLine} – ${this.shiftType})`}
                  </button>
                </div>
              </div>
            `}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sub-shift-setup-wizard": SubShiftSetupWizard;
  }
}
