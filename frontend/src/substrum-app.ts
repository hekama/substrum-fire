import { LitElement, html, css } from "lit";
import { customElement, state } from "lit/decorators.js";
import { onAuthStateChanged, User } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  Unsubscribe,
  where,
} from "firebase/firestore";
import { auth, db, loginWithGoogle, logout, callFn } from "./firebase";
import "./views/staff-planner";
import "./views/production-planner";
import "./views/kva-report";
import "./views/tappnings-rapport";
import "./views/kartongvikare-report";
import "./views/reports-archive";
import "./views/mobile-operator";
import "./views/pack-operator";
import "./views/article-manager";
import "./views/operator/bom-info-modal";
import type { BomModalInput } from "./views/operator/bom-info-modal";
import { faIcon } from "./utils/icons";
import {
  applyThemePreference,
  loadThemePreference,
  ThemePreference,
} from "./utils/theme";

type AppTab =
  | "batchlog"
  | "operator"
  | "packlog"
  | "pack_form"
  | "wishlist"
  | "prod_plan"
  | "staff_plan"
  | "articles"
  | "schedule"
  | "reports"
  | "qa_reports";

interface PlannedOrder {
  id: string;
  Banco_Art: string | null;
  Name: string;
  comment?: string | null;
  Amount?: number | null;
  Result?: number | null;
  Line: string;
  Product_Type?: string | null;
  Week?: number | null;
  Status?: string | null;
}

interface RecentBatchSummary {
  id: string;
  batchId: string;
  bancoArt?: string | null;
  name: string;
  date: string;
  shift: string;
  finished?: boolean;
  createdAtMs: number;
}

@customElement("substrum-app")
export class SubstrumApp extends LitElement {
  @state() private user: User | null = null;
  @state() private userRole: string | null = null;
  @state() private activeTab: AppTab = "batchlog";
  @state() private selectedLine: "B01" | "B02" | "P01" = "B01";
  @state() private lineState: Record<string, any> | null = null;
  @state() private authChecked = false;
  @state() private busy = false;
  @state() private errorMsg = "";

  // Operatörsvy: Steg 2 & 3 (Orderval, Batchstart, Avslut & KVA-03-01)
  @state() private lineOrders: PlannedOrder[] = [];
  @state() private ordersWeek: number | null = null;
  @state() private loadingOrders = false;
  @state() private selectedOrder: PlannedOrder | null = null;
  @state() private manualBancoArt = "";
  @state() private manualName = "";
  @state() private batchCodeInput = "";
  @state() private lidBatchInput = "";
  @state() private startCountInput = "0";
  @state() private showFinishModal = false;
  @state() private finishResultInput = "";
  @state() private finishStopCountInput = "";
  @state() private finishOrderDone = true;
  @state() private finishCommentInput = "";
  @state() private recentBatches: RecentBatchSummary[] = [];
  @state() private viewingArchiveBatchId: string | null = null;
  @state() private operatorSubTab: "drift" | "shift_report" = "drift";
  @state() private confirmingEndShift = false;
  @state() private bomModalTarget: BomModalInput | null = null;
  @state() private allowManualOrder = false;
  @state() private menuOpen = false;
  @state() private settingsOpen = false;
  @state() private themePref: ThemePreference = loadThemePreference();
  @state() private resolvedTheme: "light" | "dark" = "light";
  @state() private migrationBusy = false;
  @state() private migrationIncludeHistory = true;
  @state() private migrationError = "";
  @state() private migrationResult: any = null;
  @state() private migrationCopied = false;
  @state() private installPromptReady = false;
  @state() private isStandalone = false;
  private deferredInstallPrompt: any = null;
  private onBeforeInstallPrompt = (e: Event) => {
    e.preventDefault();
    this.deferredInstallPrompt = e;
    this.installPromptReady = true;
  };
  private onAppInstalled = () => {
    this.deferredInstallPrompt = null;
    this.installPromptReady = false;
    this.isStandalone = true;
  };

