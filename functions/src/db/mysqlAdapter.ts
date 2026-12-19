import mysql, { Pool } from "mysql2/promise";
import { Connector, IpAddressTypes } from "@google-cloud/cloud-sql-connector";
import { defineSecret } from "firebase-functions/params";

export const dbUser = defineSecret("DB_USER");
export const dbPassword = defineSecret("DB_PASSWORD");

const INSTANCE_CONNECTION_NAME = "northern-bliss-386313:europe-north2:mysql";

let pool: Pool | null = null;
const connector = new Connector();

export async function getPool(): Promise<Pool> {
  if (!pool) {
    const clientOpts = await connector.getOptions({
      instanceConnectionName: INSTANCE_CONNECTION_NAME,
      ipType: IpAddressTypes.PUBLIC,
    });

    pool = mysql.createPool({
      ...clientOpts,
      user: dbUser.value(),
      password: dbPassword.value(),
      database: "BancoMySQL",
      charset: "utf8mb4",
      enableCleartextPlugin: true,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
    });
  }
  return pool;
}


/** Upsert för stage_batcher (PK: appsheet_id) */
export async function upsertBatch(b: {
  appsheet_id: string;
  BatchID: string;
  Shift_Ref?: string | null;
  Order_Ref?: string | null;
  GTIN?: string | null;
  Name: string;
  Comment?: string | null;
  Line: string;
  Shift: string;
  Date: string;
  Week?: number | null;
  Year?: number | null;
  Order_Amount?: number | null;
  Order_Result?: number | null;
  Start?: string | null;
  Start_Count?: number | null;
  Stop?: string | null;
  Stop_Count?: number | null;
  BB?: string | null;
  Banco_Art?: string | null;
  Product_Type?: string | null;
  Lid_Batch_No?: string | null;
  Pallet_Type?: string | null;
  Finished?: boolean;
  Order_Finished?: boolean;
  recept_bom_snapshot?: Record<string, any> | null;
}) {
  const db = await getPool();
  const sql = `
    INSERT INTO stage_batcher (
      appsheet_id, last_updated, BatchID, Shift_Ref, Order_Ref, GTIN, Name,
      Comment, Line, Shift, Date, Week, Year, Order_Amount, Order_Result,
      Start, Start_Count, Stop, Stop_Count, BB, Banco_Art, Product_Type,
      Lid_Batch_No, Pallet_Type, Finished, Order_Finished, recept_bom_snapshot
    )
    VALUES (?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      last_updated = NOW(),
      Comment = COALESCE(VALUES(Comment), Comment),
      Order_Result = COALESCE(VALUES(Order_Result), Order_Result),
      Start = COALESCE(VALUES(Start), Start),
      Stop = COALESCE(VALUES(Stop), Stop),
      Stop_Count = COALESCE(VALUES(Stop_Count), Stop_Count),
      BB = COALESCE(VALUES(BB), BB),
      Lid_Batch_No = COALESCE(VALUES(Lid_Batch_No), Lid_Batch_No),
      Finished = VALUES(Finished),
      Order_Finished = VALUES(Order_Finished),
      recept_bom_snapshot = COALESCE(VALUES(recept_bom_snapshot), recept_bom_snapshot)
  `;

  await db.execute(sql, [
    b.appsheet_id,
    b.BatchID,
    b.Shift_Ref ?? null,
    b.Order_Ref ?? null,
    b.GTIN ?? null,
    b.Name,
    b.Comment ?? null,
    b.Line,
    b.Shift,
    b.Date,
    b.Week ?? null,
    b.Year ?? null,
    b.Order_Amount ?? null,
    b.Order_Result ?? null,
    b.Start ?? null,
    b.Start_Count ?? 0,
    b.Stop ?? null,
    b.Stop_Count ?? null,
    b.BB ?? null,
    b.Banco_Art ?? null,
    b.Product_Type ?? null,
    b.Lid_Batch_No ?? null,
    b.Pallet_Type ?? null,
    b.Finished ? 1 : 0,
    b.Order_Finished ? 1 : 0,
    b.recept_bom_snapshot ? JSON.stringify(b.recept_bom_snapshot) : null,
  ]);
}

