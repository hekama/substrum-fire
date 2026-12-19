import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { collection, doc, onSnapshot, query, setDoc, Unsubscribe, where } from "firebase/firestore";
import { db, callFn } from "../firebase";
import { faIcon } from "../utils/icons";

export type BoardLineId = "BACKLOG" | "B01" | "B02" | "P01";
type ProductionLineId = "B01" | "B02" | "P01";

export interface ArticleBankItem {
  banco: string;
  name: string;
  type: string | null;
}

export interface BoardOrder {
  id: string;
  banco: string | null;
  name: string;
  amount: number;
  result?: number;
  line?: BoardLineId;
  type: string | null;
  status?: string;
  Status?: string;
  week?: number | null;
  year?: number | null;
  comment?: string;
  dirty?: boolean;
  lastUpdated?: number;
  last_updated?: string | null;
  Result?: number;
  Amount?: number;
}

interface BoardLines {
  B01: BoardOrder[];
  B02: BoardOrder[];
  P01: BoardOrder[];
  BACKLOG: BoardOrder[];
}

interface WeekOption {
  val: string;
  text: string;
  week: number;
  year: number;
}

type DragPayload =
  | { source: "bank"; article: ArticleBankItem }
  | { source: "board"; fromLine: BoardLineId; orderId: string };

type ModalState =
  | {
      kind: "add";
      article: ArticleBankItem;
      targetLine: BoardLineId;
      insertIndex: number;
      amountK: string;
      comment: string;
      weekVal: string;
    }
  | {
      kind: "amount";
      lineId: BoardLineId;
      orderId: string;
      orderName: string;
      amountK: string;
      weekVal?: string;
    }
  | {
      kind: "comment";
      lineId: BoardLineId;
      orderId: string;
      orderName: string;
      comment: string;
    };

const PROD_LINES: ProductionLineId[] = ["B01", "B02", "P01"];

/** ISO-8601 veckoberäkning (motsvarar MySQL WEEK(..., 3) / YEARWEEK(..., 3)) */
function getMondayOfIsoWeek(year: number, week: number): Date {
  const simple = new Date(Date.UTC(year, 0, 1 + (week - 1) * 7));
  const dow = simple.getUTCDay() || 7;
  if (dow <= 4) simple.setUTCDate(simple.getUTCDate() - dow + 1);
  else simple.setUTCDate(simple.getUTCDate() + 8 - dow);
  return simple;
}

function getIsoWeekFromDate(d: Date): { year: number; week: number } {
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: utc.getUTCFullYear(), week };
}

