import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { collection, deleteDoc, doc, onSnapshot, setDoc, Unsubscribe } from "firebase/firestore";
import { db, callFn } from "../firebase";
import { faIcon } from "../utils/icons";

export interface StaffMember {
  ID: number;
  PersonalID: string;
  Name: string;
  Email: string | null;
  ShiftTeam: string | null;
}

export type StationRole = "P01" | "P02" | "P03" | "P04" | "Truck" | "Blandare";

const STATION_ROLES: Array<{ code: StationRole; label: string; short: string }> = [
  { code: "P01", label: "P01 · Tappförare", short: "P01" },
  { code: "P02", label: "P02 · Trågpackare", short: "P02" },
  { code: "P03", label: "P03 · Avrymmare/pallstaplare", short: "P03" },
  { code: "P04", label: "P04 · Extra/hjälpreda", short: "P04" },
  { code: "Truck", label: "Truck", short: "Truck" },
  { code: "Blandare", label: "Blandare", short: "Blandare" },
];

const ROLE_ORDER: Record<StationRole, number> = {
  P01: 0,
  P02: 1,
  P03: 2,
  P04: 3,
  Truck: 4,
  Blandare: 5,
};

export type TeamCategory = "linje" | "fast";

interface TeamMeta {
  code: string;
  name: string;
  color: string;
  category?: TeamCategory;
  roleSlots?: Partial<Record<StationRole, number[]>>;
}

type LineCode = string;
type ShiftCode = "FM" | "DAG" | "EM";

interface ScheduleRow {
  line: LineCode;
  lineTag: string;
  shift: ShiftCode;
  timeLabel: string;
  category: TeamCategory;
  fastTeamCode?: string;
}

interface AssignedMember {
  id: number;
  personalId: string;
  name: string;
  email: string | null;
  stationRole?: StationRole | null;
}

interface ShiftAssignment {
  date: string;
  line: LineCode;
  shift: ShiftCode;
  teamCode: string | null;
  teamName: string;
  color: string;
  cleared?: boolean;
  members?: AssignedMember[];
  removedIds?: number[];
  addedMembers?: AssignedMember[];
  roleOverrides?: Record<string, StationRole | null>;
}

type CalendarDragState =
  | {
      mode: "paint";
      line: LineCode;
      shift: ShiftCode;
      teamCode: string;
      startDayIdx: number;
      currentDayIdx: number;
    }
  | {
      mode: "resize";
      edge: "left" | "right";
      line: LineCode;
      shift: ShiftCode;
      source: ShiftAssignment;
      runStart: number;
      runEnd: number;
      currentDayIdx: number;
    };

const LINES: LineCode[] = ["B01", "B02", "P01"];
const SHIFTS: Array<{ code: ShiftCode; label: string }> = [
  { code: "FM", label: "FM (06:00–14:30)" },
  { code: "DAG", label: "DAG (07:00–15:30)" },
  { code: "EM", label: "EM (14:30–23:00)" },
];
const TEAM_COLOR_PALETTE = [
  "#2563eb",
  "#16a34a",
  "#9333ea",
  "#ea580c",
  "#0891b2",
  "#be123c",
  "#4f46e5",
  "#0d9488",
  "#b45309",
  "#db2777",
  "#15803d",
  "#7c3aed",
];

/** ISO-vecka & datumhjälpare */
function getMondayOfIsoWeek(year: number, week: number): Date {
  const simple = new Date(Date.UTC(year, 0, 1 + (week - 1) * 7));
  const dow = simple.getUTCDay() || 7;
  if (dow <= 4) simple.setUTCDate(simple.getUTCDate() - dow + 1);
  else simple.setUTCDate(simple.getUTCDate() + 8 - dow);
  return simple;
}

function getIsoWeekForDate(d: Date): { year: number; week: number; key: string } {
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const year = utc.getUTCFullYear();
  return { year, week, key: `${year}-W${String(week).padStart(2, "0")}` };
}

