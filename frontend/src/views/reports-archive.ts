import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { collection, getDocs } from "firebase/firestore";
import { db, callFn } from "../firebase";
import "./kva-report";
import "./tappnings-rapport";
import "./kartongvikare-report";
import { faIcon } from "../utils/icons";

interface ShiftSummary {
  id: string;
  shiftRef: string;
  date: string;
  line: string;
  shift: string;
  status: string;
  operatorEmail: string;
  startedAtMs: number;
}

interface BatchSummary {
  id: string;
  batchId: string;
  bancoArt: string;
  name: string;
  date: string;
  line: string;
  shift: string;
  finished: boolean;
  createdAtMs: number;
}

@customElement("reports-archive")
export class ReportsArchive extends LitElement {
  @property({ type: Boolean }) canEdit = false;
  @property({ type: String }) defaultSign = "";

  @state() private reportType: "shifts" | "packaging" | "batches" | "notebooklm" = "shifts";
  @state() private lineFilter: "ALL" | "B01" | "B02" | "P01" = "ALL";
  @state() private search = "";
  @state() private loading = true;
  @state() private shifts: ShiftSummary[] = [];
  @state() private batches: BatchSummary[] = [];
  @state() private selectedShiftId: string | null = null;
  @state() private selectedPackagingShiftId: string | null = null;
  @state() private selectedBatchId: string | null = null;
  @state() private nbExports: Array<Record<string, any>> = [];
  @state() private nbDriveConfigured = false;
  @state() private nbDriveFolder = "SubstrumNotes";
  @state() private nbBusyId = "";
  @state() private nbMsg = "";

  static styles = css`
    :host {
      display: block;
    }

    :host-context([data-theme="dark"]) .toolbar,
    :host-context([data-theme="dark"]) .row {
      background: #131c2e;
      color: #f1f5f9;
      border-color: #2c3b55;
    }

    :host-context([data-theme="dark"]) .seg {
      background: #0f172a;
    }

    :host-context([data-theme="dark"]) .seg button {
      color: #94a3b8;
    }

    :host-context([data-theme="dark"]) .seg button.active {
      background: #1e293b;
      color: #f8fafc;
    }

    :host-context([data-theme="dark"]) input,
    :host-context([data-theme="dark"]) select {
      background: #0f172a;
      color: #f1f5f9;
      border-color: #2c3b55;
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
      align-items: center;
      justify-content: space-between;
      background: #fff;
      padding: 0.9rem 1.25rem;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
      margin-bottom: 1rem;
    }

    .seg {
      display: inline-flex;
      background: #e2e8f0;
      border-radius: 8px;
      padding: 2px;
      gap: 2px;
    }

    .seg button {
      background: transparent;
      color: #475569;
      border: none;
      padding: 0.45rem 0.9rem;
      border-radius: 6px;
      font-weight: 700;
      font-size: 0.85rem;
      cursor: pointer;
    }

    .seg button.active {
      background: #fff;
      color: #0f172a;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.14);
    }

    select,
    input {
      padding: 0.45rem 0.65rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.88rem;
    }

    button.secondary {
      padding: 0.5rem 0.95rem;
      border: none;
      border-radius: 8px;
      font-weight: 600;
      cursor: pointer;
      background: #334155;
      color: #fff;
    }

    .list-card {
      background: #fff;
      border-radius: 12px;
      padding: 1rem 1.25rem;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      min-width: 680px;
    }

    th,
    td {
      text-align: left;
      padding: 0.6rem 0.75rem;
      border-bottom: 1px solid #e2e8f0;
      font-size: 0.88rem;
    }

    th {
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: #64748b;
      background: #f8fafc;
    }

    tbody tr {
      cursor: pointer;
      transition: background 0.1s;
    }

    tbody tr:hover {
      background: #f1f5f9;
    }

    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 700;
    }

    .badge.active {
      background: #dcfce7;
      color: #166534;
    }

    .badge.closed {
      background: #e2e8f0;
      color: #334155;
    }

    .line-tag {
      display: inline-block;
      font-weight: 800;
      padding: 2px 6px;
      border-radius: 4px;
      background: #0f172a;
      color: #fff;
      font-size: 0.76rem;
    }

    .detail-bar {
      max-width: 297mm;
      margin: 0 auto 0.75rem;
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #fff;
      padding: 0.75rem 1rem;
      border-radius: 10px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
    }
  `;