function getCurrentIsoWeek(): { year: number; week: number } {
  const now = new Date();
  return getIsoWeekFromDate(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
}

function parseAmountK(raw: string): number | null {
  const normalized = raw.trim().replace(",", ".");
  if (!normalized) return null;
  const val = Number.parseFloat(normalized);
  if (Number.isNaN(val) || val < 0) return null;
  return Math.round(val * 1000);
}

function formatK(amount: number | undefined): string {
  const n = (amount ?? 0) / 1000;
  return Number.isInteger(n) ? `${n}k` : `${n.toFixed(1)}k`;
}

@customElement("production-planner")
export class ProductionPlanner extends LitElement {
  /** "full" = hela Produktionsplaneringen, "backlog" = begränsad HK-vy (enbart Artikelbank + Önskad produktion) */
  @property({ type: String }) mode: "full" | "backlog" = "full";

  @state() private loading = true;
  @state() private publishing = false;
  @state() private showCompleted = false;
  @state() private backlogWeekFilter = "ALL";
  @state() private articles: ArticleBankItem[] = [];
  @state() private search = "";
  @state() private lines: BoardLines = { B01: [], B02: [], P01: [], BACKLOG: [] };
  @state() private weekOptions: WeekOption[] = [];
  @state() private selectedWeekYear = "";
  @state() private currentWeekNum = 0;
  @state() private statusBanner: { type: "ok" | "error"; text: string } | null = null;
  @state() private lastPublishedText = "";
  @state() private hasUnpublishedChanges = false;
  @state() private unpublishedDetails: string[] = [];

  @state() private dragging: DragPayload | null = null;
  @state() private dropTargetLine: BoardLineId | null = null;
  @state() private dropBeforeOrderId: string | null = null;
  @state() private modal: ModalState | null = null;

  private unsubLines?: Unsubscribe;
  private unsubBacklog?: Unsubscribe;
  private unsubOrdersWeek?: Unsubscribe;
  private unsubOrdersBacklog?: Unsubscribe;
  private draftLines: Record<ProductionLineId, BoardOrder[]> = { B01: [], B02: [], P01: [] };
  private draftBacklog: BoardOrder[] = [];
  private liveOrdersMap = new Map<string, BoardOrder>();
  private liveWeekOrders: Record<ProductionLineId, BoardOrder[]> = { B01: [], B02: [], P01: [] };
  private liveBacklogOrders: BoardOrder[] = [];
  private loadVersion = 0;

  static styles = css`
    :host {
      display: block;
      color: #0f172a;
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      align-items: center;
      justify-content: space-between;
      background: #fff;
      padding: 0.85rem 1.25rem;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
      margin-bottom: 0.85rem;
    }

    .toolbar-left {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      flex-wrap: wrap;
    }

    .toolbar-right {
      display: flex;
      align-items: center;
      gap: 0.85rem;
      flex-wrap: wrap;
    }

    h2 {
      margin: 0;
      font-size: 1.15rem;
    }

    .env-badge {
      font-size: 0.7rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 0.2rem 0.5rem;
      border-radius: 999px;
      background: #dcfce7;
      color: #166534;
      border: 1px solid #86efac;
    }

    .draft-badge {
      font-size: 0.72rem;
      font-weight: 700;
      padding: 0.2rem 0.55rem;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
    }

    .draft-badge.dirty {
      background: #fef3c7;
      color: #92400e;
      border: 1px solid #fcd34d;
    }

    .draft-badge.live {
      background: #e0f2fe;
      color: #075985;
      border: 1px solid #bae6fd;
    }

    .sync-indicator {
      font-size: 0.78rem;
      color: #64748b;
      font-style: italic;
    }

    .toggle-label {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      font-size: 0.85rem;
      font-weight: 600;
      color: #475569;
      cursor: pointer;
      user-select: none;
    }

    select,
    input[type="text"],
    input[type="search"],
    textarea {
      padding: 0.45rem 0.65rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.88rem;
      font-family: inherit;
    }

    button {
      padding: 0.5rem 0.95rem;
      border: none;
      border-radius: 8px;
      font-weight: 600;
      font-size: 0.88rem;
      cursor: pointer;
      background: #2563eb;
      color: #fff;
      transition: background 0.12s;
    }

    button:hover:not(:disabled) {
      background: #1d4ed8;
    }

    button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    button.secondary {
      background: #475569;
    }

    button.secondary:hover:not(:disabled) {
      background: #334155;
    }

    button.ghost {
      background: #f1f5f9;
      color: #334155;
    }

    button.ghost:hover:not(:disabled) {
      background: #e2e8f0;
    }

    .banner {
      padding: 0.65rem 1rem;
      border-radius: 10px;
      margin-bottom: 0.85rem;
      font-size: 0.88rem;
      font-weight: 600;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .banner.ok {
      background: #dcfce7;
      color: #166534;
      border: 1px solid #bbf7d0;
    }

    .banner.error {
      background: #fee2e2;
      color: #991b1b;
      border: 1px solid #fecaca;
    }

    .board-wrapper {
      display: flex;
      gap: 0.85rem;
      overflow-x: auto;
      padding-bottom: 0.75rem;
      align-items: stretch;
      height: calc(100vh - 175px);
      min-height: 500px;
    }

    .column {
      flex: 1 0 265px;
      min-width: 265px;
      max-width: 340px;
      display: flex;
      flex-direction: column;
      height: 100%;
    }

    .board-wrapper.backlog-only .column {
      max-width: 520px;
    }

    .week-tag.clickable {
      cursor: pointer;
    }

    .col-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.35rem 0.5rem 0.45rem;
      font-size: 0.8rem;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: #334155;
    }

    .col-header.backlog {
      color: #0369a1;
    }

    .col-meta {
      font-size: 0.72rem;
      font-weight: 600;
      color: #64748b;
      text-transform: none;
    }

    .kanban-col {
      background: #e2e8f0;
      border: 2px solid #cbd5e1;
      border-radius: 10px;
      padding: 0.6rem;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
      flex: 1;
      overflow-y: auto;
      transition: border-color 0.12s, background 0.12s;
    }

    .kanban-col.backlog-col {
      border-color: #38bdf8;
      background: #f0f9ff;
    }

    .kanban-col.bank-col {
      background: #fff;
      border: 1px solid #e2e8f0;
      padding: 0;
      overflow: hidden;
      gap: 0;
    }

    .kanban-col.drop-active {
      border-color: #2563eb;
      background: #eff6ff;
    }

    .bank-search {
      padding: 0.6rem;
      border-bottom: 1px solid #e2e8f0;
    }

    .bank-search input {
      width: 100%;
      box-sizing: border-box;
    }

    .bank-list {
      padding: 0.6rem;
      overflow-y: auto;
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
    }

    .card {
      background: #fff;
      border-radius: 8px;
      padding: 0.6rem 0.65rem;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.1);
      border-left: 5px solid #94a3b8;
      position: relative;
      cursor: grab;
      user-select: none;
      transition: transform 0.1s, box-shadow 0.1s, opacity 0.1s;
    }

    .card:hover {
      box-shadow: 0 3px 8px rgba(15, 23, 42, 0.14);
    }

    .card.dragging {
      opacity: 0.45;
    }

    .card.drop-before {
      box-shadow: 0 -3px 0 0 #2563eb, 0 1px 3px rgba(15, 23, 42, 0.1);
    }

    .card.locked {
      cursor: default;
      background: #f8fafc;
      border-top: 1px solid #e2e8f0;
      border-right: 1px solid #e2e8f0;
      border-bottom: 1px solid #e2e8f0;
    }

    .card.type-ALU {
      border-left-color: #64748b;
    }

    .card.type-PET {
      border-left-color: #06b6d4;
    }

    .bank-card {
      padding: 0.5rem 0.6rem;
      font-size: 0.82rem;
    }

    .bank-card .banco {
      color: #2563eb;
      font-weight: 700;
      margin-right: 0.25rem;
    }

    .card-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.4rem;
      margin-bottom: 0.35rem;
    }

    .card-actions {
      display: flex;
      align-items: center;
      gap: 0.35rem;
    }

    .delete-btn {
      background: transparent;
      border: none;
      color: #dc2626;
      opacity: 0.45;
      font-size: 1.1rem;
      line-height: 1;
      padding: 0 0.2rem;
      cursor: pointer;
    }

    .delete-btn:hover {
      opacity: 1;
      background: transparent;
    }

    .lock-icon {
      font-size: 0.8rem;
      color: #64748b;
    }

    .status-badge {
      font-size: 0.65rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 2px 7px;
      border-radius: 4px;
      font-weight: 700;
      display: inline-block;
    }

    .status-planerad {
      background: #e2e8f0;
      color: #334155;
      border: 1px solid #cbd5e1;
    }

    .status-aktiv {
      background: #fef3c7;
      color: #92400e;
      border: 1px solid #fde68a;
    }

    .status-klar {
      background: #dcfce7;
      color: #166534;
      border: 1px solid #bbf7d0;
    }

    .status-stopp {
      background: #fee2e2;
      color: #991b1b;
      border: 1px solid #fecaca;
    }

    .week-tag {
      font-size: 0.66rem;
      padding: 2px 6px;
      border-radius: 4px;
      font-weight: 700;
      border: 1px solid;
    }

    .week-future {
      background: #e0f2fe;
      color: #075985;
      border-color: #bae6fd;
    }

    .week-now {
      background: #fee2e2;
      color: #b91c1c;
      border-color: #fecaca;
    }

    .card-title {
      font-size: 0.84rem;
      font-weight: 700;
      line-height: 1.3;
      margin-bottom: 0.4rem;
      color: #0f172a;
    }

    .card-banco {
      color: #64748b;
      font-weight: 700;
      margin-right: 0.25rem;
      font-size: 0.78rem;
    }

    .comment-area {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      padding: 0.2rem 0.3rem;
      margin: 0 -0.3rem 0.4rem;
      border-radius: 5px;
      cursor: pointer;
      font-size: 0.76rem;
      color: #64748b;
    }

    .comment-area:hover {
      background: #f1f5f9;
    }

    .comment-text {
      color: #334155;
      font-style: italic;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .card-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 0.35rem;
    }

    .result-badge {
      background: #16a34a;
      color: #fff;
      font-size: 0.74rem;
      padding: 2px 7px;
      border-radius: 5px;
      font-weight: 700;
    }

    .amount-badge {
      background: #2563eb;
      color: #fff;
      font-size: 0.75rem;
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 700;
      cursor: pointer;
      border: none;
    }

    .amount-badge.backlog {
      background: #0284c7;
    }

    .amount-badge:hover {
      transform: scale(1.06);
    }

    .empty-hint {
      font-size: 0.78rem;
      color: #64748b;
      text-align: center;
      padding: 1.25rem 0.5rem;
      border: 1px dashed #cbd5e1;
      border-radius: 8px;
    }

    .loading-overlay {
      text-align: center;
      padding: 2rem;
      background: #fff;
      border-radius: 12px;
      color: #475569;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
    }

    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.5);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 200;
    }

    .modal {
      background: #fff;
      border-radius: 12px;
      padding: 1.25rem;
      width: 400px;
      max-width: 92vw;
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.25);
    }

    .modal h3 {
      margin: 0 0 0.75rem;
      font-size: 1.05rem;
    }

    .modal label {
      display: block;
      font-size: 0.82rem;
      font-weight: 600;
      color: #334155;
      margin-bottom: 0.25rem;
    }

    .modal input,
    .modal textarea {
      width: 100%;
      box-sizing: border-box;
      margin-bottom: 0.85rem;
    }

    .modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 0.5rem;
      margin-top: 0.5rem;
    }
  `;

  connectedCallback() {
    super.connectedCallback();
    this.buildWeekOptions();
    this.setupListeners();
  }

  updated(changed: Map<string, any>) {
    if (changed.has("mode") && changed.get("mode") !== undefined && this.weekOptions.length > 0) {
      this.backlogWeekFilter = "ALL";
      void this.setupListeners();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unsubLines?.();
    this.unsubBacklog?.();
    this.unsubOrdersWeek?.();
    this.unsubOrdersBacklog?.();
  }

  private buildWeekOptions() {
    const cur = getCurrentIsoWeek();
    const opts: WeekOption[] = [];
    for (let i = -1; i <= 12; i++) {
      const monday = getMondayOfIsoWeek(cur.year, cur.week);
      monday.setUTCDate(monday.getUTCDate() + i * 7);
      const { year, week } = getIsoWeekFromDate(monday);
      opts.push({
        val: `${year}-${week}`,
        text: `${year} – Vecka ${week}`,
        week,
        year,
      });
    }
    this.weekOptions = opts;
    this.selectedWeekYear = opts[1].val; // innevarande vecka
    this.currentWeekNum = opts[1].week;
  }

  private getStatus(item: BoardOrder): string {
    return item.status || item.Status || "Planerad";
  }

  private getStatusClass(item: BoardOrder): string {
    const s = this.getStatus(item).toLowerCase();
    if (s === "planerad") return "status-planerad";
    if (s === "klar" || s === "utförd" || s === "utford") return "status-klar";
    if (s === "stopp") return "status-stopp";
    return "status-aktiv";
  }

  private isLocked(item: BoardOrder): boolean {
    return this.getStatus(item) !== "Planerad";
  }

  private shouldShow(item: BoardOrder): boolean {
    if (this.showCompleted) return true;
    const s = this.getStatus(item).toLowerCase();
    return s !== "klar" && s !== "utford" && s !== "utförd";
  }

  private get filteredArticles(): ArticleBankItem[] {
    const q = this.search.toLowerCase().trim();
    if (!q) return this.articles;
    return this.articles.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.banco.toLowerCase().includes(q)
    );
  }

  private parseSelectedWeek(): { year: number; week: number } {
    const [y, w] = this.selectedWeekYear.split("-").map(Number);
    return { year: y, week: w };
  }

  private mapLiveOrderDoc(docId: string, d: Record<string, any>): BoardOrder | null {
    const lineRaw = String(d.line ?? d.Line ?? "");
    if (!["B01", "B02", "P01", "BACKLOG"].includes(lineRaw)) return null;
    return {
      id: docId,
      banco: d.bancoArt != null ? String(d.bancoArt) : d.Banco_Art != null ? String(d.Banco_Art) : null,
      name: String(d.name ?? d.Name ?? ""),
      amount: Number(d.amount ?? d.Amount ?? 0),
      result: Number(d.result ?? d.Result ?? 0),
      line: lineRaw as BoardLineId,
      type: d.productType != null ? String(d.productType) : d.Product_Type != null ? String(d.Product_Type) : null,
      status: String(d.status ?? d.Status ?? "Planerad"),
      week: d.week != null ? Number(d.week) : d.Week != null ? Number(d.Week) : null,
      year: d.year != null ? Number(d.year) : d.Year != null ? Number(d.Year) : null,
      comment: String(d.comment ?? d.Comment ?? ""),
      last_updated: typeof d.lastUpdated === "string" ? d.lastUpdated : null,
    };
  }

  private rebuildLiveOrdersMap() {
    this.liveOrdersMap.clear();
    const all = [
      ...this.liveWeekOrders.B01,
      ...this.liveWeekOrders.B02,
      ...this.liveWeekOrders.P01,
      ...this.liveBacklogOrders,
    ];
    for (const o of all) {
      if (o.id) this.liveOrdersMap.set(o.id, o);
    }
  }

  private formatOrderShort(o: BoardOrder): string {
    const label = `${o.banco ?? ""} ${o.name ?? ""}`.trim();
    return label || String(o.id ?? "okänd");
  }

  /** Jämför utkast mot live `orders` och returnerar exakta skillnader (ignorerar skyddade icke-"Planerad"-ordrar som bara finns live) */
  private computeUnpublishedDiffs(): string[] {
    const diffs: string[] = [];
    const linesToCompare: Array<{
      id: BoardLineId;
      draft: BoardOrder[];
      live: BoardOrder[];
      compareWeek: boolean;
    }> = [
      { id: "B01", draft: this.draftLines.B01, live: this.liveWeekOrders.B01, compareWeek: false },
      { id: "B02", draft: this.draftLines.B02, live: this.liveWeekOrders.B02, compareWeek: false },
      { id: "P01", draft: this.draftLines.P01, live: this.liveWeekOrders.P01, compareWeek: false },
      { id: "BACKLOG", draft: this.draftBacklog, live: this.liveBacklogOrders, compareWeek: true },
    ];

    const normWeek = (v: number | null | undefined) => (v == null || v === ("" as any) ? null : Number(v));

    for (const col of linesToCompare) {
      const colLabel = col.id === "BACKLOG" ? "Önskad prod." : col.id;
      const draftById = new Map<string, BoardOrder>();
      const draftOrder: string[] = [];
      for (const o of col.draft) {
        const oid = String(o.id ?? "").trim();
        if (!oid) {
          diffs.push(`Saknar ID i ${colLabel}: ${this.formatOrderShort(o)}`);
          continue;
        }
        draftById.set(oid, o);
        draftOrder.push(oid);
      }

      // Live-ordrar som inte finns i utkastet men har status != "Planerad" (t.ex. historiska Utförda/Pågående)
      // skyddas av publishPlanning och ska därför inte trigga "Opublicerade ändringar".
      const managedLive = col.live.filter((o) => {
        const oid = String(o.id ?? "").trim();
        return draftById.has(oid) || this.getStatus(o) === "Planerad";
      });
      const liveById = new Map<string, BoardOrder>();
      const liveOrder: string[] = [];
      for (const o of managedLive) {
        const oid = String(o.id ?? "").trim();
        liveById.set(oid, o);
        liveOrder.push(oid);
      }

      for (const [oid, d] of draftById) {
        const l = liveById.get(oid);
        if (!l) {
          diffs.push(`Ny i ${colLabel}: ${this.formatOrderShort(d)}`);
          continue;
        }
        const changedFields: string[] = [];
        if (Number(d.amount ?? 0) !== Number(l.amount ?? 0)) changedFields.push("mängd");
        if (String(d.comment ?? "").trim() !== String(l.comment ?? "").trim()) {
          changedFields.push("kommentar");
        }
        if (col.compareWeek) {
          if (normWeek(d.week) !== normWeek(l.week) || normWeek(d.year) !== normWeek(l.year)) {
            changedFields.push("vecka");
          }
        }
        if (changedFields.length > 0) {
          diffs.push(`Ändrad i ${colLabel}: ${this.formatOrderShort(d)} (${changedFields.join(", ")})`);
        }
      }

      for (const [oid, l] of liveById) {
        if (!draftById.has(oid)) {
          diffs.push(`Borttagen i ${colLabel}: ${this.formatOrderShort(l)}`);
        }
      }

      const sharedDraftOrder = draftOrder.filter((id) => liveById.has(id));
      const sharedLiveOrder = liveOrder.filter((id) => draftById.has(id));
      if (
        sharedDraftOrder.length === sharedLiveOrder.length &&
        sharedDraftOrder.some((id, idx) => id !== sharedLiveOrder[idx])
      ) {
        diffs.push(`Ändrad ordning i ${colLabel}`);
      }
    }

    return diffs;
  }

  /** Lägger live status/resultat från `orders` ovanpå utkastet utan att skriva över opublicerad mängd/kommentar/ordning */
  private recomputeViewLines() {
    const overlay = (arr: BoardOrder[]): BoardOrder[] =>
      arr.map((o) => {
        const live = this.liveOrdersMap.get(String(o.id));
        if (!live) return { ...o };
        return {
          ...o,
          status: this.getStatus(live),
          result: Number(live.result ?? o.result ?? 0),
        };
      });

    this.lines = {
      B01: overlay(this.draftLines.B01),
      B02: overlay(this.draftLines.B02),
      P01: overlay(this.draftLines.P01),
      BACKLOG: overlay(this.draftBacklog),
    };

    const diffs = this.computeUnpublishedDiffs();
    this.unpublishedDetails = diffs;
    this.hasUnpublishedChanges = diffs.length > 0;
  }

  private async fetchRemoteData(year: number, week: number) {
    return callFn<{ articles: ArticleBankItem[]; lines: BoardLines }>("getBoardData", {
      week,
      year,
    });
  }

  private async setupListeners(preserveBanner = false) {
    const version = ++this.loadVersion;
    this.loading = true;
    if (!preserveBanner) this.statusBanner = null;
    this.unsubLines?.();
    this.unsubBacklog?.();
    this.unsubOrdersWeek?.();
    this.unsubOrdersBacklog?.();

    const { year, week } = this.parseSelectedWeek();
    this.currentWeekNum = week;

    try {
      const remoteData = await this.fetchRemoteData(year, week);
      if (version !== this.loadVersion) return;

      const initialLive: BoardLines = {
        B01: remoteData.lines?.B01 ?? [],
        B02: remoteData.lines?.B02 ?? [],
        P01: remoteData.lines?.P01 ?? [],
        BACKLOG: remoteData.lines?.BACKLOG ?? [],
      };
      this.articles = remoteData.articles ?? [];
      this.liveWeekOrders = {
        B01: initialLive.B01,
        B02: initialLive.B02,
        P01: initialLive.P01,
      };
      this.liveBacklogOrders = initialLive.BACKLOG;
      this.rebuildLiveOrdersMap();

      // I begränsat läge ("Önskad produktion" för HK) prenumererar vi enbart på global/backlog
      if (this.mode === "backlog") {
        this.unsubBacklog = onSnapshot(doc(db, "global", "backlog"), (snap) => {
          if (version !== this.loadVersion) return;
          if (snap.exists()) {
            this.draftBacklog = ((snap.data().items as BoardOrder[]) ?? []).map((o) => ({ ...o }));
          } else {
            this.draftBacklog = initialLive.BACKLOG.map((o) => ({ ...o }));
            void setDoc(doc(db, "global", "backlog"), { items: this.draftBacklog });
          }
          this.recomputeViewLines();
          this.loading = false;
        });
        return;
      }

      // 1. Realtidslyssning på live publicerade ordrar för veckan (för live status/utfall & diff-indikator)
      this.unsubOrdersWeek = onSnapshot(
        query(collection(db, "orders"), where("week", "==", week)),
        (snap) => {
          if (version !== this.loadVersion) return;
          const byLine: Record<ProductionLineId, Array<{ sortOrder: number; o: BoardOrder }>> = {
            B01: [],
            B02: [],
            P01: [],
          };
          for (const docSnap of snap.docs) {
            const d = docSnap.data();
            const docYear = Number(d.year ?? d.Year ?? 0);
            const docLine = String(d.line ?? d.Line ?? "");
            if (docYear !== year || !PROD_LINES.includes(docLine as ProductionLineId)) continue;
            const mapped = this.mapLiveOrderDoc(docSnap.id, d);
            if (!mapped) continue;
            byLine[docLine as ProductionLineId].push({
              sortOrder: Number(d.sortOrder ?? d.sort_order ?? 9999),
              o: mapped,
            });
          }
          const sortArr = (arr: Array<{ sortOrder: number; o: BoardOrder }>) =>
            arr.sort((a, b) => a.sortOrder - b.sortOrder || a.o.id.localeCompare(b.o.id)).map((x) => x.o);
          this.liveWeekOrders = {
            B01: sortArr(byLine.B01),
            B02: sortArr(byLine.B02),
            P01: sortArr(byLine.P01),
          };
          this.rebuildLiveOrdersMap();
          this.recomputeViewLines();
        },
        (err) => {
          console.error("Realtidsfel på orders (vecka):", err);
        }
      );

      // 2. Realtidslyssning på live publicerad backlog
      this.unsubOrdersBacklog = onSnapshot(
        query(collection(db, "orders"), where("line", "==", "BACKLOG")),
        (snap) => {
          if (version !== this.loadVersion) return;
          const arr: Array<{ sortOrder: number; o: BoardOrder }> = [];
          for (const docSnap of snap.docs) {
            const d = docSnap.data();
            const mapped = this.mapLiveOrderDoc(docSnap.id, d);
            if (!mapped) continue;
            arr.push({
              sortOrder: Number(d.sortOrder ?? d.sort_order ?? 9999),
              o: mapped,
            });
          }
          arr.sort((a, b) => a.sortOrder - b.sortOrder || a.o.id.localeCompare(b.o.id));
          this.liveBacklogOrders = arr.map((x) => x.o);
          this.rebuildLiveOrdersMap();
          this.recomputeViewLines();
        },
        (err) => {
          console.error("Realtidsfel på orders (BACKLOG):", err);
        }
      );

      // 3. Realtidslyssning på delat utkast för BACKLOG (syns direkt för alla behöriga planerare)
      this.unsubBacklog = onSnapshot(
        doc(db, "global", "backlog"),
        (snap) => {
          if (version !== this.loadVersion) return;
          if (snap.exists()) {
            this.draftBacklog = ((snap.data().items as BoardOrder[]) ?? []).map((o) => ({ ...o }));
          } else {
            this.draftBacklog = initialLive.BACKLOG.map((o) => ({ ...o }));
            void setDoc(doc(db, "global", "backlog"), { items: this.draftBacklog });
          }
          this.recomputeViewLines();
        },
        (err) => {
          console.error("Realtidsfel på global/backlog:", err);
        }
      );

      // 4. Realtidslyssning på delat utkast för veckan (syns direkt för alla behöriga planerare)
      this.unsubLines = onSnapshot(
        doc(db, "planering", this.selectedWeekYear),
        (snap) => {
          if (version !== this.loadVersion) return;
          if (snap.exists()) {
            const data = snap.data();
            if (data.lastPublishedAt?.toDate) {
              const dt = data.lastPublishedAt.toDate() as Date;
              this.lastPublishedText = `Senast publicerad ${dt.toLocaleString("sv-SE", {
                dateStyle: "short",
                timeStyle: "short",
              })}${data.lastPublishedBy ? ` av ${data.lastPublishedBy}` : ""}`;
            } else {
              this.lastPublishedText = "";
            }
            const fsLines = data.lines ?? {};
            this.draftLines = {
              B01: ((fsLines.B01 as BoardOrder[]) ?? []).map((o) => ({ ...o })),
              B02: ((fsLines.B02 as BoardOrder[]) ?? []).map((o) => ({ ...o })),
              P01: ((fsLines.P01 as BoardOrder[]) ?? []).map((o) => ({ ...o })),
            };
          } else {
            this.lastPublishedText = "";
            this.draftLines = {
              B01: initialLive.B01.map((o) => ({ ...o })),
              B02: initialLive.B02.map((o) => ({ ...o })),
              P01: initialLive.P01.map((o) => ({ ...o })),
            };
            this.recomputeViewLines();
            void this.saveLinesToFirestore();
          }
          this.recomputeViewLines();
          this.loading = false;
        },
        (err) => {
          console.error("Realtidsfel på planering:", err);
          this.loading = false;
        }
      );
    } catch (err: any) {
      if (version !== this.loadVersion) return;
      console.error("Setup error i production-planner:", err);
      this.statusBanner = {
        type: "error",
        text: err?.message ?? "Kunde inte hämta planeringsdata från Firestore.",
      };
      this.loading = false;
    }
  }

  private async saveLinesToFirestore() {
    this.draftLines = {
      B01: this.lines.B01.map((o) => ({ ...o, dirty: false })),
      B02: this.lines.B02.map((o) => ({ ...o, dirty: false })),
      P01: this.lines.P01.map((o) => ({ ...o, dirty: false })),
    };
    this.recomputeViewLines();
    try {
      await setDoc(
        doc(db, "planering", this.selectedWeekYear),
        {
          lines: {
            B01: this.draftLines.B01,
            B02: this.draftLines.B02,
            P01: this.draftLines.P01,
          },
          updatedAt: Date.now(),
        },
        { merge: true }
      );
    } catch (err: any) {
      console.error("Kunde inte spara planering i Firestore:", err);
      this.statusBanner = {
        type: "error",
        text: err?.message ?? "Kunde inte spara ändringen i Firestore.",
      };
    }
  }

  private async saveBacklogToFirestore() {
    this.draftBacklog = this.lines.BACKLOG.map((o) => ({ ...o, dirty: false }));
    this.recomputeViewLines();
    try {
      await setDoc(doc(db, "global", "backlog"), {
        items: this.draftBacklog,
        updatedAt: Date.now(),
      });
    } catch (err: any) {
      console.error("Kunde inte spara backlog i Firestore:", err);
      this.statusBanner = {
        type: "error",
        text: err?.message ?? "Kunde inte spara backlog i Firestore.",
      };
    }
  }

  private async persistColumns(touched: BoardLineId[]) {
    const tasks: Promise<void>[] = [];
    if (touched.some((l) => l !== "BACKLOG")) tasks.push(this.saveLinesToFirestore());
    if (touched.includes("BACKLOG")) tasks.push(this.saveBacklogToFirestore());
    await Promise.all(tasks);
  }

  // --- DRAG & DROP ---

  private onDragStartBank(e: DragEvent, article: ArticleBankItem) {
    this.dragging = { source: "bank", article };
    e.dataTransfer?.setData("text/plain", article.banco);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
  }

  private onDragStartCard(e: DragEvent, fromLine: BoardLineId, order: BoardOrder) {
    if (this.isLocked(order)) {
      e.preventDefault();
      return;
    }
    this.dragging = { source: "board", fromLine, orderId: order.id };
    e.dataTransfer?.setData("text/plain", order.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }

  private onDragEnd() {
    this.dragging = null;
    this.dropTargetLine = null;
    this.dropBeforeOrderId = null;
  }

  private onDragOverColumn(e: DragEvent, lineId: BoardLineId) {
    if (!this.dragging) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = this.dragging.source === "bank" ? "copy" : "move";
    }
    if (this.dropTargetLine !== lineId) {
      this.dropTargetLine = lineId;
    }
  }

  private onDragOverCard(e: DragEvent, lineId: BoardLineId, orderId: string) {
    if (!this.dragging) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = this.dragging.source === "bank" ? "copy" : "move";
    }
    this.dropTargetLine = lineId;
    this.dropBeforeOrderId = orderId;
  }

  private async onDropOnColumn(e: DragEvent, targetLine: BoardLineId, beforeOrderId: string | null = null) {
    e.preventDefault();
    e.stopPropagation();

    const drag = this.dragging;
    this.onDragEnd();
    if (!drag) return;

    const targetList = this.lines[targetLine];
    const insertIndex = beforeOrderId
      ? Math.max(0, targetList.findIndex((o) => o.id === beforeOrderId))
      : targetList.length;

    if (drag.source === "bank") {
      const defaultWeekVal =
        this.mode === "backlog" && this.backlogWeekFilter !== "ALL"
          ? this.backlogWeekFilter
          : this.selectedWeekYear;
      this.modal = {
        kind: "add",
        article: drag.article,
        targetLine,
        insertIndex,
        amountK: "34",
        comment: "",
        weekVal: defaultWeekVal,
      };
      return;
    }

    // Flytta befintligt kort
    const { fromLine, orderId } = drag;
    const sourceList = [...this.lines[fromLine]];
    const sourceIdx = sourceList.findIndex((o) => o.id === orderId);
    if (sourceIdx === -1) return;

    const [moved] = sourceList.splice(sourceIdx, 1);
    if (this.isLocked(moved)) return;

    const { year, week } = this.parseSelectedWeek();

    if (fromLine === targetLine) {
      const adjustedIndex =
        beforeOrderId === null
          ? sourceList.length
          : Math.max(0, sourceList.findIndex((o) => o.id === beforeOrderId));
      sourceList.splice(adjustedIndex === -1 ? sourceList.length : adjustedIndex, 0, moved);
      this.lines = { ...this.lines, [targetLine]: sourceList };
      await this.persistColumns([targetLine]);
      return;
    }

    const updatedOrder: BoardOrder = {
      ...moved,
      line: targetLine,
      week: targetLine === "BACKLOG" ? moved.week ?? week : week,
      year: targetLine === "BACKLOG" ? moved.year ?? year : year,
      lastUpdated: Date.now(),
    };

    const destList = [...this.lines[targetLine]];
    const destIdx =
      beforeOrderId === null
        ? destList.length
        : Math.max(0, destList.findIndex((o) => o.id === beforeOrderId));
    destList.splice(destIdx === -1 ? destList.length : destIdx, 0, updatedOrder);

    this.lines = {
      ...this.lines,
      [fromLine]: sourceList,
      [targetLine]: destList,
    };
    await this.persistColumns([fromLine, targetLine]);
  }

  // --- KORTÅTGÄRDER & MODALER ---

  private async handleDeleteOrder(lineId: BoardLineId, order: BoardOrder) {
    if (this.isLocked(order)) return;
    if (!confirm(`Radera ${order.banco ?? ""} ${order.name}?`)) return;
    this.lines = {
      ...this.lines,
      [lineId]: this.lines[lineId].filter((o) => o.id !== order.id),
    };
    await this.persistColumns([lineId]);
  }

  private openAmountModal(lineId: BoardLineId, order: BoardOrder) {
    const weekVal =
      lineId === "BACKLOG" && order.year && order.week
        ? `${order.year}-${order.week}`
        : this.selectedWeekYear;
    this.modal = {
      kind: "amount",
      lineId,
      orderId: order.id,
      orderName: `${order.banco ?? ""} ${order.name}`.trim(),
      amountK: String((order.amount ?? 0) / 1000),
      ...(lineId === "BACKLOG" ? { weekVal } : {}),
    };
  }

  private openCommentModal(lineId: BoardLineId, order: BoardOrder) {
    this.modal = {
      kind: "comment",
      lineId,
      orderId: order.id,
      orderName: `${order.banco ?? ""} ${order.name}`.trim(),
      comment: order.comment ?? "",
    };
  }

  private async submitModal(e: Event) {
    e.preventDefault();
    const m = this.modal;
    if (!m) return;

    if (m.kind === "add") {
      const amount = parseAmountK(m.amountK);
      if (amount === null) return;
      const [wy, ww] = (m.weekVal || this.selectedWeekYear).split("-").map(Number);
      const fallback = this.parseSelectedWeek();
      const year = Number.isFinite(wy) ? wy : fallback.year;
      const week = Number.isFinite(ww) ? ww : fallback.week;
      const uniqueId = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const newOrder: BoardOrder = {
        id: uniqueId,
        banco: m.article.banco,
        name: m.article.name,
        type: m.article.type,
        amount,
        result: 0,
        line: m.targetLine,
        status: "Planerad",
        week,
        year,
        comment: m.comment.trim(),
        lastUpdated: Date.now(),
      };
      const destList = [...this.lines[m.targetLine]];
      destList.splice(Math.min(m.insertIndex, destList.length), 0, newOrder);
      this.lines = { ...this.lines, [m.targetLine]: destList };
      this.modal = null;
      await this.persistColumns([m.targetLine]);
      return;
    }

    if (m.kind === "amount") {
      const amount = parseAmountK(m.amountK);
      if (amount === null) return;
      const weekPatch =
        m.lineId === "BACKLOG" && m.weekVal
          ? (() => {
              const [wy, ww] = m.weekVal.split("-").map(Number);
              return Number.isFinite(wy) && Number.isFinite(ww)
                ? { year: wy, week: ww }
                : {};
            })()
          : {};
      this.lines = {
        ...this.lines,
        [m.lineId]: this.lines[m.lineId].map((o) =>
          o.id === m.orderId
            ? { ...o, amount, ...weekPatch, dirty: true, lastUpdated: Date.now() }
            : o
        ),
      };
      this.modal = null;
      await this.persistColumns([m.lineId]);
      return;
    }

    if (m.kind === "comment") {
      const nextComment = m.comment.trim();
      this.lines = {
        ...this.lines,
        [m.lineId]: this.lines[m.lineId].map((o) =>
          o.id === m.orderId
            ? { ...o, comment: nextComment, dirty: true, lastUpdated: Date.now() }
            : o
        ),
      };
      this.modal = null;
      await this.persistColumns([m.lineId]);
    }
  }

  private async handlePublish() {
    this.publishing = true;
    this.statusBanner = null;
    try {
      const { year, week } = this.parseSelectedWeek();
      const res = await callFn<{ success: boolean; savedCount: number; deletedCount?: number }>(
        "publishPlanning",
        {
          year,
          week,
          lines: {
            B01: this.draftLines.B01,
            B02: this.draftLines.B02,
            P01: this.draftLines.P01,
            BACKLOG: this.draftBacklog,
          },
        }
      );

      this.statusBanner = {
        type: "ok",
        text: `Publicerade vecka ${week} (${res.savedCount} ordrar${
          res.deletedCount ? `, tog bort ${res.deletedCount}` : ""
        }) – live för operatörerna nu.`,
      };
    } catch (err: any) {
      this.statusBanner = {
        type: "error",
        text: err?.message ?? "Kunde inte publicera planeringen.",
      };
    } finally {
      this.publishing = false;
    }
  }

  private handleWeekChange(e: Event) {
    this.selectedWeekYear = (e.target as HTMLSelectElement).value;
    this.setupListeners();
  }

  private renderOrderCard(lineId: BoardLineId, order: BoardOrder) {
    const locked = this.isLocked(order);
    const isBacklog = lineId === "BACKLOG";
    const isDragging = this.dragging?.source === "board" && this.dragging.orderId === order.id;
    const isDropBefore = this.dropTargetLine === lineId && this.dropBeforeOrderId === order.id;
    const typeClass = order.type ? `type-${order.type}` : "";

    return html`
      <div
        class="card ${typeClass} ${locked ? "locked" : ""} ${isDragging ? "dragging" : ""} ${isDropBefore
          ? "drop-before"
          : ""}"
        draggable=${locked ? "false" : "true"}
        @dragstart=${(e: DragEvent) => this.onDragStartCard(e, lineId, order)}
        @dragend=${this.onDragEnd}
        @dragover=${(e: DragEvent) => this.onDragOverCard(e, lineId, order.id)}
        @drop=${(e: DragEvent) => this.onDropOnColumn(e, lineId, order.id)}
      >
        <div class="card-top">
          ${isBacklog
            ? html`
                <span class="card-banco">${order.banco ?? ""}</span>
                <div class="card-actions">
                  ${order.week
                    ? html`
                        <span
                          class="week-tag clickable ${order.week > this.currentWeekNum ? "week-future" : "week-now"}"
                          title="Klicka för att ändra mängd / önskad vecka"
                          @click=${(e: Event) => {
                            e.stopPropagation();
                            this.openAmountModal(lineId, order);
                          }}
                        >
                          V.${order.week}
                        </span>
                      `
                    : ""}
                  ${!locked
                    ? html`
                        <button
                          class="delete-btn"
                          title="Radera order"
                          @click=${(e: Event) => {
                            e.stopPropagation();
                            this.handleDeleteOrder(lineId, order);
                          }}
                        >
                          &times;
                        </button>
                      `
                    : html`<span class="lock-icon" title="Låst (${this.getStatus(order)})">${faIcon("lock")}</span>`}
                </div>
              `
            : html`
                <span class="status-badge ${this.getStatusClass(order)}">${this.getStatus(order)}</span>
                <div class="card-actions">
                  ${locked
                    ? html`<span class="lock-icon" title="Låst (${this.getStatus(order)})">${faIcon("lock")}</span>`
                    : html`
                        <button
                          class="delete-btn"
                          title="Radera order"
                          @click=${(e: Event) => {
                            e.stopPropagation();
                            this.handleDeleteOrder(lineId, order);
                          }}
                        >
                          &times;
                        </button>
                      `}
                </div>
              `}
        </div>

        <div class="card-title">
          ${!isBacklog && order.banco ? html`<span class="card-banco">${order.banco}</span>` : ""}
          ${order.name}
        </div>

        <div
          class="comment-area"
          title="Klicka för att ändra kommentar"
          @click=${() => this.openCommentModal(lineId, order)}
        >
          <span>${order.comment ? faIcon("comment") : faIcon("plus")}</span>
          ${order.comment
            ? html`<span class="comment-text">${order.comment}</span>`
            : html`<span>kommentar</span>`}
        </div>

        <div class="card-footer">
          <div>
            ${order.result
              ? html`<span class="result-badge" title="Producerat">${formatK(order.result)}</span>`
              : ""}
          </div>
          <button
            class="amount-badge ${isBacklog ? "backlog" : ""}"
            title="Ändra planerat antal"
            @click=${() => this.openAmountModal(lineId, order)}
          >
            ${formatK(order.amount)}
          </button>
        </div>
      </div>
    `;
  }

  private renderColumn(lineId: BoardLineId, title: string) {
    const visibleOrders = this.lines[lineId].filter((o) => {
      if (!this.shouldShow(o)) return false;
      if (
        this.mode === "backlog" &&
        lineId === "BACKLOG" &&
        this.backlogWeekFilter !== "ALL"
      ) {
        return `${o.year ?? ""}-${o.week ?? ""}` === this.backlogWeekFilter;
      }
      return true;
    });
    const totalAmount = visibleOrders.reduce((sum, o) => sum + Number(o.amount ?? 0), 0);
    const isDropActive = this.dropTargetLine === lineId;

    return html`
      <section class="column">
        <div class="col-header ${lineId === "BACKLOG" ? "backlog" : ""}">
          <span>${title}</span>
          <span class="col-meta">${visibleOrders.length} st · ${formatK(totalAmount)}</span>
        </div>
        <div
          class="kanban-col ${lineId === "BACKLOG" ? "backlog-col" : ""} ${isDropActive ? "drop-active" : ""}"
          @dragover=${(e: DragEvent) => this.onDragOverColumn(e, lineId)}
          @dragleave=${(e: DragEvent) => {
            if (e.currentTarget === e.target) {
              this.dropTargetLine = null;
              this.dropBeforeOrderId = null;
            }
          }}
          @drop=${(e: DragEvent) => this.onDropOnColumn(e, lineId, null)}
        >
          ${visibleOrders.length === 0
            ? html`<div class="empty-hint">Dra artiklar eller ordrar hit</div>`
            : visibleOrders.map((order) => this.renderOrderCard(lineId, order))}
        </div>
      </section>
    `;
  }

  private renderModal() {
    const m = this.modal;
    if (!m) return "";

    return html`
      <div class="modal-backdrop" @click=${() => (this.modal = null)}>
        <div class="modal" @click=${(e: Event) => e.stopPropagation()}>
          <form @submit=${this.submitModal}>
            ${m.kind === "add"
              ? html`
                  <h3>Lägg till i ${m.targetLine === "BACKLOG" ? "Önskad produktion" : m.targetLine}</h3>
                  <p style="margin:0 0 0.75rem;font-size:0.86rem;color:#475569;">
                    <strong>${m.article.banco}</strong> ${m.article.name}
                  </p>
                  ${m.targetLine === "BACKLOG"
                    ? html`
                        <label for="add-week">Önskad vecka</label>
                        <select
                          id="add-week"
                          style="width:100%;box-sizing:border-box;margin-bottom:0.85rem;"
                          .value=${m.weekVal}
                          @change=${(e: Event) =>
                            (this.modal = { ...m, weekVal: (e.target as HTMLSelectElement).value })}
                        >
                          ${this.weekOptions.map(
                            (w) =>
                              html`<option value=${w.val} ?selected=${w.val === m.weekVal}>
                                ${w.text}
                              </option>`
                          )}
                        </select>
                      `
                    : ""}
                  <label for="add-amount">Planerat antal (tusental / k)</label>
                  <input
                    id="add-amount"
                    type="text"
                    autofocus
                    .value=${m.amountK}
                    @input=${(e: Event) =>
                      (this.modal = { ...m, amountK: (e.target as HTMLInputElement).value })}
                  />
                  <label for="add-comment">Kommentar (valfritt)</label>
                  <input
                    id="add-comment"
                    type="text"
                    placeholder="T.ex. kör före sortbyte..."
                    .value=${m.comment}
                    @input=${(e: Event) =>
                      (this.modal = { ...m, comment: (e.target as HTMLInputElement).value })}
                  />
                `
              : m.kind === "amount"
              ? html`
                  <h3>${m.lineId === "BACKLOG" ? "Ändra mängd & önskad vecka" : "Ändra planerad mängd"}</h3>
                  <p style="margin:0 0 0.75rem;font-size:0.86rem;color:#475569;">${m.orderName}</p>
                  ${m.lineId === "BACKLOG"
                    ? html`
                        <label for="edit-week">Önskad vecka</label>
                        <select
                          id="edit-week"
                          style="width:100%;box-sizing:border-box;margin-bottom:0.85rem;"
                          .value=${m.weekVal ?? this.selectedWeekYear}
                          @change=${(e: Event) =>
                            (this.modal = { ...m, weekVal: (e.target as HTMLSelectElement).value })}
                        >
                          ${this.weekOptions.map(
                            (w) =>
                              html`<option
                                value=${w.val}
                                ?selected=${w.val === (m.weekVal ?? this.selectedWeekYear)}
                              >
                                ${w.text}
                              </option>`
                          )}
                        </select>
                      `
                    : ""}
                  <label for="edit-amount">Antal (tusental / k)</label>
                  <input
                    id="edit-amount"
                    type="text"
                    autofocus
                    .value=${m.amountK}
                    @input=${(e: Event) =>
                      (this.modal = { ...m, amountK: (e.target as HTMLInputElement).value })}
                  />
                `
              : html`
                  <h3>Kommentar</h3>
                  <p style="margin:0 0 0.75rem;font-size:0.86rem;color:#475569;">${m.orderName}</p>
                  <label for="edit-comment">Anteckning för produktion</label>
                  <textarea
                    id="edit-comment"
                    rows="3"
                    autofocus
                    .value=${m.comment}
                    @input=${(e: Event) =>
                      (this.modal = { ...m, comment: (e.target as HTMLTextAreaElement).value })}
                  ></textarea>
                `}

            <div class="modal-actions">
              <button type="button" class="ghost" @click=${() => (this.modal = null)}>Avbryt</button>
              <button type="submit">Spara</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  render() {
    const isBacklogOnly = this.mode === "backlog";
    return html`
      <div class="toolbar">
        <div class="toolbar-left">
          <h2>
            ${isBacklogOnly
              ? html`${faIcon("star")} Önskad produktion`
              : html`${faIcon("clipboardList")} Produktionsplanering`}
          </h2>
          <span class="env-badge">${isBacklogOnly ? "Firestore · backlog" : "Firestore · orders"}</span>
          ${isBacklogOnly
            ? html`<span class="sync-indicator">Delas i realtid med Produktionsplanering</span>`
            : this.lastPublishedText
            ? html`<span class="sync-indicator">${this.lastPublishedText}</span>`
            : ""}
        </div>

        <div class="toolbar-right">
          ${isBacklogOnly
            ? html`
                <select
                  .value=${this.backlogWeekFilter}
                  @change=${(e: Event) =>
                    (this.backlogWeekFilter = (e.target as HTMLSelectElement).value)}
                >
                  <option value="ALL" ?selected=${this.backlogWeekFilter === "ALL"}>
                    Alla veckor
                  </option>
                  ${this.weekOptions.map(
                    (w) =>
                      html`<option value=${w.val} ?selected=${w.val === this.backlogWeekFilter}>
                        ${w.text}
                      </option>`
                  )}
                </select>
              `
            : html`
                ${this.hasUnpublishedChanges
                  ? html`<span
                      class="draft-badge dirty"
                      title=${this.unpublishedDetails.length > 0
                        ? [
                            "Opublicerade ändringar (klicka Publicera för att skicka ut):",
                            ...this.unpublishedDetails.slice(0, 8),
                            ...(this.unpublishedDetails.length > 8
                              ? [`... (+${this.unpublishedDetails.length - 8} till)`]
                              : []),
                          ].join("\n")
                        : "Utkastet delas i realtid mellan planerare – klicka Publicera för att skicka ut till operatörerna."}
                    >
                      ${faIcon("clock")} Opublicerade ändringar
                    </span>`
                  : html`<span class="draft-badge live" title="Utkastet matchar live orders för operatörerna.">
                      ${faIcon("circleCheck")} Live
                    </span>`}

                <label class="toggle-label">
                  <input
                    type="checkbox"
                    .checked=${this.showCompleted}
                    @change=${(e: Event) => (this.showCompleted = (e.target as HTMLInputElement).checked)}
                  />
                  Visa utförda
                </label>

                <select .value=${this.selectedWeekYear} @change=${this.handleWeekChange}>
                  ${this.weekOptions.map(
                    (w) =>
                      html`<option value=${w.val} ?selected=${w.val === this.selectedWeekYear}>
                        ${w.text}
                      </option>`
                  )}
                </select>

                <button ?disabled=${this.loading || this.publishing} @click=${this.handlePublish}>
                  ${this.publishing ? "Publicerar..." : "Publicera"}
                </button>
              `}
        </div>
      </div>

      ${this.statusBanner
        ? html`
            <div class="banner ${this.statusBanner.type}">
              <span>${this.statusBanner.text}</span>
              <button class="ghost" style="padding:0.2rem 0.55rem;" @click=${() => (this.statusBanner = null)}>
                ${faIcon("xmark")}
              </button>
            </div>
          `
        : ""}

      ${this.loading
        ? html`<div class="loading-overlay">
            ${isBacklogOnly
              ? "Laddar artikelbank och önskad produktion..."
              : "Laddar artikelbank och veckoplanering..."}
          </div>`
        : html`
            <div class="board-wrapper ${isBacklogOnly ? "backlog-only" : ""}">
              <section class="column">
                <div class="col-header">
                  <span>Artikelbank</span>
                  <span class="col-meta">${this.filteredArticles.length} st</span>
                </div>
                <div class="kanban-col bank-col">
                  <div class="bank-search">
                    <input
                      type="search"
                      placeholder="Sök artikel eller Banco-nr..."
                      .value=${this.search}
                      @input=${(e: Event) => (this.search = (e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="bank-list">
                    ${this.filteredArticles.map(
                      (art) => html`
                        <div
                          class="card bank-card ${art.type ? `type-${art.type}` : ""}"
                          draggable="true"
                          @dragstart=${(e: DragEvent) => this.onDragStartBank(e, art)}
                          @dragend=${this.onDragEnd}
                        >
                          <span class="banco">${art.banco}</span>
                          <span>${art.name}</span>
                        </div>
                      `
                    )}
                  </div>
                </div>
              </section>

              ${this.renderColumn("BACKLOG", "Önskad produktion")}
              ${isBacklogOnly
                ? ""
                : html`
                    ${this.renderColumn("B01", "B01 (Aluburk 1)")}
                    ${this.renderColumn("B02", "B02 (Aluburk 2)")}
                    ${this.renderColumn("P01", "P01 (PET 1)")}
                  `}
            </div>
          `}

      ${this.renderModal()}
    `;
  }
}
