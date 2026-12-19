/**
 * Databasagnostiskt SQL-gränssnitt för Substrum.
 *
 * Idag implementeras gränssnittet av `mysqlAdapter.ts` (Cloud SQL MySQL / BancoMySQL).
 * Vid framtida migrering till PostgreSQL (`pg`) skapas `pgAdapter.ts` som implementerar
 * samma `SqlRepository`-kontrakt (t.ex. `ON CONFLICT (...) DO UPDATE` och `JSONB` för
 * recept-snapshots & telemetriserier) utan att affärslogiken i Cloud Functions behöver ändras.
 */

import * as mysqlAdapter from "./mysqlAdapter";

export type SqlEngine = "mysql" | "postgres";

export interface SqlRepository {
  readonly engine: SqlEngine;
  upsertBatch: typeof mysqlAdapter.upsertBatch;
  getPlannedOrders: typeof mysqlAdapter.getPlannedOrders;
  getRecentCompletedOrders: typeof mysqlAdapter.getRecentCompletedOrders;
  markOrderStatus: typeof mysqlAdapter.markOrderStatus;
  updateOrderProgress: typeof mysqlAdapter.updateOrderProgress;
  upsertControl: typeof mysqlAdapter.upsertControl;
  deleteControlRow: typeof mysqlAdapter.deleteControlRow;
  getArticleSnapshot: typeof mysqlAdapter.getArticleSnapshot;
  fetchLineMachines: typeof mysqlAdapter.fetchLineMachines;
  upsertStop: typeof mysqlAdapter.upsertStop;
  deleteStopRow: typeof mysqlAdapter.deleteStopRow;
  fetchAllPersonal: typeof mysqlAdapter.fetchAllPersonal;
  updatePersonalTeam: typeof mysqlAdapter.updatePersonalTeam;
  fetchArticleBank: typeof mysqlAdapter.fetchArticleBank;
  fetchBoardOrders: typeof mysqlAdapter.fetchBoardOrders;
  syncBoardOrdersToMySql: typeof mysqlAdapter.syncBoardOrdersToMySql;
}

const mysqlRepository: SqlRepository = {
  engine: "mysql",
  upsertBatch: mysqlAdapter.upsertBatch,
  getPlannedOrders: mysqlAdapter.getPlannedOrders,
  getRecentCompletedOrders: mysqlAdapter.getRecentCompletedOrders,
  markOrderStatus: mysqlAdapter.markOrderStatus,
  updateOrderProgress: mysqlAdapter.updateOrderProgress,
  upsertControl: mysqlAdapter.upsertControl,
  deleteControlRow: mysqlAdapter.deleteControlRow,
  getArticleSnapshot: mysqlAdapter.getArticleSnapshot,
  fetchLineMachines: mysqlAdapter.fetchLineMachines,
  upsertStop: mysqlAdapter.upsertStop,
  deleteStopRow: mysqlAdapter.deleteStopRow,
  fetchAllPersonal: mysqlAdapter.fetchAllPersonal,
  updatePersonalTeam: mysqlAdapter.updatePersonalTeam,
  fetchArticleBank: mysqlAdapter.fetchArticleBank,
  fetchBoardOrders: mysqlAdapter.fetchBoardOrders,
  syncBoardOrdersToMySql: mysqlAdapter.syncBoardOrdersToMySql,
};

/**
 * Returnerar aktiv SQL-adapter. Styrning via `SQL_ENGINE=postgres` gör det enkelt
 * att fasa över till PostgreSQL när den nya instansen är redo.
 */
export function getSqlRepository(): SqlRepository {
  const configured = (process.env.SQL_ENGINE || "mysql").toLowerCase();
  if (configured === "postgres") {
    throw new Error(
      "SQL_ENGINE=postgres är konfigurerat men pgAdapter.ts har ännu inte aktiverats."
    );
  }
  return mysqlRepository;
}