/** Hämtar planerade/pågående ordrar för en linje i exakt Produktionsplanering-ordning (sort_order) */
export async function getPlannedOrders(line: string, week?: number, year?: number) {
  const db = await getPool();
  const hasWeekYear = typeof week === "number" && typeof year === "number";
  const weekFilterP = hasWeekYear ? " AND p.Year = ? AND p.Week = ?" : "";
  const weekFilterPlain = hasWeekYear ? " AND Year = ? AND Week = ?" : "";
  const params = hasWeekYear ? [line, year, week] : [line];

  try {
    const [rows] = await db.execute<any[]>(
      `SELECT
        p.id, p.Banco_Art, p.Name, p.comment, p.Amount, p.Result, p.Line,
        p.Planned_Date, p.Product_Type, p.Shift, p.Week, p.sort_order, p.Status, p.Year,
        a.Customer_Art, a.Name_Print, a.Brand,
        a.Lid, a.Can, a.GTIN, a.GTIN_DFP, a.GTIN_Pallet,
        a.BB, a.Batch, a.Product_Size,
        a.DFP_Tray, a.DFP_Size, a.DFPs_Per_Pallet, a.Pallet_Type,
        a.Brix_Nominal, a.co2_Nominal, a.Pasteur_Temp,
        a.co2_Setting_L1, a.Mixer_Setting_L1,
        a.co2_Setting_L2, a.Mixer_Setting_L2, a.Mixer_Water_Setting_L2,
        a.Has_Can_Label, a.Can_Label_Name, a.Recepie_file
       FROM stage_produktion p
       LEFT JOIN Artiklar a ON a.Banco_Art = p.Banco_Art
       WHERE p.Line = ?${weekFilterP}
         AND LOWER(COALESCE(p.Status, 'Planerad')) NOT IN ('klar', 'utförd', 'utford', 'raderad')
       ORDER BY COALESCE(p.Year, 9999) ASC, COALESCE(p.Week, 99) ASC, p.sort_order ASC, p.id ASC`,
      params
    );
    return rows;
  } catch (err) {
    console.warn("Fallback getPlannedOrders utan Artiklar-JOIN:", err);
    const [rows] = await db.execute<any[]>(
      `SELECT
        id, Banco_Art, Name, comment, Amount, Result, Line,
        Planned_Date, Product_Type, Shift, Week, sort_order, Status, Year
       FROM stage_produktion
       WHERE Line = ?${weekFilterPlain}
         AND LOWER(COALESCE(Status, 'Planerad')) NOT IN ('klar', 'utförd', 'utford', 'raderad')
       ORDER BY COALESCE(Year, 9999) ASC, COALESCE(Week, 99) ASC, sort_order ASC, id ASC`,
      params
    );
    return rows;
  }
}

/** Hämtar klarmarkerade/utförda ordrar för en linje & vecka (för topp-sektionen i Batchsekvens) */
export async function getRecentCompletedOrders(
  line: string,
  limit = 8,
  week?: number,
  year?: number
) {
  const db = await getPool();
  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  const hasWeekYear = typeof week === "number" && typeof year === "number";
  const weekFilterP = hasWeekYear ? " AND p.Year = ? AND p.Week = ?" : "";
  const params = hasWeekYear ? [line, year, week] : [line];

  try {
    const [rows] = await db.execute<any[]>(
      `SELECT * FROM (
        SELECT
          p.id, p.Banco_Art, p.Name, p.comment, p.Amount, p.Result, p.Line,
          p.Planned_Date, p.Product_Type, p.Shift, p.Week, p.sort_order, p.Status, p.Year
        FROM stage_produktion p
        WHERE p.Line = ?${weekFilterP}
          AND LOWER(COALESCE(p.Status, '')) IN ('klar', 'utförd', 'utford')
        ORDER BY COALESCE(p.Year, 0) DESC, COALESCE(p.Week, 0) DESC, p.sort_order DESC, p.last_updated DESC
        LIMIT ${safeLimit}
      ) sub
      ORDER BY COALESCE(sub.Year, 0) ASC, COALESCE(sub.Week, 0) ASC, sub.sort_order ASC`,
      params
    );
    return rows;
  } catch (err) {
    console.warn("Kunde inte hämta slutförda ordrar:", err);
    return [];
  }
}

