import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import { callFn } from "../firebase";
import { faIcon, faIconHtml } from "../utils/icons";
import "../components/sub-barcode-scanner";

const SEARCH_SCAN_FORMATS = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.CODE_128,
  Html5QrcodeSupportedFormats.CODE_39,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E,
  Html5QrcodeSupportedFormats.QR_CODE,
  Html5QrcodeSupportedFormats.DATA_MATRIX,
];

function normalizeBarcode(raw?: string | null): string {
  return (raw ?? "").replace(/\s+/g, "").trim();
}

function barcodeMatches(fieldVal: string | null | undefined, scanned: string): boolean {
  const f = normalizeBarcode(fieldVal);
  const s = normalizeBarcode(scanned);
  if (!f || !s) return false;
  if (f === s) return true;
  // Matcha 13-siffrig EAN mot 14-siffrig GTIN med inledande 0 (och tvärtom)
  const fNoZero = f.replace(/^0+/, "");
  const sNoZero = s.replace(/^0+/, "");
  return Boolean(fNoZero) && fNoZero === sNoZero;
}

export interface ArticleRecord {
  Banco_Art: string;
  Customer_Art: string | null;
  Name: string;
  Name_Print: string | null;
  GTIN: string | null;
  BB: number | null;
  Batch: string | null;
  GTIN_DFP: string | null;
  GTIN_Pallet: string | null;
  Brand: string | null;
  DFP_Tray: string | null;
  Lid: string | null;
  Can: string | null;
  co2_Nominal: number | null;
  Brix_Nominal: number | null;
  co2_Setting_L1: number | null;
  Mixer_Setting_L1: number | null;
  co2_Setting_L2: number | null;
  Mixer_Setting_L2: number | null;
  Mixer_Water_Setting_L2: number | null;
  Product_Size: number | null;
  Pasteur_Temp: string | null;
  Pallet_Type: string | null;
  Logotype_Image: string | null;
  Editor: string | null;
  DFP_Size: number | null;
  DFPs_Per_Pallet: number | null;
  Recepie_file: string | null;
  Has_Can_Label: number;
  Can_Label_Image: string | null;
  Can_Label_Name: string | null;
  Notes: string | null;
  Product_Type: string | null;
  status: string | null;
  active: number;
  created_at: string | null;
}

interface WeekOrderItem {
  id: string;
  bancoArt: string;
  name: string;
  comment: string;
  amount: number;
  result: number;
  line: string;
  status: string;
  week: number;
  year: number;
}

interface ChangeLogItem {
  id: string;
  source: string;
  record_id: string;
  action: string;
  old_value: string;
  new_value: string;
  changed_at: string;
  changed_by: string;
}

type ArticleTab = "all" | "validate" | "production" | "changelog";

const CAN_OPTIONS = ["Silver", "Med tryck", "Vit", "Svart"];