function getCurrentIsoWeek(): { year: number; week: number } {
  const d = new Date();
  const res = getIsoWeekForDate(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
  return { year: res.year, week: res.week };
}

function parseIsoWeekKey(weekKey: string): { year: number; week: number } | null {
  const m = weekKey.match(/^(\d{4})-W(\d{2})$/);
  if (!m) return null;
  return { year: Number(m[1]), week: Number(m[2]) };
}

function getWeekdayIndexFromIso(iso: string): number {
  const dt = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return -1;
  return (dt.getUTCDay() || 7) - 1; // 0 = Mån .. 6 = Sön
}

@customElement("staff-planner")
export class StaffPlanner extends LitElement {
  @property({ type: Boolean }) readonly = false;
  @property({ type: String }) currentUserEmail = "";

  @state() private staff: StaffMember[] = [];
  @state() private teams: Record<string, TeamMeta> = {};
  @state() private selectedWeekKey = "";
  @state() private weekOptions: Array<{ key: string; label: string; year: number; week: number }> = [];
  @state() private assignments: Record<string, ShiftAssignment> = {};
  @state() private nextWeekAssignments: Record<string, ShiftAssignment> = {};
  @state() private activeBrushTeam = "";
  @state() private showTeamBuilder = false;
  @state() private newTeamCode = "";
  @state() private newTeamName = "";
  @state() private newTeamColor = "#2563eb";
  @state() private newTeamCategory: TeamCategory = "linje";
  @state() private editingCellKey: string | null = null;
  @state() private editingWeekKey: string | null = null;
  @state() private readonlyPreviewCell: ShiftAssignment | null = null;
  @state() private viewMode: "week" | "month" = "week";
  @state() private monthYear = new Date().getFullYear();
  @state() private monthIndex = new Date().getMonth(); // 0..11
  @state() private monthWeekDocs: Record<string, Record<string, ShiftAssignment>> = {};
  @state() private monthLineFilter: "ALL" | "B01" | "B02" | "P01" = "ALL";
  @state() private monthShowFast = false;
  @state() private loading = true;
  @state() private dragState: CalendarDragState | null = null;
  @state() private staffSearch = "";
  @state() private draggingStaffId: number | null = null;
  @state() private dropTeamTarget: string | null = null;
  @state() private draggingTeamCode: string | null = null;
  @state() private dropCalendarTarget:
    | { kind: "cell"; key: string }
    | { kind: "row"; line: LineCode; shift: ShiftCode }
    | null = null;
  @state() private conflictWarning: string | null = null;
  @state() private showCalendarModal = false;
  @state() private calendarLinksLoading = false;
  @state() private calendarLinksError = "";
  @state() private calendarLinks: {
    personalUrl: string;
    sharedUrl: string;
    personalWebcalUrl: string;
    sharedWebcalUrl: string;
  } | null = null;
  @state() private copiedKey: "personal" | "shared" | null = null;

  private unsubTeams?: Unsubscribe;
  private unsubSchedule?: Unsubscribe;
  private unsubNextSchedule?: Unsubscribe;
  private monthUnsubs: Unsubscribe[] = [];
  private suppressNextClick = false;
  private colorManuallyPicked = false;
  private handleWindowPointerUp = () => {
    void this.finishDrag();
  };

  static styles = css`
    :host { display: block; }
    .toolbar {
      display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center;
      justify-content: space-between; background: #fff; padding: 1rem 1.25rem;
      border-radius: 12px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 1rem;
    }
    .brush-bar {
      display: flex; flex-direction: column; gap: 0.6rem;
      background: #fff; padding: 0.85rem 1.25rem; border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 1rem;
    }
    .brush-bar-top {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.5rem;
    }
    .team-pills-wrap {
      display: flex; flex-wrap: wrap; gap: 0.65rem; align-items: stretch;
    }
    .team-pill {
      padding: 0.5rem 0.75rem; border-radius: 10px; font-weight: 600;
      font-size: 0.84rem; cursor: grab; border: 2px solid transparent;
      color: #fff; opacity: 0.88; min-width: 170px; max-width: 245px;
      user-select: none; display: flex; flex-direction: column; gap: 0.35rem;
      box-shadow: 0 1px 4px rgba(15,23,42,0.12);
      transition: transform 0.1s, opacity 0.12s, box-shadow 0.12s;
    }
    .team-pill:hover { opacity: 1; box-shadow: 0 3px 10px rgba(15,23,42,0.18); }
    .team-pill.selected { opacity: 1; border-color: #0f172a; box-shadow: 0 0 0 2px rgba(15,23,42,0.18); }
    .team-pill.dragging { opacity: 0.45; cursor: grabbing; }
    .team-pill-head {
      display: flex; justify-content: space-between; align-items: center; gap: 0.4rem;
      font-weight: 700; font-size: 0.85rem;
    }
    .team-pill-members {
      display: flex; flex-direction: column; gap: 2px;
      font-size: 0.72rem; font-weight: 500; opacity: 0.96;
      border-top: 1px solid rgba(255,255,255,0.25); padding-top: 0.3rem;
    }
    .team-pill-member {
      display: flex; align-items: baseline; gap: 0.3rem; line-height: 1.25;
    }
    .fast-overview {
      border-top: 1px solid #e2e8f0; padding-top: 0.6rem; margin-top: 0.15rem;
      display: flex; flex-direction: column; gap: 0.45rem;
    }
    .fast-card {
      padding: 0.45rem 0.7rem; border-radius: 10px; border: 1.5px solid #cbd5e1;
      background: #f8fafc; color: #0f172a; min-width: 170px; max-width: 245px;
      display: flex; flex-direction: column; gap: 0.3rem;
    }
    .fast-card-head {
      display: flex; justify-content: space-between; align-items: center; gap: 0.4rem;
      font-weight: 700; font-size: 0.82rem;
    }
    .fast-dot {
      width: 10px; height: 10px; border-radius: 999px; display: inline-block; flex-shrink: 0;
    }
    .cat-badge {
      font-size: 0.64rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em;
      padding: 1px 6px; border-radius: 999px; background: rgba(15,23,42,0.28); color: #fff;
    }
    .grid-card {
      background: #fff; border-radius: 12px; padding: 1rem;
      box-shadow: 0 2px 8px rgba(0,0,0,0.06); overflow-x: auto; margin-bottom: 1rem;
    }
    .week-card-title {
      margin: 0 0 0.75rem; font-size: 1rem; color: #0f172a;
      display: flex; align-items: center; gap: 0.5rem;
    }
    .week-pill-tag {
      font-size: 0.72rem; font-weight: 700; padding: 2px 8px; border-radius: 999px;
      background: #e0f2fe; color: #0369a1;
    }
    .next-week-empty {
      background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 10px;
      padding: 0.85rem 1.1rem; color: #64748b; font-size: 0.85rem;
    }
    table { width: 100%; border-collapse: collapse; min-width: 860px; }
    table.compact-week { min-width: 640px; }
    table.is-dragging { user-select: none; cursor: grabbing; }
    table.is-resizing { user-select: none; cursor: ew-resize; }
    th, td { border: 1px solid #e2e8f0; padding: 0.35rem; vertical-align: top; }
    td.day-cell { position: relative; min-width: 112px; transition: background 0.1s; }
    td.day-cell.connect-right { padding-right: 0; border-right-color: transparent; }
    td.day-cell.connect-left { padding-left: 0; border-left-color: transparent; }
    td.day-cell.drop-team-cell { background: #dbeafe; outline: 2px dashed #2563eb; outline-offset: -2px; }
    td.row-header.drop-team-row { background: #dbeafe; outline: 2px dashed #2563eb; outline-offset: -2px; }
    th { background: #f8fafc; font-size: 0.8rem; text-align: center; color: #334155; }
    .row-header { width: 155px; background: #f8fafc; font-size: 0.8rem; }
    .line-tag {
      display: inline-block; font-weight: 800; padding: 2px 6px;
      border-radius: 4px; background: #0f172a; color: #fff; margin-right: 4px;
    }
    .line-tag.fast { background: #334155; }
    tr.fast-row-last td { border-bottom: 3px solid #cbd5e1; }
    .cell { min-height: 62px; cursor: pointer; border-radius: 6px; padding: 0.4rem; transition: background 0.12s; }
    .cell:hover { background: #f1f5f9; }
    .assigned {
      position: relative; color: #fff; border-radius: 6px; padding: 0.45rem 0.65rem;
      font-size: 0.78rem; min-height: 54px; box-sizing: border-box;
      cursor: pointer; transition: opacity 0.12s, transform 0.1s;
    }
    .assigned.connect-right { border-top-right-radius: 0; border-bottom-right-radius: 0; }
    .assigned.connect-left { border-top-left-radius: 0; border-bottom-left-radius: 0; }
    .assigned.mine { outline: 3px solid #facc15; box-shadow: 0 0 0 2px #0f172a; z-index: 1; }
    .assigned.preview-remove { opacity: 0.35; outline: 2px dashed #dc2626; }
    .assigned.preview-add {
      opacity: 0.78; outline: 2px dashed #0f172a; box-shadow: inset 0 0 0 1px rgba(255,255,255,0.45);
      pointer-events: none;
    }
    .resize-handle {
      position: absolute; top: 0; bottom: 0; width: 10px;
      cursor: ew-resize; touch-action: none;
      display: flex; align-items: center; justify-content: center;
      opacity: 0; transition: opacity 0.12s, background 0.12s;
      z-index: 3;
    }
    .resize-handle::after {
      content: ""; width: 3px; height: 22px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.9);
    }
    .resize-handle.left { left: 0; border-radius: 6px 0 0 6px; }
    .resize-handle.right { right: 0; border-radius: 0 6px 6px 0; }
    .assigned:hover .resize-handle,
    .is-resizing .resize-handle { opacity: 1; }
    .resize-handle:hover { background: rgba(15, 23, 42, 0.28); }
    .assigned-title { font-weight: 700; display: flex; justify-content: space-between; align-items: center; gap: 0.25rem; margin-bottom: 3px; }
    .assigned-meta { font-size: 0.72rem; opacity: 0.9; display: flex; align-items: center; gap: 0.35rem; flex-wrap: wrap; }
    .override-list { margin-top: 4px; display: flex; flex-direction: column; gap: 2px; font-size: 0.69rem; }
    .override-pill {
      display: inline-flex; align-items: center; gap: 0.2rem;
      padding: 1px 5px; border-radius: 4px; font-weight: 600;
      background: rgba(15, 23, 42, 0.28); color: #fff; width: fit-content; max-width: 100%;
    }
    .override-pill.removed { text-decoration: line-through; opacity: 0.9; }
    .role-tag {
      display: inline-block; font-size: 0.64rem; font-weight: 800;
      padding: 0 4px; border-radius: 3px;
      background: rgba(15, 23, 42, 0.28); color: #fff; flex-shrink: 0;
    }
    .modal-section-title {
      font-size: 0.74rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em;
      color: #475569; margin: 0.65rem 0 0.3rem;
    }
    .mini-btn {
      font-size: 0.7rem; padding: 2px 6px; border-radius: 4px; border: 1px solid #cbd5e1;
      background: #fff; cursor: pointer; margin-top: 4px;
    }
    button {
      padding: 0.5rem 0.9rem; border: none; border-radius: 8px;
      font-weight: 600; cursor: pointer; background: #2563eb; color: #fff;
    }
    button.secondary { background: #475569; }
    button.danger { background: #dc2626; }
    select, input { padding: 0.45rem 0.6rem; border: 1px solid #cbd5e1; border-radius: 6px; }
    .builder-panel {
      background: #fff; border-radius: 12px; padding: 1.25rem;
      box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 1rem;
    }
    .team-board {
      display: flex; gap: 0.75rem; overflow-x: auto; padding-bottom: 0.5rem; margin-top: 1rem;
      align-items: stretch;
    }
    .team-bucket {
      flex: 1 0 250px; min-width: 250px; max-width: 310px;
      background: #f8fafc; border: 2px solid #e2e8f0; border-radius: 10px;
      display: flex; flex-direction: column; overflow: hidden;
      transition: border-color 0.12s, background 0.12s;
    }
    .team-bucket.drop-active {
      border-color: #2563eb; background: #eff6ff;
    }
    .team-bucket-header {
      padding: 0.55rem 0.75rem; font-weight: 700; font-size: 0.85rem;
      display: flex; justify-content: space-between; align-items: center;
      color: #fff; background: #475569;
    }
    .team-bucket-header.unassigned { background: #334155; }
    .team-bucket-search {
      padding: 0.45rem 0.55rem; border-bottom: 1px solid #e2e8f0; background: #fff;
    }
    .team-bucket-search input {
      width: 100%; box-sizing: border-box; font-size: 0.8rem; padding: 0.35rem 0.5rem;
    }
    .team-bucket-body {
      padding: 0.55rem; display: flex; flex-direction: column; gap: 0.45rem;
      min-height: 140px; max-height: 520px; overflow-y: auto; flex: 1;
    }
    .role-slot {
      background: #fff; border: 1.5px dashed #cbd5e1; border-radius: 8px;
      padding: 0.4rem 0.45rem; display: flex; flex-direction: column; gap: 0.35rem;
      transition: border-color 0.12s, background 0.12s;
    }
    .role-slot.has-member {
      border-style: solid; border-color: #e2e8f0; background: #f8fafc;
    }
    .role-slot.drop-active {
      border-color: #2563eb; border-style: solid; background: #dbeafe;
    }
    .role-slot-label {
      font-size: 0.68rem; font-weight: 800; text-transform: uppercase;
      letter-spacing: 0.03em; color: #475569; display: flex; justify-content: space-between;
    }
    .role-slot-empty {
      font-size: 0.72rem; color: #94a3b8; font-style: italic; padding: 0.15rem 0.1rem;
    }
    .person-chip {
      display: flex; justify-content: space-between; align-items: center; gap: 0.4rem;
      background: #fff; border: 1px solid #cbd5e1; border-radius: 8px;
      padding: 0.4rem 0.55rem; font-size: 0.82rem; cursor: grab; user-select: none;
      box-shadow: 0 1px 2px rgba(15,23,42,0.06);
      transition: transform 0.1s, box-shadow 0.1s, opacity 0.1s;
    }
    .person-chip:hover { box-shadow: 0 2px 6px rgba(15,23,42,0.12); border-color: #94a3b8; }
    .person-chip.dragging { opacity: 0.45; }
    .chip-remove {
      background: transparent; color: #94a3b8; border: none; padding: 0 0.25rem;
      font-size: 1rem; line-height: 1; cursor: pointer; font-weight: 700;
    }
    .chip-remove:hover { color: #dc2626; }
    .bucket-empty {
      font-size: 0.76rem; color: #64748b; text-align: center;
      padding: 1rem 0.4rem; border: 1px dashed #cbd5e1; border-radius: 8px;
    }
    .color-picker-wrap {
      display: inline-flex; align-items: center; gap: 0.35rem;
      padding: 0.25rem 0.5rem; border: 1px solid #cbd5e1; border-radius: 8px;
      background: #f8fafc; font-size: 0.8rem; font-weight: 600; color: #334155; cursor: pointer;
    }
    .color-picker-wrap input[type="color"] {
      width: 24px; height: 24px; padding: 0; border: none; background: transparent; cursor: pointer;
    }
    .swatch-row {
      display: inline-flex; align-items: center; gap: 0.3rem; flex-wrap: wrap;
    }
    .swatch-btn {
      width: 20px; height: 20px; border-radius: 999px; padding: 0;
      border: 2px solid transparent; cursor: pointer;
      box-shadow: inset 0 0 0 1px rgba(15,23,42,0.15);
    }
    .swatch-btn.active { border-color: #0f172a; transform: scale(1.15); }
    .team-color-dot {
      width: 22px; height: 22px; padding: 0; border: 2px solid rgba(255,255,255,0.85);
      border-radius: 999px; background: transparent; cursor: pointer; overflow: hidden;
      flex-shrink: 0;
    }
    .team-color-dot::-webkit-color-swatch-wrapper { padding: 0; }
    .team-color-dot::-webkit-color-swatch { border: none; border-radius: 999px; }
    .team-delete-btn {
      background: rgba(15, 23, 42, 0.22); color: #fff; border: none;
      width: 22px; height: 22px; border-radius: 999px; padding: 0;
      font-size: 1rem; line-height: 1; font-weight: 700; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center;
      flex-shrink: 0; transition: background 0.12s;
    }
    .team-delete-btn:hover { background: #dc2626; }
    .conflict-banner {
      background: #fef2f2; color: #991b1b; border: 1px solid #fecaca;
      border-radius: 10px; padding: 0.65rem 1rem; margin-bottom: 0.85rem;
      font-size: 0.85rem; font-weight: 600;
      display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;
    }
    .conflict-tag {
      font-size: 0.72rem; font-weight: 600; color: #b91c1c;
      background: #fee2e2; padding: 1px 6px; border-radius: 4px; margin-left: auto;
    }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(15,23,42,0.5);
      display: flex; align-items: center; justify-content: center; z-index: 100;
    }
    .modal {
      background: #fff; border-radius: 12px; padding: 1.25rem; width: 420px; max-width: 92vw;
      max-height: 85vh; overflow-y: auto;
    }
    .cal-box {
      border: 1px solid #e2e8f0; border-radius: 10px; padding: 0.85rem;
      background: #f8fafc; margin-bottom: 0.85rem;
    }
    .cal-url-row {
      display: flex; gap: 0.45rem; margin-top: 0.45rem;
    }
    .cal-url-row input {
      flex: 1; font-size: 0.76rem; background: #fff; color: #334155;
    }
    .cal-actions {
      display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.5rem; align-items: center;
    }
    .cal-link-btn {
      display: inline-block; padding: 0.4rem 0.75rem; border-radius: 7px;
      font-size: 0.8rem; font-weight: 600; text-decoration: none;
      background: #e2e8f0; color: #0f172a;
    }
    .cal-link-btn:hover { background: #cbd5e1; }
    .view-toggle {
      display: inline-flex; background: #e2e8f0; border-radius: 8px; padding: 2px; gap: 2px;
    }
    .view-toggle button {
      background: transparent; color: #475569; padding: 0.35rem 0.75rem;
      border-radius: 6px; font-size: 0.82rem; font-weight: 700;
    }
    .view-toggle button.active {
      background: #fff; color: #0f172a; box-shadow: 0 1px 3px rgba(15,23,42,0.14);
    }
    .month-nav {
      display: inline-flex; align-items: center; gap: 0.4rem;
    }
    .month-nav button {
      padding: 0.35rem 0.65rem; font-size: 0.85rem; background: #e2e8f0; color: #0f172a;
    }
    .month-nav button:hover { background: #cbd5e1; }
    .month-label {
      min-width: 135px; text-align: center; font-weight: 800; font-size: 0.95rem;
      text-transform: capitalize; color: #0f172a;
    }
    .month-filters {
      display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem;
      margin-bottom: 0.75rem; font-size: 0.84rem;
    }
    .month-table { width: 100%; border-collapse: collapse; min-width: 820px; table-layout: fixed; }
    .month-table th { background: #f8fafc; font-size: 0.78rem; padding: 0.45rem; }
    .month-table th.wk-col, .month-table td.wk-col { width: 54px; text-align: center; background: #f8fafc; }
    .wk-jump-btn {
      background: #e2e8f0; color: #334155; font-size: 0.74rem; font-weight: 800;
      padding: 0.25rem 0.4rem; border-radius: 6px; width: 100%;
    }
    .wk-jump-btn:hover { background: #2563eb; color: #fff; }
    .month-day-cell {
      vertical-align: top; padding: 0.35rem; min-height: 96px; height: 108px;
      background: #fff;
    }
    .month-day-cell.outside { background: #f8fafc; opacity: 0.6; }
    .month-day-cell.today { background: #eff6ff; box-shadow: inset 0 0 0 2px #2563eb; }
    .month-day-num {
      font-size: 0.78rem; font-weight: 800; color: #334155; margin-bottom: 0.3rem;
      display: flex; justify-content: space-between; align-items: center;
    }
    .month-day-cell.today .month-day-num { color: #1d4ed8; }
    .month-shifts { display: flex; flex-direction: column; gap: 3px; }
    .month-pill {
      display: flex; align-items: center; justify-content: space-between; gap: 0.25rem;
      padding: 2px 5px; border-radius: 5px; color: #fff; font-size: 0.7rem; font-weight: 600;
      cursor: pointer; line-height: 1.25; overflow: hidden;
    }
    .month-pill:hover { filter: brightness(1.06); }
    .month-pill.mine { outline: 2px solid #facc15; box-shadow: 0 0 0 1px #0f172a; }
    .month-pill-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .month-pill-line {
      font-weight: 800; font-size: 0.64rem; background: rgba(15,23,42,0.28);
      padding: 0 4px; border-radius: 3px; flex-shrink: 0;
    }
  `;

  connectedCallback() {
    super.connectedCallback();
    this.buildWeekOptions();
    this.loadStaff();
    this.unsubTeams = onSnapshot(collection(db, "teams"), (snap) => {
      const map: Record<string, TeamMeta> = {};
      snap.forEach((d) => (map[d.id] = d.data() as TeamMeta));
      this.teams = map;
      const lineTeams = Object.values(map).filter((t) => this.getTeamCategory(t) === "linje");
      if (!this.activeBrushTeam || this.getTeamCategory(map[this.activeBrushTeam]) !== "linje") {
        this.activeBrushTeam = lineTeams[0]?.code ?? "";
      }
      if (!this.colorManuallyPicked) {
        this.newTeamColor = this.pickNextTeamColor(map);
      }
    });
    this.subscribeWeek(this.selectedWeekKey);
    window.addEventListener("pointerup", this.handleWindowPointerUp);
    window.addEventListener("pointercancel", this.handleWindowPointerUp);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unsubTeams?.();
    this.unsubSchedule?.();
    this.unsubNextSchedule?.();
    this.cleanupMonthSubscriptions();
    window.removeEventListener("pointerup", this.handleWindowPointerUp);
    window.removeEventListener("pointercancel", this.handleWindowPointerUp);
  }

  protected updated(changed: Map<string, unknown>) {
    if (changed.has("readonly") && this.selectedWeekKey) {
      this.subscribeWeek(this.selectedWeekKey);
    }
  }

  private buildWeekOptions() {
    const cur = getCurrentIsoWeek();
    const opts = [];
    for (let i = -1; i <= 10; i++) {
      const d = getMondayOfIsoWeek(cur.year, cur.week);
      d.setUTCDate(d.getUTCDate() + i * 7);
      const thu = new Date(d);
      thu.setUTCDate(d.getUTCDate() + 3);
      const y = thu.getUTCFullYear();
      const yearStart = new Date(Date.UTC(y, 0, 1));
      const w = Math.ceil(((thu.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
      const key = `${y}-W${String(w).padStart(2, "0")}`;
      opts.push({ key, label: `${y} – Vecka ${w}`, year: y, week: w });
    }
    this.weekOptions = opts;
    this.selectedWeekKey = opts[1].key;
  }

  private async loadStaff() {
    this.loading = true;
    try {
      const res = await callFn<{ staff: StaffMember[] }>("getStaffList");
      this.staff = res.staff;
      // Om Personal redan har ShiftTeam-koder som saknas i Firestore 'teams', skapa default-metadata
      const palette = ["#2563eb", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#be123c"];
      const distinctCodes = [...new Set(res.staff.map((s) => s.ShiftTeam).filter(Boolean))] as string[];
      distinctCodes.forEach((code, idx) => {
        if (!this.teams[code] && !this.readonly) {
          setDoc(doc(db, "teams", code), {
            code,
            name: `Lag ${code}`,
            color: palette[idx % palette.length],
          }, { merge: true });
        }
      });
    } finally {
      this.loading = false;
    }
  }

  private getNextWeekOption(
    weekKey: string
  ): { key: string; label: string; year: number; week: number } | null {
    const idx = this.weekOptions.findIndex((o) => o.key === weekKey);
    if (idx !== -1 && idx + 1 < this.weekOptions.length) {
      return this.weekOptions[idx + 1];
    }
    const opt = this.weekOptions.find((o) => o.key === weekKey);
    if (!opt) return null;
    const nextMon = getMondayOfIsoWeek(opt.year, opt.week);
    nextMon.setUTCDate(nextMon.getUTCDate() + 7);
    const thu = new Date(nextMon);
    thu.setUTCDate(nextMon.getUTCDate() + 3);
    const y = thu.getUTCFullYear();
    const yearStart = new Date(Date.UTC(y, 0, 1));
    const w = Math.ceil(((thu.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    return { key: `${y}-W${String(w).padStart(2, "0")}`, label: `${y} – Vecka ${w}`, year: y, week: w };
  }

  private subscribeWeek(weekKey: string) {
    this.unsubSchedule?.();
    this.unsubNextSchedule?.();
    this.selectedWeekKey = weekKey;
    this.nextWeekAssignments = {};

    this.unsubSchedule = onSnapshot(doc(db, "staff_schedule", weekKey), (snap) => {
      this.assignments = snap.exists() ? snap.data().assignments ?? {} : {};
    });

    if (this.readonly) {
      const nextOpt = this.getNextWeekOption(weekKey);
      if (nextOpt) {
        this.unsubNextSchedule = onSnapshot(doc(db, "staff_schedule", nextOpt.key), (snap) => {
          this.nextWeekAssignments = snap.exists() ? snap.data().assignments ?? {} : {};
        });
      }
    }
  }

  private getWeekDays(weekKey: string = this.selectedWeekKey): Array<{ iso: string; label: string }> {
    const parsed = parseIsoWeekKey(weekKey);
    if (!parsed) return [];
    const mon = getMondayOfIsoWeek(parsed.year, parsed.week);
    const names = ["Mån", "Tis", "Ons", "Tor", "Fre", "Lör", "Sön"];
    return names.map((n, idx) => {
      const d = new Date(mon);
      d.setUTCDate(mon.getUTCDate() + idx);
      const iso = d.toISOString().slice(0, 10);
      return { iso, label: `${n} ${iso.slice(8, 10)}/${iso.slice(5, 7)}` };
    });
  }

  private getMonthCalendarWeeks(year = this.monthYear, monthIdx = this.monthIndex): Array<{
    weekKey: string;
    weekNum: number;
    isoYear: number;
    days: Array<{ iso: string; dayNum: number; dayIdx: number; inMonth: boolean; isToday: boolean }>;
  }> {
    const todayIso = new Date().toISOString().slice(0, 10);
    const first = new Date(Date.UTC(year, monthIdx, 1));
    const last = new Date(Date.UTC(year, monthIdx + 1, 0));

    const startDow = first.getUTCDay() || 7;
    const gridStart = new Date(first);
    gridStart.setUTCDate(1 - (startDow - 1));

    const endDow = last.getUTCDay() || 7;
    const gridEnd = new Date(last);
    gridEnd.setUTCDate(last.getUTCDate() + (7 - endDow));

    const weeks: Array<{
      weekKey: string;
      weekNum: number;
      isoYear: number;
      days: Array<{ iso: string; dayNum: number; dayIdx: number; inMonth: boolean; isToday: boolean }>;
    }> = [];

    const cursor = new Date(gridStart);
    while (cursor <= gridEnd) {
      const isoInfo = getIsoWeekForDate(cursor);
      const days: Array<{ iso: string; dayNum: number; dayIdx: number; inMonth: boolean; isToday: boolean }> = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(cursor);
        d.setUTCDate(cursor.getUTCDate() + i);
        const iso = d.toISOString().slice(0, 10);
        days.push({
          iso,
          dayNum: d.getUTCDate(),
          dayIdx: i,
          inMonth: d.getUTCMonth() === monthIdx && d.getUTCFullYear() === year,
          isToday: iso === todayIso,
        });
      }
      weeks.push({ weekKey: isoInfo.key, weekNum: isoInfo.week, isoYear: isoInfo.year, days });
      cursor.setUTCDate(cursor.getUTCDate() + 7);
    }

    return weeks;
  }

  private cleanupMonthSubscriptions() {
    for (const unsub of this.monthUnsubs) unsub();
    this.monthUnsubs = [];
  }

  private subscribeMonth(year = this.monthYear, monthIdx = this.monthIndex) {
    this.cleanupMonthSubscriptions();
    this.monthYear = year;
    this.monthIndex = monthIdx;
    this.monthWeekDocs = {};

    const weeks = this.getMonthCalendarWeeks(year, monthIdx);
    for (const w of weeks) {
      const wk = w.weekKey;
      const unsub = onSnapshot(doc(db, "staff_schedule", wk), (snap) => {
        this.monthWeekDocs = {
          ...this.monthWeekDocs,
          [wk]: snap.exists() ? snap.data().assignments ?? {} : {},
        };
      });
      this.monthUnsubs.push(unsub);
    }
  }

  private setViewMode(mode: "week" | "month") {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.editingCellKey = null;
    this.editingWeekKey = null;
    if (mode === "month") {
      this.subscribeMonth(this.monthYear, this.monthIndex);
    } else {
      this.cleanupMonthSubscriptions();
    }
  }

  private shiftMonth(delta: number) {
    const dt = new Date(Date.UTC(this.monthYear, this.monthIndex + delta, 1));
    this.subscribeMonth(dt.getUTCFullYear(), dt.getUTCMonth());
  }

  private jumpToCurrentMonth() {
    const now = new Date();
    this.subscribeMonth(now.getFullYear(), now.getMonth());
  }

  private jumpToWeekFromMonth(weekKey: string) {
    const parsed = parseIsoWeekKey(weekKey);
    if (parsed && !this.weekOptions.some((o) => o.key === weekKey)) {
      const nextOpts = [
        ...this.weekOptions,
        { key: weekKey, label: `${parsed.year} – Vecka ${parsed.week}`, year: parsed.year, week: parsed.week },
      ].sort((a, b) => a.key.localeCompare(b.key));
      this.weekOptions = nextOpts;
    }
    this.viewMode = "week";
    this.cleanupMonthSubscriptions();
    this.subscribeWeek(weekKey);
  }

  private formatMonthLabel(): string {
    const dt = new Date(Date.UTC(this.monthYear, this.monthIndex, 15));
    return new Intl.DateTimeFormat("sv-SE", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(dt);
  }

  private isWeekPlanned(weekAssignments: Record<string, ShiftAssignment>): boolean {
    return Object.values(weekAssignments).some((a) => !a.cleared);
  }

  private getPersonRoleInTeam(teamCode: string, staffId: number): StationRole | null {
    const slots = this.teams[teamCode]?.roleSlots;
    if (!slots) return null;
    for (const r of STATION_ROLES) {
      if (slots[r.code]?.includes(staffId)) return r.code;
    }
    return null;
  }

  private sortAssignedMembers(members: AssignedMember[]): AssignedMember[] {
    return [...members].sort((a, b) => {
      const ra = a.stationRole ? ROLE_ORDER[a.stationRole] : 99;
      const rb = b.stationRole ? ROLE_ORDER[b.stationRole] : 99;
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name, "sv");
    });
  }

  private getBaseTeamMembers(teamCode: string): AssignedMember[] {
    const meta = this.teams[teamCode];
    const teamStaff = this.staff.filter((s) => s.ShiftTeam === teamCode);
    const staffById = new Map(teamStaff.map((s) => [s.ID, s]));
    const ordered: AssignedMember[] = [];
    const placed = new Set<number>();

    for (const role of STATION_ROLES) {
      const ids = meta?.roleSlots?.[role.code] ?? [];
      for (const id of ids) {
        const s = staffById.get(id);
        if (s && !placed.has(id)) {
          placed.add(id);
          ordered.push({
            id: s.ID,
            personalId: s.PersonalID,
            name: s.Name,
            email: s.Email,
            stationRole: role.code,
          });
        }
      }
    }

    for (const s of teamStaff) {
      if (!placed.has(s.ID)) {
        ordered.push({
          id: s.ID,
          personalId: s.PersonalID,
          name: s.Name,
          email: s.Email,
          stationRole: null,
        });
      }
    }

    return ordered;
  }

  private resolveTeamDisplay(a: ShiftAssignment): { teamName: string; color: string } {
    const meta = a.teamCode ? this.teams[a.teamCode] : undefined;
    return {
      teamName: meta?.name ?? a.teamName,
      color: meta?.color ?? a.color,
    };
  }

  private resolveEffectiveMembers(a: ShiftAssignment): AssignedMember[] {
    if (!a.teamCode || this.staff.length === 0) {
      return this.sortAssignedMembers(a.members ?? []);
    }

    const removedSet = new Set(a.removedIds ?? []);
    const overrides = a.roleOverrides ?? {};
    const base = this.getBaseTeamMembers(a.teamCode);
    const baseIds = new Set(base.map((m) => m.id));
    const effective: AssignedMember[] = [];

    for (const m of base) {
      if (removedSet.has(m.id)) continue;
      const roleKey = String(m.id);
      const stationRole = Object.prototype.hasOwnProperty.call(overrides, roleKey)
        ? overrides[roleKey]
        : m.stationRole ?? null;
      effective.push({ ...m, stationRole });
    }

    for (const extra of a.addedMembers ?? []) {
      if (baseIds.has(extra.id)) continue;
      const livePerson = this.staff.find((s) => s.ID === extra.id);
      effective.push({
        id: extra.id,
        personalId: livePerson?.PersonalID ?? extra.personalId,
        name: livePerson?.Name ?? extra.name,
        email: livePerson?.Email ?? extra.email,
        stationRole: extra.stationRole ?? null,
      });
    }

    return this.sortAssignedMembers(effective);
  }

  private getDayOverrideSummary(a: ShiftAssignment): {
    hasChanges: boolean;
    removedNames: string[];
    addedMembers: AssignedMember[];
    roleChangeCount: number;
  } {
    if (!a.teamCode) {
      return { hasChanges: false, removedNames: [], addedMembers: [], roleChangeCount: 0 };
    }
    const base = this.getBaseTeamMembers(a.teamCode);
    const baseById = new Map(base.map((m) => [m.id, m]));
    const removedSet = new Set(a.removedIds ?? []);
    const removedNames = base.filter((m) => removedSet.has(m.id)).map((m) => m.name);
    const addedMembers = (a.addedMembers ?? []).filter((m) => !baseById.has(m.id));
    const overrides = a.roleOverrides ?? {};
    let roleChangeCount = 0;
    for (const [idStr, nextRole] of Object.entries(overrides)) {
      const id = Number(idStr);
      const baseMember = baseById.get(id);
      if (baseMember && !removedSet.has(id) && (baseMember.stationRole ?? null) !== (nextRole ?? null)) {
        roleChangeCount++;
      }
    }
    const hasChanges = removedNames.length > 0 || addedMembers.length > 0 || roleChangeCount > 0;
    return { hasChanges, removedNames, addedMembers, roleChangeCount };
  }

  private buildAssignment(date: string, line: LineCode, shift: ShiftCode, teamCode: string): ShiftAssignment {
    const meta = this.teams[teamCode] ?? { code: teamCode, name: `Lag ${teamCode}`, color: "#2563eb" };
    return {
      date,
      line,
      shift,
      teamCode,
      teamName: meta.name,
      color: meta.color,
    };
  }

  private async saveAssignments(
    next: Record<string, ShiftAssignment>,
    weekKey: string = this.selectedWeekKey
  ) {
    const parsed = parseIsoWeekKey(weekKey);
    await setDoc(doc(db, "staff_schedule", weekKey), {
      year: parsed?.year,
      week: parsed?.week,
      assignments: next,
    });
  }

  private getEditingWeekKey(): string {
    return this.editingWeekKey ?? this.selectedWeekKey;
  }

  private getEditingAssignments(): Record<string, ShiftAssignment> {
    if (this.editingWeekKey) {
      return this.monthWeekDocs[this.editingWeekKey] ?? {};
    }
    return this.assignments;
  }

  private isFastLine(line: LineCode): boolean {
    return line.startsWith("FAST:");
  }

  private getFastTeamCodeFromLine(line: LineCode): string | null {
    return this.isFastLine(line) ? line.slice(5) : null;
  }

  private formatLineLabel(line: LineCode): string {
    const fastCode = this.getFastTeamCodeFromLine(line);
    if (fastCode) {
      return this.teams[fastCode]?.name ?? `Fasttjänst (${fastCode})`;
    }
    return line;
  }

  private getScheduleRows(): ScheduleRow[] {
    const fastTeams = Object.values(this.teams)
      .filter((t) => this.getTeamCategory(t) === "fast")
      .sort((a, b) => a.name.localeCompare(b.name, "sv"));

    const rows: ScheduleRow[] = fastTeams.map((t) => ({
      line: `FAST:${t.code}`,
      lineTag: t.name,
      shift: "DAG",
      timeLabel: "(07:00–15:30)",
      category: "fast",
      fastTeamCode: t.code,
    }));

    for (const line of LINES) {
      for (const sh of SHIFTS) {
        rows.push({
          line,
          lineTag: line,
          shift: sh.code,
          timeLabel: sh.label.slice(3),
          category: "linje",
        });
      }
    }

    return rows;
  }

  private getEffectiveAssignment(
    line: LineCode,
    shift: ShiftCode,
    date: string,
    dayIdx: number,
    map: Record<string, ShiftAssignment> = this.assignments
  ): ShiftAssignment | undefined {
    const key = `${date}_${line}_${shift}`;
    const saved = map[key];
    if (saved) return saved.cleared ? undefined : saved;

    const fastCode = this.getFastTeamCodeFromLine(line);
    if (fastCode && shift === "DAG" && dayIdx >= 0 && dayIdx < 5 && this.teams[fastCode]) {
      return this.buildAssignment(date, line, shift, fastCode);
    }
    return undefined;
  }

  private getEffectiveAssignmentByKey(
    key: string,
    map: Record<string, ShiftAssignment> = this.assignments
  ): ShiftAssignment | undefined {
    const saved = map[key];
    if (saved) return saved.cleared ? undefined : saved;

    const firstSep = key.indexOf("_");
    const lastSep = key.lastIndexOf("_");
    if (firstSep === -1 || lastSep <= firstSep) return undefined;

    const date = key.slice(0, firstSep);
    const line = key.slice(firstSep + 1, lastSep);
    const shift = key.slice(lastSep + 1) as ShiftCode;
    const dayIdx = getWeekdayIndexFromIso(date);
    return this.getEffectiveAssignment(line, shift, date, dayIdx, map);
  }

  private isSameTeam(a?: ShiftAssignment, b?: ShiftAssignment): boolean {
    if (!a || !b) return false;
    if (a.teamCode && b.teamCode) return a.teamCode === b.teamCode;
    return a.teamName === b.teamName && a.color === b.color;
  }

  private findContiguousRun(
    days: Array<{ iso: string; label: string }>,
    line: LineCode,
    shift: ShiftCode,
    dayIdx: number
  ): { runStart: number; runEnd: number } {
    const target = this.getEffectiveAssignment(line, shift, days[dayIdx].iso, dayIdx);
    let runStart = dayIdx;
    let runEnd = dayIdx;
    while (
      runStart > 0 &&
      this.isSameTeam(this.getEffectiveAssignment(line, shift, days[runStart - 1].iso, runStart - 1), target)
    ) {
      runStart--;
    }
    while (
      runEnd < days.length - 1 &&
      this.isSameTeam(this.getEffectiveAssignment(line, shift, days[runEnd + 1].iso, runEnd + 1), target)
    ) {
      runEnd++;
    }
    return { runStart, runEnd };
  }

  private startPaintDrag(
    e: PointerEvent,
    line: LineCode,
    shift: ShiftCode,
    dayIdx: number,
    teamCodeOverride?: string
  ) {
    const teamCode = teamCodeOverride ?? this.activeBrushTeam;
    if (this.readonly || e.button !== 0 || !teamCode) return;
    e.preventDefault();
    this.dragState = {
      mode: "paint",
      line,
      shift,
      teamCode,
      startDayIdx: dayIdx,
      currentDayIdx: dayIdx,
    };
  }

  private startResizeDrag(
    e: PointerEvent,
    edge: "left" | "right",
    line: LineCode,
    shift: ShiftCode,
    dayIdx: number,
    assignment: ShiftAssignment
  ) {
    if (this.readonly || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const days = this.getWeekDays();
    const { runStart, runEnd } = this.findContiguousRun(days, line, shift, dayIdx);
    this.dragState = {
      mode: "resize",
      edge,
      line,
      shift,
      source: assignment,
      runStart,
      runEnd,
      currentDayIdx: dayIdx,
    };
  }

  private updateDragDay(dayIdx: number) {
    const d = this.dragState;
    if (!d) return;
    if (d.mode === "paint") {
      if (d.currentDayIdx !== dayIdx) this.dragState = { ...d, currentDayIdx: dayIdx };
      return;
    }
    const clamped =
      d.edge === "right" ? Math.max(d.runStart, dayIdx) : Math.min(d.runEnd, dayIdx);
    if (d.currentDayIdx !== clamped) {
      this.dragState = { ...d, currentDayIdx: clamped };
    }
  }

  private findDateConflict(
    date: string,
    excludeCellKey: string,
    personId: number,
    map: Record<string, ShiftAssignment>
  ): { line: LineCode; shift: ShiftCode; teamName: string } | null {
    for (const [k, a] of Object.entries(map)) {
      if (k === excludeCellKey || a.date !== date || a.cleared) continue;
      const effective = this.resolveEffectiveMembers(a);
      if (effective.some((m) => m.id === personId)) {
        const display = this.resolveTeamDisplay(a);
        return { line: a.line, shift: a.shift, teamName: display.teamName };
      }
    }

    // Kontrollera även standardpass Mån–Fre för Fasttjänst som ännu inte har eget override-dokument
    const dayIdx = getWeekdayIndexFromIso(date);
    if (dayIdx >= 0 && dayIdx < 5) {
      for (const t of Object.values(this.teams)) {
        if (this.getTeamCategory(t) !== "fast") continue;
        const fastLine = `FAST:${t.code}`;
        const fastKey = `${date}_${fastLine}_DAG`;
        if (fastKey === excludeCellKey || map[fastKey]) continue;
        const virtual = this.buildAssignment(date, fastLine, "DAG", t.code);
        const effective = this.resolveEffectiveMembers(virtual);
        if (effective.some((m) => m.id === personId)) {
          return { line: fastLine, shift: "DAG", teamName: t.name };
        }
      }
    }

    return null;
  }

  private findAssignmentConflicts(
    date: string,
    cellKey: string,
    members: AssignedMember[],
    map: Record<string, ShiftAssignment>
  ): string[] {
    const conflicts: string[] = [];
    for (const m of members) {
      const c = this.findDateConflict(date, cellKey, m.id, map);
      if (c) {
        conflicts.push(`${m.name} är redan bokad på ${this.formatLineLabel(c.line)} ${c.shift}`);
      }
    }
    return conflicts;
  }

  private async finishDrag() {
    const drag = this.dragState;
    if (!drag) return;
    this.dragState = null;
    this.suppressNextClick = true;
    window.setTimeout(() => {
      this.suppressNextClick = false;
    }, 0);

    const days = this.getWeekDays();
    if (days.length === 0) return;

    this.conflictWarning = null;

    if (drag.mode === "paint") {
      const from = Math.min(drag.startDayIdx, drag.currentDayIdx);
      const to = Math.max(drag.startDayIdx, drag.currentDayIdx);
      const next = { ...this.assignments };
      const skipped: string[] = [];
      let changed = false;

      for (let i = from; i <= to; i++) {
        const iso = days[i].iso;
        const key = `${iso}_${drag.line}_${drag.shift}`;
        const candidate = this.buildAssignment(iso, drag.line, drag.shift, drag.teamCode);
        const conflicts = this.findAssignmentConflicts(
          iso,
          key,
          this.resolveEffectiveMembers(candidate),
          next
        );
        if (conflicts.length > 0) {
          skipped.push(`${days[i].label}: ${conflicts[0]}`);
          continue;
        }
        next[key] = candidate;
        changed = true;
      }

      if (skipped.length > 0) {
        this.conflictWarning = `Dubbelbokning stoppad – ${skipped.join(" · ")}`;
      }
      if (changed) {
        await this.saveAssignments(next);
      }
      return;
    }

    const newStart = drag.edge === "left" ? Math.min(drag.currentDayIdx, drag.runEnd) : drag.runStart;
    const newEnd = drag.edge === "right" ? Math.max(drag.currentDayIdx, drag.runStart) : drag.runEnd;
    if (newStart === drag.runStart && newEnd === drag.runEnd) return;

    const next = { ...this.assignments };
    const skipped: string[] = [];
    let changed = false;

    for (let i = drag.runStart; i <= drag.runEnd; i++) {
      if (i < newStart || i > newEnd) {
        const iso = days[i].iso;
        const key = `${iso}_${drag.line}_${drag.shift}`;
        if (this.isFastLine(drag.line) && drag.shift === "DAG" && i < 5) {
          next[key] = {
            ...this.buildAssignment(iso, drag.line, drag.shift, drag.source.teamCode ?? ""),
            cleared: true,
          };
        } else {
          delete next[key];
        }
        changed = true;
      }
    }
    for (let i = newStart; i <= newEnd; i++) {
      if (i < drag.runStart || i > drag.runEnd) {
        const iso = days[i].iso;
        const key = `${iso}_${drag.line}_${drag.shift}`;
        const candidate: ShiftAssignment = drag.source.teamCode
          ? this.buildAssignment(iso, drag.line, drag.shift, drag.source.teamCode)
          : {
              ...drag.source,
              date: iso,
              members: (drag.source.members ?? []).map((m) => ({ ...m })),
            };
        const conflicts = this.findAssignmentConflicts(
          iso,
          key,
          this.resolveEffectiveMembers(candidate),
          next
        );
        if (conflicts.length > 0) {
          skipped.push(`${days[i].label}: ${conflicts[0]}`);
          continue;
        }
        next[key] = candidate;
        changed = true;
      }
    }

    if (skipped.length > 0) {
      this.conflictWarning = `Dubbelbokning stoppad – ${skipped.join(" · ")}`;
    }
    if (changed) {
      await this.saveAssignments(next);
    }
  }

  private getCellDragPreview(
    line: LineCode,
    shift: ShiftCode,
    dayIdx: number
  ): { kind: "add" | "remove"; name: string; color: string } | null {
    const d = this.dragState;
    if (!d || d.line !== line || d.shift !== shift) return null;

    if (d.mode === "paint") {
      const from = Math.min(d.startDayIdx, d.currentDayIdx);
      const to = Math.max(d.startDayIdx, d.currentDayIdx);
      if (dayIdx < from || dayIdx > to) return null;
      const meta = this.teams[d.teamCode] ?? { code: d.teamCode, name: `Lag ${d.teamCode}`, color: "#2563eb" };
      return { kind: "add", name: meta.name, color: meta.color };
    }

    const display = this.resolveTeamDisplay(d.source);
    const newStart = d.edge === "left" ? Math.min(d.currentDayIdx, d.runEnd) : d.runStart;
    const newEnd = d.edge === "right" ? Math.max(d.currentDayIdx, d.runStart) : d.runEnd;

    if (dayIdx >= d.runStart && dayIdx <= d.runEnd && (dayIdx < newStart || dayIdx > newEnd)) {
      return { kind: "remove", name: display.teamName, color: display.color };
    }
    if (dayIdx >= newStart && dayIdx <= newEnd && (dayIdx < d.runStart || dayIdx > d.runEnd)) {
      return { kind: "add", name: display.teamName, color: display.color };
    }
    return null;
  }

  private async handleCellClick(date: string, line: LineCode, shift: ShiftCode, dayIdx: number) {
    if (this.suppressNextClick) return;
    const key = `${date}_${line}_${shift}`;
    if (this.getEffectiveAssignment(line, shift, date, dayIdx)) {
      this.editingWeekKey = null;
      this.editingCellKey = key;
    }
  }

  private async fillMonToFri(line: LineCode, shift: ShiftCode, teamCodeOverride?: string) {
    const teamCode = teamCodeOverride ?? this.activeBrushTeam;
    if (this.readonly || !teamCode) return;
    this.conflictWarning = null;
    const days = this.getWeekDays().slice(0, 5);
    const next = { ...this.assignments };
    const skipped: string[] = [];
    let changed = false;

    for (const d of days) {
      const key = `${d.iso}_${line}_${shift}`;
      const candidate = this.buildAssignment(d.iso, line, shift, teamCode);
      const conflicts = this.findAssignmentConflicts(
        d.iso,
        key,
        this.resolveEffectiveMembers(candidate),
        next
      );
      if (conflicts.length > 0) {
        skipped.push(`${d.label}: ${conflicts[0]}`);
        continue;
      }
      next[key] = candidate;
      changed = true;
    }

    if (skipped.length > 0) {
      this.conflictWarning = `Dubbelbokning stoppad – ${skipped.join(" · ")}`;
    }
    if (changed) {
      await this.saveAssignments(next);
    }
  }

  private onDragStartTeamPill(e: DragEvent, teamCode: string) {
    if (this.readonly) return;
    this.draggingTeamCode = teamCode;
    this.activeBrushTeam = teamCode;
    e.dataTransfer?.setData("text/plain", `team:${teamCode}`);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
  }

  private onDragEndTeamPill() {
    this.draggingTeamCode = null;
    this.dropCalendarTarget = null;
  }

  private onDragOverCalendarCell(e: DragEvent, key: string) {
    if (!this.draggingTeamCode || this.readonly) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (this.dropCalendarTarget?.kind !== "cell" || this.dropCalendarTarget.key !== key) {
      this.dropCalendarTarget = { kind: "cell", key };
    }
  }

  private async onDropTeamOnCell(
    e: DragEvent,
    date: string,
    dayLabel: string,
    line: LineCode,
    shift: ShiftCode
  ) {
    if (!this.draggingTeamCode || this.readonly) return;
    e.preventDefault();
    const teamCode = this.draggingTeamCode;
    this.draggingTeamCode = null;
    this.dropCalendarTarget = null;
    this.conflictWarning = null;

    const key = `${date}_${line}_${shift}`;
    const candidate = this.buildAssignment(date, line, shift, teamCode);
    const conflicts = this.findAssignmentConflicts(
      date,
      key,
      this.resolveEffectiveMembers(candidate),
      this.assignments
    );
    if (conflicts.length > 0) {
      this.conflictWarning = `Dubbelbokning stoppad – ${dayLabel}: ${conflicts[0]}`;
      return;
    }
    await this.saveAssignments({ ...this.assignments, [key]: candidate });
  }

  private onDragOverRowHeader(e: DragEvent, line: LineCode, shift: ShiftCode) {
    if (!this.draggingTeamCode || this.readonly) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    if (
      this.dropCalendarTarget?.kind !== "row" ||
      this.dropCalendarTarget.line !== line ||
      this.dropCalendarTarget.shift !== shift
    ) {
      this.dropCalendarTarget = { kind: "row", line, shift };
    }
  }

  private async onDropTeamOnRow(e: DragEvent, line: LineCode, shift: ShiftCode) {
    if (!this.draggingTeamCode || this.readonly) return;
    e.preventDefault();
    const teamCode = this.draggingTeamCode;
    this.draggingTeamCode = null;
    this.dropCalendarTarget = null;
    await this.fillMonToFri(line, shift, teamCode);
  }

  private getTeamCategory(team?: TeamMeta): TeamCategory {
    return team?.category === "fast" ? "fast" : "linje";
  }

  private pickNextTeamColor(teamsMap: Record<string, TeamMeta>): string {
    const used = new Set(
      Object.values(teamsMap).map((t) => (t.color ?? "").trim().toLowerCase())
    );
    const free = TEAM_COLOR_PALETTE.find((c) => !used.has(c.toLowerCase()));
    if (free) return free;
    return TEAM_COLOR_PALETTE[Object.keys(teamsMap).length % TEAM_COLOR_PALETTE.length];
  }

  private async handleCreateTeam() {
    const code = this.newTeamCode.trim().toUpperCase();
    if (!code || code.length > 10) return alert("Ange en kort lagkod (max 10 tecken, t.ex. A, B, LAG1).");
    const chosenColor = this.newTeamColor || this.pickNextTeamColor(this.teams);
    const chosenName = this.newTeamName.trim() || `Lag ${code}`;
    const chosenCategory = this.newTeamCategory;
    await setDoc(
      doc(db, "teams", code),
      {
        code,
        name: chosenName,
        color: chosenColor,
        category: chosenCategory,
      },
      { merge: true }
    );
    if (chosenCategory === "linje") {
      this.activeBrushTeam = code;
    }
    this.newTeamCode = "";
    this.newTeamName = "";
    this.colorManuallyPicked = false;
    this.newTeamColor = this.pickNextTeamColor({
      ...this.teams,
      [code]: { code, name: chosenName, color: chosenColor, category: chosenCategory },
    });
  }

  private async handleUpdateTeamColor(teamCode: string, newColor: string) {
    const existing = this.teams[teamCode];
    if (!existing || existing.color === newColor) return;
    this.teams = {
      ...this.teams,
      [teamCode]: { ...existing, color: newColor },
    };
    await setDoc(doc(db, "teams", teamCode), { color: newColor }, { merge: true });
  }

  private async handleDeleteTeam(team: TeamMeta) {
    const members = this.staff.filter((p) => p.ShiftTeam === team.code);
    const msg =
      members.length > 0
        ? `Är du säker på att du vill ta bort "${team.name}" (${team.code})?\n\n${members.length} anställda flyttas tillbaka till Ledig personal.`
        : `Är du säker på att du vill ta bort "${team.name}" (${team.code})?`;
    if (!confirm(msg)) return;

    try {
      if (members.length > 0) {
        for (const m of members) m.ShiftTeam = null;
        this.staff = [...this.staff];
        await Promise.all(
          members.map((m) => callFn("assignStaffTeam", { id: m.ID, shiftTeam: null }))
        );
      }
      await deleteDoc(doc(db, "teams", team.code));
    } catch (err) {
      console.error("Kunde inte ta bort lag:", err);
      this.conflictWarning = `Kunde inte ta bort laget "${team.name}".`;
      await this.loadStaff();
    }
  }

  private stripPersonFromRoleSlots(
    slots: Partial<Record<StationRole, number[]>> | undefined,
    staffId: number
  ): Record<StationRole, number[]> {
    const cleaned = {} as Record<StationRole, number[]>;
    for (const r of STATION_ROLES) {
      cleaned[r.code] = (slots?.[r.code] ?? []).filter((id) => id !== staffId);
    }
    return cleaned;
  }

  private async movePersonToTeamAndRole(
    member: StaffMember,
    newTeamCode: string | null,
    targetRole: StationRole | null
  ) {
    const prevTeam = member.ShiftTeam;
    const prevTeamsSnapshot = this.teams;
    const teamsToPersist = new Map<string, Record<StationRole, number[]>>();

    // Ta bort personen ur ev. gammalt lags rollfack
    if (prevTeam && this.teams[prevTeam]) {
      teamsToPersist.set(prevTeam, this.stripPersonFromRoleSlots(this.teams[prevTeam].roleSlots, member.ID));
    }

    // Lägg in personen i mållagets rollfack
    if (newTeamCode && this.teams[newTeamCode]) {
      const baseSlots =
        teamsToPersist.get(newTeamCode) ??
        this.stripPersonFromRoleSlots(this.teams[newTeamCode].roleSlots, member.ID);
      if (targetRole) {
        baseSlots[targetRole] = [...baseSlots[targetRole], member.ID];
      }
      teamsToPersist.set(newTeamCode, baseSlots);
    }

    // Optimistisk UI-uppdatering
    member.ShiftTeam = newTeamCode;
    this.staff = [...this.staff];
    if (teamsToPersist.size > 0) {
      const nextTeams = { ...this.teams };
      for (const [code, slots] of teamsToPersist.entries()) {
        if (nextTeams[code]) {
          nextTeams[code] = { ...nextTeams[code], roleSlots: slots };
        }
      }
      this.teams = nextTeams;
    }

    try {
      const tasks: Promise<unknown>[] = [];
      if (prevTeam !== newTeamCode) {
        tasks.push(callFn("assignStaffTeam", { id: member.ID, shiftTeam: newTeamCode }));
      }
      for (const [code, slots] of teamsToPersist.entries()) {
        tasks.push(setDoc(doc(db, "teams", code), { roleSlots: slots }, { merge: true }));
      }
      await Promise.all(tasks);
    } catch (err) {
      console.error("Kunde inte spara lag/roll:", err);
      member.ShiftTeam = prevTeam;
      this.staff = [...this.staff];
      this.teams = prevTeamsSnapshot;
      this.conflictWarning = `Kunde inte spara lag/roll för ${member.Name}.`;
    }
  }

  private onDragStartPerson(e: DragEvent, person: StaffMember) {
    this.draggingStaffId = person.ID;
    e.dataTransfer?.setData("text/plain", String(person.ID));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }

  private onDragEndPerson() {
    this.draggingStaffId = null;
    this.dropTeamTarget = null;
  }

  private onDragOverTarget(e: DragEvent, targetKey: string) {
    if (this.draggingStaffId === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (this.dropTeamTarget !== targetKey) {
      this.dropTeamTarget = targetKey;
    }
  }

  private async onDropUnassigned(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    const staffId = this.draggingStaffId;
    this.draggingStaffId = null;
    this.dropTeamTarget = null;
    if (staffId === null) return;

    const person = this.staff.find((s) => s.ID === staffId);
    if (!person) return;
    await this.movePersonToTeamAndRole(person, null, null);
  }

  private async onDropRoleSlot(e: DragEvent, teamCode: string, role: StationRole | null) {
    e.preventDefault();
    e.stopPropagation();
    const staffId = this.draggingStaffId;
    this.draggingStaffId = null;
    this.dropTeamTarget = null;
    if (staffId === null) return;

    const person = this.staff.find((s) => s.ID === staffId);
    if (!person) return;
    await this.movePersonToTeamAndRole(person, teamCode, role);
  }

  private async toggleMemberInDay(cellKey: string, person: StaffMember) {
    if (this.readonly) return;
    const targetWeekKey = this.getEditingWeekKey();
    const targetMap = this.getEditingAssignments();
    const cur = this.getEffectiveAssignmentByKey(cellKey, targetMap);
    if (!cur) return;

    const effective = this.resolveEffectiveMembers(cur);
    const isCurrentlyActive = effective.some((m) => m.id === person.ID);
    const isInBaseTeam = Boolean(cur.teamCode && person.ShiftTeam === cur.teamCode);

    if (!isCurrentlyActive) {
      const conflict = this.findDateConflict(cur.date, cellKey, person.ID, targetMap);
      if (conflict) {
        this.conflictWarning = `Dubbelbokning stoppad – ${person.Name} är redan bokad på ${this.formatLineLabel(conflict.line)} ${conflict.shift} (${cur.date}).`;
        return;
      }
    }

    const nextCell: ShiftAssignment = {
      ...cur,
      cleared: false,
      removedIds: [...(cur.removedIds ?? [])],
      addedMembers: [...(cur.addedMembers ?? [])],
      roleOverrides: { ...(cur.roleOverrides ?? {}) },
    };

    if (isInBaseTeam) {
      if (isCurrentlyActive) {
        if (!nextCell.removedIds!.includes(person.ID)) {
          nextCell.removedIds!.push(person.ID);
        }
      } else {
        nextCell.removedIds = nextCell.removedIds!.filter((id) => id !== person.ID);
      }
    } else {
      if (isCurrentlyActive) {
        nextCell.addedMembers = nextCell.addedMembers!.filter((m) => m.id !== person.ID);
        delete nextCell.roleOverrides![String(person.ID)];
      } else {
        const defaultRole =
          !this.isFastLine(cur.line) && person.ShiftTeam
            ? this.getPersonRoleInTeam(person.ShiftTeam, person.ID)
            : null;
        nextCell.addedMembers!.push({
          id: person.ID,
          personalId: person.PersonalID,
          name: person.Name,
          email: person.Email,
          stationRole: defaultRole,
        });
      }
    }

    await this.saveAssignments({ ...targetMap, [cellKey]: nextCell }, targetWeekKey);
  }

  private async changeMemberRoleInDay(cellKey: string, memberId: number, rawRole: string) {
    if (this.readonly) return;
    const targetWeekKey = this.getEditingWeekKey();
    const targetMap = this.getEditingAssignments();
    const cur = this.getEffectiveAssignmentByKey(cellKey, targetMap);
    if (!cur) return;

    const nextRole = (rawRole || null) as StationRole | null;
    const added = [...(cur.addedMembers ?? [])];
    const addedIdx = added.findIndex((m) => m.id === memberId);

    const nextCell: ShiftAssignment = { ...cur, cleared: false };
    if (addedIdx !== -1) {
      added[addedIdx] = { ...added[addedIdx], stationRole: nextRole };
      nextCell.addedMembers = added;
    } else {
      const roleOverrides = { ...(cur.roleOverrides ?? {}) };
      const baseRole = cur.teamCode ? this.getPersonRoleInTeam(cur.teamCode, memberId) : null;
      if (nextRole === baseRole) {
        delete roleOverrides[String(memberId)];
      } else {
        roleOverrides[String(memberId)] = nextRole;
      }
      nextCell.roleOverrides = roleOverrides;
    }

    await this.saveAssignments({ ...targetMap, [cellKey]: nextCell }, targetWeekKey);
  }

  private async resetDayToBaseTeam(cellKey: string) {
    if (this.readonly) return;
    const targetWeekKey = this.getEditingWeekKey();
    const targetMap = this.getEditingAssignments();
    const cur = this.getEffectiveAssignmentByKey(cellKey, targetMap);
    if (!cur || !cur.teamCode) return;
    const fresh = this.buildAssignment(cur.date, cur.line, cur.shift, cur.teamCode);
    await this.saveAssignments({ ...targetMap, [cellKey]: fresh }, targetWeekKey);
  }

  private async clearCell(cellKey: string) {
    const targetWeekKey = this.getEditingWeekKey();
    const targetMap = this.getEditingAssignments();
    const cur = this.getEffectiveAssignmentByKey(cellKey, targetMap);
    const next = { ...targetMap };
    if (cur && this.isFastLine(cur.line) && cur.shift === "DAG") {
      const dayIdx = getWeekdayIndexFromIso(cur.date);
      if (dayIdx >= 0 && dayIdx < 5) {
        next[cellKey] = { ...cur, cleared: true };
      } else {
        delete next[cellKey];
      }
    } else {
      delete next[cellKey];
    }
    this.editingCellKey = null;
    this.editingWeekKey = null;
    await this.saveAssignments(next, targetWeekKey);
  }

  private renderDayModal() {
    if (this.readonly) {
      const cell = this.readonlyPreviewCell;
      if (!cell) return "";
      const isFastRow = this.isFastLine(cell.line);
      const lineLabel = this.formatLineLabel(cell.line);
      const display = this.resolveTeamDisplay(cell);
      const effective = this.resolveEffectiveMembers(cell);

      return html`
        <div class="modal-backdrop" @click=${() => (this.readonlyPreviewCell = null)}>
          <div class="modal" @click=${(e: Event) => e.stopPropagation()}>
            <h3 style="margin-top:0;">${lineLabel} · ${cell.shift} (${cell.date})</h3>
            <p style="font-size:0.85rem;color:#475569;margin-top:0;">
              ${isFastRow ? "Grupp" : "Skiftlag"}: <strong>${display.teamName}</strong> (${effective.length} pers)
            </p>
            <div style="border:1px solid #e2e8f0;border-radius:8px;padding:0.65rem;display:flex;flex-direction:column;gap:0.4rem;">
              ${effective.length === 0
                ? html`<span style="font-size:0.85rem;color:#64748b;">Ingen personal tilldelad ännu.</span>`
                : effective.map(
                    (m) => html`
                      <div style="display:flex;align-items:center;gap:0.5rem;font-size:0.86rem;">
                        ${!isFastRow && m.stationRole
                          ? html`<span
                              class="role-tag"
                              style="background:${display.color};font-size:0.72rem;padding:2px 6px;"
                              >${m.stationRole}</span
                            >`
                          : ""}
                        <strong>${m.name}</strong>
                        <span style="font-size:0.76rem;color:#64748b;">(${m.personalId})</span>
                      </div>
                    `
                  )}
            </div>
            <div style="display:flex;justify-content:flex-end;margin-top:1rem;">
              <button class="secondary" @click=${() => (this.readonlyPreviewCell = null)}>Stäng</button>
            </div>
          </div>
        </div>
      `;
    }

    if (!this.editingCellKey) return "";
    const targetMap = this.getEditingAssignments();
    const cell = this.getEffectiveAssignmentByKey(this.editingCellKey, targetMap);
    if (!cell) return "";
    const key = this.editingCellKey;
    const isFastRow = this.isFastLine(cell.line);
    const lineLabel = this.formatLineLabel(cell.line);
    const display = this.resolveTeamDisplay(cell);
    const effective = this.resolveEffectiveMembers(cell);
    const effectiveById = new Map(effective.map((m) => [m.id, m]));
    const overrides = this.getDayOverrideSummary(cell);

    const baseMembers = cell.teamCode ? this.getBaseTeamMembers(cell.teamCode) : [];
    const baseIds = new Set(baseMembers.map((m) => m.id));
    const otherStaff = this.staff.filter((p) => !baseIds.has(p.ID));

    const renderPersonRow = (p: StaffMember, isBase: boolean) => {
      const assignedMember = effectiveById.get(p.ID);
      const checked = Boolean(assignedMember);
      const conflict = !checked
        ? this.findDateConflict(cell.date, key, p.ID, targetMap)
        : null;
      return html`
        <div
          style="display:flex;align-items:center;gap:0.5rem;padding:0.35rem 0.25rem;font-size:0.84rem;opacity:${conflict
            ? "0.6"
            : "1"};"
        >
          <label
            style="display:flex;align-items:center;gap:0.45rem;flex:1;cursor:${conflict
              ? "not-allowed"
              : "pointer"};"
          >
            <input
              type="checkbox"
              .checked=${checked}
              ?disabled=${Boolean(conflict)}
              @change=${() => this.toggleMemberInDay(key, p)}
            />
            <span style=${isBase && !checked ? "text-decoration:line-through;color:#64748b;" : ""}>
              <strong>${p.Name}</strong> (${p.PersonalID})
              ${!isBase && p.ShiftTeam ? `– ${this.teams[p.ShiftTeam]?.name ?? `Lag ${p.ShiftTeam}`}` : ""}
            </span>
          </label>
          ${checked && !isFastRow
            ? html`
                <select
                  style="font-size:0.76rem;padding:0.2rem 0.35rem;"
                  .value=${assignedMember?.stationRole ?? ""}
                  @change=${(e: Event) =>
                    this.changeMemberRoleInDay(key, p.ID, (e.target as HTMLSelectElement).value)}
                >
                  <option value="" ?selected=${!assignedMember?.stationRole}>– Roll –</option>
                  ${STATION_ROLES.map(
                    (r) =>
                      html`<option
                        value=${r.code}
                        ?selected=${assignedMember?.stationRole === r.code}
                      >
                        ${r.label}
                      </option>`
                  )}
                </select>
              `
            : conflict
            ? html`<span class="conflict-tag">${faIcon("lock")} ${this.formatLineLabel(conflict.line)} ${conflict.shift}</span>`
            : isBase && !checked
            ? html`<span style="font-size:0.72rem;color:#b45309;font-weight:600;">Ledig/frånvarande</span>`
            : ""}
        </div>
      `;
    };

    return html`
      <div class="modal-backdrop" @click=${() => { this.editingCellKey = null; this.editingWeekKey = null; }}>
        <div class="modal" style="width:470px;" @click=${(e: Event) => e.stopPropagation()}>
          <h3 style="margin-top:0;">${lineLabel} · ${cell.shift} (${cell.date})</h3>
          <p style="font-size:0.84rem;color:#475569;margin-top:0;">
            ${isFastRow ? "Fasttjänst" : "Grundlag"}: <strong>${display.teamName}</strong> (följer laget dynamiskt). Avmarkera lediga eller lägg till extra personal enbart för <strong>denna dag</strong>:
          </p>

          <div style="max-height:330px;overflow-y:auto;border:1px solid #e2e8f0;border-radius:8px;padding:0.5rem;">
            <div class="modal-section-title" style="margin-top:0;">Ordinarie i ${display.teamName}</div>
            ${baseMembers.length === 0
              ? html`<div style="font-size:0.8rem;color:#64748b;padding:0.25rem;">Inga medlemmar i laget ännu.</div>`
              : baseMembers.map((bm) => {
                  const person = this.staff.find((s) => s.ID === bm.id);
                  return person ? renderPersonRow(person, true) : "";
                })}

            <div class="modal-section-title">Vikarier / övrig personal</div>
            ${otherStaff.map((p) => renderPersonRow(p, false))}
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-top:1rem;flex-wrap:wrap;">
            <div style="display:flex;gap:0.5rem;">
              <button class="danger" @click=${() => this.clearCell(key)}>Ta bort pass</button>
              ${overrides.hasChanges
                ? html`
                    <button class="secondary" @click=${() => this.resetDayToBaseTeam(key)}>
                      Återställ grundlag
                    </button>
                  `
                : ""}
            </div>
            <button class="secondary" @click=${() => { this.editingCellKey = null; this.editingWeekKey = null; }}>Stäng</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderReadonlyWeekCard(
    badge: string,
    weekOpt: { key: string; label: string; year: number; week: number },
    weekAssignments: Record<string, ShiftAssignment>
  ) {
    const days = this.getWeekDays(weekOpt.key);
    const allRows = this.getScheduleRows();

    // Visa endast bokade rader i Mitt Schema (och Fasttjänst endast om gruppen har medlemmar eller aktiva pass)
    const visibleRows = allRows.filter((row) =>
      days.some((d, dayIdx) => {
        const a = this.getEffectiveAssignment(row.line, row.shift, d.iso, dayIdx, weekAssignments);
        if (!a) return false;
        if (row.category === "fast") {
          return this.resolveEffectiveMembers(a).length > 0;
        }
        return true;
      })
    );
    const lastFastIdx = visibleRows.reduce((acc, r, idx) => (r.category === "fast" ? idx : acc), -1);

    // Visa alltid Mån–Fre; visa Lördag/Söndag endast om något pass faktiskt är planerat den dagen
    const visibleDays = days
      .map((day, dayIdx) => ({ day, dayIdx }))
      .filter(({ day, dayIdx }) => {
        if (dayIdx < 5) return true;
        return visibleRows.some((row) =>
          Boolean(this.getEffectiveAssignment(row.line, row.shift, day.iso, dayIdx, weekAssignments))
        );
      });

    return html`
      <div class="grid-card">
        <h3 class="week-card-title">
          <span class="week-pill-tag">${badge}</span>
          <span>${weekOpt.label}</span>
        </h3>
        ${visibleRows.length === 0
          ? html`<div class="next-week-empty">Inga bokade pass för denna vecka ännu.</div>`
          : html`
              <table class=${visibleDays.length <= 5 ? "compact-week" : ""}>
                <thead>
                  <tr>
                    <th>Linje & Skift</th>
                    ${visibleDays.map(({ day }) => html`<th>${day.label}</th>`)}
                  </tr>
                </thead>
                <tbody>
                  ${visibleRows.map((row, rowIdx) => {
                    const isFastRow = row.category === "fast";
                    return html`
                      <tr class=${rowIdx === lastFastIdx ? "fast-row-last" : ""}>
                        <td class="row-header">
                          <div>
                            <span class="line-tag ${isFastRow ? "fast" : ""}">${row.lineTag}</span>
                            <strong>${row.shift}</strong>
                          </div>
                          <div style="font-size:0.7rem;color:#64748b;">${row.timeLabel}</div>
                        </td>
                        ${visibleDays.map(({ day: d, dayIdx }, visIdx) => {
                          const a = this.getEffectiveAssignment(row.line, row.shift, d.iso, dayIdx, weekAssignments);
                          const prevDay = visIdx > 0 ? visibleDays[visIdx - 1] : null;
                          const nextDay = visIdx < visibleDays.length - 1 ? visibleDays[visIdx + 1] : null;
                          const prevA =
                            prevDay && prevDay.dayIdx === dayIdx - 1
                              ? this.getEffectiveAssignment(
                                  row.line,
                                  row.shift,
                                  prevDay.day.iso,
                                  prevDay.dayIdx,
                                  weekAssignments
                                )
                              : undefined;
                          const nextA =
                            nextDay && nextDay.dayIdx === dayIdx + 1
                              ? this.getEffectiveAssignment(
                                  row.line,
                                  row.shift,
                                  nextDay.day.iso,
                                  nextDay.dayIdx,
                                  weekAssignments
                                )
                              : undefined;
                          const connectLeft = Boolean(a && this.isSameTeam(prevA, a));
                          const connectRight = Boolean(a && this.isSameTeam(nextA, a));
                          const display = a ? this.resolveTeamDisplay(a) : null;
                          const effective = a ? this.resolveEffectiveMembers(a) : [];
                          const overrides = a ? this.getDayOverrideSummary(a) : null;
                          const myEntry = this.currentUserEmail
                            ? effective.find(
                                (m) => m.email?.toLowerCase() === this.currentUserEmail.toLowerCase()
                              )
                            : undefined;
                          const isMine = Boolean(myEntry);
                          const tooltip = effective.length
                            ? effective
                                .map((m) =>
                                  !isFastRow && m.stationRole ? `${m.stationRole}: ${m.name}` : m.name
                                )
                                .join("\n")
                            : "Ingen personal i laget";

                          return html`
                            <td
                              class="day-cell ${connectLeft ? "connect-left" : ""} ${connectRight
                                ? "connect-right"
                                : ""}"
                              @click=${() => {
                                if (a) this.readonlyPreviewCell = a;
                              }}
                            >
                              ${a && display
                                ? html`
                                    <div
                                      class="assigned ${isMine ? "mine" : ""} ${connectLeft
                                        ? "connect-left"
                                        : ""} ${connectRight ? "connect-right" : ""}"
                                      style="background:${display.color};"
                                      title=${tooltip}
                                    >
                                      <div class="assigned-title">
                                        <span>${display.teamName}</span>
                                        ${isMine
                                          ? html`<span>${faIcon("star")}${!isFastRow && myEntry?.stationRole ? ` ${myEntry.stationRole}` : ""}</span>`
                                          : ""}
                                      </div>
                                      <div class="assigned-meta">
                                        <span>${effective.length} pers</span>
                                        ${overrides?.hasChanges
                                          ? html`<span class="role-tag">${faIcon("penToSquare")} Ändrad</span>`
                                          : ""}
                                      </div>
                                      ${overrides?.hasChanges
                                        ? html`
                                            <div class="override-list">
                                              ${overrides.removedNames.map(
                                                (n) => html`<span class="override-pill removed">− ${n}</span>`
                                              )}
                                              ${overrides.addedMembers.map(
                                                (m) => html`
                                                  <span class="override-pill">
                                                    + ${m.name}${!isFastRow && m.stationRole ? ` (${m.stationRole})` : ""}
                                                  </span>
                                                `
                                              )}
                                              ${overrides.roleChangeCount > 0 &&
                                              overrides.removedNames.length === 0 &&
                                              overrides.addedMembers.length === 0
                                                ? html`<span class="override-pill">${faIcon("penToSquare")} Rollbyte</span>`
                                                : ""}
                                            </div>
                                          `
                                        : ""}
                                    </div>
                                  `
                                : html`<div class="cell" style="cursor:default;"></div>`}
                            </td>
                          `;
                        })}
                      </tr>
                    `;
                  })}
                </tbody>
              </table>
            `}
      </div>
    `;
  }

  private async openCalendarModal() {
    this.showCalendarModal = true;
    this.calendarLinksError = "";
    this.copiedKey = null;
    if (this.calendarLinks) return;

    this.calendarLinksLoading = true;
    try {
      this.calendarLinks = await callFn("getCalendarLinks");
    } catch (err: any) {
      console.error("Kunde inte hämta kalenderlänkar:", err);
      this.calendarLinksError = err?.message ?? "Kunde inte hämta kalenderlänkar.";
    } finally {
      this.calendarLinksLoading = false;
    }
  }

  private async copyCalendarUrl(kind: "personal" | "shared", url: string) {
    try {
      await navigator.clipboard.writeText(url);
      this.copiedKey = kind;
      window.setTimeout(() => {
        if (this.copiedKey === kind) this.copiedKey = null;
      }, 2200);
    } catch {
      alert("Kunde inte kopiera automatiskt – markera och kopiera länken manuellt.");
    }
  }

  private renderCalendarModal() {
    if (!this.showCalendarModal) return "";

    return html`
      <div class="modal-backdrop" @click=${() => (this.showCalendarModal = false)}>
        <div class="modal" style="width:520px;" @click=${(e: Event) => e.stopPropagation()}>
          <h3 style="margin-top:0;">${faIcon("calendarDays")} Prenumerera på schema (.ics)</h3>
          <p style="font-size:0.84rem;color:#475569;margin-top:0;">
            Lägg in länken en gång i <strong>Google Kalender</strong>, <strong>Apple Kalender</strong> eller <strong>Outlook</strong> så följer schemat med automatiskt.
          </p>

          ${this.calendarLinksLoading
            ? html`<p style="font-size:0.86rem;color:#64748b;">Skapar dina kalenderlänkar...</p>`
            : this.calendarLinksError
            ? html`<div class="conflict-banner">${this.calendarLinksError}</div>`
            : this.calendarLinks
            ? html`
                <div class="cal-box">
                  <div style="font-weight:700;font-size:0.9rem;">${faIcon("star")} Mitt personliga schema</div>
                  <div style="font-size:0.78rem;color:#475569;margin-top:2px;">
                    Visar bara dina egna skift (inkl. din roll t.ex. P01/Truck). Dela inte denna länk med andra.
                  </div>
                  <div class="cal-url-row">
                    <input
                      type="text"
                      readonly
                      .value=${this.calendarLinks.personalUrl}
                      @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
                    />
                    <button
                      type="button"
                      @click=${() =>
                        this.copyCalendarUrl("personal", this.calendarLinks!.personalUrl)}
                    >
                      ${this.copiedKey === "personal" ? html`${faIcon("check")} Kopierad!` : "Kopiera"}
                    </button>
                  </div>
                  <div class="cal-actions">
                    <a class="cal-link-btn" href=${this.calendarLinks.personalWebcalUrl}>
                      ${faIcon("mobile")} Öppna i kalenderapp
                    </a>
                    <a
                      class="cal-link-btn"
                      href="${this.calendarLinks.personalUrl}&download=1"
                      download="mitt-schema.ics"
                    >
                      ${faIcon("download")} Ladda ner .ics
                    </a>
                  </div>
                </div>

                <div class="cal-box">
                  <div style="font-weight:700;font-size:0.9rem;">${faIcon("industry")} Gemensamt skiftschema (alla linjer & lag)</div>
                  <div style="font-size:0.78rem;color:#475569;margin-top:2px;">
                    Visar hela fabrikens planering (Fasttjänst, B01, B02, P01) med lag & bemanning. Kan delas med alla anställda.
                  </div>
                  <div class="cal-url-row">
                    <input
                      type="text"
                      readonly
                      .value=${this.calendarLinks.sharedUrl}
                      @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
                    />
                    <button
                      type="button"
                      @click=${() =>
                        this.copyCalendarUrl("shared", this.calendarLinks!.sharedUrl)}
                    >
                      ${this.copiedKey === "shared" ? html`${faIcon("check")} Kopierad!` : "Kopiera"}
                    </button>
                  </div>
                  <div class="cal-actions">
                    <a class="cal-link-btn" href=${this.calendarLinks.sharedWebcalUrl}>
                      ${faIcon("mobile")} Öppna i kalenderapp
                    </a>
                    <a
                      class="cal-link-btn"
                      href="${this.calendarLinks.sharedUrl}&download=1"
                      download="substrum-schema.ics"
                    >
                      ${faIcon("download")} Ladda ner .ics
                    </a>
                  </div>
                </div>

                <div style="font-size:0.78rem;color:#475569;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:0.65rem 0.8rem;">
                  <strong>Så lägger du till i Google Kalender:</strong><br />
                  Öppna Google Kalender på datorn → klicka på <strong>+</strong> bredvid <em>Andra kalendrar</em> → välj <strong>Från webbadress</strong> → klistra in länken ovan.
                </div>
              `
            : ""}

          <div style="display:flex;justify-content:flex-end;margin-top:1rem;">
            <button class="secondary" @click=${() => (this.showCalendarModal = false)}>Stäng</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderMonthView() {
    const weeks = this.getMonthCalendarWeeks();
    const allRows = this.getScheduleRows();

    return html`
      <div class="grid-card">
        <div class="month-filters">
          <strong>Filter:</strong>
          <select
            .value=${this.monthLineFilter}
            @change=${(e: Event) =>
              (this.monthLineFilter = (e.target as HTMLSelectElement).value as
                | "ALL"
                | "B01"
                | "B02"
                | "P01")}
          >
            <option value="ALL" ?selected=${this.monthLineFilter === "ALL"}>Alla linjer (B01, B02, P01)</option>
            <option value="B01" ?selected=${this.monthLineFilter === "B01"}>Endast B01</option>
            <option value="B02" ?selected=${this.monthLineFilter === "B02"}>Endast B02</option>
            <option value="P01" ?selected=${this.monthLineFilter === "P01"}>Endast P01</option>
          </select>

          <label style="display:inline-flex;align-items:center;gap:0.35rem;cursor:pointer;">
            <input
              type="checkbox"
              .checked=${this.monthShowFast}
              @change=${(e: Event) =>
                (this.monthShowFast = (e.target as HTMLInputElement).checked)}
            />
            <span>Visa alla Fasttjänst-dagar (annars visas endast dagar med ledighet/avvikelse)</span>
          </label>

          <span style="margin-left:auto;font-size:0.78rem;color:#64748b;">
            Tips: Klicka på ett pass för att justera vikarie/ledighet, eller på veckonumret (t.ex. V.51) för veckovy.
          </span>
        </div>

        <table class="month-table">
          <thead>
            <tr>
              <th class="wk-col">Vecka</th>
              <th>Mån</th>
              <th>Tis</th>
              <th>Ons</th>
              <th>Tor</th>
              <th>Fre</th>
              <th>Lör</th>
              <th>Sön</th>
            </tr>
          </thead>
          <tbody>
            ${weeks.map((wk) => {
              const weekMap = this.monthWeekDocs[wk.weekKey] ?? {};
              return html`
                <tr>
                  <td class="wk-col">
                    <button
                      type="button"
                      class="wk-jump-btn"
                      title="Öppna vecka ${wk.weekNum} i veckovy"
                      @click=${() => this.jumpToWeekFromMonth(wk.weekKey)}
                    >
                      V.${wk.weekNum}
                    </button>
                  </td>
                  ${wk.days.map((d) => {
                    const dayItems: Array<{
                      row: ScheduleRow;
                      key: string;
                      assignment: ShiftAssignment;
                      display: { teamName: string; color: string };
                      effective: AssignedMember[];
                      overrides: ReturnType<StaffPlanner["getDayOverrideSummary"]>;
                      isMine: boolean;
                    }> = [];

                    for (const row of allRows) {
                      const isFast = row.category === "fast";
                      if (!isFast && this.monthLineFilter !== "ALL" && row.line !== this.monthLineFilter) {
                        continue;
                      }
                      const a = this.getEffectiveAssignment(row.line, row.shift, d.iso, d.dayIdx, weekMap);
                      if (!a) continue;
                      const effective = this.resolveEffectiveMembers(a);
                      const overrides = this.getDayOverrideSummary(a);
                      if (isFast) {
                        if (effective.length === 0 && !overrides.hasChanges) continue;
                        if (!this.monthShowFast && !overrides.hasChanges) continue;
                      }
                      const display = this.resolveTeamDisplay(a);
                      const isMine = Boolean(
                        this.currentUserEmail &&
                          effective.some(
                            (m) => m.email?.toLowerCase() === this.currentUserEmail.toLowerCase()
                          )
                      );
                      dayItems.push({
                        row,
                        key: `${d.iso}_${row.line}_${row.shift}`,
                        assignment: a,
                        display,
                        effective,
                        overrides,
                        isMine,
                      });
                    }

                    return html`
                      <td class="month-day-cell ${d.inMonth ? "" : "outside"} ${d.isToday ? "today" : ""}">
                        <div class="month-day-num">
                          <span>${d.dayNum}</span>
                        </div>
                        <div class="month-shifts">
                          ${dayItems.map((item) => {
                            const isFast = item.row.category === "fast";
                            const tooltip = [
                              `${item.row.lineTag} ${item.row.shift} – ${item.display.teamName} (${item.effective.length} pers)`,
                              ...item.effective.map((m) =>
                                !isFast && m.stationRole ? `${m.stationRole}: ${m.name}` : m.name
                              ),
                            ].join("\n");
                            const badgeText = isFast ? item.row.lineTag : `${item.row.line} ${item.row.shift}`;

                            return html`
                              <div
                                class="month-pill ${item.isMine ? "mine" : ""}"
                                style="background:${item.display.color};"
                                title=${tooltip}
                                @click=${() => {
                                  if (this.readonly) {
                                    this.readonlyPreviewCell = item.assignment;
                                  } else {
                                    this.editingWeekKey = wk.weekKey;
                                    this.editingCellKey = item.key;
                                  }
                                }}
                              >
                                <span class="month-pill-line">${badgeText}</span>
                                <span class="month-pill-text">
                                  ${isFast && item.overrides.removedNames.length > 0
                                    ? `− ${item.overrides.removedNames.join(", ")}`
                                    : item.display.teamName}
                                </span>
                                ${item.overrides.hasChanges || item.isMine
                                  ? html`<span style="flex-shrink:0;display:inline-flex;gap:3px;align-items:center;">
                                      ${item.overrides.hasChanges ? faIcon("penToSquare") : ""}${item.isMine ? faIcon("star") : ""}
                                    </span>`
                                  : ""}
                              </div>
                            `;
                          })}
                        </div>
                      </td>
                    `;
                  })}
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    `;
  }

  render() {
    const days = this.getWeekDays();
    const teamList = Object.values(this.teams);

    return html`
      <div class="toolbar">
        <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
          <h2 style="margin:0;font-size:1.2rem;">
            ${this.readonly
              ? html`${faIcon("calendarDays")} Mitt Schema & Bemanning`
              : html`${faIcon("users")} Personalplanering`}
          </h2>

          <div class="view-toggle">
            <button
              type="button"
              class=${this.viewMode === "week" ? "active" : ""}
              @click=${() => this.setViewMode("week")}
            >
              Veckovy
            </button>
            <button
              type="button"
              class=${this.viewMode === "month" ? "active" : ""}
              @click=${() => this.setViewMode("month")}
            >
              Månadsvy
            </button>
          </div>

          ${this.viewMode === "week"
            ? html`
                <select
                  .value=${this.selectedWeekKey}
                  @change=${(e: Event) => this.subscribeWeek((e.target as HTMLSelectElement).value)}
                >
                  ${this.weekOptions.map(
                    (w) =>
                      html`<option value=${w.key} ?selected=${w.key === this.selectedWeekKey}>
                        ${w.label}
                      </option>`
                  )}
                </select>
              `
            : html`
                <div class="month-nav">
                  <button type="button" title="Föregående månad" @click=${() => this.shiftMonth(-1)}>
                    ‹
                  </button>
                  <span class="month-label">${this.formatMonthLabel()}</span>
                  <button type="button" title="Nästa månad" @click=${() => this.shiftMonth(1)}>
                    ›
                  </button>
                  <button type="button" @click=${this.jumpToCurrentMonth}>Idag</button>
                </div>
              `}
        </div>

        <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
          <button class="secondary" @click=${this.openCalendarModal}>
            ${faIcon("calendarDays")} Kalender (.ics)
          </button>
          ${!this.readonly
            ? html`
                <button class="secondary" @click=${() => (this.showTeamBuilder = !this.showTeamBuilder)}>
                  ${this.showTeamBuilder ? "Dölj Skiftlagsbyggare" : html`${faIcon("gear")} Bygg Skiftlag`}
                </button>
              `
            : ""}
        </div>
      </div>

      ${!this.readonly && this.showTeamBuilder
        ? html`
            <div class="builder-panel">
              <h3 style="margin-top:0;">Skapa / uppdatera Skiftlag</h3>
              <div style="display:flex;flex-wrap:wrap;gap:0.55rem;align-items:center;">
                <select
                  .value=${this.newTeamCategory}
                  @change=${(e: Event) =>
                    (this.newTeamCategory = (e.target as HTMLSelectElement).value as TeamCategory)}
                >
                  <option value="linje" ?selected=${this.newTeamCategory === "linje"}>Linje (med rollfack)</option>
                  <option value="fast" ?selected=${this.newTeamCategory === "fast"}>Fasttjänst (lista utan fack)</option>
                </select>
                <input
                  placeholder="Kod (t.ex. A, B, FAST)"
                  maxlength="10"
                  style="width:140px;"
                  .value=${this.newTeamCode}
                  @input=${(e: Event) => (this.newTeamCode = (e.target as HTMLInputElement).value)}
                />
                <input
                  placeholder=${this.newTeamCategory === "fast"
                    ? "Namn (t.ex. Fasttjänst / Lager)"
                    : "Visningsnamn (t.ex. Lag Blå)"}
                  .value=${this.newTeamName}
                  @input=${(e: Event) => (this.newTeamName = (e.target as HTMLInputElement).value)}
                />
                <label class="color-picker-wrap" title="Välj valfri färg för det nya laget">
                  <span>Färg</span>
                  <input
                    type="color"
                    .value=${this.newTeamColor}
                    @input=${(e: Event) => {
                      this.colorManuallyPicked = true;
                      this.newTeamColor = (e.target as HTMLInputElement).value;
                    }}
                  />
                </label>
                <div class="swatch-row" title="Snabbval av färg">
                  ${TEAM_COLOR_PALETTE.slice(0, 8).map(
                    (c) => html`
                      <button
                        type="button"
                        class="swatch-btn ${this.newTeamColor.toLowerCase() === c.toLowerCase() ? "active" : ""}"
                        style="background:${c};"
                        @click=${() => {
                          this.colorManuallyPicked = true;
                          this.newTeamColor = c;
                        }}
                      ></button>
                    `
                  )}
                </div>
                <button @click=${this.handleCreateTeam}>Spara lag</button>
              </div>

              <h4 style="margin-bottom:0.25rem;">
                Dra & släpp personal till skiftlag och rollfack
              </h4>
              <p style="margin:0;font-size:0.8rem;color:#64748b;">
                Dra personal direkt till rätt roll (P01–P04, Truck, Blandare). Lag sparas i SQL <code>Personal.ShiftTeam</code> och roller i Firestore – ingen kan ligga i två lag samtidigt.
              </p>

              <div class="team-board">
                ${(() => {
                  const q = this.staffSearch.trim().toLowerCase();
                  const unassignedAll = this.staff.filter(
                    (p) => !p.ShiftTeam || !this.teams[p.ShiftTeam]
                  );
                  const unassigned = q
                    ? unassignedAll.filter(
                        (p) =>
                          p.Name.toLowerCase().includes(q) ||
                          p.PersonalID.toLowerCase().includes(q)
                      )
                    : unassignedAll;

                  return html`
                    <div
                      class="team-bucket ${this.dropTeamTarget === "__UNASSIGNED__" ? "drop-active" : ""}"
                      @dragover=${(e: DragEvent) => this.onDragOverTarget(e, "__UNASSIGNED__")}
                      @dragleave=${(e: DragEvent) => {
                        if (e.currentTarget === e.target) this.dropTeamTarget = null;
                      }}
                      @drop=${(e: DragEvent) => this.onDropUnassigned(e)}
                    >
                      <div class="team-bucket-header unassigned">
                        <span>Ledig personal</span>
                        <span>${unassignedAll.length} pers</span>
                      </div>
                      <div class="team-bucket-search">
                        <input
                          type="search"
                          placeholder="Sök namn eller ID..."
                          .value=${this.staffSearch}
                          @input=${(e: Event) =>
                            (this.staffSearch = (e.target as HTMLInputElement).value)}
                        />
                      </div>
                      <div class="team-bucket-body">
                        ${unassigned.length === 0
                          ? html`<div class="bucket-empty">Ingen ledig personal kvar</div>`
                          : unassigned.map(
                              (p) => html`
                                <div
                                  class="person-chip ${this.draggingStaffId === p.ID ? "dragging" : ""}"
                                  draggable="true"
                                  @dragstart=${(e: DragEvent) => this.onDragStartPerson(e, p)}
                                  @dragend=${this.onDragEndPerson}
                                >
                                  <div>
                                    <strong>${p.Name}</strong>
                                    <div style="font-size:0.7rem;color:#64748b;">${p.PersonalID}</div>
                                  </div>
                                  <span style="color:#94a3b8;font-size:0.9rem;">⋮⋮</span>
                                </div>
                              `
                            )}
                      </div>
                    </div>

                    ${[...teamList]
                      .sort((a, b) => {
                        const ca = this.getTeamCategory(a) === "linje" ? 0 : 1;
                        const cb = this.getTeamCategory(b) === "linje" ? 0 : 1;
                        if (ca !== cb) return ca - cb;
                        return a.name.localeCompare(b.name, "sv");
                      })
                      .map((t) => {
                      const isFast = this.getTeamCategory(t) === "fast";
                      const teamMembers = this.staff.filter((p) => p.ShiftTeam === t.code);

                      if (isFast) {
                        const fastKey = `${t.code}::__FAST__`;
                        const isOver = this.dropTeamTarget === fastKey;
                        return html`
                          <div
                            class="team-bucket ${isOver ? "drop-active" : ""}"
                            @dragover=${(e: DragEvent) => this.onDragOverTarget(e, fastKey)}
                            @dragleave=${(e: DragEvent) => {
                              if (e.currentTarget === e.target) this.dropTeamTarget = null;
                            }}
                            @drop=${(e: DragEvent) => this.onDropRoleSlot(e, t.code, null)}
                          >
                            <div class="team-bucket-header" style="background:${t.color};">
                              <div style="display:flex;align-items:center;gap:0.4rem;">
                                <span>${t.name} (${t.code})</span>
                                <span class="cat-badge">Fasttjänst</span>
                              </div>
                              <div style="display:flex;align-items:center;gap:0.4rem;">
                                <span>${teamMembers.length} pers</span>
                                <input
                                  type="color"
                                  class="team-color-dot"
                                  title="Byt färg på ${t.name}"
                                  .value=${t.color}
                                  @change=${(e: Event) =>
                                    this.handleUpdateTeamColor(t.code, (e.target as HTMLInputElement).value)}
                                />
                                <button
                                  type="button"
                                  class="team-delete-btn"
                                  title="Ta bort ${t.name}"
                                  @click=${() => this.handleDeleteTeam(t)}
                                >
                                  &times;
                                </button>
                              </div>
                            </div>
                            <div class="team-bucket-body">
                              ${teamMembers.length === 0
                                ? html`<div class="bucket-empty">Dra personal hit</div>`
                                : teamMembers.map(
                                    (p) => html`
                                      <div
                                        class="person-chip ${this.draggingStaffId === p.ID ? "dragging" : ""}"
                                        draggable="true"
                                        @dragstart=${(e: DragEvent) => this.onDragStartPerson(e, p)}
                                        @dragend=${this.onDragEndPerson}
                                      >
                                        <div>
                                          <strong>${p.Name}</strong>
                                          <div style="font-size:0.7rem;color:#64748b;">${p.PersonalID}</div>
                                        </div>
                                        <button
                                          class="chip-remove"
                                          title="Ta bort från ${t.name}"
                                          @click=${() => this.movePersonToTeamAndRole(p, null, null)}
                                        >
                                          &times;
                                        </button>
                                      </div>
                                    `
                                  )}
                            </div>
                          </div>
                        `;
                      }

                      const memberById = new Map(teamMembers.map((p) => [p.ID, p]));
                      const assignedIds = new Set<number>();

                      const roleEntries = STATION_ROLES.map((role) => {
                        const slotIds = t.roleSlots?.[role.code] ?? [];
                        const people: StaffMember[] = [];
                        for (const id of slotIds) {
                          const p = memberById.get(id);
                          if (p && !assignedIds.has(id)) {
                            assignedIds.add(id);
                            people.push(p);
                          }
                        }
                        return { role, people };
                      });

                      const withoutRole = teamMembers.filter((p) => !assignedIds.has(p.ID));

                      return html`
                        <div class="team-bucket">
                          <div class="team-bucket-header" style="background:${t.color};">
                            <div style="display:flex;align-items:center;gap:0.4rem;">
                              <span>${t.name} (${t.code})</span>
                              <span class="cat-badge">Linje</span>
                            </div>
                            <div style="display:flex;align-items:center;gap:0.4rem;">
                              <span>${teamMembers.length} pers</span>
                              <input
                                type="color"
                                class="team-color-dot"
                                title="Byt färg på ${t.name}"
                                .value=${t.color}
                                @change=${(e: Event) =>
                                  this.handleUpdateTeamColor(t.code, (e.target as HTMLInputElement).value)}
                              />
                              <button
                                type="button"
                                class="team-delete-btn"
                                title="Ta bort ${t.name}"
                                @click=${() => this.handleDeleteTeam(t)}
                              >
                                &times;
                              </button>
                            </div>
                          </div>
                          <div class="team-bucket-body">
                            ${roleEntries.map(({ role, people }) => {
                              const slotKey = `${t.code}::${role.code}`;
                              const isOver = this.dropTeamTarget === slotKey;
                              return html`
                                <div
                                  class="role-slot ${people.length > 0 ? "has-member" : ""} ${isOver
                                    ? "drop-active"
                                    : ""}"
                                  @dragover=${(e: DragEvent) => this.onDragOverTarget(e, slotKey)}
                                  @dragleave=${(e: DragEvent) => {
                                    if (e.currentTarget === e.target) this.dropTeamTarget = null;
                                  }}
                                  @drop=${(e: DragEvent) => this.onDropRoleSlot(e, t.code, role.code)}
                                >
                                  <div class="role-slot-label">
                                    <span>${role.label}</span>
                                    ${people.length > 1 ? html`<span>${people.length} st</span>` : ""}
                                  </div>
                                  ${people.length === 0
                                    ? html`<div class="role-slot-empty">Dra person hit</div>`
                                    : people.map(
                                        (p) => html`
                                          <div
                                            class="person-chip ${this.draggingStaffId === p.ID ? "dragging" : ""}"
                                            draggable="true"
                                            @dragstart=${(e: DragEvent) => this.onDragStartPerson(e, p)}
                                            @dragend=${this.onDragEndPerson}
                                          >
                                            <div>
                                              <strong>${p.Name}</strong>
                                              <div style="font-size:0.7rem;color:#64748b;">${p.PersonalID}</div>
                                            </div>
                                            <button
                                              class="chip-remove"
                                              title="Ta bort från ${t.name}"
                                              @click=${() => this.movePersonToTeamAndRole(p, null, null)}
                                            >
                                              &times;
                                            </button>
                                          </div>
                                        `
                                      )}
                                </div>
                              `;
                            })}

                            ${withoutRole.length > 0
                              ? html`
                                  <div
                                    class="role-slot has-member ${this.dropTeamTarget === `${t.code}::__NONE__`
                                      ? "drop-active"
                                      : ""}"
                                    @dragover=${(e: DragEvent) =>
                                      this.onDragOverTarget(e, `${t.code}::__NONE__`)}
                                    @dragleave=${(e: DragEvent) => {
                                      if (e.currentTarget === e.target) this.dropTeamTarget = null;
                                    }}
                                    @drop=${(e: DragEvent) => this.onDropRoleSlot(e, t.code, null)}
                                  >
                                    <div class="role-slot-label">
                                      <span>Ej tilldelad roll</span>
                                      <span>${withoutRole.length} st</span>
                                    </div>
                                    ${withoutRole.map(
                                      (p) => html`
                                        <div
                                          class="person-chip ${this.draggingStaffId === p.ID ? "dragging" : ""}"
                                          draggable="true"
                                          @dragstart=${(e: DragEvent) => this.onDragStartPerson(e, p)}
                                          @dragend=${this.onDragEndPerson}
                                        >
                                          <div>
                                            <strong>${p.Name}</strong>
                                            <div style="font-size:0.7rem;color:#64748b;">${p.PersonalID}</div>
                                          </div>
                                          <button
                                            class="chip-remove"
                                            title="Ta bort från ${t.name}"
                                            @click=${() => this.movePersonToTeamAndRole(p, null, null)}
                                          >
                                            &times;
                                          </button>
                                        </div>
                                      `
                                    )}
                                  </div>
                                `
                              : ""}
                          </div>
                        </div>
                      `;
                    })}
                  `;
                })()}
              </div>
            </div>
          `
        : ""}

      ${this.conflictWarning
        ? html`
            <div class="conflict-banner">
              <span>${faIcon("warning")} ${this.conflictWarning}</span>
              <button
                class="secondary"
                style="padding:0.25rem 0.6rem;font-size:0.78rem;"
                @click=${() => (this.conflictWarning = null)}
              >
                Stäng
              </button>
            </div>
          `
        : ""}

      ${!this.readonly && this.viewMode === "week"
        ? (() => {
            const lineTeams = teamList.filter((t) => this.getTeamCategory(t) === "linje");
            return html`
              <div class="brush-bar">
                <div class="brush-bar-top">
                  <strong style="font-size:0.88rem;">${faIcon("industry")} Linjelag (klicka eller dra ut i veckoschemat):</strong>
                  <span style="font-size:0.78rem;color:#64748b;">
                    Dra ett lag till en enskild dag, eller släpp på <strong>Linje & Skift</strong> för Mån–Fre. Dra i kanten på ett pass för att sträcka/korta.
                  </span>
                </div>
                <div class="team-pills-wrap">
                  ${lineTeams.length === 0
                    ? html`<span style="font-size:0.85rem;color:#64748b;">Klicka på "Bygg Skiftlag" för att skapa ett linjelag.</span>`
                    : lineTeams.map((t) => {
                        const members = this.getBaseTeamMembers(t.code);
                        return html`
                          <div
                            class="team-pill ${this.activeBrushTeam === t.code ? "selected" : ""} ${this.draggingTeamCode === t.code
                              ? "dragging"
                              : ""}"
                            style="background:${t.color};"
                            draggable="true"
                            @click=${() => (this.activeBrushTeam = t.code)}
                            @dragstart=${(e: DragEvent) => this.onDragStartTeamPill(e, t.code)}
                            @dragend=${this.onDragEndTeamPill}
                          >
                            <div class="team-pill-head">
                              <span>${t.name} (${members.length})</span>
                              <span style="opacity:0.75;font-size:0.8rem;">⋮⋮</span>
                            </div>
                            <div class="team-pill-members">
                              ${members.length === 0
                                ? html`<span style="opacity:0.8;font-style:italic;">Inga medlemmar</span>`
                                : members.map(
                                    (m) => html`
                                      <div class="team-pill-member">
                                        ${m.stationRole
                                          ? html`<span class="role-tag">${m.stationRole}</span>`
                                          : ""}
                                        <span>${m.name}</span>
                                      </div>
                                    `
                                  )}
                            </div>
                          </div>
                        `;
                      })}
                </div>
              </div>
            `;
          })()
        : ""}

      ${this.viewMode === "month"
        ? this.renderMonthView()
        : this.readonly
        ? (() => {
            const currentOpt = this.weekOptions.find((o) => o.key === this.selectedWeekKey);
            const nextOpt = this.getNextWeekOption(this.selectedWeekKey);
            const isCurrentIsoWeek = this.weekOptions[1]?.key === this.selectedWeekKey;
            const hasNextPlanned = this.isWeekPlanned(this.nextWeekAssignments);

            return html`
              ${currentOpt
                ? this.renderReadonlyWeekCard(
                    isCurrentIsoWeek ? "Aktuell vecka" : "Vald vecka",
                    currentOpt,
                    this.assignments
                  )
                : ""}
              ${nextOpt
                ? hasNextPlanned
                  ? this.renderReadonlyWeekCard("Kommande vecka", nextOpt, this.nextWeekAssignments)
                  : html`
                      <div class="next-week-empty">
                        ${faIcon("calendarDays")} Kommande vecka (<strong>${nextOpt.label}</strong>) är inte planerad ännu.
                      </div>
                    `
                : ""}
            `;
          })()
        : html`
      <div class="grid-card">
        <table
          class=${this.dragState
            ? this.dragState.mode === "resize"
              ? "is-resizing"
              : "is-dragging"
            : ""}
        >
          <thead>
            <tr>
              <th>Linje & Skift</th>
              ${days.map((d) => html`<th>${d.label}</th>`)}
            </tr>
          </thead>
          <tbody>
            ${(() => {
              const rows = this.getScheduleRows();
              const lastFastIdx = rows.reduce((acc, r, idx) => (r.category === "fast" ? idx : acc), -1);

              return rows.map((row, rowIdx) => {
                const isFastRow = row.category === "fast";
                const isRowDrop =
                  !isFastRow &&
                  this.dropCalendarTarget?.kind === "row" &&
                  this.dropCalendarTarget.line === row.line &&
                  this.dropCalendarTarget.shift === row.shift;

                return html`
                  <tr class=${rowIdx === lastFastIdx ? "fast-row-last" : ""}>
                    <td
                      class="row-header ${isRowDrop ? "drop-team-row" : ""}"
                      title=${isFastRow
                        ? "Fasttjänst – DAG Mån–Fre som standard. Klicka på en dag för att markera ledighet."
                        : "Släpp ett skiftlag här för att fylla Mån–Fre"}
                      @dragover=${(e: DragEvent) => {
                        if (!isFastRow) this.onDragOverRowHeader(e, row.line, row.shift);
                      }}
                      @dragleave=${(e: DragEvent) => {
                        if (e.currentTarget === e.target && isRowDrop) {
                          this.dropCalendarTarget = null;
                        }
                      }}
                      @drop=${(e: DragEvent) => {
                        if (!isFastRow) this.onDropTeamOnRow(e, row.line, row.shift);
                      }}
                    >
                      <div>
                        <span class="line-tag ${isFastRow ? "fast" : ""}">${row.lineTag}</span>
                        <strong>${row.shift}</strong>
                      </div>
                      <div style="font-size:0.7rem;color:#64748b;">${row.timeLabel}</div>
                      ${isRowDrop
                        ? html`<div style="font-size:0.7rem;font-weight:700;color:#1d4ed8;margin-top:4px;">Släpp för Mån–Fre</div>`
                        : !this.readonly && isFastRow && row.fastTeamCode
                        ? html`
                            <button
                              class="mini-btn"
                              @click=${() => this.fillMonToFri(row.line, row.shift, row.fastTeamCode)}
                            >
                              Återställ Mån–Fre
                            </button>
                          `
                        : !this.readonly && this.activeBrushTeam
                        ? html`
                            <button class="mini-btn" @click=${() => this.fillMonToFri(row.line, row.shift)}>
                              Fyll Mån–Fre
                            </button>
                          `
                        : ""}
                    </td>
                    ${days.map((d, dayIdx) => {
                      const key = `${d.iso}_${row.line}_${row.shift}`;
                      const a = this.getEffectiveAssignment(row.line, row.shift, d.iso, dayIdx);
                      const prevA =
                        dayIdx > 0
                          ? this.getEffectiveAssignment(row.line, row.shift, days[dayIdx - 1].iso, dayIdx - 1)
                          : undefined;
                      const nextA =
                        dayIdx < days.length - 1
                          ? this.getEffectiveAssignment(row.line, row.shift, days[dayIdx + 1].iso, dayIdx + 1)
                          : undefined;
                      const connectLeft = Boolean(a && this.isSameTeam(prevA, a));
                      const connectRight = Boolean(a && this.isSameTeam(nextA, a));
                      const preview = this.getCellDragPreview(row.line, row.shift, dayIdx);
                      const isCellDrop =
                        !isFastRow &&
                        ((this.dropCalendarTarget?.kind === "cell" && this.dropCalendarTarget.key === key) ||
                          (isRowDrop && dayIdx < 5));

                      const display = a ? this.resolveTeamDisplay(a) : null;
                      const effective = a ? this.resolveEffectiveMembers(a) : [];
                      const overrides = a ? this.getDayOverrideSummary(a) : null;
                      const myEntry = this.currentUserEmail
                        ? effective.find((m) => m.email?.toLowerCase() === this.currentUserEmail.toLowerCase())
                        : undefined;
                      const isMine = Boolean(myEntry);
                      const tooltip = effective.length
                        ? effective
                            .map((m) =>
                              !isFastRow && m.stationRole ? `${m.stationRole}: ${m.name}` : m.name
                            )
                            .join("\n")
                        : "Ingen personal i laget";

                      return html`
                        <td
                          class="day-cell ${connectLeft ? "connect-left" : ""} ${connectRight
                            ? "connect-right"
                            : ""} ${isCellDrop ? "drop-team-cell" : ""}"
                          @pointerenter=${() => this.updateDragDay(dayIdx)}
                          @dragover=${(e: DragEvent) => {
                            if (!isFastRow) this.onDragOverCalendarCell(e, key);
                          }}
                          @dragleave=${(e: DragEvent) => {
                            if (
                              e.currentTarget === e.target &&
                              this.dropCalendarTarget?.kind === "cell" &&
                              this.dropCalendarTarget.key === key
                            ) {
                              this.dropCalendarTarget = null;
                            }
                          }}
                          @drop=${(e: DragEvent) => {
                            if (!isFastRow) this.onDropTeamOnCell(e, d.iso, d.label, row.line, row.shift);
                          }}
                          @click=${() => this.handleCellClick(d.iso, row.line, row.shift, dayIdx)}
                        >
                          ${preview?.kind === "add"
                            ? html`
                                <div class="assigned preview-add" style="background:${preview.color};">
                                  <div class="assigned-title">
                                    <span>${preview.name}</span>
                                    <span>+</span>
                                  </div>
                                  <div class="assigned-meta">Släpp för att spara</div>
                                </div>
                              `
                            : a && display
                            ? html`
                                <div
                                  class="assigned ${isMine ? "mine" : ""} ${connectLeft ? "connect-left" : ""} ${connectRight
                                    ? "connect-right"
                                    : ""} ${preview?.kind === "remove" ? "preview-remove" : ""}"
                                  style="background:${display.color};"
                                  title=${tooltip}
                                >
                                  ${!this.readonly && !connectLeft
                                    ? html`
                                        <div
                                          class="resize-handle left"
                                          title="Dra för att sträcka/korta åt vänster"
                                          @pointerdown=${(e: PointerEvent) =>
                                            this.startResizeDrag(e, "left", row.line, row.shift, dayIdx, a)}
                                        ></div>
                                      `
                                    : ""}
                                  <div class="assigned-title">
                                    <span>${display.teamName}</span>
                                    ${isMine
                                      ? html`<span>${faIcon("star")}${!isFastRow && myEntry?.stationRole ? ` ${myEntry.stationRole}` : ""}</span>`
                                      : ""}
                                  </div>
                                  <div class="assigned-meta">
                                    <span>${effective.length} pers</span>
                                    ${overrides?.hasChanges
                                      ? html`<span class="role-tag">${faIcon("penToSquare")} Ändrad</span>`
                                      : ""}
                                  </div>
                                  ${overrides?.hasChanges
                                    ? html`
                                        <div class="override-list">
                                          ${overrides.removedNames.map(
                                            (n) => html`<span class="override-pill removed">− ${n}</span>`
                                          )}
                                          ${overrides.addedMembers.map(
                                            (m) => html`
                                              <span class="override-pill">
                                                + ${m.name}${!isFastRow && m.stationRole ? ` (${m.stationRole})` : ""}
                                              </span>
                                            `
                                          )}
                                          ${overrides.roleChangeCount > 0 &&
                                          overrides.removedNames.length === 0 &&
                                          overrides.addedMembers.length === 0
                                            ? html`<span class="override-pill">${faIcon("penToSquare")} Rollbyte</span>`
                                            : ""}
                                        </div>
                                      `
                                    : ""}
                                  ${!this.readonly && !connectRight
                                    ? html`
                                        <div
                                          class="resize-handle right"
                                          title="Dra för att sträcka/korta åt höger"
                                          @pointerdown=${(e: PointerEvent) =>
                                            this.startResizeDrag(e, "right", row.line, row.shift, dayIdx, a)}
                                        ></div>
                                      `
                                    : ""}
                                </div>
                              `
                            : html`
                                <div
                                  class="cell"
                                  @pointerdown=${(e: PointerEvent) =>
                                    this.startPaintDrag(e, row.line, row.shift, dayIdx, row.fastTeamCode)}
                                ></div>
                              `}
                        </td>
                      `;
                    })}
                  </tr>
                `;
              });
            })()}
          </tbody>
        </table>
      </div>
      `}

      ${this.renderDayModal()}
      ${this.renderCalendarModal()}
    `;
  }
}