  connectedCallback() {
    super.connectedCallback();
    void this.loadAll();
  }

  private async loadAll() {
    this.loading = true;
    try {
      const [shiftsSnap, batchesSnap] = await Promise.all([
        getDocs(collection(db, "shifts")),
        getDocs(collection(db, "batches")),
      ]);

      const sList: ShiftSummary[] = [];
      shiftsSnap.forEach((d) => {
        const data = d.data();
        const startedMs = data.startedAt?.toMillis ? data.startedAt.toMillis() : 0;
        const fallbackDate = startedMs ? new Date(startedMs).toISOString().slice(0, 10) : "";
        sList.push({
          id: d.id,
          shiftRef: String(data.shiftRef ?? d.id),
          date: String(data.date ?? fallbackDate),
          line: String(data.line ?? ""),
          shift: String(data.shift ?? ""),
          status: String(data.status ?? ""),
          operatorEmail: String(data.operatorEmail ?? ""),
          startedAtMs: startedMs,
        });
      });
      sList.sort((a, b) => b.startedAtMs - a.startedAtMs);
      this.shifts = sList;

      const bList: BatchSummary[] = [];
      batchesSnap.forEach((d) => {
        const data = d.data();
        bList.push({
          id: d.id,
          batchId: String(data.batchId ?? d.id),
          bancoArt: String(data.bancoArt ?? ""),
          name: String(data.name ?? ""),
          date: String(data.date ?? ""),
          line: String(data.line ?? ""),
          shift: String(data.shift ?? ""),
          finished: Boolean(data.finished),
          createdAtMs: data.createdAt?.toMillis ? data.createdAt.toMillis() : 0,
        });
      });
      bList.sort((a, b) => b.createdAtMs - a.createdAtMs);
      this.batches = bList;

      try {
        const nbRes = await callFn<{
          ok: boolean;
          driveConfig: { configured: boolean; folderName: string };
          exports: Array<Record<string, any>>;
        }>("getNotebookLmExports");
        this.nbDriveConfigured = Boolean(nbRes.driveConfig?.configured);
        this.nbDriveFolder = nbRes.driveConfig?.folderName || "SubstrumNotes";
        this.nbExports = nbRes.exports ?? [];
      } catch (nbErr) {
        console.warn("Kunde inte läsa NotebookLM-exporter:", nbErr);
      }
    } catch (err) {
      console.error("Kunde inte ladda rapportarkiv:", err);
    } finally {
      this.loading = false;
    }
  }

