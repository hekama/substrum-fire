import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { requireRole } from "./auth";
import { getPool } from "./db/mysqlAdapter";

const db = getFirestore();

interface ColumnMeta {
  Field: string;
  Type: string;
  Null: string;
  Key: string;
  Default: any;
  Extra: string;
}

interface TableDryRunSummary {
  sourceTable: string;
  targetCollection: string;
  rowCount: number;
  columns: string[];
  sampleRawRow: Record<string, any> | null;
  sampleMappedDoc: Record<string, any> | null;
  warnings: string[];
  writtenCount?: number;
  skippedOversized?: number;
  errorCount?: number;
}

interface OtherTableInfo {
  tableName: string;
  rowCount: number;
  columns: string[];
  sampleRow: Record<string, any> | null;
}

const CORE_TABLES = ["Artiklar", "Personal", "Maskiner", "Produktion", "change_log", "Avvikelser"] as const;
const HISTORY_TABLES = ["Skift", "Checklistor", "Batcher", "Kontroller", "Stopp"] as const;

const FIRESTORE_DOC_SAFE_BYTES = 900_000;
const BATCH_CHUNK_SIZE = 400;

function toSafeDocId(raw: unknown, fallback: string): string {
  if (raw == null) return fallback;
  const cleaned = String(raw)
    .trim()
    .replace(/\//g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned;
}

function getFieldCaseInsensitive(row: Record<string, any>, ...names: string[]): any {
  for (const name of names) {
    if (name in row) return row[name];
  }
  const lowerMap = new Map<string, string>();
  for (const key of Object.keys(row)) {
    lowerMap.set(key.toLowerCase(), key);
  }
  for (const name of names) {
    const matched = lowerMap.get(name.toLowerCase());
    if (matched !== undefined) return row[matched];
  }
  return undefined;
}

function toNullableString(val: unknown): string | null {
  if (val == null) return null;
  const s = String(val).trim();
  return s === "" ? null : s;
}

function toNullableNumber(val: unknown): number | null {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toBoolean(val: unknown, defaultValue = false): boolean {
  if (val == null || val === "") return defaultValue;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (["1", "true", "yes", "ja", "y"].includes(s)) return true;
  if (["0", "false", "no", "nej", "n"].includes(s)) return false;
  return defaultValue;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function normalizeValue(val: unknown, mysqlType?: string): any {
  if (val === undefined || val === null) return null;
  if (Buffer.isBuffer(val)) {
    if (val.length === 0) return null;
    if (val.length === 1 && mysqlType?.toLowerCase().includes("bit")) {
      return val[0] !== 0;
    }
    return val.toString("base64");
  }
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return null;
    const t = (mysqlType ?? "").toLowerCase();
    if (t === "date") {
      return `${val.getFullYear()}-${pad2(val.getMonth() + 1)}-${pad2(val.getDate())}`;
    }
    return val.toISOString();
  }
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === "bigint") {
    return Number(val);
  }
  return val;
}

function normalizeRow(
  row: Record<string, any>,
  columnTypes: Map<string, string>
): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeValue(v, columnTypes.get(k.toLowerCase()));
  }
  return out;
}

function truncatePreview(obj: Record<string, any> | null): Record<string, any> | null {
  if (!obj) return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string" && v.length > 200) {
      out[k] = `${v.slice(0, 120)}... [truncated, ${v.length} chars]`;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function estimateBytes(doc: Record<string, any>): number {
  return Buffer.byteLength(JSON.stringify(doc), "utf8");
}

function quoteIdent(name: string): string {
  if (!name || name.includes("\0") || name.length > 128) {
    throw new HttpsError("invalid-argument", `Ogiltigt tabellnamn: ${name}`);
  }
  return `\`${name.replace(/`/g, "``")}\``;
}

