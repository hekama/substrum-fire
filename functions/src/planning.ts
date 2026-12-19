import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { requireRole } from "./auth";

const db = getFirestore();

const ARTICLES_COLLECTION = "articles";
const ORDERS_COLLECTION = "orders";
const PLANERING_DRAFT_COLLECTION = "planering";
const PLANERING_LIVE_COLLECTION = "planering_live";

const VALID_BOARD_LINES = ["B01", "B02", "P01", "BACKLOG"] as const;
type BoardLineId = (typeof VALID_BOARD_LINES)[number];

const BATCH_CHUNK_SIZE = 400;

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
  line: BoardLineId;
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

function isBoardLineId(value: string): value is BoardLineId {
  return (VALID_BOARD_LINES as readonly string[]).includes(value);
}

function toNum(val: unknown): number | null {
  if (val == null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toIsoStr(val: any): string | null {
  if (!val) return null;
  if (typeof val === "string") return val;
  if (typeof val?.toDate === "function") return val.toDate().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function mapOrderDocToBoardRow(docId: string, r: Record<string, any>): BoardOrderRow | null {
  const lineRaw = String(r.line ?? r.Line ?? "");
  if (!isBoardLineId(lineRaw)) return null;

  return {
    id: docId,
    banco: r.bancoArt != null ? String(r.bancoArt) : r.Banco_Art != null ? String(r.Banco_Art) : null,
    name: String(r.name ?? r.Name ?? ""),
    amount: Number(r.amount ?? r.Amount ?? 0),
    result: Number(r.result ?? r.Result ?? 0),
    line: lineRaw,
    type: r.productType != null ? String(r.productType) : r.Product_Type != null ? String(r.Product_Type) : null,
    status: String(r.status ?? r.Status ?? "Planerad"),
    week: toNum(r.week ?? r.Week),
    year: toNum(r.year ?? r.Year),
    comment: String(r.comment ?? r.Comment ?? ""),
    last_updated: toIsoStr(r.lastUpdated ?? r.last_updated),
  };
}

/** Hämtar artikelbank + publicerade ordrar för vald vecka och BACKLOG från Firestore */
export const getBoardData = onCall(async (request) => {
  await requireRole(request, ["admin", "planner"]);

  const { week, year } = (request.data ?? {}) as { week?: number; year?: number };
  if (typeof week !== "number" || typeof year !== "number" || week < 1 || week > 53) {
    throw new HttpsError("invalid-argument", "Giltig 'week' och 'year' krävs.");
  }

  try {
    const [articlesSnap, weekOrdersSnap, backlogOrdersSnap] = await Promise.all([
      db.collection(ARTICLES_COLLECTION).get(),
      db.collection(ORDERS_COLLECTION).where("week", "==", week).get(),
      db.collection(ORDERS_COLLECTION).where("line", "==", "BACKLOG").get(),
    ]);

    const articles: ArticleBankRow[] = [];
    for (const docSnap of articlesSnap.docs) {
      const a = docSnap.data();
      if (a.active === false || a.active === 0) continue;
      articles.push({
        banco: String(a.bancoArt ?? a.Banco_Art ?? docSnap.id),
        name: String(a.name ?? a.Name ?? ""),
        type: a.productType != null ? String(a.productType) : a.Product_Type != null ? String(a.Product_Type) : null,
      });
    }
    articles.sort((a, b) => a.name.localeCompare(b.name, "sv"));

    const rawByLine: Record<BoardLineId, Array<{ sortOrder: number; row: BoardOrderRow }>> = {
      B01: [],
      B02: [],
      P01: [],
      BACKLOG: [],
    };
    const seenIds = new Set<string>();

    for (const docSnap of weekOrdersSnap.docs) {
      const r = docSnap.data();
      const rowYear = toNum(r.year ?? r.Year);
      const lineRaw = String(r.line ?? r.Line ?? "");
      if (rowYear !== year || lineRaw === "BACKLOG") continue;
      const mapped = mapOrderDocToBoardRow(docSnap.id, r);
      if (!mapped) continue;
      seenIds.add(docSnap.id);
      rawByLine[mapped.line].push({
        sortOrder: Number(r.sortOrder ?? r.sort_order ?? 9999),
        row: mapped,
      });
    }

    for (const docSnap of backlogOrdersSnap.docs) {
      if (seenIds.has(docSnap.id)) continue;
      const r = docSnap.data();
      const mapped = mapOrderDocToBoardRow(docSnap.id, r);
      if (!mapped) continue;
      rawByLine.BACKLOG.push({
        sortOrder: Number(r.sortOrder ?? r.sort_order ?? 9999),
        row: mapped,
      });
    }

    const sortLine = (items: Array<{ sortOrder: number; row: BoardOrderRow }>) =>
      items
        .sort((a, b) => a.sortOrder - b.sortOrder || a.row.id.localeCompare(b.row.id))
        .map((x) => x.row);

    const lines: BoardLinesPayload = {
      B01: sortLine(rawByLine.B01),
      B02: sortLine(rawByLine.B02),
      P01: sortLine(rawByLine.P01),
      BACKLOG: sortLine(rawByLine.BACKLOG),
    };

    return { articles, lines };
  } catch (err: any) {
    console.error("Fel i getBoardData (Firestore):", err);
    throw new HttpsError("internal", `Kunde inte hämta planeringsdata: ${err?.message ?? err}`);
  }
});

/** Publicerar veckans utkast från Produktionsplanering till live Firestore `orders` */
export const publishPlanning = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner"]);

  const { year, week, lines } = (request.data ?? {}) as {
    year?: number;
    week?: number;
    lines?: Partial<Record<BoardLineId, Array<Partial<BoardOrderRow>>>>;
  };

  if (typeof year !== "number" || typeof week !== "number" || !lines) {
    throw new HttpsError("invalid-argument", "'year', 'week' och 'lines' krävs.");
  }

  try {
    // 1. Läs nuvarande live-ordrar för veckan och global BACKLOG för att skydda Pågående/Utförd/Klar
    const [weekSnap, backlogSnap] = await Promise.all([
      db.collection(ORDERS_COLLECTION).where("week", "==", week).get(),
      db.collection(ORDERS_COLLECTION).where("line", "==", "BACKLOG").get(),
    ]);

    const existingDocs = new Map<string, Record<string, any>>();
    const managedPlannedIds = new Set<string>();

    for (const docSnap of weekSnap.docs) {
      const d = docSnap.data();
      const docYear = toNum(d.year ?? d.Year);
      const docLine = String(d.line ?? d.Line ?? "");
      if (docYear !== year || docLine === "BACKLOG") continue;
      existingDocs.set(docSnap.id, d);
      const st = String(d.status ?? d.Status ?? "Planerad");
      if (st === "Planerad") managedPlannedIds.add(docSnap.id);
    }

    for (const docSnap of backlogSnap.docs) {
      const d = docSnap.data();
      existingDocs.set(docSnap.id, d);
      const st = String(d.status ?? d.Status ?? "Planerad");
      if (st === "Planerad") managedPlannedIds.add(docSnap.id);
    }

    const nowIso = new Date().toISOString();
    const incomingIds = new Set<string>();
    const ops: Array<(batch: FirebaseFirestore.WriteBatch) => void> = [];
    let savedCount = 0;

    // 2. Upsert samtliga ordrar i exakt sorteringsordning (sortOrder)
    for (const lineId of VALID_BOARD_LINES) {
      const orders = lines[lineId];
      if (!Array.isArray(orders)) continue;

      for (let i = 0; i < orders.length; i++) {
        const o = orders[i];
        const rawId = o.id && String(o.id).trim() ? String(o.id).trim() : "";
        const docId =
          rawId || `gen_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;

        incomingIds.add(docId);
        const existing = existingDocs.get(docId);

        const targetWeek =
          lineId === "BACKLOG"
            ? o.week != null && o.week !== ("" as any)
              ? Number(o.week)
              : null
            : week;
        const targetYear =
          lineId === "BACKLOG"
            ? o.year != null && o.year !== ("" as any)
              ? Number(o.year)
              : null
            : year;

        const existingStatus = existing
          ? String(existing.status ?? existing.Status ?? "Planerad")
          : null;
        const statusToSave =
          existingStatus && existingStatus !== "Planerad" ? existingStatus : "Planerad";

        const valAmount =
          o.amount === undefined || o.amount === null || Number.isNaN(Number(o.amount))
            ? 0
            : Number(o.amount);
        const liveResult = existing ? Number(existing.result ?? existing.Result ?? 0) : 0;
        const valResult = Math.max(liveResult, Number(o.result ?? 0) || 0);

        const payload: Record<string, any> = {
          id: docId,
          bancoArt: o.banco != null && String(o.banco).trim() ? String(o.banco).trim() : null,
          name: o.name ? String(o.name) : "Namn saknas",
          line: lineId,
          week: targetWeek,
          year: targetYear,
          productType: o.type != null && String(o.type).trim() ? String(o.type).trim() : null,
          amount: valAmount,
          result: valResult,
          sortOrder: i + 1,
          status: statusToSave,
          comment: o.comment != null ? String(o.comment) : "",
          plannedDate: existing?.plannedDate ?? null,
          shift: existing?.shift ?? null,
          lastUpdated: nowIso,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: user.email,
          source: existing?.source ?? "substrum",
        };

        const ref = db.collection(ORDERS_COLLECTION).doc(docId);
        ops.push((batch) => batch.set(ref, payload, { merge: true }));
        savedCount++;
      }
    }

    // 3. Radera enbart borttagna 'Planerad'-ordrar från live orders
    let deletedCount = 0;
    for (const id of managedPlannedIds) {
      if (!incomingIds.has(id)) {
        const ref = db.collection(ORDERS_COLLECTION).doc(id);
        ops.push((batch) => batch.delete(ref));
        deletedCount++;
      }
    }

    // 4. Stämpla publiceringsmetadata på utkastet + operatörssignalen `planering_live`
    const draftRef = db.collection(PLANERING_DRAFT_COLLECTION).doc(`${year}-${week}`);
    const liveSignalRef = db.collection(PLANERING_LIVE_COLLECTION).doc(`${year}-${week}`);
    ops.push((batch) =>
      batch.set(
        draftRef,
        {
          lastPublishedAt: FieldValue.serverTimestamp(),
          lastPublishedBy: user.email,
        },
        { merge: true }
      )
    );
    ops.push((batch) =>
      batch.set(
        liveSignalRef,
        {
          year,
          week,
          savedCount,
          deletedCount,
          lastPublishedAt: FieldValue.serverTimestamp(),
          lastPublishedBy: user.email,
        },
        { merge: true }
      )
    );

    for (let i = 0; i < ops.length; i += BATCH_CHUNK_SIZE) {
      const batch = db.batch();
      for (const op of ops.slice(i, i + BATCH_CHUNK_SIZE)) op(batch);
      await batch.commit();
    }

    return { success: true, savedCount, deletedCount };
  } catch (err: any) {
    console.error("Publiceringsfel i publishPlanning:", err);
    throw new HttpsError("internal", `Kunde inte publicera planering: ${err?.message ?? err}`);
  }
});

/** Tillfälligt alias tills Fas 5 så ev. cachade flikar fungerar mot Firestore */
export const syncToMySQL = publishPlanning;