  private async downloadMarkdown(kind: "batch" | "shift", refId: string, e?: Event) {
    e?.stopPropagation();
    const key = `${kind}_${refId}`;
    this.nbBusyId = key;
    this.nbMsg = "";
    try {
      const res = await callFn<{ ok: boolean; filename: string; markdown: string }>(
        "downloadNotebookLmExport",
        { kind, refId }
      );
      const blob = new Blob([res.markdown], { type: "text/markdown;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename || `${key}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      this.nbMsg = `Laddade ner ${res.filename}`;
    } catch (err: any) {
      this.nbMsg = err?.message ?? "Kunde inte ladda ner Markdown-fil.";
    } finally {
      this.nbBusyId = "";
    }
  }

  private async reexportNotebookLm(kind: "batch" | "shift", refId: string, e?: Event) {
    e?.stopPropagation();
    const key = `${kind}_${refId}`;
    this.nbBusyId = key;
    this.nbMsg = "";
    try {
      const res = await callFn<{ ok: boolean; filename: string; driveUploaded: boolean }>(
        "exportToNotebookLm",
        { kind, refId }
      );
      this.nbMsg = res.driveUploaded
        ? `Exporterade ${res.filename} till ${this.nbDriveFolder}`
        : `Sparade ${res.filename} (Drive ej kopplad ännu)`;
      await this.loadAll();
    } catch (err: any) {
      this.nbMsg = err?.message ?? "Kunde inte exportera till NotebookLM.";
    } finally {
      this.nbBusyId = "";
    }
  }

  private get filteredShifts(): ShiftSummary[] {
    const q = this.search.trim().toLowerCase();
    return this.shifts.filter((s) => {
      if (this.lineFilter !== "ALL" && s.line !== this.lineFilter) return false;
      if (!q) return true;
      return (
        s.shiftRef.toLowerCase().includes(q) ||
        s.date.includes(q) ||
        s.line.toLowerCase().includes(q) ||
        s.operatorEmail.toLowerCase().includes(q)
      );
    });
  }

  private get filteredBatches(): BatchSummary[] {
    const q = this.search.trim().toLowerCase();
    return this.batches.filter((b) => {
      if (this.lineFilter !== "ALL" && b.line !== this.lineFilter) return false;
      if (!q) return true;
      return (
        b.batchId.toLowerCase().includes(q) ||
        b.bancoArt.toLowerCase().includes(q) ||
        b.name.toLowerCase().includes(q) ||
        b.date.includes(q)
      );
    });
  }

  render() {
    if (this.selectedShiftId) {
      return html`
        <div class="detail-bar">
          <strong>${faIcon("fileLines")} Tappningsrapport (Skift)</strong>
          <button class="secondary" @click=${() => (this.selectedShiftId = null)}>
            ${faIcon("arrowLeft")} Tillbaka till rapportlistan
          </button>
        </div>
        <tappnings-rapport
          .shiftId=${this.selectedShiftId}
          ?readonly=${!this.canEdit}
          .defaultSign=${this.defaultSign}
        ></tappnings-rapport>
      `;
    }

    if (this.selectedPackagingShiftId) {
      return html`
        <div class="detail-bar">
          <strong>${faIcon("boxOpen")} Kartongvikare (Skift – P02)</strong>
          <button class="secondary" @click=${() => (this.selectedPackagingShiftId = null)}>
            ${faIcon("arrowLeft")} Tillbaka till rapportlistan
          </button>
        </div>
        <kartongvikare-report
          .shiftId=${this.selectedPackagingShiftId}
          ?readonly=${!this.canEdit}
          .defaultSign=${this.defaultSign}
        ></kartongvikare-report>
      `;
    }

    if (this.selectedBatchId) {
      return html`
        <div class="detail-bar">
          <strong>${faIcon("flask")} KVA-03-01 – Kontroll Tappning (Batch)</strong>
          <button class="secondary" @click=${() => (this.selectedBatchId = null)}>
            ${faIcon("arrowLeft")} Tillbaka till rapportlistan
          </button>
        </div>
        <kva-report
          .batchDocId=${this.selectedBatchId}
          ?readonly=${!this.canEdit}
          .defaultSign=${this.defaultSign}
        ></kva-report>
      `;
    }

    return html`
      <div class="toolbar">
        <div style="display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;">
          <h2 style="margin:0;font-size:1.15rem;">${faIcon("fileLines")} Rapporter & PDF-arkiv</h2>
          <div class="seg">
            <button
              class=${this.reportType === "shifts" ? "active" : ""}
              @click=${() => (this.reportType = "shifts")}
            >
              ${faIcon("fileLines")} Tappningsrapporter (${this.shifts.length})
            </button>
            <button
              class=${this.reportType === "packaging" ? "active" : ""}
              @click=${() => (this.reportType = "packaging")}
            >
              ${faIcon("boxOpen")} Kartongvikare (${this.shifts.length})
            </button>
            <button
              class=${this.reportType === "batches" ? "active" : ""}
              @click=${() => (this.reportType = "batches")}
            >
              ${faIcon("flask")} KVA-03-01 Batcher (${this.batches.length})
            </button>
            <button
              class=${this.reportType === "notebooklm" ? "active" : ""}
              @click=${() => (this.reportType = "notebooklm")}
            >
              ${faIcon("bookOpen")} NotebookLM (${this.nbExports.length})
            </button>
          </div>
        </div>

        <div style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;">
          <select
            .value=${this.lineFilter}
            @change=${(e: Event) =>
              (this.lineFilter = (e.target as HTMLSelectElement).value as
                | "ALL"
                | "B01"
                | "B02"
                | "P01")}
          >
            <option value="ALL" ?selected=${this.lineFilter === "ALL"}>Alla linjer</option>
            <option value="B01" ?selected=${this.lineFilter === "B01"}>B01</option>
            <option value="B02" ?selected=${this.lineFilter === "B02"}>B02</option>
            <option value="P01" ?selected=${this.lineFilter === "P01"}>P01</option>
          </select>

          <input
            type="search"
            placeholder="Sök datum, artikel, batch..."
            .value=${this.search}
            @input=${(e: Event) => (this.search = (e.target as HTMLInputElement).value)}
          />

          <button class="secondary" ?disabled=${this.loading} @click=${this.loadAll}>
            ${faIcon("arrowsRotate")} Uppdatera
          </button>
        </div>
      </div>

      ${this.nbMsg
        ? html`<div style="margin-bottom:0.75rem;padding:0.55rem 0.9rem;border-radius:8px;background:#e0f2fe;color:#075985;font-size:0.84rem;font-weight:600;display:flex;align-items:center;justify-content:space-between;">
            <span>${this.nbMsg}</span>
            <button type="button" class="secondary" style="padding:0.15rem 0.45rem;font-size:0.75rem;" @click=${() => (this.nbMsg = "")}>
              ${faIcon("xmark")}
            </button>
          </div>`
        : ""}

      <div class="list-card">
        ${this.loading
          ? html`<p style="color:#64748b;">Laddar rapporter...</p>`
          : this.reportType === "notebooklm"
          ? html`
              <div style="margin-bottom:0.85rem;padding:0.65rem 0.9rem;border-radius:8px;font-size:0.84rem;background:${this.nbDriveConfigured ? "#dcfce7" : "#fef3c7"};color:${this.nbDriveConfigured ? "#166534" : "#92400e"};display:flex;align-items:center;gap:0.45rem;">
                ${faIcon(this.nbDriveConfigured ? "circleCheck" : "clock")}
                ${this.nbDriveConfigured
                  ? html`Google Drive <strong>${this.nbDriveFolder}</strong> är kopplad – färdiga skift och batcher laddas upp automatiskt.`
                  : html`Google Drive <strong>${this.nbDriveFolder}</strong> inväntar sysadmin-konfiguration (<code>config/drive</code>). Sammanfattningar sparas i Cloud Storage och kan laddas ner som <code>.md</code> nedan.`}
              </div>
              ${this.nbExports.length === 0
                ? html`<p style="color:#64748b;">Inga NotebookLM-sammanfattningar genererade ännu. De skapas automatiskt när en batch eller ett skift avslutas – eller klicka <strong>.md</strong> på valfri rapport under Tappningsrapporter / Batcher.</p>`
                : html`
                    <table>
                      <thead>
                        <tr>
                          <th>Datum</th>
                          <th>Typ</th>
                          <th>Linje</th>
                          <th>Titel</th>
                          <th>Drive</th>
                          <th>Åtgärd</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${this.nbExports.map(
                          (ex) => html`
                            <tr>
                              <td><strong>${ex.date || "–"}</strong></td>
                              <td>${ex.kind === "shift" ? "Skift" : "Batch"}</td>
                              <td><span class="line-tag">${ex.line || "–"}</span></td>
                              <td>${ex.title || ex.filename}</td>
                              <td>
                                <span class="badge ${ex.driveUploaded ? "closed" : "active"}">
                                  ${ex.driveUploaded
                                    ? "Uppladdad"
                                    : ex.driveStatus === "drive_error"
                                    ? "Drive-fel"
                                    : "Lokal / Storage"}
                                </span>
                              </td>
                              <td style="white-space:nowrap;">
                                <button
                                  type="button"
                                  class="secondary"
                                  style="padding:0.25rem 0.55rem;font-size:0.76rem;margin-right:4px;"
                                  ?disabled=${this.nbBusyId === `${ex.kind}_${ex.refId}`}
                                  @click=${(e: Event) => void this.downloadMarkdown(ex.kind, ex.refId, e)}
                                >
                                  ${faIcon("download")} .md
                                </button>
                                ${this.canEdit
                                  ? html`
                                      <button
                                        type="button"
                                        class="secondary"
                                        style="padding:0.25rem 0.55rem;font-size:0.76rem;"
                                        ?disabled=${this.nbBusyId === `${ex.kind}_${ex.refId}`}
                                        @click=${(e: Event) => void this.reexportNotebookLm(ex.kind, ex.refId, e)}
                                      >
                                        ${faIcon("arrowsRotate")} Synka
                                      </button>
                                    `
                                  : ""}
                              </td>
                            </tr>
                          `
                        )}
                      </tbody>
                    </table>
                  `}
            `
          : this.reportType === "shifts" || this.reportType === "packaging"
          ? this.filteredShifts.length === 0
            ? html`<p style="color:#64748b;">
                ${this.reportType === "packaging"
                  ? "Inga Kartongvikare-rapporter hittades."
                  : "Inga Tappningsrapporter hittades."}
              </p>`
            : html`
                <table>
                  <thead>
                    <tr>
                      <th>Datum</th>
                      <th>Linje</th>
                      <th>Skift</th>
                      <th>Skiftref</th>
                      <th>Status</th>
                      <th>Startad av</th>
                      <th>.md</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${this.filteredShifts.map(
                      (s) => html`
                        <tr
                          @click=${() => {
                            if (this.reportType === "packaging") {
                              this.selectedPackagingShiftId = s.id;
                            } else {
                              this.selectedShiftId = s.id;
                            }
                          }}
                        >
                          <td><strong>${s.date || "–"}</strong></td>
                          <td><span class="line-tag">${s.line}</span></td>
                          <td>${s.shift}</td>
                          <td>${s.shiftRef}</td>
                          <td>
                            <span class="badge ${s.status === "ACTIVE" ? "active" : "closed"}">
                              ${s.status === "ACTIVE" ? "Pågående" : "Avslutat"}
                            </span>
                          </td>
                          <td style="color:#64748b;">${s.operatorEmail}</td>
                          <td>
                            <button
                              type="button"
                              class="secondary"
                              style="padding:0.22rem 0.5rem;font-size:0.74rem;"
                              title="Ladda ner NotebookLM Markdown-sammanfattning"
                              ?disabled=${this.nbBusyId === `shift_${s.id}`}
                              @click=${(e: Event) => void this.downloadMarkdown("shift", s.id, e)}
                            >
                              ${faIcon("download")}
                            </button>
                          </td>
                        </tr>
                      `
                    )}
                  </tbody>
                </table>
              `
          : this.filteredBatches.length === 0
          ? html`<p style="color:#64748b;">Inga KVA-03-01 batchrapporter hittades.</p>`
          : html`
              <table>
                <thead>
                  <tr>
                    <th>Datum</th>
                    <th>Linje</th>
                    <th>Skift</th>
                    <th>Artikelnr</th>
                    <th>Sort</th>
                    <th>BatchID</th>
                    <th>Status</th>
                    <th>.md</th>
                  </tr>
                </thead>
                <tbody>
                  ${this.filteredBatches.map(
                    (b) => html`
                      <tr @click=${() => (this.selectedBatchId = b.id)}>
                        <td><strong>${b.date}</strong></td>
                        <td><span class="line-tag">${b.line}</span></td>
                        <td>${b.shift}</td>
                        <td><strong>${b.bancoArt || "–"}</strong></td>
                        <td>${b.name}</td>
                        <td>${b.batchId}</td>
                        <td>
                          <span class="badge ${b.finished ? "closed" : "active"}">
                            ${b.finished ? "Avslutad" : "Pågående"}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            class="secondary"
                            style="padding:0.22rem 0.5rem;font-size:0.74rem;"
                            title="Ladda ner NotebookLM Markdown-sammanfattning"
                            ?disabled=${this.nbBusyId === `batch_${b.id}`}
                            @click=${(e: Event) => void this.downloadMarkdown("batch", b.id, e)}
                          >
                            ${faIcon("download")}
                          </button>
                        </td>
                      </tr>
                    `
                  )}
                </tbody>
              </table>
            `}
      </div>
    `;
  }
}