function mapArticle(row: Record<string, any>, index: number): { id: string; doc: Record<string, any> } {
  const bancoArt = toNullableString(getFieldCaseInsensitive(row, "Banco_Art")) ?? `row_${index}`;
  const doc: Record<string, any> = {
    bancoArt,
    customerArt: toNullableString(getFieldCaseInsensitive(row, "Customer_Art")),
    name: toNullableString(getFieldCaseInsensitive(row, "Name")) ?? bancoArt,
    namePrint: toNullableString(getFieldCaseInsensitive(row, "Name_Print")),
    gtin: toNullableString(getFieldCaseInsensitive(row, "GTIN")),
    bb: toNullableNumber(getFieldCaseInsensitive(row, "BB")),
    batch: toNullableString(getFieldCaseInsensitive(row, "Batch")),
    gtinDfp: toNullableString(getFieldCaseInsensitive(row, "GTIN_DFP")),
    gtinPallet: toNullableString(getFieldCaseInsensitive(row, "GTIN_Pallet")),
    brand: toNullableString(getFieldCaseInsensitive(row, "Brand")),
    dfpTray: toNullableString(getFieldCaseInsensitive(row, "DFP_Tray")),
    lid: toNullableString(getFieldCaseInsensitive(row, "Lid")),
    can: toNullableString(getFieldCaseInsensitive(row, "Can")),
    co2Nominal: toNullableNumber(getFieldCaseInsensitive(row, "co2_Nominal")),
    brixNominal: toNullableNumber(getFieldCaseInsensitive(row, "Brix_Nominal")),
    co2SettingL1: toNullableNumber(getFieldCaseInsensitive(row, "co2_Setting_L1")),
    mixerSettingL1: toNullableNumber(getFieldCaseInsensitive(row, "Mixer_Setting_L1")),
    co2SettingL2: toNullableNumber(getFieldCaseInsensitive(row, "co2_Setting_L2")),
    mixerSettingL2: toNullableNumber(getFieldCaseInsensitive(row, "Mixer_Setting_L2")),
    mixerWaterSettingL2: toNullableNumber(getFieldCaseInsensitive(row, "Mixer_Water_Setting_L2")),
    productSize: toNullableNumber(getFieldCaseInsensitive(row, "Product_Size")),
    pasteurTemp: toNullableString(getFieldCaseInsensitive(row, "Pasteur_Temp")),
    palletType: toNullableString(getFieldCaseInsensitive(row, "Pallet_Type")),
    logotypeImage: toNullableString(getFieldCaseInsensitive(row, "Logotype_Image")),
    editor: toNullableString(getFieldCaseInsensitive(row, "Editor")),
    dfpSize: toNullableNumber(getFieldCaseInsensitive(row, "DFP_Size")),
    dfpsPerPallet: toNullableNumber(getFieldCaseInsensitive(row, "DFPs_Per_Pallet")),
    recipeFile: toNullableString(getFieldCaseInsensitive(row, "Recepie_file", "Recipe_file")),
    hasCanLabel: toBoolean(getFieldCaseInsensitive(row, "Has_Can_Label"), false),
    canLabelImage: toNullableString(getFieldCaseInsensitive(row, "Can_Label_Image")),
    canLabelName: toNullableString(getFieldCaseInsensitive(row, "Can_Label_Name")),
    notes: toNullableString(getFieldCaseInsensitive(row, "Notes")),
    productType: toNullableString(getFieldCaseInsensitive(row, "Product_Type")),
    status: toNullableString(getFieldCaseInsensitive(row, "status")) ?? "Godkänd",
    active: toBoolean(getFieldCaseInsensitive(row, "active"), true),
    createdAt: toNullableString(getFieldCaseInsensitive(row, "created_at")),
    source: "mysql_migration",
  };
  return { id: toSafeDocId(bancoArt, `article_${index}`), doc };
}

function mapStaff(row: Record<string, any>, index: number): { id: string; doc: Record<string, any> } {
  const rawId = getFieldCaseInsensitive(row, "ID", "id");
  const numId = toNullableNumber(rawId) ?? index + 1;
  const emailRaw = toNullableString(getFieldCaseInsensitive(row, "Email"));
  const doc: Record<string, any> = {
    id: numId,
    personalId: toNullableString(getFieldCaseInsensitive(row, "PersonalID")) ?? String(numId),
    name: toNullableString(getFieldCaseInsensitive(row, "Name")) ?? "",
    phone: toNullableString(getFieldCaseInsensitive(row, "Phone")),
    email: emailRaw ? emailRaw.toLowerCase() : null,
    admin: toBoolean(getFieldCaseInsensitive(row, "Admin"), false),
    shiftTeam: toNullableString(getFieldCaseInsensitive(row, "ShiftTeam")),
    active: true,
    source: "mysql_migration",
  };
  return { id: toSafeDocId(rawId ?? numId, `staff_${index}`), doc };
}