function calcBestBefore(bbDays: number | null | undefined): string {
  const days = bbDays != null && !Number.isNaN(bbDays) ? bbDays : 546;
  const d = new Date();
  d.setDate(d.getDate() + days);
  return new Intl.DateTimeFormat("sv-SE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

function calcJulianDate(): string {
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 1);
  const dayOfYear = Math.floor((now.getTime() - start.getTime()) / 86400000) + 1;
  return `${String(now.getFullYear()).slice(-2)}${String(dayOfYear).padStart(3, "0")}`;
}

function isValidEan13(raw: string): boolean {
  const s = raw.trim();
  if (!s || s === "0000000000000") return true;
  if (!/^\d{13}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(s[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(s[12]);
}

function isValidGtin13Or14(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (!/^\d{13,14}$/.test(s)) return false;
  const padded = s.length === 13 ? `0${s}` : s;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(padded[13]);
}

export function resolveDriveRecipeLinks(raw?: string | null): {
  label: string;
  viewUrl: string;
  previewUrl: string | null;
  isDirectId: boolean;
} | null {
  const s = (raw ?? "").trim();
  if (!s) return null;

  // Direkt Google Drive URL
  const urlMatch = s.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{15,})/);
  if (urlMatch) {
    const id = urlMatch[1];
    return {
      label: s,
      viewUrl: `https://drive.google.com/file/d/${id}/view`,
      previewUrl: `https://drive.google.com/file/d/${id}/preview`,
      isDirectId: true,
    };
  }

  // Direkt Google Drive File ID (AppSheet Folder-as-a-Table _ID)
  if (/^[A-Za-z0-9_-]{20,64}$/.test(s) && !s.includes(".")) {
    return {
      label: s,
      viewUrl: `https://drive.google.com/file/d/${s}/view`,
      previewUrl: `https://drive.google.com/file/d/${s}/preview`,
      isDirectId: true,
    };
  }

  // Filnamn eller sökväg -> öppna sökning i Google Drive
  const fileName = s.split("/").pop() || s;
  return {
    label: fileName,
    viewUrl: `https://drive.google.com/drive/search?q=${encodeURIComponent(fileName)}`,
    previewUrl: null,
    isDirectId: false,
  };
}

function emptyArticle(): ArticleRecord {
  return {
    Banco_Art: "",
    Customer_Art: "",
    Name: "",
    Name_Print: "",
    GTIN: "0000000000000",
    BB: 546,
    Batch: "",
    GTIN_DFP: "",
    GTIN_Pallet: "",
    Brand: "",
    DFP_Tray: "",
    Lid: "",
    Can: "Silver",
    co2_Nominal: null,
    Brix_Nominal: null,
    co2_Setting_L1: null,
    Mixer_Setting_L1: null,
    co2_Setting_L2: null,
    Mixer_Setting_L2: null,
    Mixer_Water_Setting_L2: null,
    Product_Size: 330,
    Pasteur_Temp: "72.0",
    Pallet_Type: "EUR",
    Logotype_Image: "",
    Editor: "",
    DFP_Size: 24,
    DFPs_Per_Pallet: null,
    Recepie_file: "",
    Has_Can_Label: 0,
    Can_Label_Image: "",
    Can_Label_Name: "",
    Notes: "",
    Product_Type: "ALU",
    status: "Utkast",
    active: 1,
    created_at: null,
  };
}

@customElement("article-manager")
export class ArticleManager extends LitElement {
  @property({ type: Boolean }) canEdit = false;
  @property({ type: Boolean, reflect: true }) mobile = false;

  @state() private loading = true;
  @state() private saving = false;
  @state() private scanningSearch = false;
  @state() private tableName = "Firestore · articles";
  @state() private exportingCsv = false;
  @state() private articles: ArticleRecord[] = [];
  @state() private brands: string[] = [];
  @state() private lids: string[] = [];
  @state() private lidIcons: Record<string, string> = {};
  @state() private dfpTrays: string[] = [];
  @state() private dfpSizes: number[] = [];
  @state() private weekOrders: WeekOrderItem[] = [];
  @state() private currentWeek = 0;
  @state() private currentYear = 0;

  @state() private activeTab: ArticleTab = "all";
  @state() private viewMode: "cards" | "table" = "cards";
  @state() private typeFilter: "ALL" | "ALU" | "PET" = "ALL";
  @state() private brandFilter = "ALL";
  @state() private showArchived = false;
  @state() private search = "";
  @state() private prodLineFilter: "ALL" | "B01" | "B02" | "P01" = "ALL";

  @state() private selectedArticle: ArticleRecord | null = null;
  @state() private formMode: null | "create" | "update" = null;
  @state() private formTitle = "";
  @state() private draft: ArticleRecord = emptyArticle();

  @state() private logs: ChangeLogItem[] = [];
  @state() private loadingLogs = false;
  @state() private previewDriveUrl: string | null = null;

  @state() private errorMsg = "";
  @state() private toastMsg = "";

  private toastTimer?: number;
  private searchScanner: Html5Qrcode | null = null;
  private searchOverlayEl: HTMLDivElement | null = null;

  static styles = css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
      color: #0f172a;
    }

    * {
      box-sizing: border-box;
    }

    .toolbar {
      background: #fff;
      border-radius: 12px;
      padding: 0.9rem 1.15rem;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
      margin-bottom: 1rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .toolbar-left,
    .toolbar-right {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.55rem;
    }

    .env-badge {
      font-size: 0.72rem;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 0.22rem 0.55rem;
      border-radius: 999px;
      background: #dcfce7;
      color: #166534;
      border: 1px solid #86efac;
    }

    .lid-cell {
      display: inline-flex;
      align-items: center;
      gap: 0.45rem;
      min-width: 0;
    }

    .lid-icon {
      border-radius: 50%;
      object-fit: cover;
      border: 1.5px solid #cbd5e1;
      background: #fff;
      flex-shrink: 0;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.12);
    }

    .seg {
      display: inline-flex;
      background: #e2e8f0;
      padding: 3px;
      border-radius: 9px;
      gap: 3px;
    }

    .seg button {
      border: none;
      background: transparent;
      color: #475569;
      padding: 0.42rem 0.8rem;
      border-radius: 7px;
      font-weight: 700;
      font-size: 0.83rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .seg button.active {
      background: #fff;
      color: #0f172a;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.14);
    }

    .count-pill {
      font-size: 0.72rem;
      font-weight: 800;
      padding: 1px 6px;
      border-radius: 999px;
      background: #dc2626;
      color: #fff;
    }

    .filter-bar {
      background: #fff;
      border-radius: 12px;
      padding: 0.75rem 1rem;
      box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
      margin-bottom: 1rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.65rem;
    }

    input[type="search"],
    input[type="text"],
    input[type="number"],
    select,
    textarea {
      padding: 0.48rem 0.7rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.88rem;
      font-family: inherit;
      color: #0f172a;
      background: #fff;
    }

    input:focus,
    select:focus,
    textarea:focus {
      outline: none;
      border-color: #2563eb;
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
    }

    input.invalid {
      border-color: #dc2626;
      background: #fef2f2;
    }

    input.valid {
      border-color: #16a34a;
      background: #f0fdf4;
    }

    button.primary {
      background: #2563eb;
      color: #fff;
      border: none;
      padding: 0.5rem 0.95rem;
      border-radius: 8px;
      font-weight: 700;
      font-size: 0.85rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    button.success {
      background: #16a34a;
      color: #fff;
      border: none;
      padding: 0.5rem 0.95rem;
      border-radius: 8px;
      font-weight: 700;
      font-size: 0.85rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    button.secondary {
      background: #334155;
      color: #fff;
      border: none;
      padding: 0.48rem 0.9rem;
      border-radius: 8px;
      font-weight: 700;
      font-size: 0.84rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    button.ghost {
      background: #f1f5f9;
      color: #1e293b;
      border: 1px solid #cbd5e1;
      padding: 0.42rem 0.78rem;
      border-radius: 8px;
      font-weight: 700;
      font-size: 0.82rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    button.danger {
      background: #dc2626;
      color: #fff;
      border: none;
      padding: 0.48rem 0.9rem;
      border-radius: 8px;
      font-weight: 700;
      font-size: 0.84rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    button:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .brand-group {
      margin-bottom: 1.25rem;
    }

    .brand-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.45rem 0.75rem;
      background: #e2e8f0;
      border-radius: 8px;
      font-weight: 800;
      font-size: 0.9rem;
      color: #1e293b;
      margin-bottom: 0.6rem;
    }

    .cards-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
      gap: 0.75rem;
    }

    .art-card {
      background: #fff;
      border: 1.5px solid #e2e8f0;
      border-radius: 12px;
      padding: 0.9rem 1rem;
      cursor: pointer;
      transition: border-color 0.12s, box-shadow 0.12s;
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
    }

    .art-card:hover {
      border-color: #2563eb;
      box-shadow: 0 4px 12px rgba(37, 99, 235, 0.1);
    }

    .art-card.archived {
      opacity: 0.65;
      background: #f8fafc;
    }

    .art-num {
      font-size: 1.15rem;
      font-weight: 900;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .art-num.godkand {
      color: #15803d;
    }

    .art-num.utkast {
      color: #dc2626;
    }

    .art-num.granskad {
      color: #b45309;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.72rem;
      font-weight: 800;
    }

    .badge-alu {
      background: #dbeafe;
      color: #1d4ed8;
    }

    .badge-pet {
      background: #dcfce7;
      color: #15803d;
    }

    .badge-ok {
      background: #dcfce7;
      color: #166534;
    }

    .badge-warn {
      background: #fef3c7;
      color: #92400e;
    }

    .badge-bad {
      background: #fee2e2;
      color: #991b1b;
    }

    .badge-muted {
      background: #e2e8f0;
      color: #475569;
    }

    .art-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
      font-size: 0.8rem;
      color: #475569;
    }

    .card-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      margin-top: 0.35rem;
      padding-top: 0.55rem;
      border-top: 1px solid #f1f5f9;
    }

    .table-wrap {
      background: #fff;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.84rem;
    }

    th {
      background: #f8fafc;
      color: #475569;
      text-align: left;
      padding: 0.65rem 0.75rem;
      border-bottom: 1.5px solid #e2e8f0;
      font-size: 0.76rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      white-space: nowrap;
    }

    td {
      padding: 0.6rem 0.75rem;
      border-bottom: 1px solid #f1f5f9;
      vertical-align: middle;
    }

    tbody tr:hover {
      background: #f8fafc;
    }

    .detail-panel {
      background: #fff;
      border-radius: 14px;
      padding: 1.25rem 1.4rem;
      box-shadow: 0 2px 12px rgba(15, 23, 42, 0.08);
    }

    .detail-header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 1rem;
      padding-bottom: 1rem;
      border-bottom: 1.5px solid #e2e8f0;
      margin-bottom: 1.15rem;
    }

    .section-card {
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 1rem 1.15rem;
      margin-bottom: 1rem;
      background: #f8fafc;
    }

    .section-title {
      margin: 0 0 0.85rem;
      font-size: 0.94rem;
      font-weight: 800;
      color: #0f172a;
      display: flex;
      align-items: center;
      gap: 7px;
    }

    .kv-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
      gap: 0.65rem;
    }

    .kv-box {
      background: #fff;
      border: 1px solid #e2e8f0;
      border-radius: 9px;
      padding: 0.55rem 0.75rem;
    }

    .kv-box small {
      display: block;
      font-size: 0.72rem;
      font-weight: 700;
      color: #64748b;
      margin-bottom: 2px;
    }

    .kv-box strong {
      font-size: 0.92rem;
      color: #0f172a;
      word-break: break-word;
    }

    .kv-box.highlight {
      border-color: #93c5fd;
      background: #eff6ff;
    }

    .line-settings-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 0.75rem;
      margin-top: 0.75rem;
    }

    .line-box {
      background: #fff;
      border: 1.5px solid #cbd5e1;
      border-radius: 10px;
      padding: 0.8rem 0.95rem;
    }

    .line-box h4 {
      margin: 0 0 0.55rem;
      font-size: 0.86rem;
      color: #1e3a8a;
    }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 0.8rem;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .field.span-2 {
      grid-column: span 2;
    }

    .field label {
      font-size: 0.77rem;
      font-weight: 700;
      color: #334155;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
    }

    .hint-ok {
      color: #15803d;
      font-size: 0.74rem;
      font-weight: 700;
    }

    .hint-err {
      color: #dc2626;
      font-size: 0.74rem;
      font-weight: 700;
    }

    .recipe-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      border-radius: 10px;
      padding: 0.75rem 1rem;
      margin-bottom: 1rem;
    }

    .toast {
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 900;
      background: #166534;
      color: #fff;
      padding: 0.75rem 1.15rem;
      border-radius: 10px;
      font-weight: 700;
      font-size: 0.88rem;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.25);
    }

    .err-box {
      background: #fee2e2;
      color: #991b1b;
      border: 1px solid #fca5a5;
      border-radius: 10px;
      padding: 0.75rem 1rem;
      margin-bottom: 1rem;
      font-weight: 700;
      font-size: 0.88rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 1rem;
    }

    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 950;
      background: rgba(15, 23, 42, 0.7);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
    }

    .preview-modal {
      background: #fff;
      border-radius: 12px;
      width: 960px;
      max-width: 95vw;
      height: 86vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .preview-modal-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.75rem 1rem;
      background: #0f172a;
      color: #fff;
    }

    .preview-modal iframe {
      flex: 1;
      width: 100%;
      border: none;
    }

    .scan-search-btn {
      background: #0f172a;
      color: #fff;
      border: none;
      padding: 0.5rem 0.9rem;
      border-radius: 8px;
      font-weight: 700;
      font-size: 0.85rem;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      white-space: nowrap;
    }

    .scan-search-btn:active {
      transform: scale(0.98);
    }

    .search-row {
      flex: 1;
      min-width: 240px;
      display: flex;
      gap: 0.5rem;
      align-items: stretch;
    }

    :host([mobile]) .toolbar,
    :host([mobile]) .filter-bar,
    :host([mobile]) .detail-panel {
      border-radius: 12px;
      padding: 0.85rem;
    }

    :host([mobile]) .toolbar-left,
    :host([mobile]) .toolbar-right {
      width: 100%;
    }

    :host([mobile]) .seg {
      overflow-x: auto;
      max-width: 100%;
      scrollbar-width: none;
    }

    :host([mobile]) .seg button {
      white-space: nowrap;
      padding: 0.48rem 0.7rem;
      font-size: 0.8rem;
    }

    :host([mobile]) .scan-search-btn {
      min-height: 46px;
      padding: 0 14px;
      font-size: 0.9rem;
    }

    :host([mobile]) .search-row {
      width: 100%;
      min-width: 100%;
    }

    :host([mobile]) .search-row input[type="search"] {
      min-height: 46px;
      font-size: 0.96rem;
    }

    :host([mobile]) .cards-grid {
      grid-template-columns: 1fr;
    }

    :host([mobile]) .kv-grid {
      grid-template-columns: repeat(2, 1fr);
    }

    :host([mobile]) .view-mode-seg {
      display: none;
    }

    @media (max-width: 760px) {
      .toolbar,
      .filter-bar,
      .detail-panel {
        padding: 0.85rem;
      }
      .seg {
        overflow-x: auto;
        max-width: 100%;
      }
      .seg button {
        white-space: nowrap;
      }
      .search-row {
        width: 100%;
        min-width: 100%;
      }
      .scan-search-btn,
      .search-row input[type="search"] {
        min-height: 46px;
      }
      .cards-grid {
        grid-template-columns: 1fr;
      }
      .kv-grid {
        grid-template-columns: repeat(2, 1fr);
      }
      .field.span-2 {
        grid-column: span 1;
      }
    }
  `;

  connectedCallback() {
    super.connectedCallback();
    void this.loadAll();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    void this.stopSearchScanner();
  }

  private async startSearchScanner() {
    if (this.scanningSearch) return;
    this.errorMsg = "";
    this.scanningSearch = true;

    const readerId = `sub-art-scan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const overlay = document.createElement("div");
    overlay.style.cssText = [
      "position:fixed",
      "inset:0",
      "z-index:99999",
      "background:#020617",
      "display:flex",
      "flex-direction:column",
      "color:#fff",
      "font-family:system-ui,-apple-system,sans-serif",
      "padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)",
    ].join(";");

    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;padding:14px 16px;background:#0f172a;border-bottom:1px solid #1e293b;";
    header.innerHTML = `
      <div>
        <div style="font-weight:800;font-size:1rem;display:flex;align-items:center;gap:8px;">${faIconHtml("barcode")} Sök artikel med GTIN</div>
        <div style="font-size:0.8rem;color:#94a3b8;margin-top:2px;">Skanna burkens EAN eller kartongens DFP-GTIN</div>
      </div>
    `;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.innerHTML = `${faIconHtml("xmark")} Stäng`;
    closeBtn.style.cssText =
      "background:#dc2626;color:#fff;border:none;border-radius:10px;padding:10px 16px;font-weight:700;font-size:0.95rem;cursor:pointer;display:inline-flex;align-items:center;gap:6px;";
    closeBtn.onclick = () => void this.stopSearchScanner();
    header.appendChild(closeBtn);

    const body = document.createElement("div");
    body.style.cssText =
      "flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;overflow:hidden;";

    const readerBox = document.createElement("div");
    readerBox.id = readerId;
    readerBox.style.cssText =
      "width:100%;max-width:440px;border-radius:14px;overflow:hidden;background:#000;";
    body.appendChild(readerBox);

    const hint = document.createElement("div");
    hint.textContent = "Rikta kameran mot streckkoden på burk, kartong eller pall";
    hint.style.cssText = "margin-top:14px;font-size:0.85rem;color:#cbd5e1;text-align:center;";
    body.appendChild(hint);

    overlay.appendChild(header);
    overlay.appendChild(body);
    document.body.appendChild(overlay);
    this.searchOverlayEl = overlay;

    try {
      const qr = new Html5Qrcode(readerId, {
        formatsToSupport: SEARCH_SCAN_FORMATS,
        verbose: false,
      });
      this.searchScanner = qr;

      await qr.start(
        { facingMode: "environment" },
        {
          fps: 12,
          qrbox: { width: 280, height: 140 },
          aspectRatio: 1.333,
        },
        (decodedText) => {
          const clean = decodedText.trim();
          if (typeof navigator !== "undefined" && "vibrate" in navigator) {
            try {
              navigator.vibrate(80);
            } catch {
              // ignore
            }
          }
          void this.stopSearchScanner();
          this.handleBarcodeLookup(clean);
        },
        () => {
          // Ignorera olästa bildrutor
        }
      );
    } catch (err: any) {
      console.error("Kunde inte starta streckkodsskanner:", err);
      this.errorMsg =
        err?.name === "NotAllowedError" || err?.message?.includes("Permission")
          ? "Kamerabehörighet nekad. Tillåt kamera i webbläsaren eller skriv GTIN i sökfältet."
          : "Kunde inte starta kameran på denna enhet. Skriv GTIN i sökfältet.";
      await this.stopSearchScanner();
    }
  }

  private async stopSearchScanner() {
    const qr = this.searchScanner;
    this.searchScanner = null;
    if (qr) {
      try {
        if (qr.isScanning) await qr.stop();
        qr.clear();
      } catch {
        // ignore
      }
    }
    if (this.searchOverlayEl) {
      this.searchOverlayEl.remove();
      this.searchOverlayEl = null;
    }
    this.scanningSearch = false;
  }

  private handleBarcodeLookup(code: string) {
    const activeMatches = this.articles.filter(
      (a) =>
        a.active === 1 &&
        (barcodeMatches(a.GTIN, code) ||
          barcodeMatches(a.GTIN_DFP, code) ||
          barcodeMatches(a.GTIN_Pallet, code) ||
          barcodeMatches(a.Banco_Art, code) ||
          barcodeMatches(a.Customer_Art, code))
    );

    if (activeMatches.length === 1) {
      const hit = activeMatches[0];
      this.activeTab = "all";
      this.formMode = null;
      this.selectedArticle = hit;
      this.search = "";
      this.showToast(`Hittade ${hit.Banco_Art} – ${hit.Name}`);
      return;
    }

    if (activeMatches.length > 1) {
      this.activeTab = "all";
      this.typeFilter = "ALL";
      this.brandFilter = "ALL";
      this.selectedArticle = null;
      this.formMode = null;
      this.search = code;
      this.showToast(`Hittade ${activeMatches.length} artiklar med streckkod ${code}`);
      return;
    }

    // Kolla även arkiverade om ingen aktiv matchade
    const archivedMatch = this.articles.find(
      (a) =>
        a.active === 0 &&
        (barcodeMatches(a.GTIN, code) ||
          barcodeMatches(a.GTIN_DFP, code) ||
          barcodeMatches(a.GTIN_Pallet, code) ||
          barcodeMatches(a.Banco_Art, code))
    );
    if (archivedMatch) {
      this.activeTab = "all";
      this.showArchived = true;
      this.selectedArticle = archivedMatch;
      this.showToast(`Hittade arkiverad artikel ${archivedMatch.Banco_Art}`);
      return;
    }

    this.activeTab = "all";
    this.typeFilter = "ALL";
    this.brandFilter = "ALL";
    this.selectedArticle = null;
    this.formMode = null;
    this.search = code;
    this.errorMsg = `Ingen artikel hittades med streckkod '${code}'.`;
  }

  private showToast(msg: string) {
    this.toastMsg = msg;
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastMsg = ""), 3400);
  }

  private async loadAll() {
    this.loading = true;
    this.errorMsg = "";
    try {
      const res = await callFn<{
        ok: boolean;
        tableName: string;
        week: number;
        year: number;
        articles: ArticleRecord[];
        brands: string[];
        lids: string[];
        dfpTrays: string[];
        dfpSizes: number[];
        weekOrders: WeekOrderItem[];
        lidIcons?: Record<string, string>;
      }>("getArticlesData");

      this.tableName = res.tableName || "Firestore · articles";
      this.currentWeek = res.week;
      this.currentYear = res.year;
      this.articles = res.articles ?? [];
      this.brands = res.brands ?? [];
      this.lids = res.lids ?? [];
      this.lidIcons = res.lidIcons ?? {};
      this.dfpTrays = res.dfpTrays ?? [];
      this.dfpSizes = res.dfpSizes ?? [];
      this.weekOrders = res.weekOrders ?? [];

      if (this.selectedArticle) {
        const refreshed = this.articles.find((x) => x.Banco_Art === this.selectedArticle!.Banco_Art);
        this.selectedArticle = refreshed ?? null;
      }
    } catch (err: any) {
      console.error("Kunde inte ladda artiklar:", err);
      this.errorMsg = err?.message ?? "Kunde inte ladda artiklar.";
    } finally {
      this.loading = false;
    }
  }

  private async loadChangeLog() {
    this.loadingLogs = true;
    try {
      const res = await callFn<{ ok: boolean; logs: ChangeLogItem[] }>("getArticleChangeLog");
      this.logs = res.logs ?? [];
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte hämta ändringslogg.";
    } finally {
      this.loadingLogs = false;
    }
  }

  private get unvalidatedCount(): number {
    return this.articles.filter((a) => a.active === 1 && a.status !== "Godkänd").length;
  }

  private get filteredArticles(): ArticleRecord[] {
    const q = this.search.trim().toLowerCase();
    return this.articles.filter((a) => {
      if (this.activeTab === "validate") {
        if (a.active !== 1 || a.status === "Godkänd") return false;
      } else if (!this.showArchived && a.active !== 1) {
        return false;
      }
      if (this.typeFilter !== "ALL" && a.Product_Type !== this.typeFilter) return false;
      if (this.brandFilter !== "ALL" && (a.Brand || "Övrigt") !== this.brandFilter) return false;
      if (!q) return true;
      return (
        a.Banco_Art.toLowerCase().includes(q) ||
        a.Name.toLowerCase().includes(q) ||
        (a.Customer_Art ?? "").toLowerCase().includes(q) ||
        (a.Brand ?? "").toLowerCase().includes(q) ||
        (a.GTIN ?? "").toLowerCase().includes(q) ||
        (a.GTIN_DFP ?? "").toLowerCase().includes(q) ||
        (a.GTIN_Pallet ?? "").toLowerCase().includes(q) ||
        barcodeMatches(a.GTIN, q) ||
        barcodeMatches(a.GTIN_DFP, q) ||
        (a.Notes ?? "").toLowerCase().includes(q)
      );
    });
  }

  private get groupedArticles(): Array<[string, ArticleRecord[]]> {
    const map = new Map<string, ArticleRecord[]>();
    for (const a of this.filteredArticles) {
      const key = a.Brand?.trim() || "Övrigt";
      const list = map.get(key) ?? [];
      list.push(a);
      map.set(key, list);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], "sv"));
  }

  private openCreateForm() {
    this.formMode = "create";
    this.formTitle = "Skapa ny artikel";
    this.draft = emptyArticle();
    this.selectedArticle = null;
    this.errorMsg = "";
  }

  private openEditForm(a: ArticleRecord) {
    this.formMode = "update";
    this.formTitle = `Redigera artikel ${a.Banco_Art}`;
    this.draft = { ...a };
    this.errorMsg = "";
  }

  private openCopyForm(a: ArticleRecord) {
    this.formMode = "create";
    this.formTitle = `Redigera kopia (baserad på ${a.Banco_Art})`;
    this.draft = {
      ...a,
      Banco_Art: "",
      Batch: "",
      status: "Utkast",
      active: 1,
      created_at: null,
    };
    this.selectedArticle = null;
    this.errorMsg = "";
  }

  private patchDraft(patch: Partial<ArticleRecord>) {
    this.draft = { ...this.draft, ...patch };
  }

  private async handleSaveDraft(e: Event) {
    e.preventDefault();
    if (!this.formMode) return;

    const gtin = (this.draft.GTIN ?? "").trim();
    if (gtin && !isValidEan13(gtin)) {
      this.errorMsg = "Ogiltig EAN-13 streckkod på burk (13 siffror med korrekt checksiffra krävs).";
      return;
    }
    const gtinDfp = (this.draft.GTIN_DFP ?? "").trim();
    if (gtinDfp && !isValidGtin13Or14(gtinDfp)) {
      this.errorMsg = "Ogiltig kartong-streckkod GTIN_DFP (13 eller 14 siffror med korrekt checksiffra krävs).";
      return;
    }

    this.saving = true;
    this.errorMsg = "";
    try {
      const res = await callFn<{ ok: boolean; article: ArticleRecord }>("saveArticle", {
        mode: this.formMode,
        article: this.draft,
      });
      const wasCreate = this.formMode === "create";
      this.formMode = null;
      await this.loadAll();
      if (res.article) {
        this.selectedArticle =
          this.articles.find((x) => x.Banco_Art === res.article.Banco_Art) ?? res.article;
      }
      this.showToast(
        wasCreate
          ? `Artikel ${res.article?.Banco_Art} skapad i ${this.tableName}`
          : `Artikel ${res.article?.Banco_Art} uppdaterad i ${this.tableName}`
      );
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte spara artikel.";
    } finally {
      this.saving = false;
    }
  }

  private async handleValidate(a: ArticleRecord, e?: Event) {
    e?.stopPropagation();
    this.saving = true;
    this.errorMsg = "";
    try {
      await callFn("setArticleStatus", { bancoArt: a.Banco_Art, status: "Godkänd" });
      await this.loadAll();
      this.showToast(`Artikel ${a.Banco_Art} markerad som Godkänd`);
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte validera artikel.";
    } finally {
      this.saving = false;
    }
  }

  private normalizeLidKey(raw: string): string {
    return raw
      .trim()
      .toLowerCase()
      .replace(/^images-lid-icons\//i, "")
      .replace(/\.(png|jpe?g|webp|gif|svg)$/i, "")
      .replace(/[\/\\]+/g, " ")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  private getLidIconUrl(lid: string | null | undefined): string {
    if (!lid) return "";
    const key = this.normalizeLidKey(lid);
    const storagePath = this.lidIcons[key];
    if (!storagePath) return "";
    return `https://europe-west1-substrum-fire.cloudfunctions.net/lidIcon?path=${encodeURIComponent(storagePath)}`;
  }

  private renderLidWithIcon(lid: string | null | undefined, size = 26) {
    const label = lid || "–";
    const url = this.getLidIconUrl(lid);
    if (!url) return html`${label}`;
    return html`
      <span class="lid-cell">
        <img
          class="lid-icon"
          src=${url}
          alt=${label}
          title=${label}
          loading="lazy"
          style="width:${size}px;height:${size}px;"
          @error=${(e: Event) => {
            (e.currentTarget as HTMLImageElement).style.display = "none";
          }}
        />
        <span>${label}</span>
      </span>
    `;
  }

  private async handleExportCsv() {
    this.exportingCsv = true;
    this.errorMsg = "";
    try {
      const res = await callFn<{
        ok: boolean;
        filename: string;
        rowCount: number;
        csv: string;
        storageSaved: boolean;
      }>("exportArticlesCsv");

      const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename || "artiklar.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      this.showToast(
        `Exporterade ${res.rowCount} artiklar till artiklar.csv${
          res.storageSaved ? " (även sparad i Cloud Storage)" : ""
        }`
      );
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte exportera artiklar.csv.";
    } finally {
      this.exportingCsv = false;
    }
  }

  private async handleArchiveToggle(a: ArticleRecord, e?: Event) {
    e?.stopPropagation();
    const nextActive = a.active === 0;
    const msg = nextActive
      ? `Återställa artikeln ${a.Banco_Art} (${a.Name}) som aktiv?`
      : `Sätta artikeln ${a.Banco_Art} (${a.Name}) till inaktiv (arkivera)?`;
    if (!confirm(msg)) return;

    this.saving = true;
    this.errorMsg = "";
    try {
      await callFn("archiveArticle", { bancoArt: a.Banco_Art, active: nextActive });
      await this.loadAll();
      if (!nextActive && !this.showArchived && this.selectedArticle?.Banco_Art === a.Banco_Art) {
        this.selectedArticle = null;
      }
      this.showToast(
        nextActive ? `Artikel ${a.Banco_Art} återställd` : `Artikel ${a.Banco_Art} arkiverad`
      );
    } catch (err: any) {
      this.errorMsg = err?.message ?? "Kunde inte uppdatera arkivstatus.";
    } finally {
      this.saving = false;
    }
  }

  private jumpToArticleByCode(bancoArt: string) {
    const found = this.articles.find((a) => a.Banco_Art === bancoArt);
    if (!found) {
      this.errorMsg = `Hittade ingen artikel med nr '${bancoArt}' i ${this.tableName}.`;
      return;
    }
    this.selectedArticle = found;
    this.formMode = null;
    this.activeTab = "all";
  }

  private statusClass(status?: string | null): string {
    if (status === "Godkänd") return "godkand";
    if (status === "Granskad") return "granskad";
    return "utkast";
  }

  private renderStatusIcon(status?: string | null) {
    if (status === "Godkänd") return faIcon("circleCheck", { color: "#15803d" });
    if (status === "Granskad") return faIcon("clipboardCheck", { color: "#b45309" });
    return faIcon("eye", { color: "#dc2626" });
  }

  private renderDetailView(a: ArticleRecord) {
    const isFazer = (a.Brand ?? "").toLowerCase().includes("fazer");
    const unitsPerPallet =
      a.DFP_Size != null && a.DFPs_Per_Pallet != null ? a.DFP_Size * a.DFPs_Per_Pallet : null;
    const recipe = resolveDriveRecipeLinks(a.Recepie_file);

    return html`
      <div class="detail-panel">
        <div class="detail-header">
          <div>
            <button
              type="button"
              class="ghost"
              style="margin-bottom:0.6rem;"
              @click=${() => (this.selectedArticle = null)}
            >
              ${faIcon("arrowLeft")} Tillbaka till artikellistan
            </button>
            <div style="display:flex;align-items:center;gap:0.65rem;flex-wrap:wrap;">
              <span class="art-num ${this.statusClass(a.status)}" style="font-size:1.5rem;">
                ${this.renderStatusIcon(a.status)} ${a.Banco_Art}
              </span>
              <span class="badge ${a.Product_Type === "PET" ? "badge-pet" : "badge-alu"}">
                ${a.Product_Type || "ALU"}
              </span>
              <span
                class="badge ${a.status === "Godkänd"
                  ? "badge-ok"
                  : a.status === "Granskad"
                  ? "badge-warn"
                  : "badge-bad"}"
              >
                ${a.status || "Utkast"}
              </span>
              ${a.active === 0 ? html`<span class="badge badge-muted">Arkiverad</span>` : ""}
            </div>
            <h2 style="margin:0.35rem 0 0.25rem;font-size:1.2rem;">${a.Name}</h2>
            <div style="font-size:0.82rem;color:#64748b;display:flex;flex-wrap:wrap;gap:0.5rem 1.25rem;">
              <span>Märke: <strong>${a.Brand || "–"}</strong></span>
              <span>Redigerad av: <strong>${a.Editor || "–"}</strong></span>
              ${a.created_at
                ? html`<span>Skapad: <strong>${a.created_at.slice(0, 10)}</strong></span>`
                : ""}
            </div>
          </div>

          ${this.canEdit
            ? html`
                <div style="display:flex;flex-wrap:wrap;gap:0.45rem;">
                  ${a.status !== "Godkänd"
                    ? html`
                        <button
                          type="button"
                          class="success"
                          ?disabled=${this.saving}
                          @click=${() => this.handleValidate(a)}
                        >
                          ${faIcon("circleCheck")} Validera (Godkänd)
                        </button>
                      `
                    : ""}
                  <button type="button" class="primary" @click=${() => this.openEditForm(a)}>
                    ${faIcon("penToSquare")} Redigera
                  </button>
                  <button type="button" class="secondary" @click=${() => this.openCopyForm(a)}>
                    ${faIcon("copy")} Redigera kopia
                  </button>
                  <button
                    type="button"
                    class=${a.active === 0 ? "ghost" : "danger"}
                    ?disabled=${this.saving}
                    @click=${() => this.handleArchiveToggle(a)}
                  >
                    ${a.active === 0
                      ? html`${faIcon("rotateLeft")} Återställ`
                      : html`${faIcon("boxArchive")} Arkivera`}
                  </button>
                </div>
              `
            : ""}
        </div>

        ${recipe
          ? html`
              <div class="recipe-banner">
                <div>
                  <div style="font-weight:800;font-size:0.9rem;color:#1e3a8a;">
                    ${faIcon("filePdf")} Receptfil (Google Drive)
                  </div>
                  <div style="font-size:0.8rem;color:#475569;margin-top:2px;font-family:ui-monospace,monospace;">
                    ${recipe.label}
                  </div>
                </div>
                <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
                  ${recipe.previewUrl
                    ? html`
                        <button
                          type="button"
                          class="primary"
                          @click=${() => (this.previewDriveUrl = recipe.previewUrl)}
                        >
                          ${faIcon("eye")} Förhandsgranska PDF
                        </button>
                      `
                    : ""}
                  <a
                    href=${recipe.viewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style="text-decoration:none;"
                  >
                    <button type="button" class="secondary">
                      ${faIcon("upRightFromSquare")} ${recipe.isDirectId ? "Öppna i Drive" : "Sök i Google Drive"}
                    </button>
                  </a>
                </div>
              </div>
            `
          : ""}

        <!-- Sektion 1: Märkningsdata -->
        <div class="section-card">
          <h3 class="section-title">${faIcon("barcode")} Data för märkning</h3>
          <div class="kv-grid">
            <div class="kv-box"><small>Artnr (Banco_Art)</small><strong>${a.Banco_Art}</strong></div>
            <div class="kv-box"><small>Kunds artnr</small><strong>${a.Customer_Art || "–"}</strong></div>
            <div class="kv-box"><small>Kundens benämning (Etikett)</small><strong>${a.Name_Print || a.Name}</strong></div>
            <div class="kv-box"><small>Batch-prefix</small><strong>${a.Batch || a.Banco_Art}</strong></div>
            <div class="kv-box highlight">
              <small>Bäst före (+${a.BB ?? 546} dagar från idag)</small>
              <strong>${calcBestBefore(a.BB)}</strong>
            </div>
            ${isFazer
              ? html`
                  <div class="kv-box highlight">
                    <small>Julianskt datum (Fazer, idag)</small>
                    <strong>${calcJulianDate()}</strong>
                  </div>
                `
              : ""}
            <div class="kv-box"><small>EAN (Streckkod Burk)</small><strong style="font-family:ui-monospace,monospace;">${a.GTIN || "–"}</strong></div>
            <div class="kv-box"><small>Kartongens streckkod (DFP GTIN)</small><strong style="font-family:ui-monospace,monospace;">${a.GTIN_DFP || "–"}</strong></div>
            <div class="kv-box"><small>Streckkod Pall</small><strong style="font-family:ui-monospace,monospace;">${a.GTIN_Pallet || "–"}</strong></div>
          </div>
          ${a.Notes
            ? html`
                <div class="kv-box" style="margin-top:0.65rem;background:#fefce8;border-color:#fde047;">
                  <small>Anteckningar</small>
                  <strong>${a.Notes}</strong>
                </div>
              `
            : ""}
        </div>

        <!-- Sektion 2: Förpackningsinformation -->
        <div class="section-card">
          <h3 class="section-title">${faIcon("boxOpen")} Förpackningsinformation</h3>
          <div class="kv-grid">
            <div class="kv-box"><small>Produkttyp (Material)</small><strong>${a.Product_Type || "–"}</strong></div>
            <div class="kv-box"><small>Produktstorlek</small><strong>${a.Product_Size != null ? `${a.Product_Size} ml` : "–"}</strong></div>
            <div class="kv-box"><small>Burktyp</small><strong>${a.Can || "–"}</strong></div>
            <div class="kv-box"><small>Locktyp</small><strong>${this.renderLidWithIcon(a.Lid, 42)}</strong></div>
            <div class="kv-box"><small>Etiketteras</small><strong>${a.Has_Can_Label ? "Ja" : "Nej"}</strong></div>
            <div class="kv-box">
              <small>${a.Has_Can_Label ? "Burketikett Benämning/Artnr" : "Burk med tryck Benämning/Artnr"}</small>
              <strong>${a.Can_Label_Name || "–"}</strong>
            </div>
            <div class="kv-box"><small>Kartongtyp (DFP_Tray)</small><strong>${a.DFP_Tray || "–"}</strong></div>
            <div class="kv-box"><small>Enheter per tråg</small><strong>${a.DFP_Size ?? "–"}</strong></div>
            <div class="kv-box"><small>Antal tråg per pall</small><strong>${a.DFPs_Per_Pallet ?? "–"}</strong></div>
            <div class="kv-box highlight">
              <small>Antal enheter per pall (beräknat)</small>
              <strong>${unitsPerPallet != null ? unitsPerPallet.toLocaleString("sv-SE") : "–"}</strong>
            </div>
            <div class="kv-box"><small>Palltyp</small><strong>${a.Pallet_Type || "–"}</strong></div>
            <div class="kv-box"><small>Logotypbild (BarTender)</small><strong>${a.Logotype_Image || "–"}</strong></div>
          </div>
        </div>

        <!-- Sektion 3: Fyllningsinformation -->
        <div class="section-card">
          <h3 class="section-title">${faIcon("flask")} Fyllningsinformation</h3>
          <div class="kv-grid">
            <div class="kv-box highlight"><small>Kolsyra riktvärde</small><strong>${a.co2_Nominal != null ? `${a.co2_Nominal} g/l` : "–"}</strong></div>
            <div class="kv-box highlight"><small>Brix riktvärde</small><strong>${a.Brix_Nominal ?? "–"}</strong></div>
            <div class="kv-box highlight"><small>Pastöriseringstemperatur</small><strong>${a.Pasteur_Temp ? `${a.Pasteur_Temp} °C` : "–"}</strong></div>
          </div>

          <div class="line-settings-grid">
            <div class="line-box">
              <h4>${faIcon("industry")} Inställningar Linje B01</h4>
              <div class="kv-grid">
                <div class="kv-box"><small>Kolsyrainställning B01</small><strong>${a.co2_Setting_L1 ?? "–"}</strong></div>
                <div class="kv-box"><small>Mixerinställning B01</small><strong>${a.Mixer_Setting_L1 ?? "–"}</strong></div>
              </div>
            </div>
            <div class="line-box">
              <h4>${faIcon("industry")} Inställningar Linje B02</h4>
              <div class="kv-grid">
                <div class="kv-box"><small>Kolsyrainställning B02</small><strong>${a.co2_Setting_L2 ?? "–"}</strong></div>
                <div class="kv-box"><small>Mixerinställning B02</small><strong>${a.Mixer_Setting_L2 ?? "–"}</strong></div>
                <div class="kv-box"><small>Vattenpumpinställning B02</small><strong>${a.Mixer_Water_Setting_L2 ?? "–"}</strong></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private renderFormView() {
    const d = this.draft;
    const eanOk = isValidEan13(d.GTIN ?? "");
    const dfpOk = isValidGtin13Or14(d.GTIN_DFP ?? "");
    const unitsPerPallet =
      d.DFP_Size != null && d.DFPs_Per_Pallet != null ? d.DFP_Size * d.DFPs_Per_Pallet : null;
    const isFazer = (d.Brand ?? "").toLowerCase().includes("fazer");

    return html`
      <div class="detail-panel">
        <div class="detail-header">
          <div>
            <h2 style="margin:0;font-size:1.2rem;">${faIcon("penToSquare")} ${this.formTitle}</h2>
            <p style="margin:0.25rem 0 0;font-size:0.82rem;color:#64748b;">
              Sparar direkt till <strong>${this.tableName}</strong> med full ändringslogg i <code>article_change_log</code>.
            </p>
          </div>
          <button type="button" class="ghost" @click=${() => (this.formMode = null)}>
            ${faIcon("xmark")} Avbryt
          </button>
        </div>

        <form @submit=${this.handleSaveDraft}>
          <!-- Sektion 1: Märkningsdata -->
          <div class="section-card">
            <h3 class="section-title">${faIcon("barcode")} Data för märkning</h3>
            <div class="form-grid">
              <div class="field">
                <label>Artnr (Banco_Art) *</label>
                <input
                  type="text"
                  required
                  maxlength="20"
                  ?readonly=${this.formMode === "update"}
                  placeholder="T.ex. 27889"
                  .value=${d.Banco_Art}
                  @input=${(e: Event) => {
                    const val = (e.target as HTMLInputElement).value;
                    this.patchDraft({
                      Banco_Art: val,
                      Batch: d.Batch || val,
                    });
                  }}
                />
              </div>

              <div class="field">
                <label>Kunds artnr</label>
                <input
                  type="text"
                  maxlength="20"
                  .value=${d.Customer_Art ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Customer_Art: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>Märke (Brand)</label>
                <input
                  type="text"
                  list="art-brands-list"
                  placeholder="Välj eller skriv nytt märke"
                  .value=${d.Brand ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Brand: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>Status</label>
                <select
                  .value=${d.status ?? "Utkast"}
                  @change=${(e: Event) =>
                    this.patchDraft({ status: (e.target as HTMLSelectElement).value })}
                >
                  <option value="Utkast" ?selected=${d.status === "Utkast"}>Utkast</option>
                  <option value="Granskad" ?selected=${d.status === "Granskad"}>Granskad</option>
                  <option value="Godkänd" ?selected=${d.status === "Godkänd"}>Godkänd</option>
                </select>
              </div>

              <div class="field span-2">
                <label>Benämning (Name) *</label>
                <input
                  type="text"
                  required
                  maxlength="255"
                  .value=${d.Name}
                  @input=${(e: Event) => {
                    const val = (e.target as HTMLInputElement).value;
                    const syncPrint = !d.Name_Print || d.Name_Print === d.Name;
                    this.patchDraft({
                      Name: val,
                      ...(syncPrint ? { Name_Print: val } : {}),
                    });
                  }}
                />
              </div>

              <div class="field span-2">
                <label>Kundens benämning (för etikett)</label>
                <input
                  type="text"
                  .value=${d.Name_Print ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Name_Print: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field span-2">
                <sub-barcode-scanner
                  label="EAN (Streckkod Burk – 13 siffror)"
                  placeholder="0000000000000"
                  .value=${d.GTIN ?? ""}
                  @value-change=${(e: CustomEvent) => this.patchDraft({ GTIN: e.detail.value })}
                ></sub-barcode-scanner>
                ${d.GTIN && d.GTIN !== "0000000000000"
                  ? eanOk
                    ? html`<span class="hint-ok">${faIcon("circleCheck")} Giltig EAN-13 checksiffra</span>`
                    : html`<span class="hint-err">${faIcon("circleXmark")} Ogiltig EAN-13 (måste vara 13 siffror med giltig checksiffra)</span>`
                  : ""}
              </div>

              <div class="field span-2">
                <sub-barcode-scanner
                  label="Kartongens streckkod (DFP GTIN – 13/14 siffror)"
                  placeholder="Skanna eller skriv kartong-GTIN..."
                  .value=${d.GTIN_DFP ?? ""}
                  @value-change=${(e: CustomEvent) => this.patchDraft({ GTIN_DFP: e.detail.value })}
                ></sub-barcode-scanner>
                ${d.GTIN_DFP
                  ? dfpOk
                    ? html`<span class="hint-ok">${faIcon("circleCheck")} Giltig GTIN-13/14 checksiffra</span>`
                    : html`<span class="hint-err">${faIcon("circleXmark")} Ogiltig GTIN-13/14 checksiffra</span>`
                  : ""}
              </div>

              <div class="field">
                <label>Streckkod Pall</label>
                <input
                  type="text"
                  .value=${d.GTIN_Pallet ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ GTIN_Pallet: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>
                  <span>Bäst före (+dagar)</span>
                  <span style="color:#2563eb;">${calcBestBefore(d.BB)}</span>
                </label>
                <input
                  type="number"
                  .value=${d.BB != null ? String(d.BB) : "546"}
                  @input=${(e: Event) => {
                    const n = Number((e.target as HTMLInputElement).value);
                    this.patchDraft({ BB: Number.isNaN(n) ? null : n });
                  }}
                />
              </div>

              <div class="field">
                <label>
                  <span>Batch (om annat än artnr)</span>
                  ${isFazer ? html`<span style="color:#2563eb;">Jul: ${calcJulianDate()}</span>` : ""}
                </label>
                <input
                  type="text"
                  placeholder=${d.Banco_Art || "Samma som artnr"}
                  .value=${d.Batch ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Batch: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>Receptfil (Google Drive ID / filnamn)</label>
                <input
                  type="text"
                  placeholder="T.ex. Drive-ID från Apps Script"
                  .value=${d.Recepie_file ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Recepie_file: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field span-2">
                <label>Anteckningar</label>
                <textarea
                  rows="2"
                  .value=${d.Notes ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Notes: (e.target as HTMLTextAreaElement).value })}
                ></textarea>
              </div>
            </div>
          </div>

          <!-- Sektion 2: Förpackningsinformation -->
          <div class="section-card">
            <h3 class="section-title">${faIcon("boxOpen")} Förpackningsinformation</h3>
            <div class="form-grid">
              <div class="field">
                <label>Produkttyp (Material)</label>
                <select
                  .value=${d.Product_Type ?? "ALU"}
                  @change=${(e: Event) =>
                    this.patchDraft({ Product_Type: (e.target as HTMLSelectElement).value })}
                >
                  <option value="ALU" ?selected=${d.Product_Type !== "PET"}>ALU</option>
                  <option value="PET" ?selected=${d.Product_Type === "PET"}>PET</option>
                </select>
              </div>

              <div class="field">
                <label>Produktstorlek (ml)</label>
                <input
                  type="number"
                  .value=${d.Product_Size != null ? String(d.Product_Size) : "330"}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ Product_Size: v ? Number(v) : null });
                  }}
                />
              </div>

              <div class="field">
                <label>Burktyp</label>
                <input
                  type="text"
                  list="art-cans-list"
                  .value=${d.Can ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Can: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>Locktyp</label>
                <input
                  type="text"
                  list="art-lids-list"
                  .value=${d.Lid ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Lid: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>Etiketteras (Has_Can_Label)</label>
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:0.45rem 0;font-weight:700;">
                  <input
                    type="checkbox"
                    .checked=${Boolean(d.Has_Can_Label)}
                    @change=${(e: Event) =>
                      this.patchDraft({ Has_Can_Label: (e.target as HTMLInputElement).checked ? 1 : 0 })}
                  />
                  Ja – burken etiketteras
                </label>
              </div>

              <div class="field span-2">
                <label>
                  ${d.Has_Can_Label
                    ? "Burketikett Benämning/Artnr"
                    : "Burk med tryck Benämning/Artnr"}
                </label>
                <input
                  type="text"
                  .value=${d.Can_Label_Name ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Can_Label_Name: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>Kartongtyp (DFP_Tray)</label>
                <input
                  type="text"
                  list="art-trays-list"
                  .value=${d.DFP_Tray ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ DFP_Tray: (e.target as HTMLInputElement).value })}
                />
              </div>

              <div class="field">
                <label>Enheter per tråg (DFP_Size)</label>
                <input
                  type="number"
                  list="art-dfpsize-list"
                  .value=${d.DFP_Size != null ? String(d.DFP_Size) : "24"}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ DFP_Size: v ? Number(v) : null });
                  }}
                />
              </div>

              <div class="field">
                <label>
                  <span>Antal tråg per pall</span>
                  ${unitsPerPallet != null
                    ? html`<span style="color:#2563eb;">= ${unitsPerPallet.toLocaleString("sv-SE")} st/pall</span>`
                    : ""}
                </label>
                <input
                  type="number"
                  .value=${d.DFPs_Per_Pallet != null ? String(d.DFPs_Per_Pallet) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ DFPs_Per_Pallet: v ? Number(v) : null });
                  }}
                />
              </div>

              <div class="field">
                <label>Palltyp</label>
                <select
                  .value=${d.Pallet_Type ?? "EUR"}
                  @change=${(e: Event) =>
                    this.patchDraft({ Pallet_Type: (e.target as HTMLSelectElement).value })}
                >
                  <option value="EUR" ?selected=${d.Pallet_Type !== "CHEP"}>EUR</option>
                  <option value="CHEP" ?selected=${d.Pallet_Type === "CHEP"}>CHEP</option>
                </select>
              </div>

              <div class="field">
                <label>Logotypbild (BarTender / etiketter)</label>
                <input
                  type="text"
                  .value=${d.Logotype_Image ?? ""}
                  @input=${(e: Event) =>
                    this.patchDraft({ Logotype_Image: (e.target as HTMLInputElement).value })}
                />
              </div>
            </div>
          </div>

          <!-- Sektion 3: Fyllningsinformation -->
          <div class="section-card">
            <h3 class="section-title">${faIcon("flask")} Fyllningsinformation</h3>
            <div class="form-grid">
              <div class="field">
                <label>Kolsyra riktvärde (g/l)</label>
                <input
                  type="number"
                  step="0.01"
                  .value=${d.co2_Nominal != null ? String(d.co2_Nominal) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ co2_Nominal: v !== "" ? Number(v) : null });
                  }}
                />
              </div>
              <div class="field">
                <label>Brix riktvärde</label>
                <input
                  type="number"
                  step="0.01"
                  .value=${d.Brix_Nominal != null ? String(d.Brix_Nominal) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ Brix_Nominal: v !== "" ? Number(v) : null });
                  }}
                />
              </div>
              <div class="field">
                <label>Pastöriseringstemperatur (°C)</label>
                <input
                  type="text"
                  maxlength="10"
                  .value=${d.Pasteur_Temp ?? "72.0"}
                  @input=${(e: Event) =>
                    this.patchDraft({ Pasteur_Temp: (e.target as HTMLInputElement).value })}
                />
              </div>
              <div class="field">
                <label>Kolsyrainställning B01</label>
                <input
                  type="number"
                  step="0.01"
                  .value=${d.co2_Setting_L1 != null ? String(d.co2_Setting_L1) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ co2_Setting_L1: v !== "" ? Number(v) : null });
                  }}
                />
              </div>
              <div class="field">
                <label>Mixerinställning B01</label>
                <input
                  type="number"
                  step="0.01"
                  .value=${d.Mixer_Setting_L1 != null ? String(d.Mixer_Setting_L1) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ Mixer_Setting_L1: v !== "" ? Number(v) : null });
                  }}
                />
              </div>
              <div class="field">
                <label>Kolsyrainställning B02</label>
                <input
                  type="number"
                  step="0.01"
                  .value=${d.co2_Setting_L2 != null ? String(d.co2_Setting_L2) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ co2_Setting_L2: v !== "" ? Number(v) : null });
                  }}
                />
              </div>
              <div class="field">
                <label>Mixerinställning B02</label>
                <input
                  type="number"
                  step="0.01"
                  .value=${d.Mixer_Setting_L2 != null ? String(d.Mixer_Setting_L2) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ Mixer_Setting_L2: v !== "" ? Number(v) : null });
                  }}
                />
              </div>
              <div class="field">
                <label>Vattenpumpinställning B02</label>
                <input
                  type="number"
                  step="0.01"
                  .value=${d.Mixer_Water_Setting_L2 != null ? String(d.Mixer_Water_Setting_L2) : ""}
                  @input=${(e: Event) => {
                    const v = (e.target as HTMLInputElement).value;
                    this.patchDraft({ Mixer_Water_Setting_L2: v !== "" ? Number(v) : null });
                  }}
                />
              </div>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:0.65rem;">
            <button type="button" class="ghost" @click=${() => (this.formMode = null)}>
              Avbryt
            </button>
            <button type="submit" class="primary" ?disabled=${this.saving || !eanOk || !dfpOk}>
              ${faIcon("floppyDisk")} ${this.saving ? "Sparar..." : "Spara artikel"}
            </button>
          </div>
        </form>

        <datalist id="art-brands-list">
          ${this.brands.map((b) => html`<option value=${b}></option>`)}
        </datalist>
        <datalist id="art-cans-list">
          ${CAN_OPTIONS.map((c) => html`<option value=${c}></option>`)}
        </datalist>
        <datalist id="art-lids-list">
          ${this.lids.map((l) => html`<option value=${l}></option>`)}
        </datalist>
        <datalist id="art-trays-list">
          ${this.dfpTrays.map((t) => html`<option value=${t}></option>`)}
        </datalist>
        <datalist id="art-dfpsize-list">
          ${this.dfpSizes.map((s) => html`<option value=${String(s)}></option>`)}
        </datalist>
      </div>
    `;
  }

  private renderCardsView() {
    const groups = this.groupedArticles;
    if (groups.length === 0) {
      return html`
        <div class="detail-panel" style="text-align:center;color:#64748b;">
          ${this.activeTab === "validate"
            ? "Alla aktiva artiklar är godkända."
            : "Inga artiklar matchar dina filter."}
        </div>
      `;
    }

    return html`
      ${groups.map(
        ([brand, list]) => html`
          <div class="brand-group">
            <div class="brand-header">
              <span>${brand}</span>
              <span style="font-size:0.78rem;color:#475569;">${list.length} st</span>
            </div>
            <div class="cards-grid">
              ${list.map(
                (a) => html`
                  <div
                    class="art-card ${a.active === 0 ? "archived" : ""}"
                    @click=${() => (this.selectedArticle = a)}
                  >
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <span class="art-num ${this.statusClass(a.status)}">
                        ${this.renderStatusIcon(a.status)} ${a.Banco_Art}
                      </span>
                      <div style="display:flex;gap:4px;">
                        <span class="badge ${a.Product_Type === "PET" ? "badge-pet" : "badge-alu"}">
                          ${a.Product_Type || "ALU"}
                        </span>
                        ${a.active === 0 ? html`<span class="badge badge-muted">Arkiverad</span>` : ""}
                      </div>
                    </div>

                    <div style="font-weight:700;font-size:0.93rem;line-height:1.3;">${a.Name}</div>

                    <div class="art-meta">
                      <span>${a.Product_Size ? `${a.Product_Size} ml` : "–"}</span>
                      <span class="lid-cell">Lock: <strong>${this.renderLidWithIcon(a.Lid, 22)}</strong></span>
                      <span>Burk: <strong>${a.Can || "–"}</strong></span>
                      ${a.co2_Nominal != null ? html`<span>CO2: <strong>${a.co2_Nominal}</strong></span>` : ""}
                      ${a.Brix_Nominal != null ? html`<span>Brix: <strong>${a.Brix_Nominal}</strong></span>` : ""}
                    </div>

                    ${a.Notes
                      ? html`<div style="font-size:0.78rem;color:#92400e;background:#fefce8;padding:4px 7px;border-radius:6px;">
                          ${faIcon("comment")} ${a.Notes}
                        </div>`
                      : ""}

                    ${this.canEdit
                      ? html`
                          <div class="card-actions" @click=${(e: Event) => e.stopPropagation()}>
                            ${a.status !== "Godkänd"
                              ? html`
                                  <button
                                    type="button"
                                    class="ghost"
                                    style="color:#15803d;border-color:#86efac;"
                                    @click=${(e: Event) => this.handleValidate(a, e)}
                                  >
                                    ${faIcon("circleCheck")} Validera
                                  </button>
                                `
                              : ""}
                            <button
                              type="button"
                              class="ghost"
                              @click=${() => this.openEditForm(a)}
                            >
                              ${faIcon("penToSquare")} Redigera
                            </button>
                            <button
                              type="button"
                              class="ghost"
                              @click=${() => this.openCopyForm(a)}
                            >
                              ${faIcon("copy")} Kopia
                            </button>
                            <button
                              type="button"
                              class="ghost"
                              style="color:#b91c1c;"
                              @click=${(e: Event) => this.handleArchiveToggle(a, e)}
                            >
                              ${a.active === 0 ? faIcon("rotateLeft") : faIcon("boxArchive")}
                            </button>
                          </div>
                        `
                      : ""}
                  </div>
                `
              )}
            </div>
          </div>
        `
      )}
    `;
  }

  private renderTableView() {
    const list = this.filteredArticles;
    if (list.length === 0) {
      return html`
        <div class="detail-panel" style="text-align:center;color:#64748b;">
          Inga artiklar matchar dina filter.
        </div>
      `;
    }

    return html`
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Artnr</th>
              <th>Benämning</th>
              <th>Märke</th>
              <th>Typ</th>
              <th>Status</th>
              <th>GTIN (Burk)</th>
              <th>Lock</th>
              <th>Burk</th>
              <th>CO2 / Brix</th>
              <th>BB (+d)</th>
              <th>Recept</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${list.map((a) => {
              const recipe = resolveDriveRecipeLinks(a.Recepie_file);
              return html`
                <tr style="cursor:pointer;" @click=${() => (this.selectedArticle = a)}>
                  <td>
                    <span class="art-num ${this.statusClass(a.status)}" style="font-size:0.94rem;">
                      ${this.renderStatusIcon(a.status)} ${a.Banco_Art}
                    </span>
                  </td>
                  <td style="font-weight:700;">${a.Name}</td>
                  <td>${a.Brand || "–"}</td>
                  <td>
                    <span class="badge ${a.Product_Type === "PET" ? "badge-pet" : "badge-alu"}">
                      ${a.Product_Type || "ALU"}
                    </span>
                  </td>
                  <td>
                    <span
                      class="badge ${a.status === "Godkänd"
                        ? "badge-ok"
                        : a.status === "Granskad"
                        ? "badge-warn"
                        : "badge-bad"}"
                    >
                      ${a.status || "Utkast"}
                    </span>
                  </td>
                  <td style="font-family:ui-monospace,monospace;font-size:0.78rem;">${a.GTIN || "–"}</td>
                  <td>${this.renderLidWithIcon(a.Lid, 28)}</td>
                  <td>${a.Can || "–"}</td>
                  <td>${a.co2_Nominal ?? "–"} / ${a.Brix_Nominal ?? "–"}</td>
                  <td>${a.BB ?? 546}</td>
                  <td @click=${(e: Event) => e.stopPropagation()}>
                    ${recipe
                      ? html`
                          <a href=${recipe.viewUrl} target="_blank" rel="noopener noreferrer" title="Öppna recept i Google Drive">
                            ${faIcon("filePdf", { color: "#dc2626" })}
                          </a>
                        `
                      : "–"}
                  </td>
                  <td style="white-space:nowrap;" @click=${(e: Event) => e.stopPropagation()}>
                    ${this.canEdit
                      ? html`
                          <button type="button" class="ghost" @click=${() => this.openEditForm(a)}>
                            ${faIcon("penToSquare")}
                          </button>
                          <button type="button" class="ghost" @click=${() => this.openCopyForm(a)}>
                            ${faIcon("copy")}
                          </button>
                        `
                      : ""}
                  </td>
                </tr>
              `;
            })}
          </tbody>
        </table>
      </div>
    `;
  }

  private renderProductionTab() {
    const filtered =
      this.prodLineFilter === "ALL"
        ? this.weekOrders
        : this.weekOrders.filter((o) => o.line === this.prodLineFilter);

    return html`
      <div class="filter-bar">
        <strong>Vecka ${this.currentWeek} (${this.currentYear}) – Planerad produktion</strong>
        <div class="seg">
          ${(["ALL", "B01", "B02", "P01"] as const).map(
            (l) => html`
              <button
                type="button"
                class=${this.prodLineFilter === l ? "active" : ""}
                @click=${() => (this.prodLineFilter = l)}
              >
                ${l === "ALL" ? "Alla linjer" : l}
              </button>
            `
          )}
        </div>
      </div>

      ${filtered.length === 0
        ? html`<div class="detail-panel" style="text-align:center;color:#64748b;">Inga planerade ordrar hittades för vecka ${this.currentWeek}.</div>`
        : html`
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Linje</th>
                    <th>Status</th>
                    <th>Artnr</th>
                    <th>Benämning</th>
                    <th>Planerat</th>
                    <th>Utfall</th>
                    <th>Kommentar</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.map((o) => {
                    const isDone = o.status === "Utförd" || o.status === "Klar";
                    const isActive = o.status === "Aktiv" || o.status === "Pågående";
                    return html`
                      <tr style=${isDone ? "opacity:0.65;text-decoration:line-through;" : ""}>
                        <td><strong>${o.line}</strong></td>
                        <td>
                          <span class="badge ${isActive ? "badge-ok" : isDone ? "badge-muted" : "badge-warn"}">
                            ${o.status}
                          </span>
                        </td>
                        <td style="font-weight:800;">${o.bancoArt || "–"}</td>
                        <td style="font-weight:700;">${o.name}</td>
                        <td>${o.amount ? `${Math.round(o.amount / 1000)}k` : "–"}</td>
                        <td>${o.result ? o.result.toLocaleString("sv-SE") : "–"}</td>
                        <td>${o.comment || "–"}</td>
                        <td style="text-align:right;text-decoration:none;">
                          ${o.bancoArt
                            ? html`
                                <button
                                  type="button"
                                  class="primary"
                                  @click=${() => this.jumpToArticleByCode(o.bancoArt)}
                                >
                                  ${faIcon("arrowRight")} Gå till artikel
                                </button>
                              `
                            : ""}
                        </td>
                      </tr>
                    `;
                  })}
                </tbody>
              </table>
            </div>
          `}
    `;
  }

  private renderChangeLogTab() {
    if (this.loadingLogs) {
      return html`<div class="detail-panel" style="text-align:center;color:#64748b;">Laddar ändringslogg...</div>`;
    }
    if (this.logs.length === 0) {
      return html`<div class="detail-panel" style="text-align:center;color:#64748b;">Ingen ändringslogg hittades ännu.</div>`;
    }

    return html`
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Tid</th>
              <th>Tabell</th>
              <th>Artnr</th>
              <th>Åtgärd</th>
              <th>Gammalt värde</th>
              <th>Nytt värde</th>
              <th>Ändrad av</th>
            </tr>
          </thead>
          <tbody>
            ${this.logs.map(
              (l) => html`
                <tr>
                  <td style="white-space:nowrap;font-size:0.78rem;">
                    ${l.changed_at ? l.changed_at.replace("T", " ").slice(0, 16) : "–"}
                  </td>
                  <td><span class="badge badge-muted">${l.source}</span></td>
                  <td>
                    <button
                      type="button"
                      class="ghost"
                      @click=${() => this.jumpToArticleByCode(l.record_id)}
                    >
                      ${l.record_id}
                    </button>
                  </td>
                  <td><strong>${l.action}</strong></td>
                  <td style="font-size:0.78rem;color:#64748b;max-width:260px;word-break:break-word;">
                    ${l.old_value || "–"}
                  </td>
                  <td style="font-size:0.78rem;color:#0f172a;max-width:260px;word-break:break-word;">
                    ${l.new_value || "–"}
                  </td>
                  <td style="font-size:0.78rem;">${l.changed_by || "–"}</td>
                </tr>
              `
            )}
          </tbody>
        </table>
      </div>
    `;
  }

  render() {
    return html`
      <div class="toolbar">
        <div class="toolbar-left">
          <h2 style="margin:0;font-size:1.15rem;display:inline-flex;align-items:center;gap:8px;">
            ${faIcon("tag")} Artikelinformation
          </h2>
          <span class="env-badge">${this.tableName}</span>

          <div class="seg">
            <button
              type="button"
              class=${this.activeTab === "all" ? "active" : ""}
              @click=${() => {
                this.activeTab = "all";
                this.selectedArticle = null;
                this.formMode = null;
              }}
            >
              ${faIcon("boxOpen")} Artiklar (${this.articles.filter((a) => a.active === 1).length})
            </button>
            <button
              type="button"
              class=${this.activeTab === "validate" ? "active" : ""}
              @click=${() => {
                this.activeTab = "validate";
                this.selectedArticle = null;
                this.formMode = null;
              }}
            >
              ${faIcon("eye")} Valideras!
              ${this.unvalidatedCount > 0
                ? html`<span class="count-pill">${this.unvalidatedCount}</span>`
                : ""}
            </button>
            <button
              type="button"
              class=${this.activeTab === "production" ? "active" : ""}
              @click=${() => {
                this.activeTab = "production";
                this.selectedArticle = null;
                this.formMode = null;
              }}
            >
              ${faIcon("industry")} Veckans produktion
            </button>
            <button
              type="button"
              class=${this.activeTab === "changelog" ? "active" : ""}
              @click=${() => {
                this.activeTab = "changelog";
                this.selectedArticle = null;
                this.formMode = null;
                void this.loadChangeLog();
              }}
            >
              ${faIcon("clockRotateLeft")} Ändringslogg
            </button>
          </div>
        </div>

        <div class="toolbar-right">
          <button type="button" class="ghost" ?disabled=${this.loading} @click=${() => this.loadAll()}>
            ${faIcon("arrowsRotate")} ${this.mobile ? "" : "Uppdatera"}
          </button>
          ${this.canEdit
            ? html`
                <button
                  type="button"
                  class="ghost"
                  ?disabled=${this.exportingCsv || this.loading}
                  @click=${() => void this.handleExportCsv()}
                  title="Ladda ner Loftware NiceLabel CSV (UTF-8 BOM, semikolonavgränsad)"
                >
                  ${faIcon("download")}
                  ${this.mobile ? "" : this.exportingCsv ? "Exporterar..." : "NiceLabel CSV"}
                </button>
                <button type="button" class="primary" @click=${this.openCreateForm}>
                  ${faIcon("plus")} Ny artikel
                </button>
              `
            : ""}
        </div>
      </div>

      ${this.errorMsg
        ? html`
            <div class="err-box">
              <span>${faIcon("warning")} ${this.errorMsg}</span>
              <button type="button" class="ghost" @click=${() => (this.errorMsg = "")}>
                ${faIcon("xmark")}
              </button>
            </div>
          `
        : ""}

      ${this.loading
        ? html`<div class="detail-panel" style="text-align:center;color:#64748b;">Laddar artiklar från ${this.tableName}...</div>`
        : this.formMode
        ? this.renderFormView()
        : this.selectedArticle
        ? this.renderDetailView(this.selectedArticle)
        : this.activeTab === "production"
        ? this.renderProductionTab()
        : this.activeTab === "changelog"
        ? this.renderChangeLogTab()
        : html`
            <div class="filter-bar">
              <div class="search-row">
                <input
                  type="search"
                  style="flex:1;min-width:0;"
                  placeholder="Sök artnr, benämning, GTIN, märke..."
                  .value=${this.search}
                  @input=${(e: Event) => (this.search = (e.target as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="scan-search-btn"
                  title="Sök artikel genom att skanna streckkod (GTIN)"
                  ?disabled=${this.scanningSearch}
                  @click=${this.startSearchScanner}
                >
                  ${faIcon("barcode")} Skanna
                </button>
              </div>

              <div class="seg">
                ${(["ALL", "ALU", "PET"] as const).map(
                  (t) => html`
                    <button
                      type="button"
                      class=${this.typeFilter === t ? "active" : ""}
                      @click=${() => (this.typeFilter = t)}
                    >
                      ${t === "ALL" ? "Alla" : t}
                    </button>
                  `
                )}
              </div>

              <select
                .value=${this.brandFilter}
                @change=${(e: Event) => (this.brandFilter = (e.target as HTMLSelectElement).value)}
              >
                <option value="ALL">Alla märken</option>
                ${this.brands.map(
                  (b) => html`<option value=${b} ?selected=${this.brandFilter === b}>${b}</option>`
                )}
              </select>

              ${this.activeTab === "all"
                ? html`
                    <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.82rem;font-weight:700;color:#475569;cursor:pointer;">
                      <input
                        type="checkbox"
                        .checked=${this.showArchived}
                        @change=${(e: Event) =>
                          (this.showArchived = (e.target as HTMLInputElement).checked)}
                      />
                      Visa arkiverade
                    </label>
                  `
                : ""}

              <div class="seg view-mode-seg">
                <button
                  type="button"
                  class=${this.viewMode === "cards" ? "active" : ""}
                  title="Kortvy"
                  @click=${() => (this.viewMode = "cards")}
                >
                  ${faIcon("grip")} Kort
                </button>
                <button
                  type="button"
                  class=${this.viewMode === "table" ? "active" : ""}
                  title="Tabellvy"
                  @click=${() => (this.viewMode = "table")}
                >
                  ${faIcon("table")} Tabell
                </button>
              </div>
            </div>

            ${this.mobile || this.viewMode === "cards"
              ? this.renderCardsView()
              : this.renderTableView()}
          `}

      ${this.previewDriveUrl
        ? html`
            <div class="modal-backdrop" @click=${() => (this.previewDriveUrl = null)}>
              <div class="preview-modal" @click=${(e: Event) => e.stopPropagation()}>
                <div class="preview-modal-head">
                  <strong>${faIcon("filePdf")} Förhandsgranskning recept (Google Drive)</strong>
                  <button
                    type="button"
                    class="secondary"
                    @click=${() => (this.previewDriveUrl = null)}
                  >
                    ${faIcon("xmark")} Stäng
                  </button>
                </div>
                <iframe src=${this.previewDriveUrl} allow="autoplay"></iframe>
              </div>
            </div>
          `
        : ""}

      ${this.toastMsg ? html`<div class="toast">${this.toastMsg}</div>` : ""}
    `;
  }
}
