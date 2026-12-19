import * as admin from "firebase-admin";
import { setGlobalOptions } from "firebase-functions/v2";
import { onCall } from "firebase-functions/v2/https";
import { dbUser, dbPassword, getPool } from "./db/mysqlAdapter";

admin.initializeApp();

setGlobalOptions({
  region: "europe-west1",
  serviceAccount: "substrum-fire@appspot.gserviceaccount.com",
  secrets: [dbUser, dbPassword],
});

// Snabbtest för att verifiera Cloud SQL-kopplingen
export const pingSql = onCall(async () => {
  const pool = await getPool();
  const [rows] = await pool.execute<any[]>(
    "SELECT COUNT(*) AS articleCount FROM Artiklar WHERE active = 1"
  );
  return { ok: true, activeArticles: rows[0].articleCount };
});

export { getShiftSetupData, startShift, updateShiftReport, endShift } from "./shifts";
export {
  getLineOrders,
  getArticleInfo,
  getLineMachines,
  startBatch,
  updateBatchReport,
  logControl,
  deleteControl,
  finishBatch,
} from "./production";
export { startStop, endStop, saveStop, deleteStop } from "./stops";
export { getStaffList, assignStaffTeam } from "./staff";
export { getBoardData, publishPlanning, syncToMySQL } from "./planning";
export { getCalendarLinks, calendarIcs } from "./calendar";
export {
  getArticlesData,
  saveArticle,
  setArticleStatus,
  archiveArticle,
  getArticleChangeLog,
  lidIcon,
} from "./articles";
export { ingestTelemetry } from "./telemetry";
export { validateMarking } from "./validateMarking";
export { extractDocumentField } from "./extractDocumentField";
export {
  scanMaterialFlag,
  getScanImage,
  logPackagingControl,
  deletePackagingControl,
  updateShiftPackagingMeta,
} from "./packaging";
export { migrateMysqlToFirestore } from "./migrate";
export {
  exportArticlesCsv,
  getNicelabelSyncInfo,
  rotateNicelabelToken,
  articlesCsv,
} from "./nicelabel";
export { ingestRecipeArticle, rotateRecipeIngestToken } from "./recipeIngest";
export {
  getNotebookLmExports,
  downloadNotebookLmExport,
  exportToNotebookLm,
} from "./driveExport";