  private unsubLine?: Unsubscribe;
  private unsubPlanning?: Unsubscribe;
  private themeMq?: MediaQueryList;
  private onThemeMqChange = () => {
    if (this.themePref === "system") {
      this.resolvedTheme = applyThemePreference("system", this);
    }
  };
  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (this.settingsOpen) this.settingsOpen = false;
      else if (this.menuOpen) this.menuOpen = false;
    }
  };

  static styles = css`
    :host {
      display: block; font-family: system-ui, -apple-system, sans-serif;
      background: #f4f6f8; min-height: 100vh; color: #1a1f36;
      transition: background 0.18s ease, color 0.18s ease;
    }
    :host([data-theme="dark"]) {
      background: #0b1120;
      color: #f1f5f9;
    }
    :host([data-theme="dark"]) .card,
    :host([data-theme="dark"]) .active-batch-bar,
    :host([data-theme="dark"]) .modal {
      background: #131c2e;
      color: #f1f5f9;
      border: 1px solid #2c3b55;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
    }
    :host([data-theme="dark"]) .order-card {
      background: #0f172a;
      border-color: #2c3b55;
      color: #f1f5f9;
    }
    :host([data-theme="dark"]) .order-card.next-up,
    :host([data-theme="dark"]) .order-card.selected {
      background: rgba(56, 189, 248, 0.14);
      border-color: #38bdf8;
    }
    :host([data-theme="dark"]) .order-card.locked {
      background: #0f172a;
      border-color: #1e293b;
    }
    :host([data-theme="dark"]) input,
    :host([data-theme="dark"]) select {
      background: #0f172a;
      color: #f1f5f9;
      border-color: #2c3b55;
    }
    :host([data-theme="dark"]) .field label { color: #cbd5e1; }
    :host([data-theme="dark"]) .subtabs { background: #1e293b; }
    :host([data-theme="dark"]) .subtabs button { color: #94a3b8; }
    :host([data-theme="dark"]) .subtabs button.active { background: #334155; color: #f8fafc; }
    :host([data-theme="dark"]) .archive-pill {
      background: #0f172a;
      color: #e2e8f0;
      border-color: #2c3b55;
    }
    :host([data-theme="dark"]) .archive-pill:hover { background: #1e293b; }
    :host([data-theme="dark"]) .step { background: #1e293b; color: #94a3b8; }
    :host([data-theme="dark"]) .step.current { background: #0284c7; color: #fff; }
    :host([data-theme="dark"]) .step.done { background: rgba(16, 185, 129, 0.2); color: #34d399; }
    :host([data-theme="dark"]) .queue-lock-pill { background: #1e293b; color: #94a3b8; }
    :host([data-theme="dark"]) .queue-next-pill { background: rgba(56, 189, 248, 0.18); color: #38bdf8; }
    :host([data-theme="dark"]) .bom-info-btn {
      background: #131c2e;
      border-color: #2c3b55;
      color: #38bdf8;
    }
    .theme-seg {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 0.5rem;
      margin-top: 0.6rem;
    }
    .theme-opt {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.35rem;
      padding: 0.7rem 0.5rem;
      border-radius: 10px;
      border: 2px solid #cbd5e1;
      background: #f8fafc;
      color: #0f172a;
      font-weight: 700;
      font-size: 0.84rem;
      cursor: pointer;
    }
    .theme-opt.active {
      border-color: #2563eb;
      background: #eff6ff;
      color: #1d4ed8;
    }
    :host([data-theme="dark"]) .theme-opt {
      background: #0f172a;
      border-color: #2c3b55;
      color: #cbd5e1;
    }
    :host([data-theme="dark"]) .theme-opt.active {
      border-color: #38bdf8;
      background: rgba(56, 189, 248, 0.16);
      color: #38bdf8;
    }
    .setting-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      padding: 0.85rem 0.95rem;
      border-radius: 10px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      cursor: pointer;
    }
    :host([data-theme="dark"]) .setting-row {
      background: #0f172a;
      border-color: #2c3b55;
    }
    .mig-box {
      margin-top: 1rem;
      padding: 0.85rem 0.95rem;
      border-radius: 10px;
      border: 1px dashed #94a3b8;
      background: #f8fafc;
      font-size: 0.82rem;
    }
    :host([data-theme="dark"]) .mig-box {
      background: #0f172a;
      border-color: #475569;
    }
    .mig-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 0.6rem;
      font-size: 0.78rem;
    }
    .mig-table th,
    .mig-table td {
      padding: 0.35rem 0.45rem;
      border-bottom: 1px solid #cbd5e1;
      text-align: left;
      vertical-align: top;
    }
    :host([data-theme="dark"]) .mig-table th,
    :host([data-theme="dark"]) .mig-table td {
      border-bottom-color: #2c3b55;
    }
    .mig-pre {
      margin: 0.6rem 0 0;
      padding: 0.65rem;
      border-radius: 8px;
      background: #0f172a;
      color: #e2e8f0;
      font-size: 0.72rem;
      max-height: 220px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .theme-switch {
      width: 50px;
      height: 28px;
      border-radius: 999px;
      background: #cbd5e1;
      position: relative;
      flex-shrink: 0;
      transition: background 0.18s ease;
    }
    .theme-switch.on {
      background: #0284c7;
    }
    .theme-switch-thumb {
      position: absolute;
      top: 3px;
      left: 3px;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: #fff;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
      transition: transform 0.18s ease;
    }
    .theme-switch.on .theme-switch-thumb {
      transform: translateX(22px);
    }
    header {
      display: flex; justify-content: space-between; align-items: center;
      padding: max(0.65rem, env(safe-area-inset-top)) 1.15rem 0.65rem; background: #0f172a; color: #fff; gap: 1rem;
      position: sticky; top: 0; z-index: 60;
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.22);
    }
    .menu-btn {
      width: 38px; height: 38px; border-radius: 9px; border: 1px solid #334155;
      background: #1e293b; color: #f8fafc; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 1.05rem; transition: background 0.12s;
    }
    .menu-btn:hover { background: #334155; }
    .header-crumb {
      color: #94a3b8; font-size: 0.9rem; font-weight: 600;
      display: inline-flex; align-items: center; gap: 0.45rem;
    }
    .header-crumb strong { color: #f8fafc; }
    .drawer-backdrop {
      position: fixed; inset: 0; z-index: 150;
      background: rgba(15, 23, 42, 0.55);
      backdrop-filter: blur(2px);
    }
    .drawer {
      position: fixed; top: 0; left: 0; bottom: 0; width: 280px; max-width: 84vw;
      z-index: 160; background: #0f172a; color: #f8fafc;
      display: flex; flex-direction: column;
      box-shadow: 8px 0 30px rgba(0, 0, 0, 0.35);
      transform: translateX(-100%); transition: transform 0.18s ease-out;
    }
    .drawer.open { transform: translateX(0); }
    .drawer-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: 0.95rem 1.1rem; border-bottom: 1px solid #1e293b;
    }
    .drawer-body {
      flex: 1; overflow-y: auto; padding: 0.85rem 0.75rem;
      display: flex; flex-direction: column; gap: 0.25rem;
    }
    .drawer-section {
      font-size: 0.7rem; font-weight: 800; text-transform: uppercase;
      letter-spacing: 0.06em; color: #64748b; padding: 0.65rem 0.75rem 0.3rem;
    }
    .drawer-item {
      width: 100%; background: transparent; color: #cbd5e1; border: none;
      padding: 0.68rem 0.85rem; border-radius: 9px; font-weight: 600;
      font-size: 0.92rem; cursor: pointer; text-align: left;
      display: flex; align-items: center; gap: 0.75rem;
      transition: background 0.12s, color 0.12s;
    }
    .drawer-item:hover { background: #1e293b; color: #fff; }
    .drawer-item.active { background: #2563eb; color: #fff; }
    .drawer-foot {
      padding: 0.9rem 1rem; border-top: 1px solid #1e293b;
      display: flex; flex-direction: column; gap: 0.6rem;
    }
    .user-chip {
      font-size: 0.82rem; color: #cbd5e1;
      background: #1e293b; border: 1px solid #334155;
      padding: 0.35rem 0.7rem; border-radius: 999px;
      white-space: nowrap;
    }
    main { max-width: 1220px; margin: 1.5rem auto; padding: 0 1rem; }
    main.wide { max-width: 100%; margin: 1rem auto; padding: 0 1rem; }
    @media (max-width: 640px) {
      header { padding: 0.55rem 0.75rem; gap: 0.5rem; }
      .user-chip { display: none; }
      main, main.wide { margin: 0.5rem auto; padding: 0 0.5rem; }
    }
    .card {
      background: #fff; border-radius: 12px; padding: 1.5rem;
      box-shadow: 0 2px 8px rgba(0,0,0,0.06); margin-bottom: 1rem;
    }
    .wizard-steps {
      display: flex; gap: 0.5rem; margin-bottom: 1rem; font-size: 0.82rem; font-weight: 700;
    }
    .step {
      padding: 0.4rem 0.8rem; border-radius: 999px; background: #e2e8f0; color: #475569;
    }
    .step.current { background: #2563eb; color: #fff; }
    .step.done { background: #dcfce7; color: #166534; }
    .lock-badge {
      background: #1e293b; border: 1px solid #475569; padding: 0.35rem 0.75rem;
      border-radius: 8px; font-size: 0.85rem; font-weight: 700; color: #facc15;
    }
    button.primary {
      padding: 0.65rem 1.15rem; border: none; border-radius: 8px;
      font-weight: 600; cursor: pointer; background: #2563eb; color: #fff;
    }
    button.secondary {
      padding: 0.55rem 1rem; border: none; border-radius: 8px;
      font-weight: 600; cursor: pointer; background: #334155; color: #fff;
    }
    button.danger {
      padding: 0.55rem 1rem; border: none; border-radius: 8px;
      font-weight: 600; cursor: pointer; background: #dc2626; color: #fff;
    }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    select, input { padding: 0.45rem 0.65rem; border-radius: 6px; font-size: 0.92rem; border: 1px solid #cbd5e1; }
    .orders-grid {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 0.75rem; margin-top: 1rem;
    }
    .order-card {
      border: 2px solid #e2e8f0; border-radius: 10px; padding: 0.85rem;
      background: #f8fafc; transition: border-color 0.12s, background 0.12s;
      display: flex; flex-direction: column; justify-content: space-between; gap: 0.5rem;
    }
    .order-card.next-up {
      border-color: #2563eb; background: #eff6ff; cursor: pointer;
      box-shadow: 0 2px 8px rgba(37, 99, 235, 0.12);
    }
    .order-card.locked {
      opacity: 0.68; cursor: not-allowed; background: #f8fafc; border-color: #e2e8f0;
    }
    .order-card.selected { border-color: #2563eb; background: #eff6ff; }
    .order-card-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 0.5rem;
      margin-top: 0.25rem; padding-top: 0.45rem; border-top: 1px solid rgba(148, 163, 184, 0.25);
    }
    .queue-lock-pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 0.2rem 0.55rem; border-radius: 999px; font-size: 0.74rem; font-weight: 700;
      background: #e2e8f0; color: #475569;
    }
    .queue-next-pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 0.2rem 0.55rem; border-radius: 999px; font-size: 0.74rem; font-weight: 700;
      background: #dbeafe; color: #1d4ed8;
    }
    .bom-info-btn {
      width: 30px; height: 30px; padding: 0; border-radius: 8px;
      border: 1px solid #cbd5e1; background: #fff; color: #0369a1;
      display: inline-flex; align-items: center; justify-content: center;
      cursor: pointer; font-size: 0.92rem; flex-shrink: 0;
    }
    .bom-info-btn:hover { background: #e0f2fe; border-color: #0369a1; }
    .batch-form {
      margin-top: 1rem; padding-top: 1rem; border-top: 1px solid #e2e8f0;
      display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.75rem;
      align-items: end;
    }
    .field label { display: block; font-size: 0.78rem; font-weight: 700; color: #475569; margin-bottom: 0.25rem; }
    .field input { width: 100%; box-sizing: border-box; }
    .active-batch-bar {
      max-width: 297mm; margin: 0 auto 0.75rem; background: #fff; border-radius: 10px;
      padding: 0.85rem 1.15rem; box-shadow: 0 2px 8px rgba(0,0,0,0.06);
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem;
    }
    .archive-list {
      display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.75rem;
    }
    .archive-pill {
      padding: 0.45rem 0.75rem; border-radius: 8px; border: 1px solid #cbd5e1;
      background: #f8fafc; color: #0f172a; font-size: 0.82rem; font-weight: 600; cursor: pointer;
    }
    .archive-pill:hover { background: #e2e8f0; }
    .subtab-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 0.75rem;
      flex-wrap: wrap; margin-bottom: 0.85rem;
    }
    .subtabs {
      display: inline-flex; background: #e2e8f0; padding: 3px; border-radius: 10px; gap: 3px;
    }
    .subtabs button {
      background: transparent; color: #475569; border: none; padding: 0.45rem 0.95rem;
      border-radius: 7px; font-weight: 700; font-size: 0.85rem; cursor: pointer;
    }
    .subtabs button.active {
      background: #fff; color: #0f172a; box-shadow: 0 1px 3px rgba(15,23,42,0.14);
    }
    .end-shift-banner {
      max-width: 297mm; margin: 0 auto 0.85rem; background: #fef3c7; color: #92400e;
      border: 1px solid #fde68a; border-radius: 10px; padding: 0.85rem 1.15rem;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem;
    }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(15,23,42,0.5);
      display: flex; align-items: center; justify-content: center; z-index: 200;
    }
    .modal {
      background: #fff; border-radius: 12px; padding: 1.25rem; width: 420px; max-width: 92vw;
      box-shadow: 0 12px 32px rgba(15,23,42,0.25);
    }
    @media print {
      header, .wizard-steps, .active-batch-bar, .no-print { display: none !important; }
      main, main.wide { max-width: 100%; margin: 0; padding: 0; }
    }
  `;

  connectedCallback() {
    super.connectedCallback();
    this.resolvedTheme = applyThemePreference(this.themePref, this);
    if (window.matchMedia) {
      this.themeMq = window.matchMedia("(prefers-color-scheme: dark)");
      this.themeMq.addEventListener("change", this.onThemeMqChange);
    }
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("beforeinstallprompt", this.onBeforeInstallPrompt);
    window.addEventListener("appinstalled", this.onAppInstalled);
    this.isStandalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      Boolean((window.navigator as any).standalone);

    onAuthStateChanged(auth, async (u) => {
      this.user = u;
      if (u?.email) {
        const snap = await getDoc(doc(db, "users", u.email.toLowerCase()));
        this.userRole = snap.exists() && snap.data().active ? snap.data().role : null;
        if (this.userRole) {
          if (this.userRole === "viewer" || this.userRole === "wh") {
            this.activeTab = "schedule";
            this.subscribeToLine(this.selectedLine);
          } else if (this.userRole === "qa") {
            this.activeTab = "qa_reports";
            this.subscribeToLine(this.selectedLine);
          } else if (this.userRole === "op2") {
            this.activeTab = "packlog";
            await this.autoSelectLineFromSchedule();
          } else {
            await this.autoSelectLineFromSchedule();
          }
        }
      } else {
        this.userRole = null;
        this.unsubLine?.();
      }
      this.authChecked = true;
    });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.unsubLine?.();
    this.unsubPlanning?.();
    this.themeMq?.removeEventListener("change", this.onThemeMqChange);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("beforeinstallprompt", this.onBeforeInstallPrompt);
    window.removeEventListener("appinstalled", this.onAppInstalled);
  }

  private setTheme(pref: ThemePreference) {
    this.themePref = pref;
    this.resolvedTheme = applyThemePreference(pref, this);
  }

  private async triggerInstallApp() {
    if (!this.deferredInstallPrompt) return;
    try {
      this.deferredInstallPrompt.prompt();
      await this.deferredInstallPrompt.userChoice;
    } finally {
      this.deferredInstallPrompt = null;
      this.installPromptReady = false;
    }
  }

  private selectTab(tab: AppTab) {
    this.activeTab = tab;
    this.menuOpen = false;
  }

  private get activeTabLabel(): string {
    switch (this.activeTab) {
      case "batchlog":
        return "Batchlog";
      case "operator":
        return "Formulärvy";
      case "packlog":
        return "Packlogg (P02)";
      case "pack_form":
        return "Kartongvikare (P02)";
      case "wishlist":
        return "Önskad produktion";
      case "prod_plan":
        return "Produktionsplanering";
      case "staff_plan":
        return "Personalplanering";
      case "articles":
        return "Artiklar";
      case "reports":
        return "Rapporter";
      case "qa_reports":
        return "QA-Arkiv";
      case "schedule":
        return "Mitt Schema";
    }
  }

  private async autoSelectLineFromSchedule() {
    let targetLine: "B01" | "B02" | "P01" = this.selectedLine;
    try {
      const res = await callFn<{
        ok: boolean;
        userAssignment?: { line?: string } | null;
      }>("getShiftSetupData", {});
      const assignedLine = res.userAssignment?.line;
      if (assignedLine === "B01" || assignedLine === "B02" || assignedLine === "P01") {
        targetLine = assignedLine;
      }
    } catch (err) {
      console.warn("Kunde inte hämta dagens linje från Personalplaneringen:", err);
    }
    this.subscribeToLine(targetLine);
  }

  private subscribeToLine(line: "B01" | "B02" | "P01") {
    this.unsubLine?.();
    this.unsubPlanning?.();
    this.selectedLine = line;
    this.selectedOrder = null;
    this.allowManualOrder = false;
    this.viewingArchiveBatchId = null;
    this.unsubLine = onSnapshot(doc(db, "lines", line), (snap) => {
      const prevBatch = this.lineState?.activeBatchId ?? null;
      const nextData = snap.exists() ? snap.data() : {};
      this.lineState = nextData;
      const nextBatch = nextData?.activeBatchId ?? null;
      if (prevBatch !== nextBatch) {
        void this.loadRecentBatches(line);
        if (!nextBatch) void this.loadLineOrders(line);
      }
    });

    // Realtidslyssning på Produktionsplaneringens publicering så Formulärvy håller samma kö
    const nowDate = new Date();
    const tmpUtc = new Date(Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()));
    const dayNum = tmpUtc.getUTCDay() || 7;
    tmpUtc.setUTCDate(tmpUtc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmpUtc.getUTCFullYear(), 0, 1));
    const curWeek = Math.ceil(((tmpUtc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    let initialPlanSnap = true;
    this.unsubPlanning = onSnapshot(
      doc(db, "planering_live", `${tmpUtc.getUTCFullYear()}-${curWeek}`),
      () => {
        if (initialPlanSnap) {
          initialPlanSnap = false;
          return;
        }
        void this.loadLineOrders(line);
      }
    );

    void this.loadLineOrders(line);
    void this.loadRecentBatches(line);
  }

  private async loadLineOrders(line: "B01" | "B02" | "P01") {
    this.loadingOrders = true;
    try {
      const res = await callFn<{
        ok: boolean;
        week?: number;
        orders: PlannedOrder[];
      }>("getLineOrders", { line });
      this.ordersWeek = typeof res.week === "number" ? res.week : null;
      this.lineOrders = res.orders ?? [];

      // Strikt sekvens: välj automatiskt nästa order i kön (index 0)
      if (!this.allowManualOrder) {
        if (this.lineOrders.length > 0) {
          this.selectOrder(this.lineOrders[0]);
        } else {
          this.selectedOrder = null;
        }
      }
    } catch (err) {
      console.error("Kunde inte hämta linjeordrar:", err);
      this.lineOrders = [];
      this.selectedOrder = null;
    } finally {
      this.loadingOrders = false;
    }
  }

  private async loadRecentBatches(line: "B01" | "B02" | "P01") {
    try {
      const q = query(collection(db, "batches"), where("line", "==", line));
      const snap = await getDocs(q);
      const list: RecentBatchSummary[] = [];
      snap.forEach((d) => {
        const data = d.data();
        list.push({
          id: d.id,
          batchId: String(data.batchId ?? d.id),
          bancoArt: data.bancoArt ?? null,
          name: String(data.name ?? ""),
          date: String(data.date ?? ""),
          shift: String(data.shift ?? ""),
          finished: Boolean(data.finished),
          createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : 0,
        });
      });
      list.sort((a, b) => b.createdAtMs - a.createdAtMs);
      this.recentBatches = list.slice(0, 8);
    } catch (err) {
      console.error("Kunde inte hämta senaste batchrapporter:", err);
    }
  }

  private getDefaultInitials(): string {
    const raw = this.user?.displayName || this.user?.email?.split("@")[0] || "";
    const parts = raw.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return raw.slice(0, 2).toUpperCase();
  }

  private buildDefaultBatchCode(bancoArt?: string | null): string {
    const now = new Date();
    const yy = String(now.getFullYear()).slice(-2);
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    return `${yy}${mm}${dd}-${this.selectedLine}${bancoArt ? `-${bancoArt}` : ""}`;
  }

  private selectOrder(order: PlannedOrder, idx = 0) {
    // Strikt sekvens: endast första ordern i kön (nästa på tur) får väljas
    if (idx !== 0) return;
    this.allowManualOrder = false;
    this.selectedOrder = order;
    this.batchCodeInput = this.buildDefaultBatchCode(order.Banco_Art);
    this.lidBatchInput = "";
    this.startCountInput = "0";
  }

  private async handleStartBatch() {
    const nextOrder = !this.allowManualOrder ? this.lineOrders[0] ?? null : null;
    const activeOrder = this.canPlan ? this.selectedOrder : nextOrder;

    const bancoArt =
      activeOrder?.Banco_Art ?? (this.canPlan || this.lineOrders.length === 0 ? this.manualBancoArt.trim() || null : null);
    const name =
      activeOrder?.Name ?? (this.canPlan || this.lineOrders.length === 0 ? this.manualName.trim() || null : null);
    const batchId = this.batchCodeInput.trim() || this.buildDefaultBatchCode(bancoArt);

    if (!bancoArt && !name) {
      this.errorMsg = "Ingen planerad order redo att starta i sekvensen.";
      return;
    }

    this.busy = true;
    this.errorMsg = "";
    try {
      await callFn("startBatch", {
        line: this.selectedLine,
        batchId,
        orderId: activeOrder?.id ?? null,
        bancoArt,
        name: name ?? undefined,
        productType: activeOrder?.Product_Type ?? null,
        orderAmount: activeOrder?.Amount ?? null,
        startCount: Number(this.startCountInput) || 0,
        lidBatchNo: this.lidBatchInput.trim() || null,
      });
      this.selectedOrder = null;
      this.allowManualOrder = false;
      this.manualBancoArt = "";
      this.manualName = "";
      this.batchCodeInput = "";
      this.lidBatchInput = "";
      this.viewingArchiveBatchId = null;
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte starta batch.";
    } finally {
      this.busy = false;
    }
  }

  private async handleFinishBatch(e: Event) {
    e.preventDefault();
    this.busy = true;
    this.errorMsg = "";
    try {
      const orderResult = this.finishResultInput.trim()
        ? Number(this.finishResultInput.replace(",", "."))
        : 0;
      const stopCount = this.finishStopCountInput.trim()
        ? Number(this.finishStopCountInput.replace(",", "."))
        : null;

      await callFn("finishBatch", {
        line: this.selectedLine,
        orderResult: Number.isNaN(orderResult) ? 0 : orderResult,
        stopCount: stopCount != null && !Number.isNaN(stopCount) ? stopCount : null,
        orderFinished: this.finishOrderDone,
        comment: this.finishCommentInput.trim() || null,
      });
      this.showFinishModal = false;
      this.finishResultInput = "";
      this.finishStopCountInput = "";
      this.finishCommentInput = "";
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte avsluta batch.";
    } finally {
      this.busy = false;
    }
  }

  private get canPlan(): boolean {
    return this.userRole === "admin" || this.userRole === "planner";
  }

  private get canOperateP01(): boolean {
    return ["admin", "planner", "op1"].includes(this.userRole ?? "");
  }

  private get canOperateP02(): boolean {
    return ["admin", "planner", "op2"].includes(this.userRole ?? "");
  }

  private get canViewReports(): boolean {
    return ["admin", "planner", "viewer"].includes(this.userRole ?? "");
  }

  private get canAccessQaArchive(): boolean {
    return this.userRole === "admin" || this.userRole === "qa";
  }

  private async runMigration(dryRun: boolean) {
    if (!dryRun) {
      const ok = window.confirm(
        "Vill du köra SKARP migrering (dryRun: false) från BancoMySQL originaltabeller till Firestore?\n\n" +
          "Detta skriver till: articles, staff, machines, orders, article_change_log, deviations_history" +
          (this.migrationIncludeHistory
            ? ", batches_history (+ controls), stops_history"
            : "") +
          ".\n\nMySQL rörs INTE (enbart SELECT). Skrivningar sker idempotent med merge: true."
      );
      if (!ok) return;
    }
    this.migrationBusy = true;
    this.migrationError = "";
    this.migrationCopied = false;
    try {
      this.migrationResult = await callFn("migrateMysqlToFirestore", {
        dryRun,
        includeHistory: this.migrationIncludeHistory,
      });
    } catch (err: any) {
      this.migrationError =
        err?.message ?? (dryRun ? "Kunde inte köra dryRun." : "Kunde inte köra skarp migrering.");
    } finally {
      this.migrationBusy = false;
    }
  }

  private async copyMigrationJson() {
    if (!this.migrationResult) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(this.migrationResult, null, 2));
      this.migrationCopied = true;
      setTimeout(() => (this.migrationCopied = false), 2200);
    } catch {
      this.migrationError = "Kunde inte kopiera till urklipp.";
    }
  }

  /** Låser linjeval & skiftkontroller när en batch körs på vald linje */
  private get isBatchLocked(): boolean {
    return Boolean(this.lineState?.activeBatchId);
  }

  private async handleStartShift(shiftCode: "FM" | "DAG" | "EM") {
    this.busy = true;
    this.errorMsg = "";
    try {
      await callFn("startShift", { line: this.selectedLine, shift: shiftCode });
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte starta skift.";
    } finally {
      this.busy = false;
    }
  }

  private requestEndShiftReview() {
    this.operatorSubTab = "shift_report";
    this.confirmingEndShift = true;
  }

  private async handleEndShift() {
    this.busy = true;
    this.errorMsg = "";
    try {
      await callFn("endShift", { line: this.selectedLine });
      this.confirmingEndShift = false;
      this.operatorSubTab = "drift";
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte avsluta skift.";
    } finally {
      this.busy = false;
    }
  }

  private renderRecentBatchesCard() {
    if (this.recentBatches.length === 0) return "";
    return html`
      <div class="card no-print">
        <h3 style="margin:0;font-size:1rem;">${faIcon("fileLines")} Senaste KVA-03-01 batchrapporter – ${this.selectedLine}</h3>
        <p style="margin:0.25rem 0 0;font-size:0.82rem;color:#64748b;">
          Klicka på en batch för att granska eller skriva ut som PDF:
        </p>
        <div class="archive-list">
          ${this.recentBatches.map(
            (b) => html`
              <button
                type="button"
                class="archive-pill"
                @click=${() => (this.viewingArchiveBatchId = b.id)}
              >
                ${b.finished
                  ? faIcon("circleCheck", { color: "#16a34a" })
                  : faIcon("circle", { color: "#22c55e", size: "0.72em" })}
                ${b.batchId} · ${b.name} (${b.date})
              </button>
            `
          )}
        </div>
      </div>
    `;
  }

  private renderFinishBatchModal() {
    if (!this.showFinishModal) return "";
    return html`
      <div class="modal-backdrop" @click=${() => (this.showFinishModal = false)}>
        <div class="modal" @click=${(e: Event) => e.stopPropagation()}>
          <h3 style="margin-top:0;">Avsluta batch ${this.lineState?.activeBatchCode}</h3>
          <form @submit=${this.handleFinishBatch}>
            <div class="field" style="margin-bottom:0.75rem;">
              <label>Producerat utfall (antal burk/flaskor)</label>
              <input
                type="number"
                inputmode="numeric"
                placeholder="T.ex. 34000"
                .value=${this.finishResultInput}
                @input=${(e: Event) =>
                  (this.finishResultInput = (e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="field" style="margin-bottom:0.75rem;">
              <label>Sluträknare (valfritt)</label>
              <input
                type="number"
                inputmode="numeric"
                .value=${this.finishStopCountInput}
                @input=${(e: Event) =>
                  (this.finishStopCountInput = (e.target as HTMLInputElement).value)}
              />
            </div>
            <label style="display:flex;align-items:center;gap:0.5rem;font-size:0.88rem;margin-bottom:0.75rem;cursor:pointer;">
              <input
                type="checkbox"
                .checked=${this.finishOrderDone}
                @change=${(e: Event) =>
                  (this.finishOrderDone = (e.target as HTMLInputElement).checked)}
              />
              Markera ordern som <strong>Klar</strong> i Firestore orders
            </label>
            <div class="field" style="margin-bottom:0.85rem;">
              <label>Slutkommentar (valfritt)</label>
              <input
                type="text"
                .value=${this.finishCommentInput}
                @input=${(e: Event) =>
                  (this.finishCommentInput = (e.target as HTMLInputElement).value)}
              />
            </div>
            <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
              <button type="button" class="secondary" @click=${() => (this.showFinishModal = false)}>
                Avbryt
              </button>
              <button type="submit" class="danger" ?disabled=${this.busy}>
                ${this.busy ? "Avslutar..." : "Avsluta batch"}
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  private renderOperatorWizard() {
    const hasShift = Boolean(this.lineState?.activeShiftId);
    const hasBatch = Boolean(this.lineState?.activeBatchId);

    if (this.viewingArchiveBatchId && !hasBatch) {
      return html`
        <div class="active-batch-bar no-print">
          <strong>${faIcon("fileLines")} Arkiverad KVA-03-01 Kontrollrapport</strong>
          <button class="secondary" @click=${() => (this.viewingArchiveBatchId = null)}>
            ← Tillbaka till ${this.selectedLine}
          </button>
        </div>
        <kva-report
          readonly
          .batchDocId=${this.viewingArchiveBatchId}
          .defaultSign=${this.getDefaultInitials()}
        ></kva-report>
      `;
    }

    return html`
      <div class="subtab-bar no-print">
        <div class="wizard-steps" style="margin-bottom:0;">
          <span class="step ${!hasShift ? "current" : "done"}">1. Skiftstart</span>
          <span class="step ${hasShift && !hasBatch ? "current" : hasBatch ? "done" : ""}">2. Order & Batchstart</span>
          <span class="step ${hasBatch ? "current" : ""}">3. Drift & KVA-03-01</span>
        </div>

        ${hasShift
          ? html`
              <div class="subtabs">
                <button
                  class=${this.operatorSubTab === "drift" ? "active" : ""}
                  @click=${() => {
                    this.operatorSubTab = "drift";
                    this.confirmingEndShift = false;
                  }}
                >
                  ${faIcon("industry")} Drift & KVA-03-01
                </button>
                <button
                  class=${this.operatorSubTab === "shift_report" ? "active" : ""}
                  @click=${() => (this.operatorSubTab = "shift_report")}
                >
                  ${faIcon("fileLines")} Tappningsrapport (Skift)
                </button>
              </div>
            `
          : ""}
      </div>

      ${this.errorMsg
        ? html`<div class="card no-print" style="background:#fee2e2;color:#991b1b;">${this.errorMsg}</div>`
        : ""}

      ${hasShift && this.operatorSubTab === "shift_report"
        ? html`
            ${this.confirmingEndShift
              ? html`
                  <div class="end-shift-banner no-print">
                    <div>
                      <strong>Slutgranskning innan skiftavslut (${this.lineState?.activeShiftRef})</strong>
                      <div style="font-size:0.84rem;margin-top:2px;">
                        Kontrollera Bemanning, Tomburk, Fullgods&gt;Lager och Brix-kalibrering nedan och skriv ev. ut PDF innan du stänger skiftet.
                      </div>
                    </div>
                    <div style="display:flex;gap:0.5rem;">
                      <button
                        class="secondary"
                        ?disabled=${this.busy}
                        @click=${() => (this.confirmingEndShift = false)}
                      >
                        Avbryt
                      </button>
                      <button
                        class="danger"
                        ?disabled=${this.busy || hasBatch}
                        title=${hasBatch ? "Avsluta pågående batch innan du stänger skiftet" : ""}
                        @click=${this.handleEndShift}
                      >
                        ${this.busy ? "Avslutar..." : html`${faIcon("check")} Bekräfta & avsluta skift`}
                      </button>
                    </div>
                  </div>
                `
              : !hasBatch
              ? html`
                  <div class="active-batch-bar no-print">
                    <span>
                      <strong>${faIcon("fileLines")} Tappningsrapport för aktivt skift:</strong> ${this.lineState?.activeShiftRef}
                    </span>
                    <button
                      class="danger"
                      ?disabled=${this.busy}
                      @click=${this.requestEndShiftReview}
                    >
                      Avsluta skift
                    </button>
                  </div>
                `
              : ""}
            <tappnings-rapport
              .shiftId=${this.lineState?.activeShiftId ?? ""}
              .defaultSign=${this.getDefaultInitials()}
            ></tappnings-rapport>
          `
        : !hasShift
        ? html`
            <div class="card">
              <h2>Steg 1: Starta skift – Linje ${this.selectedLine}</h2>
              <p>Välj skift för att öppna linjen (hämtar planerat skiftlag från Personalplaneringen):</p>
              <div style="display:flex;flex-wrap:wrap;gap:0.75rem;margin-top:1rem;">
                <button class="primary" ?disabled=${this.busy} @click=${() => this.handleStartShift("FM")}>
                  Starta FM (06:00–14:30)
                </button>
                <button class="primary" ?disabled=${this.busy} @click=${() => this.handleStartShift("DAG")}>
                  Starta DAG (07:00–15:30)
                </button>
                <button class="primary" ?disabled=${this.busy} @click=${() => this.handleStartShift("EM")}>
                  Starta EM (14:30–23:00)
                </button>
              </div>
            </div>
            ${this.renderRecentBatchesCard()}
          `
        : !hasBatch
        ? html`
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;">
                <div>
                  <h2 style="margin:0;">
                    Steg 2: Batchsekvens${this.ordersWeek ? ` · V.${this.ordersWeek}` : ""}
                  </h2>
                  <p style="margin:0.25rem 0 0;color:#64748b;">
                    Aktivt skift: <strong>${this.lineState?.activeShiftRef}</strong> (Linje ${this.selectedLine}) ·
                    Endast nästa order på tur kan startas.
                  </p>
                </div>
                <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
                  <button class="secondary" ?disabled=${this.loadingOrders} @click=${() => this.loadLineOrders(this.selectedLine)}>
                    ${faIcon("arrowsRotate")} Uppdatera ordrar
                  </button>
                  ${this.canPlan && this.lineOrders.length > 0
                    ? html`
                        <button
                          class="secondary"
                          @click=${() => {
                            this.allowManualOrder = !this.allowManualOrder;
                            if (this.allowManualOrder) {
                              this.selectedOrder = null;
                            } else if (this.lineOrders.length > 0) {
                              this.selectOrder(this.lineOrders[0], 0);
                            }
                          }}
                        >
                          ${faIcon(this.allowManualOrder ? "arrowLeft" : "plus")}
                          ${this.allowManualOrder ? "Tillbaka till sekvens" : "Manuell batch"}
                        </button>
                      `
                    : ""}
                  <button class="secondary" ?disabled=${this.busy} @click=${this.requestEndShiftReview}>
                    Granska & avsluta skift
                  </button>
                </div>
              </div>

              ${this.loadingOrders
                ? html`<p style="color:#64748b;margin-top:1rem;">Hämtar planerade ordrar från stage_produktion...</p>`
                : this.lineOrders.length === 0
                ? html`<p style="color:#64748b;margin-top:1rem;">Inga planerade ordrar hittades för ${this.selectedLine} i stage_produktion.</p>`
                : html`
                    <div class="orders-grid">
                      ${this.lineOrders.map((o, idx) => {
                        const isNext = idx === 0;
                        const isSelected = isNext && !this.allowManualOrder;
                        return html`
                          <div
                            class="order-card ${isNext ? "next-up" : "locked"} ${isSelected ? "selected" : ""}"
                            @click=${() => {
                              if (isNext) this.selectOrder(o, idx);
                            }}
                          >
                            <div>
                              <div style="display:flex;justify-content:space-between;font-size:0.78rem;color:#475569;margin-bottom:0.25rem;">
                                <strong>${o.Banco_Art ?? "–"}</strong>
                                <span>${o.Status ?? "Planerad"}${o.Week ? ` · V.${o.Week}` : ""}</span>
                              </div>
                              <div style="font-weight:700;font-size:0.92rem;margin-bottom:0.35rem;">${o.Name}</div>
                              <div style="font-size:0.8rem;color:#475569;">
                                Planerat: <strong>${o.Amount ? `${Math.round(o.Amount / 1000)}k` : "–"}</strong>
                                ${o.Result ? html` · Utfört: <strong>${Math.round(o.Result / 1000)}k</strong>` : ""}
                                ${o.comment ? html`<div style="font-style:italic;margin-top:2px;">${faIcon("comment")} ${o.comment}</div>` : ""}
                              </div>
                            </div>

                            <div class="order-card-foot">
                              ${isNext
                                ? html`<span class="queue-next-pill">${faIcon("play", { size: "0.78em" })} Nästa på tur</span>`
                                : html`<span class="queue-lock-pill">${faIcon("lock", { size: "0.78em" })} I kö (#${idx + 1})</span>`}
                              ${o.Banco_Art
                                ? html`
                                    <button
                                      type="button"
                                      class="bom-info-btn"
                                      title="Visa hela BOM & recept"
                                      aria-label="Visa BOM & recept"
                                      @click=${(e: Event) => {
                                        e.stopPropagation();
                                        this.bomModalTarget = {
                                          bancoArt: String(o.Banco_Art),
                                          name: o.Name,
                                          productType: o.Product_Type,
                                          comment: o.comment,
                                          bom: o,
                                        };
                                      }}
                                    >
                                      ${faIcon("circleInfo")}
                                    </button>
                                  `
                                : ""}
                            </div>
                          </div>
                        `;
                      })}
                    </div>
                  `}

              ${this.lineOrders.length > 0 || this.canPlan
                ? html`
                    <div class="batch-form">
                      ${!this.selectedOrder && (this.allowManualOrder || (this.canPlan && this.lineOrders.length === 0))
                        ? html`
                            <div class="field">
                              <label>Artikel nr (Banco_Art)</label>
                              <input
                                type="text"
                                placeholder="T.ex. 27889"
                                .value=${this.manualBancoArt}
                                @input=${(e: Event) => {
                                  this.manualBancoArt = (e.target as HTMLInputElement).value;
                                  if (!this.batchCodeInput) {
                                    this.batchCodeInput = this.buildDefaultBatchCode(this.manualBancoArt.trim());
                                  }
                                }}
                              />
                            </div>
                            <div class="field">
                              <label>Sortnamn (valfritt om Art.nr finns)</label>
                              <input
                                type="text"
                                placeholder="Hämtas annars från Artiklar"
                                .value=${this.manualName}
                                @input=${(e: Event) => (this.manualName = (e.target as HTMLInputElement).value)}
                              />
                            </div>
                          `
                        : this.selectedOrder
                        ? html`
                            <div class="field">
                              <label>Aktuell order (låst till sekvens #1)</label>
                              <input
                                type="text"
                                readonly
                                .value=${`${this.selectedOrder.Banco_Art ?? ""} ${this.selectedOrder.Name}`.trim()}
                              />
                            </div>
                          `
                        : ""}

                      <div class="field">
                        <label>BatchID</label>
                        <input
                          type="text"
                          placeholder=${this.buildDefaultBatchCode(this.selectedOrder?.Banco_Art)}
                          .value=${this.batchCodeInput}
                          @input=${(e: Event) => (this.batchCodeInput = (e.target as HTMLInputElement).value)}
                        />
                      </div>
                      <div class="field">
                        <label>Batchnr lock (valfritt)</label>
                        <input
                          type="text"
                          placeholder="Kan även fyllas i på KVA-03-01"
                          .value=${this.lidBatchInput}
                          @input=${(e: Event) => (this.lidBatchInput = (e.target as HTMLInputElement).value)}
                        />
                      </div>
                      <div class="field">
                        <label>Starträknare</label>
                        <input
                          type="number"
                          inputmode="numeric"
                          .value=${this.startCountInput}
                          @input=${(e: Event) => (this.startCountInput = (e.target as HTMLInputElement).value)}
                        />
                      </div>
                      <div>
                        <button
                          class="primary"
                          style="width:100%;display:inline-flex;align-items:center;justify-content:center;gap:0.45rem;"
                          ?disabled=${this.busy || (!this.selectedOrder && !this.allowManualOrder && this.lineOrders.length > 0)}
                          @click=${this.handleStartBatch}
                        >
                          ${faIcon("play")} ${this.busy ? "Startar..." : "Starta batch & öppna KVA-03-01"}
                        </button>
                      </div>
                    </div>
                  `
                : ""}
            </div>
            ${this.renderRecentBatchesCard()}
          `
        : html`
            <div class="active-batch-bar no-print">
              <div>
                <strong>${faIcon("lock")} Aktiv batch: ${this.lineState?.activeBatchCode}</strong>
                <span style="margin-left:0.6rem;font-size:0.85rem;color:#64748b;">
                  Skift ${this.lineState?.activeShiftRef} · Linje ${this.selectedLine}
                </span>
              </div>
              <button
                class="danger"
                ?disabled=${this.busy}
                @click=${() => (this.showFinishModal = true)}
              >
                ${faIcon("stop")} Avsluta batch
              </button>
            </div>

            <kva-report
              .batchDocId=${this.lineState?.activeBatchId ?? ""}
              .defaultSign=${this.getDefaultInitials()}
            ></kva-report>

            ${this.renderFinishBatchModal()}
          `}
    `;
  }

  render() {
    if (!this.authChecked) return html`<main><p>Laddar Substrum...</p></main>`;

    if (!this.user) {
      return html`
        <main>
          <div class="card">
            <h1>Substrum – 13Protein</h1>
            <button class="primary" @click=${loginWithGoogle}>Logga in med Google</button>
          </div>
        </main>
      `;
    }

    if (!this.userRole) {
      return html`
        <main>
          <div class="card">
            <h2>Ingen behörighet</h2>
            <p>Kontot <strong>${this.user.email}</strong> saknar aktiv roll i Substrum.</p>
            <button class="secondary" @click=${logout}>Logga ut</button>
          </div>
        </main>
      `;
    }

    // Linje & skift styrs från Personalplaneringen — ingen dropdown i toppmenyn
    const showActiveShiftBadge =
      this.activeTab === "operator" &&
      Boolean(this.lineState?.activeShiftRef) &&
      (this.isBatchLocked || Boolean(this.lineState?.activeShiftId));

    return html`
      <header class="no-print">
        <div style="display:flex;align-items:center;gap:0.75rem;min-width:0;flex-wrap:wrap;">
          <button
            type="button"
            class="menu-btn"
            aria-label="Öppna meny"
            @click=${() => (this.menuOpen = !this.menuOpen)}
          >
            ${faIcon(this.menuOpen ? "xmark" : "bars")}
          </button>

          <span class="header-crumb">
            <strong>Substrum</strong>
            <span>/</span>
            <span>${this.activeTabLabel}</span>
          </span>

          ${showActiveShiftBadge
            ? html`<span class="lock-badge">${faIcon("lock")} ${this.selectedLine} · ${this.lineState?.activeShiftRef}</span>`
            : ""}
        </div>

        <div style="display:flex;align-items:center;gap:0.65rem;">
          <span class="user-chip" title=${this.user.email ?? ""}>
            ${this.user.email?.split("@")[0]} · ${this.userRole}
          </span>
        </div>
      </header>

      ${this.menuOpen
        ? html`<div class="drawer-backdrop no-print" @click=${() => (this.menuOpen = false)}></div>`
        : ""}

      <aside class="drawer no-print ${this.menuOpen ? "open" : ""}" aria-label="Huvudmeny">
        <div class="drawer-head">
          <div>
            <div style="font-weight:800;font-size:1.05rem;">Substrum</div>
            <div style="font-size:0.74rem;color:#94a3b8;">13Protein · Banco Site</div>
          </div>
          <button
            type="button"
            class="menu-btn"
            aria-label="Stäng meny"
            @click=${() => (this.menuOpen = false)}
          >
            ${faIcon("xmark")}
          </button>
        </div>

        <nav class="drawer-body">
          <div class="drawer-section">Produktion</div>
          ${this.canOperateP01
            ? html`
                <button
                  class="drawer-item ${this.activeTab === "batchlog" ? "active" : ""}"
                  @click=${() => this.selectTab("batchlog")}
                >
                  ${faIcon("industry")} Batchlog
                </button>
                <button
                  class="drawer-item ${this.activeTab === "operator" ? "active" : ""}"
                  @click=${() => this.selectTab("operator")}
                >
                  ${faIcon("clipboardCheck")} Formulärvy
                </button>
              `
            : ""}
          ${this.canOperateP02
            ? html`
                <button
                  class="drawer-item ${this.activeTab === "packlog" ? "active" : ""}"
                  @click=${() => this.selectTab("packlog")}
                >
                  ${faIcon("boxOpen")} Packlogg (P02)
                </button>
                <button
                  class="drawer-item ${this.activeTab === "pack_form" ? "active" : ""}"
                  @click=${() => this.selectTab("pack_form")}
                >
                  ${faIcon("fileLines")} Kartongvikare (P02)
                </button>
              `
            : ""}
          ${this.canPlan
            ? html`
                <button
                  class="drawer-item ${this.activeTab === "wishlist" ? "active" : ""}"
                  @click=${() => this.selectTab("wishlist")}
                >
                  ${faIcon("star")} Önskad produktion
                </button>
                <button
                  class="drawer-item ${this.activeTab === "prod_plan" ? "active" : ""}"
                  @click=${() => this.selectTab("prod_plan")}
                >
                  ${faIcon("clipboardList")} Produktionsplanering
                </button>
              `
            : ""}
          <button
            class="drawer-item ${this.activeTab === "articles" ? "active" : ""}"
            @click=${() => this.selectTab("articles")}
          >
            ${faIcon("tag")} Artiklar
          </button>
          ${this.canViewReports
            ? html`
                <button
                  class="drawer-item ${this.activeTab === "reports" ? "active" : ""}"
                  @click=${() => this.selectTab("reports")}
                >
                  ${faIcon("fileLines")} Rapporter
                </button>
              `
            : ""}
          ${this.canAccessQaArchive
            ? html`
                <button
                  class="drawer-item ${this.activeTab === "qa_reports" ? "active" : ""}"
                  @click=${() => this.selectTab("qa_reports")}
                >
                  ${faIcon("boxArchive")} QA-Arkiv
                </button>
              `
            : ""}

          <div class="drawer-section">Personal & Schema</div>
          ${this.canPlan
            ? html`
                <button
                  class="drawer-item ${this.activeTab === "staff_plan" ? "active" : ""}"
                  @click=${() => this.selectTab("staff_plan")}
                >
                  ${faIcon("users")} Personalplanering
                </button>
              `
            : ""}
          <button
            class="drawer-item ${this.activeTab === "schedule" ? "active" : ""}"
            @click=${() => this.selectTab("schedule")}
          >
            ${faIcon("calendarDays")} Mitt Schema
          </button>
        </nav>

        <div class="drawer-foot">
          <button
            type="button"
            class="drawer-item"
            @click=${() => {
              this.menuOpen = false;
              this.settingsOpen = true;
            }}
          >
            ${faIcon("gear")} Inställningar
          </button>
          <div style="border-top:1px solid #1e293b;margin:0.15rem 0;"></div>
          <div style="font-size:0.78rem;color:#94a3b8;word-break:break-all;">
            ${this.user.email} (${this.userRole})
          </div>
          <button
            type="button"
            class="secondary"
            style="width:100%;justify-content:center;display:inline-flex;align-items:center;gap:8px;"
            @click=${logout}
          >
            ${faIcon("rightFromBracket")} Logga ut
          </button>
        </div>
      </aside>

      <main
        class=${this.activeTab === "batchlog" ||
        this.activeTab === "packlog" ||
        this.activeTab === "pack_form" ||
        this.activeTab === "wishlist" ||
        this.activeTab === "prod_plan" ||
        this.activeTab === "reports" ||
        this.activeTab === "qa_reports" ||
        this.activeTab === "articles" ||
        (this.activeTab === "operator" &&
          (this.isBatchLocked ||
            Boolean(this.viewingArchiveBatchId) ||
            this.operatorSubTab === "shift_report"))
          ? "wide"
          : ""}
      >
        ${this.activeTab === "batchlog"
          ? html`
              <mobile-operator
                .selectedLine=${this.selectedLine}
                .userEmail=${this.user.email ?? ""}
                .userRole=${this.userRole ?? ""}
                .defaultSign=${this.getDefaultInitials()}
                @line-change=${(e: CustomEvent) => this.subscribeToLine(e.detail.line)}
              ></mobile-operator>
            `
          : ""}
        ${this.activeTab === "packlog"
          ? html`
              <pack-operator
                .selectedLine=${this.selectedLine}
                .defaultSign=${this.getDefaultInitials()}
                @open-pack-form=${() => this.selectTab("pack_form")}
              ></pack-operator>
            `
          : ""}
        ${this.activeTab === "pack_form"
          ? html`
              <div class="active-batch-bar no-print">
                <div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">
                  <strong>${faIcon("boxOpen")} Kartongvikare – ${this.selectedLine}</strong>
                  <div class="subtabs">
                    ${(["B01", "B02", "P01"] as const).map(
                      (ln) => html`
                        <button
                          type="button"
                          class=${this.selectedLine === ln ? "active" : ""}
                          @click=${() => this.subscribeToLine(ln)}
                        >
                          ${ln}
                        </button>
                      `
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  class="secondary"
                  @click=${() => this.selectTab("packlog")}
                >
                  ${faIcon("arrowLeft")} Tillbaka till Packlogg (P02)
                </button>
              </div>
              ${this.lineState?.activeShiftId
                ? html`
                    <kartongvikare-report
                      .shiftId=${this.lineState.activeShiftId}
                      .defaultSign=${this.getDefaultInitials()}
                    ></kartongvikare-report>
                  `
                : html`
                    <div class="card" style="max-width:297mm;margin:0 auto;text-align:center;">
                      <h3 style="margin-top:0;">Inget aktivt skift på ${this.selectedLine}</h3>
                      <p style="color:#64748b;">
                        Formulärvyn öppnas automatiskt när P01 har startat ett skift på linjen.
                        Historiska skift hittas under <strong>Rapporter</strong>.
                      </p>
                    </div>
                  `}
            `
          : ""}
        ${this.activeTab === "operator" ? this.renderOperatorWizard() : ""}
        ${this.activeTab === "staff_plan" ? html`<staff-planner .currentUserEmail=${this.user.email ?? ""}></staff-planner>` : ""}
        ${this.activeTab === "schedule" ? html`<staff-planner readonly .currentUserEmail=${this.user.email ?? ""}></staff-planner>` : ""}
        ${this.activeTab === "wishlist" ? html`<production-planner mode="backlog"></production-planner>` : ""}
        ${this.activeTab === "prod_plan" ? html`<production-planner mode="full"></production-planner>` : ""}
        ${this.activeTab === "articles" ? html`<article-manager ?canEdit=${this.canPlan}></article-manager>` : ""}
        ${this.activeTab === "reports"
          ? html`<reports-archive ?canEdit=${this.canPlan} .defaultSign=${this.getDefaultInitials()}></reports-archive>`
          : ""}
        ${this.activeTab === "qa_reports" && this.canAccessQaArchive
          ? html`<reports-archive qaMode ?canEdit=${this.userRole === "admin"} .defaultSign=${this.getDefaultInitials()}></reports-archive>`
          : ""}
      </main>

      ${this.bomModalTarget
        ? html`
            <sub-bom-info-modal
              .target=${this.bomModalTarget}
              @close=${() => (this.bomModalTarget = null)}
            ></sub-bom-info-modal>
          `
        : ""}

      ${this.settingsOpen
        ? html`
            <div class="modal-backdrop" @click=${() => (this.settingsOpen = false)}>
              <div
                class="modal"
                style=${this.migrationResult && this.userRole === "admin"
                  ? "width:min(720px, 95vw);max-height:90vh;overflow-y:auto;"
                  : "width:460px;max-height:90vh;overflow-y:auto;"}
                @click=${(e: Event) => e.stopPropagation()}
              >
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem;">
                  <h3 style="margin:0;display:inline-flex;align-items:center;gap:0.5rem;">
                    ${faIcon("gear")} Inställningar
                  </h3>
                  <button
                    type="button"
                    class="menu-btn"
                    style="width:34px;height:34px;"
                    aria-label="Stäng"
                    @click=${() => (this.settingsOpen = false)}
                  >
                    ${faIcon("xmark")}
                  </button>
                </div>

                <div
                  class="setting-row"
                  role="switch"
                  aria-checked=${this.resolvedTheme === "dark" ? "true" : "false"}
                  @click=${() =>
                    this.setTheme(this.resolvedTheme === "dark" ? "light" : "dark")}
                >
                  <div>
                    <div style="font-weight:700;font-size:0.95rem;display:flex;align-items:center;gap:0.45rem;">
                      ${faIcon(this.resolvedTheme === "dark" ? "moon" : "sun")} Dark mode
                    </div>
                    <div style="font-size:0.8rem;color:#64748b;margin-top:2px;">
                      Behagligare mörkt läge för golvet & kvällsskift
                    </div>
                  </div>
                  <div class="theme-switch ${this.resolvedTheme === "dark" ? "on" : ""}">
                    <div class="theme-switch-thumb"></div>
                  </div>
                </div>

                <div style="margin-top:1rem;">
                  <div style="font-size:0.78rem;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:0.04em;">
                    Temaval
                  </div>
                  <div class="theme-seg">
                    <button
                      type="button"
                      class="theme-opt ${this.themePref === "light" ? "active" : ""}"
                      @click=${() => this.setTheme("light")}
                    >
                      ${faIcon("sun")} Ljust
                    </button>
                    <button
                      type="button"
                      class="theme-opt ${this.themePref === "dark" ? "active" : ""}"
                      @click=${() => this.setTheme("dark")}
                    >
                      ${faIcon("moon")} Mörkt
                    </button>
                    <button
                      type="button"
                      class="theme-opt ${this.themePref === "system" ? "active" : ""}"
                      @click=${() => this.setTheme("system")}
                    >
                      ${faIcon("desktop")} System
                    </button>
                  </div>
                </div>

                <div
                  class="setting-row"
                  style="margin-top:0.85rem;cursor:${this.installPromptReady ? "pointer" : "default"};"
                  @click=${() => {
                    if (this.installPromptReady) void this.triggerInstallApp();
                  }}
                >
                  <div>
                    <div style="font-weight:700;font-size:0.92rem;display:flex;align-items:center;gap:0.45rem;">
                      ${faIcon("mobile")} Mobilapp (PWA)
                    </div>
                    <div style="font-size:0.78rem;color:#64748b;margin-top:2px;">
                      ${this.isStandalone
                        ? "Körs redan installerad som app."
                        : this.installPromptReady
                        ? "Redo att installeras på hemskärmen."
                        : "iPhone: Dela → Lägg till på hemskärmen. Android: meny → Installera app."}
                    </div>
                  </div>
                  ${this.installPromptReady
                    ? html`<button
                        type="button"
                        class="primary"
                        style="padding:0.38rem 0.7rem;font-size:0.8rem;white-space:nowrap;"
                        @click=${(e: Event) => {
                          e.stopPropagation();
                          void this.triggerInstallApp();
                        }}
                      >
                        ${faIcon("download")} Installera
                      </button>`
                    : this.isStandalone
                    ? html`<span style="color:#059669;font-weight:700;font-size:0.8rem;">${faIcon("circleCheck")}</span>`
                    : ""}
                </div>

                <p style="font-size:0.78rem;color:#64748b;margin:1rem 0 0;">
                  PDF-utskrifter (KVA-03-01 &amp; Tappningsrapport) förblir alltid vita vid utskrift.
                </p>

                ${this.userRole === "admin"
                  ? html`
                      <div class="mig-box">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
                          <div style="font-weight:700;display:inline-flex;align-items:center;gap:0.4rem;">
                            ${faIcon("sliders")} Fas 1: MySQL → Firestore
                          </div>
                          <span style="font-size:0.7rem;color:#64748b;">Tillfällig · admin</span>
                        </div>
                        <div style="font-size:0.76rem;color:#64748b;margin-top:0.25rem;">
                          Läser enbart originaltabeller i BancoMySQL och ignorerar alla <code>stage_*</code>. MySQL modifieras aldrig.
                        </div>
                        <label style="display:flex;align-items:center;gap:0.45rem;margin-top:0.6rem;cursor:pointer;font-size:0.8rem;">
                          <input
                            type="checkbox"
                            .checked=${this.migrationIncludeHistory}
                            @change=${(e: Event) =>
                              (this.migrationIncludeHistory = (e.target as HTMLInputElement).checked)}
                          />
                          Inkludera historik (Skift, Checklistor, Batcher, Kontroller, Stopp)
                        </label>
                        <div style="display:flex;gap:0.5rem;margin-top:0.65rem;flex-wrap:wrap;">
                          <button
                            type="button"
                            ?disabled=${this.migrationBusy}
                            @click=${() => this.runMigration(true)}
                            style="display:inline-flex;align-items:center;gap:0.4rem;font-size:0.8rem;padding:0.4rem 0.75rem;"
                          >
                            ${faIcon("arrowsRotate")}
                            ${this.migrationBusy ? "Arbetar..." : "Kör dryRun"}
                          </button>
                          <button
                            type="button"
                            class="primary"
                            ?disabled=${this.migrationBusy}
                            @click=${() => this.runMigration(false)}
                            style="display:inline-flex;align-items:center;gap:0.4rem;font-size:0.8rem;padding:0.4rem 0.75rem;background:#059669;border-color:#059669;"
                          >
                            ${faIcon("floppyDisk")}
                            ${this.migrationBusy ? "Migrerar..." : "Kör skarp migrering"}
                          </button>
                          ${this.migrationResult
                            ? html`
                                <button
                                  type="button"
                                  @click=${() => this.copyMigrationJson()}
                                  style="display:inline-flex;align-items:center;gap:0.4rem;font-size:0.8rem;padding:0.4rem 0.75rem;"
                                >
                                  ${faIcon(this.migrationCopied ? "check" : "copy")}
                                  ${this.migrationCopied ? "Kopierad" : "Kopiera JSON"}
                                </button>
                              `
                            : ""}
                        </div>
                        ${this.migrationError
                          ? html`
                              <div style="margin-top:0.6rem;color:#dc2626;font-size:0.78rem;display:flex;align-items:center;gap:0.35rem;">
                                ${faIcon("warning")} ${this.migrationError}
                              </div>
                            `
                          : ""}
                        ${this.migrationResult
                          ? html`
                              <div style="margin-top:0.75rem;">
                                <div style="font-size:0.76rem;color:#059669;font-weight:700;display:flex;align-items:center;gap:0.35rem;">
                                  ${faIcon("circleCheck")}
                                  ${this.migrationResult.dryRun
                                    ? "dryRun klar"
                                    : "Skarp migrering klar"}
                                  (${this.migrationResult.executedAt})
                                </div>
                                <div style="font-size:0.74rem;color:#64748b;margin-top:0.25rem;">
                                  Ignorerade <code>stage_*</code>:
                                  ${(this.migrationResult.ignoredStageTables ?? []).join(", ") || "Inga"}
                                </div>
                                <table class="mig-table">
                                  <thead>
                                    <tr>
                                      <th>Tabell</th>
                                      <th>Mål i Firestore</th>
                                      <th>Rader</th>
                                      ${!this.migrationResult.dryRun ? html`<th>Skrev</th>` : ""}
                                      <th>Varningar</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    ${Object.values(this.migrationResult.summary ?? {}).map(
                                      (s: any) => html`
                                        <tr>
                                          <td><strong>${s.sourceTable}</strong></td>
                                          <td><code>${s.targetCollection}</code></td>
                                          <td>${s.rowCount}</td>
                                          ${!this.migrationResult.dryRun
                                            ? html`<td>
                                                ${s.writtenCount ?? 0}${s.errorCount
                                                  ? ` (fel: ${s.errorCount})`
                                                  : ""}${s.skippedOversized
                                                  ? ` (skip: ${s.skippedOversized})`
                                                  : ""}
                                              </td>`
                                            : ""}
                                          <td>${(s.warnings ?? []).length ? s.warnings.join("; ") : "OK"}</td>
                                        </tr>
                                      `
                                    )}
                                  </tbody>
                                </table>
                                ${(this.migrationResult.otherTables ?? []).length
                                  ? html`
                                      <div style="font-size:0.74rem;color:#64748b;margin-top:0.5rem;">
                                        Övriga tabeller:
                                        ${this.migrationResult.otherTables
                                          .map((t: any) => `${t.tableName} (${t.rowCount})`)
                                          .join(", ")}
                                      </div>
                                    `
                                  : ""}
                                <pre class="mig-pre">${JSON.stringify(this.migrationResult, null, 2)}</pre>
                              </div>
                            `
                          : ""}
                      </div>
                    `
                  : ""}

                <div style="display:flex;justify-content:flex-end;margin-top:1.1rem;">
                  <button type="button" class="primary" @click=${() => (this.settingsOpen = false)}>
                    Klar
                  </button>
                </div>
              </div>
            </div>
          `
        : ""}
    `;
  }
}