/** Uppdaterar enbart status på en produktionsorder i stage_produktion (t.ex. till Pågående vid batchstart) */
export async function markOrderStatus(orderId: string, status: string) {
  const db = await getPool();
  await db.execute(
    `UPDATE stage_produktion
     SET Status = ?, last_updated = NOW()
     WHERE id = ?`,
    [status, orderId]
  );
}

/** Uppdaterar utfall och status på en produktionsorder i stage_produktion */
export async function updateOrderProgress(
  orderId: string,
  result: number,
  status: string
) {
  const db = await getPool();
  await db.execute(
    `UPDATE stage_produktion
     SET Result = ?, Status = ?
     WHERE id = ?`,
    [result, status, orderId]
  );
}

/** Upsert för kvalitetskontroll i stage_kontroller (PK: appsheet_id, FK: parent_batch_id) */
export async function upsertControl(c: {
  appsheet_id: string;
  parent_batch_id: string;
  BatchID: string;
  Shift_Ref?: string | null;
  Time: string;
  Control_Datetime?: string | null;
  Line: string;
  Shift: string;
  Cur_Amount?: number | null;
  Taste?: "OK" | "EJ OK" | null;
  Aroma?: "OK" | "EJ OK" | null;
  Appearence?: "OK" | "EJ OK" | null;
  Fill_Level?: "OK" | "EJ OK" | null;
  Brix?: number | null;
  CO2?: number | null;
  Pasteur_Reading?: number | null;
  pH?: number | null;
  Marking_Check?: boolean | null;
  Marking_Image?: string | null;
  Marking_Match_Percentage?: string | null;
  reasoning?: string | null;
  Signature_Image?: string | null;
  Marks_Shift_Change?: boolean | null;
}) {
  const db = await getPool();
  const sql = `
    INSERT INTO stage_kontroller (
      appsheet_id, parent_batch_id, BatchID, Shift_Ref, Time, Control_Datetime,
      Line, Shift, Cur_Amount, Taste, Aroma, Appearence, Fill_Level,
      Brix, CO2, Pasteur_Reading, pH, Marking_Check, Marking_Image,
      Marking_Match_Percentage, reasoning, Signature_Image, Marks_Shift_Change
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      Time = VALUES(Time),
      Cur_Amount = VALUES(Cur_Amount),
      Taste = VALUES(Taste),
      Aroma = VALUES(Aroma),
      Appearence = VALUES(Appearence),
      Fill_Level = VALUES(Fill_Level),
      Brix = VALUES(Brix),
      CO2 = VALUES(CO2),
      Pasteur_Reading = VALUES(Pasteur_Reading),
      pH = VALUES(pH),
      Marking_Check = VALUES(Marking_Check),
      Marking_Image = VALUES(Marking_Image),
      Marking_Match_Percentage = VALUES(Marking_Match_Percentage),
      reasoning = VALUES(reasoning),
      Signature_Image = VALUES(Signature_Image),
      Marks_Shift_Change = VALUES(Marks_Shift_Change)
  `;

  await db.execute(sql, [
    c.appsheet_id,
    c.parent_batch_id,
    c.BatchID,
    c.Shift_Ref ?? null,
    c.Time,
    c.Control_Datetime ?? null,
    c.Line,
    c.Shift,
    c.Cur_Amount ?? null,
    c.Taste ?? null,
    c.Aroma ?? null,
    c.Appearence ?? null,
    c.Fill_Level ?? null,
    c.Brix ?? null,
    c.CO2 ?? null,
    c.Pasteur_Reading ?? null,
    c.pH ?? null,
    c.Marking_Check == null ? null : c.Marking_Check ? 1 : 0,
    c.Marking_Image ?? null,
    c.Marking_Match_Percentage ?? null,
    c.reasoning ?? null,
    c.Signature_Image ?? null,
    c.Marks_Shift_Change == null ? null : c.Marks_Shift_Change ? 1 : 0,
  ]);
}