function mapMachine(row: Record<string, any>, index: number): { id: string; doc: Record<string, any> } {
  const maskinId =
    toNullableString(getFieldCaseInsensitive(row, "MaskinID", "id", "MachineID")) ??
    `machine_${index}`;
  const doc: Record<string, any> = {
    id: maskinId,
    maskinId,
    line: toNullableString(getFieldCaseInsensitive(row, "Line")) ?? "",
    name: toNullableString(getFieldCaseInsensitive(row, "Name")) ?? maskinId,
    source: "mysql_migration",
  };
  const known = new Set(["maskinid", "id", "machineid", "line", "name"]);
  const extra: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!known.has(k.toLowerCase()) && v !== null) extra[k] = v;
  }
  if (Object.keys(extra).length > 0) doc.extra = extra;
  return { id: toSafeDocId(maskinId, `machine_${index}`), doc };
}

function mapOrder(row: Record<string, any>, index: number): { id: string; doc: Record<string, any> } {
  const rawId = getFieldCaseInsensitive(row, "id", "appsheet_id", "Order_ID", "OrderID");
  const docId = toSafeDocId(rawId, `order_${index}`);
  const doc: Record<string, any> = {
    id: docId,
    bancoArt: toNullableString(getFieldCaseInsensitive(row, "Banco_Art", "bancoArt")),
    name: toNullableString(getFieldCaseInsensitive(row, "Name", "name")) ?? "",
    amount: toNullableNumber(getFieldCaseInsensitive(row, "Amount", "amount")) ?? 0,
    result: toNullableNumber(getFieldCaseInsensitive(row, "Result", "result")) ?? 0,
    line: toNullableString(getFieldCaseInsensitive(row, "Line", "line")) ?? "BACKLOG",
    status: toNullableString(getFieldCaseInsensitive(row, "Status", "status")) ?? "Planerad",
    week: toNullableNumber(getFieldCaseInsensitive(row, "Week", "week")),
    year: toNullableNumber(getFieldCaseInsensitive(row, "Year", "year")),
    sortOrder: toNullableNumber(getFieldCaseInsensitive(row, "sort_order", "sortOrder")) ?? index + 1,
    comment: toNullableString(getFieldCaseInsensitive(row, "comment", "Comment")) ?? "",
    plannedDate: toNullableString(getFieldCaseInsensitive(row, "Planned_Date", "plannedDate")),
    productType: toNullableString(getFieldCaseInsensitive(row, "Product_Type", "productType")),
    shift: toNullableString(getFieldCaseInsensitive(row, "Shift", "shift")),
    lastUpdated: toNullableString(getFieldCaseInsensitive(row, "last_updated", "lastUpdated")),
    source: "mysql_migration",
  };
  const known = new Set([
    "id",
    "appsheet_id",
    "order_id",
    "orderid",
    "banco_art",
    "bancoart",
    "name",
    "amount",
    "result",
    "line",
    "status",
    "week",
    "year",
    "sort_order",
    "sortorder",
    "comment",
    "planned_date",
    "planneddate",
    "product_type",
    "producttype",
    "shift",
    "last_updated",
    "lastupdated",
  ]);
  const extra: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!known.has(k.toLowerCase()) && v !== null) extra[k] = v;
  }
  if (Object.keys(extra).length > 0) doc.extra = extra;
  return { id: docId, doc };
}

function mapHistoryGeneric(
  row: Record<string, any>,
  index: number,
  prefix: string,
  pkCandidates: string[]
): { id: string; doc: Record<string, any> } {
  const rawId = getFieldCaseInsensitive(row, ...pkCandidates);
  const docId = toSafeDocId(rawId, `${prefix}_${index}`);
  return {
    id: docId,
    doc: {
      ...row,
      source: "mysql_migration",
    },
  };
}