/** Raderar en kvalitetskontrollrad från stage_kontroller */
export async function deleteControlRow(appsheetId: string) {
  const db = await getPool();
  await db.execute(`DELETE FROM stage_kontroller WHERE appsheet_id = ?`, [appsheetId]);
}

/** Hämtar fryst kopia av recept & BOM från Artiklar baserat på Banco_Art */
export async function getArticleSnapshot(bancoArt: string) {
  const db = await getPool();
  const [rows] = await db.execute<any[]>(
    `SELECT
      created_at,
      Banco_Art,
      Customer_Art,
      Name,
      Name_Print,
      GTIN,
      BB,
      Batch,
      GTIN_DFP,
      Brand,
      DFP_Tray,
      Lid,
      Can,
      co2_Nominal,
      Brix_Nominal,
      co2_Setting_L1,
      Mixer_Setting_L1,
      GTIN_Pallet,
      co2_Setting_L2,
      Mixer_Setting_L2,
      Mixer_Water_Setting_L2,
      Product_Size,
      Pasteur_Temp,
      Pallet_Type,
      DFP_Size,
      DFPs_Per_Pallet,
      Recepie_file,
      Has_Can_Label,
      Can_Label_Name
     FROM Artiklar
     WHERE Banco_Art = ?
     LIMIT 1`,
    [bancoArt]
  );

  return rows.length > 0 ? rows[0] : null;
}

/** Hämtar maskinlista för en linje från Maskiner-tabellen */
export async function fetchLineMachines(
  line: string
): Promise<Array<{ id: string; line: string; name: string }>> {
  const db = await getPool();
  try {
    const [rows] = await db.execute<any[]>(
      `SELECT MaskinID, Line, Name
       FROM Maskiner
       WHERE Line = ?
       ORDER BY Name ASC`,
      [line]
    );
    return rows.map((r) => ({
      id: String(r.MaskinID ?? r.Name ?? ""),
      line: String(r.Line ?? line),
      name: String(r.Name ?? ""),
    }));
  } catch (err) {
    console.warn("Kunde inte läsa Maskiner-tabellen:", err);
    return [];
  }
}

/** Upsert för produktionsstopp i stage_stopp (PK: appsheet_id) */
export async function upsertStop(row: {
  appsheet_id: string;
  parent_batch_id?: string | null;
  BatchID: string;
  Shift_Ref?: string | null;
  Line: string;
  Shift: string;
  Date: string;
  Start: string;
  Stop?: string | null;
  Duration?: string | null;
  Banco_Art?: string | null;
  Machine?: string | null;
  Type: "Sortbyte" | "Tekniskt" | "Operativt" | "Planerat" | "Annat";
  Cause?: string | null;
  Image?: string | null;
}) {
  const db = await getPool();
  await db.execute(
    `INSERT INTO stage_stopp
      (appsheet_id, parent_batch_id, BatchID, Shift_Ref, Line, Shift, Date, Start, Stop, Duration,
       Banco_Art, Machine, Type, Cause, Image)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       Stop = VALUES(Stop),
       Duration = VALUES(Duration),
       Machine = COALESCE(VALUES(Machine), Machine),
       Type = VALUES(Type),
       Cause = COALESCE(VALUES(Cause), Cause),
       Image = COALESCE(VALUES(Image), Image)`,
    [
      row.appsheet_id,
      row.parent_batch_id ?? null,
      row.BatchID,
      row.Shift_Ref ?? null,
      row.Line,
      row.Shift,
      row.Date,
      row.Start,
      row.Stop ?? null,
      row.Duration ?? null,
      row.Banco_Art ?? null,
      row.Machine ?? null,
      row.Type,
      row.Cause ?? null,
      row.Image ?? null,
    ]
  );
}

/** Raderar en stopprad från stage_stopp */
export async function deleteStopRow(appsheetId: string) {
  const db = await getPool();
  await db.execute(`DELETE FROM stage_stopp WHERE appsheet_id = ?`, [appsheetId]);
}

/** Spara produktionsstopp */
export async function insertStop(row: {
  appsheet_id: string;
  parent_batch_id?: string | null;
  BatchID: string;
  Shift_Ref?: string | null;
  Line: string;
  Shift: string;
  Date: string;
  Start: string;
  Banco_Art?: string | null;
  Machine?: string | null;
  Type: "Sortbyte" | "Tekniskt" | "Operativt" | "Planerat" | "Annat";
  Cause?: string | null;
  Image?: string | null;
}) {
  const db = await getPool();
  await db.execute(
    `INSERT INTO stage_stopp
      (appsheet_id, parent_batch_id, BatchID, Shift_Ref, Line, Shift, Date, Start,
       Banco_Art, Machine, Type, Cause, Image)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.appsheet_id,
      row.parent_batch_id ?? null,
      row.BatchID,
      row.Shift_Ref ?? null,
      row.Line,
      row.Shift,
      row.Date,
      row.Start,
      row.Banco_Art ?? null,
      row.Machine ?? null,
      row.Type,
      row.Cause ?? null,
      row.Image ?? null,
    ]
  );
}

export async function closeStop(params: {
  appsheet_id: string;
  Stop: string;
  Duration: string;
  Cause?: string | null;
  Machine?: string | null;
}) {
  const db = await getPool();
  await db.execute(
    `UPDATE stage_stopp
     SET Stop = ?,
         Duration = ?,
         Cause = COALESCE(?, Cause),
         Machine = COALESCE(?, Machine)
     WHERE appsheet_id = ?`,
    [
      params.Stop,
      params.Duration,
      params.Cause ?? null,
      params.Machine ?? null,
      params.appsheet_id,
    ]
  );
}

export interface PersonalRow {
  ID: number;
  PersonalID: string;
  Name: string;
  Phone: string | null;
  Email: string | null;
  Admin: number;
  ShiftTeam: string | null;
}

export async function fetchAllPersonal(): Promise<PersonalRow[]> {
  const db = await getPool();
  const [rows] = await db.execute(
    `SELECT ID, PersonalID, Name, Phone, Email, Admin, ShiftTeam
     FROM Personal
     ORDER BY Name ASC`
  );
  return rows as PersonalRow[];
}

export async function updatePersonalTeam(id: number, shiftTeam: string | null): Promise<void> {
  const db = await getPool();
  await db.execute(`UPDATE Personal SET ShiftTeam = ? WHERE ID = ?`, [shiftTeam, id]);
}

export interface ArticleBankRow {
  banco: string;
  name: string;
  type: string | null;
}

export interface BoardOrderRow {
  id: string;
  banco: string | null;
  name: string;
  amount: number;
  result: number;
  line: "B01" | "B02" | "P01" | "BACKLOG";
  type: string | null;
  status: string;
  week: number | null;
  year: number | null;
  comment: string;
  last_updated: string | null;
}

export interface BoardLinesPayload {
  B01: BoardOrderRow[];
  B02: BoardOrderRow[];
  P01: BoardOrderRow[];
  BACKLOG: BoardOrderRow[];
}

const VALID_BOARD_LINES = ["B01", "B02", "P01", "BACKLOG"] as const;
type BoardLineId = (typeof VALID_BOARD_LINES)[number];

function isBoardLineId(value: string): value is BoardLineId {
  return (VALID_BOARD_LINES as readonly string[]).includes(value);
}

/** Hämtar artikelbanken för produktionsplanering (Kanban) */
export async function fetchArticleBank(): Promise<ArticleBankRow[]> {
  const db = await getPool();
  const [rows] = await db.execute<any[]>(
    `SELECT Banco_Art AS banco, Name AS name, Product_Type AS type
     FROM v_ArtikelBank
     ORDER BY Name ASC`
  );
  return rows.map((r) => ({
    banco: String(r.banco ?? ""),
    name: String(r.name ?? ""),
    type: r.type ? String(r.type) : null,
  }));
}

/** Hämtar veckans planerade ordrar + global BACKLOG från stage_produktion */
export async function fetchBoardOrders(
  week: number,
  year: number
): Promise<BoardLinesPayload> {
  const db = await getPool();
  const [rows] = await db.execute<any[]>(
    `SELECT *
     FROM stage_produktion
     WHERE (Week = ? AND Year = ? AND Line != 'BACKLOG')
        OR (Line = 'BACKLOG')
     ORDER BY sort_order ASC`,
    [week, year]
  );

  const lines: BoardLinesPayload = { B01: [], B02: [], P01: [], BACKLOG: [] };

  for (const r of rows) {
    const lineRaw = String(r.Line ?? "");
    if (!isBoardLineId(lineRaw)) continue;

    lines[lineRaw].push({
      id: String(r.id),
      banco: r.Banco_Art != null ? String(r.Banco_Art) : null,
      name: String(r.Name ?? ""),
      amount: Number(r.Amount ?? 0),
      result: Number(r.Result ?? 0),
      line: lineRaw,
      type: r.Product_Type != null ? String(r.Product_Type) : null,
      status: r.Status ? String(r.Status) : "Planerad",
      week: r.Week != null ? Number(r.Week) : null,
      year: r.Year != null ? Number(r.Year) : null,
      comment: r.comment != null ? String(r.comment) : "",
      last_updated: r.last_updated
        ? r.last_updated instanceof Date
          ? r.last_updated.toISOString()
          : String(r.last_updated)
        : null,
    });
  }

  return lines;
}

/** Publicerar veckans Kanban-planering + BACKLOG till stage_produktion i en transaktion */
export async function syncBoardOrdersToMySql(params: {
  year: number;
  week: number;
  lines: Partial<Record<BoardLineId, Array<Partial<BoardOrderRow>>>>;
}): Promise<{ savedCount: number }> {
  const pool = await getPool();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    // 1. Hämta nuvarande statusar för att skydda Pågående/Aktiv/Klar
    const [currentRows] = await conn.execute<any[]>(
      `SELECT id, Status
       FROM stage_produktion
       WHERE (Year = ? AND Week = ?) OR Line = 'BACKLOG'`,
      [params.year, params.week]
    );

    const dbStatusMap = new Map<string, string>();
    for (const row of currentRows) {
      dbStatusMap.set(String(row.id), String(row.Status ?? "Planerad"));
    }

    // 2. Radera enbart rader med Status = 'Planerad'
    await conn.execute(
      `DELETE FROM stage_produktion
       WHERE (Year = ? AND Week = ? AND Status = 'Planerad' AND Line != 'BACKLOG')
          OR (Line = 'BACKLOG' AND Status = 'Planerad')`,
      [params.year, params.week]
    );

    // 3. Upsert nya/uppdaterade ordrar i sorteringsordning
    let savedCount = 0;

    for (const lineId of VALID_BOARD_LINES) {
      const orders = params.lines[lineId];
      if (!Array.isArray(orders)) continue;

      for (let i = 0; i < orders.length; i++) {
        const o = orders[i];
        const targetWeek =
          lineId === "BACKLOG" && o.week != null ? Number(o.week) : params.week;
        const targetYear =
          lineId === "BACKLOG" && o.year != null ? Number(o.year) : params.year;

        const sqlId =
          o.id && String(o.id).trim()
            ? String(o.id).trim()
            : `gen_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;

        let statusToSave = "Planerad";
        const statusInDb = dbStatusMap.get(sqlId);
        if (statusInDb && statusInDb !== "Planerad") {
          statusToSave = statusInDb;
        }

        const valBanco = o.banco ?? null;
        const valName = o.name || "Namn saknas";
        const valType = o.type ?? null;
        const valAmount =
          o.amount === undefined || o.amount === null || Number.isNaN(Number(o.amount))
            ? 0
            : Number(o.amount);
        const valComment = o.comment ? String(o.comment) : null;

        await conn.execute(
          `INSERT INTO stage_produktion
            (id, Banco_Art, Name, Line, Week, Year, Product_Type, Amount, sort_order, Status, comment)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            Line = VALUES(Line),
            Week = VALUES(Week),
            Year = VALUES(Year),
            sort_order = VALUES(sort_order),
            Status = VALUES(Status),
            Amount = VALUES(Amount),
            comment = VALUES(comment)`,
          [
            sqlId,
            valBanco,
            valName,
            lineId,
            targetWeek,
            targetYear,
            valType,
            valAmount,
            i + 1,
            statusToSave,
            valComment,
          ]
        );
        savedCount++;
      }
    }

    await conn.commit();
    return { savedCount };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}