async function writeInChunks(
  items: Array<{ path: string; doc: Record<string, any> }>,
  warnings: string[]
): Promise<{ writtenCount: number; skippedOversized: number; errorCount: number }> {
  let writtenCount = 0;
  let skippedOversized = 0;
  let errorCount = 0;

  const validItems: Array<{ path: string; doc: Record<string, any> }> = [];
  for (const item of items) {
    const size = estimateBytes(item.doc);
    if (size > FIRESTORE_DOC_SAFE_BYTES) {
      skippedOversized++;
      warnings.push(`Hoppade över ${item.path} (${Math.round(size / 1024)} KB > 900 KB)`);
      continue;
    }
    validItems.push(item);
  }

  for (let i = 0; i < validItems.length; i += BATCH_CHUNK_SIZE) {
    const chunk = validItems.slice(i, i + BATCH_CHUNK_SIZE);
    const batch = db.batch();
    for (const item of chunk) {
      batch.set(
        db.doc(item.path),
        {
          ...item.doc,
          migratedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    }
    try {
      await batch.commit();
      writtenCount += chunk.length;
    } catch (err: any) {
      errorCount += chunk.length;
      warnings.push(
        `Batch-fel vid index ${i}–${i + chunk.length - 1}: ${err?.message ?? String(err)}`
      );
    }
  }

  return { writtenCount, skippedOversized, errorCount };
}

/**
 * Tillfällig admin-skyddad Cloud Function för Fas 1:
 * Läser ENBART (SHOW FULL TABLES, SHOW COLUMNS, SELECT) från originaltabeller i BancoMySQL.
 * Ignorerar ALLA stage_*-tabeller helt.
 * Standardläge är dryRun: true (inga skrivningar till Firestore).
 */
export const migrateMysqlToFirestore = onCall(
  {
    timeoutSeconds: 540,
    memory: "1GiB",
  },
  async (request) => {
    const actor = await requireRole(request, ["admin"]);

    const dryRun = request.data?.dryRun !== false;
    const includeHistory = request.data?.includeHistory !== false;
    const requestedCollections: Set<string> | null = Array.isArray(request.data?.collections)
      ? new Set(request.data.collections.map((s: any) => String(s).trim().toLowerCase()))
      : null;

    const shouldRun = (targetKey: string) =>
      !requestedCollections || requestedCollections.has(targetKey.toLowerCase());

    const pool = await getPool();

    // 1. Inspektera alla tabeller och vyer (READ-ONLY)
    const [rawTables] = await pool.query<any[]>("SHOW FULL TABLES");
    const baseTables: string[] = [];
    const viewsFound: string[] = [];
    const ignoredStageTables: string[] = [];

    for (const tRow of rawTables) {
      const vals = Object.values(tRow);
      const name = String(vals[0] ?? "");
      const tableType = String(vals[1] ?? "BASE TABLE").toUpperCase();
      if (!name) continue;
      if (name.toLowerCase().startsWith("stage_")) {
        ignoredStageTables.push(name);
        continue;
      }
      if (tableType === "VIEW") {
        viewsFound.push(name);
        continue;
      }
      baseTables.push(name);
    }

    // Skiftlägesokänslig lookup för originaltabeller
    const tableLookup = new Map<string, string>();
    for (const t of baseTables) {
      tableLookup.set(t.toLowerCase(), t);
    }

    const summary: Record<string, TableDryRunSummary> = {};
    const missingTables: string[] = [];
    const handledLower = new Set<string>();

    const readTable = async (tableName: string) => {
      const quoted = quoteIdent(tableName);
      const [colRowsRaw] = await pool.query<any[]>(`SHOW COLUMNS FROM ${quoted}`);
      const colRows = colRowsRaw as ColumnMeta[];
      const columns = colRows.map((c) => c.Field);
      const columnTypes = new Map<string, string>();
      for (const c of colRows) {
        columnTypes.set(c.Field.toLowerCase(), c.Type);
      }
      const [rows] = await pool.query<any[]>(`SELECT * FROM ${quoted}`);
      const normalized = rows.map((r) => normalizeRow(r, columnTypes));
      return { columns, rows: normalized };
    };

    const runCollection = async (
      logicalName: string,
      targetCollection: string,
      mapper: (row: Record<string, any>, idx: number) => { path: string; doc: Record<string, any> }
    ) => {
      const actualName = tableLookup.get(logicalName.toLowerCase());
      if (!actualName) {
        missingTables.push(logicalName);
        return;
      }
      handledLower.add(actualName.toLowerCase());
      if (!shouldRun(targetCollection) && !shouldRun(logicalName)) return;

      const { columns, rows } = await readTable(actualName);
      const warnings: string[] = [];
      const mappedItems = rows.map((r, idx) => mapper(r, idx));

      let oversizedCount = 0;
      const seenIds = new Map<string, number>();
      for (const item of mappedItems) {
        seenIds.set(item.path, (seenIds.get(item.path) ?? 0) + 1);
        const bytes = estimateBytes(item.doc);
        if (bytes > FIRESTORE_DOC_SAFE_BYTES) {
          oversizedCount++;
          if (warnings.length < 10) {
            warnings.push(`Dokument ${item.path} är ${Math.round(bytes / 1024)} KB (> 900 KB)`);
          }
        }
      }
      const dupIds = [...seenIds.entries()].filter(([, cnt]) => cnt > 1);
      if (dupIds.length > 0) {
        warnings.push(
          `${dupIds.length} duplicerade dokument-ID:n upptäcktes (ex: ${dupIds
            .slice(0, 5)
            .map(([p, c]) => `${p} x${c}`)
            .join(", ")})`
        );
      }
      if (oversizedCount > 10) {
        warnings.push(`Totalt ${oversizedCount} dokument överskrider 900 KB.`);
      }
      if (actualName.toLowerCase() === "change_log" && mappedItems.length > 0) {
        const byCol = new Map<string, number>();
        for (const item of mappedItems) {
          const col = item.path.split("/")[0];
          byCol.set(col, (byCol.get(col) ?? 0) + 1);
        }
        if (byCol.size > 1 || !byCol.has("article_change_log")) {
          warnings.push(
            `Fördelning per samling: ${[...byCol.entries()]
              .map(([col, cnt]) => `${col}: ${cnt}`)
              .join(", ")}`
          );
        }
      }

      const entry: TableDryRunSummary = {
        sourceTable: actualName,
        targetCollection,
        rowCount: rows.length,
        columns,
        sampleRawRow: rows.length > 0 ? truncatePreview(rows[0]) : null,
        sampleMappedDoc: mappedItems.length > 0 ? truncatePreview(mappedItems[0].doc) : null,
        warnings,
      };

      if (!dryRun) {
        const res = await writeInChunks(mappedItems, warnings);
        entry.writtenCount = res.writtenCount;
        entry.skippedOversized = res.skippedOversized;
        entry.errorCount = res.errorCount;
      }

      summary[actualName] = entry;
    };

    // 2. Kärntabeller
    await runCollection("Artiklar", "articles", (row, idx) => {
      const m = mapArticle(row, idx);
      return { path: `articles/${m.id}`, doc: m.doc };
    });

    await runCollection("Personal", "staff", (row, idx) => {
      const m = mapStaff(row, idx);
      return { path: `staff/${m.id}`, doc: m.doc };
    });

    await runCollection("Maskiner", "machines", (row, idx) => {
      const m = mapMachine(row, idx);
      return { path: `machines/${m.id}`, doc: m.doc };
    });

    await runCollection("Produktion", "orders", (row, idx) => {
      const m = mapOrder(row, idx);
      return { path: `orders/${m.id}`, doc: m.doc };
    });

    // Ändringslogg (diff-tabell för Artiklar → article_change_log, övriga → change_log)
    await runCollection("change_log", "article_change_log", (row, idx) => {
      const logId = getFieldCaseInsensitive(row, "log_id", "id", "ID");
      const docId = toSafeDocId(logId != null ? `sql_${logId}` : null, `sql_row_${idx}`);
      const tableName = toNullableString(getFieldCaseInsensitive(row, "table_name")) ?? "Artiklar";
      const isArticle = tableName.toLowerCase() === "artiklar";
      const targetCol = isArticle ? "article_change_log" : "change_log";
      return {
        path: `${targetCol}/${docId}`,
        doc: {
          log_id: toNullableNumber(logId),
          table_name: tableName,
          record_id: toNullableString(getFieldCaseInsensitive(row, "record_id")) ?? "",
          action: toNullableString(getFieldCaseInsensitive(row, "action")) ?? "",
          old_value: row.old_value != null ? String(row.old_value) : "",
          new_value: row.new_value != null ? String(row.new_value) : "",
          changed_by: toNullableString(getFieldCaseInsensitive(row, "changed_by")) ?? "",
          changed_at: toNullableString(getFieldCaseInsensitive(row, "changed_at")) ?? "",
          source: "mysql_migration",
        },
      };
    });

    // Historiska avvikelser → deviations_history (krockar ej med live shifts.avvikelser)
    await runCollection("Avvikelser", "deviations_history", (row, idx) => {
      const m = mapHistoryGeneric(row, idx, "dev", [
        "appsheet_id",
        "AvvikelseID",
        "DeviationID",
        "id",
        "ID",
      ]);
      return { path: `deviations_history/${m.id}`, doc: m.doc };
    });

    // 3. Historiktabeller (valfritt — läggs i separata *_history-samlingar så live batches/shifts ej krockar)
    if (includeHistory) {
      await runCollection("Skift", "shifts_history", (row, idx) => {
        const m = mapHistoryGeneric(row, idx, "shift", ["ID", "id", "appsheet_id"]);
        return { path: `shifts_history/${m.id}`, doc: m.doc };
      });

      await runCollection("Checklistor", "checklists_history", (row, idx) => {
        const m = mapHistoryGeneric(row, idx, "chk", ["ID", "id", "appsheet_id"]);
        return { path: `checklists_history/${m.id}`, doc: m.doc };
      });

      await runCollection("Batcher", "batches_history", (row, idx) => {
        const m = mapHistoryGeneric(row, idx, "batch", [
          "appsheet_id",
          "BatchID",
          "id",
          "ID",
        ]);
        return {
          path: `batches_history/${m.id}`,
          doc: {
            ...m.doc,
            startupChecks: {
              productSheet: "OK",
            },
          },
        };
      });

      await runCollection("Kontroller", "batches_history/{parentId}/controls", (row, idx) => {
        const parentRaw = getFieldCaseInsensitive(row, "parent_batch_id", "BatchID", "Batch_Ref");
        const m = mapHistoryGeneric(row, idx, "ctrl", ["appsheet_id", "id", "ID", "ControlID"]);
        if (parentRaw != null && String(parentRaw).trim() !== "") {
          const parentId = toSafeDocId(parentRaw, "unknown_batch");
          return {
            path: `batches_history/${parentId}/controls/${m.id}`,
            doc: m.doc,
          };
        }
        return { path: `controls_history/${m.id}`, doc: m.doc };
      });

      await runCollection("Stopp", "stops_history", (row, idx) => {
        const m = mapHistoryGeneric(row, idx, "stop", ["appsheet_id", "StopID", "id", "ID"]);
        return { path: `stops_history/${m.id}`, doc: m.doc };
      });
    } else {
      for (const h of HISTORY_TABLES) {
        const actual = tableLookup.get(h.toLowerCase());
        if (actual) handledLower.add(actual.toLowerCase());
      }
    }

    // 4. Lista övriga icke-stage_* bastabeller i BancoMySQL så inget missas i dryRun
    const otherTables: OtherTableInfo[] = [];
    for (const tbl of baseTables) {
      if (handledLower.has(tbl.toLowerCase())) continue;
      if (CORE_TABLES.some((c) => c.toLowerCase() === tbl.toLowerCase())) continue;
      try {
        const quoted = quoteIdent(tbl);
        const [cntRows] = await pool.query<any[]>(`SELECT COUNT(*) AS cnt FROM ${quoted}`);
        const [colRowsRaw] = await pool.query<any[]>(`SHOW COLUMNS FROM ${quoted}`);
      const colRows = colRowsRaw as ColumnMeta[];
        const [sampleRows] = await pool.query<any[]>(`SELECT * FROM ${quoted} LIMIT 1`);
        const columnTypes = new Map<string, string>();
        for (const c of colRows) columnTypes.set(c.Field.toLowerCase(), c.Type);
        otherTables.push({
          tableName: tbl,
          rowCount: Number(cntRows[0]?.cnt ?? 0),
          columns: colRows.map((c) => c.Field),
          sampleRow:
            sampleRows.length > 0
              ? truncatePreview(normalizeRow(sampleRows[0], columnTypes))
              : null,
        });
      } catch (err: any) {
        otherTables.push({
          tableName: tbl,
          rowCount: -1,
          columns: [],
          sampleRow: { error: err?.message ?? String(err) },
        });
      }
    }

    return {
      ok: true,
      executedBy: actor.email,
      executedAt: new Date().toISOString(),
      dryRun,
      includeHistory,
      tablesFound: baseTables,
      viewsFound,
      ignoredStageTables,
      missingTables,
      summary,
      otherTables,
    };
  }
);
