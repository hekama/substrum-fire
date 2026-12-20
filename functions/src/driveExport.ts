import { Readable } from "stream";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { google } from "googleapis";
import { requireRole } from "./auth";

const db = getFirestore();

const CONFIG_DRIVE_PATH = "config/drive";
const EXPORTS_COLLECTION = "notebooklm_exports";
const STORAGE_PREFIX = "reports/notebooklm";

interface DriveConfig {
  enabled?: boolean;
  folderId?: string;
  folderName?: string;
  authMode?: "shared_drive" | "dwd";
  uploadAsGoogleDoc?: boolean;
  impersonateEmail?: string;
}

function safeFileName(raw: string): string {
  return raw
    .replace(/[^A-Za-z0-9åäöÅÄÖ._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function mdCell(val: unknown): string {
  if (val === null || val === undefined || val === "") return "–";
  return String(val).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function formatSwedishDateTime(val: any): string {
  if (!val) return "–";
  if (typeof val === "string") return val;
  if (typeof val?.toDate === "function") {
    return val.toDate().toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" });
  }
  if (val instanceof Date) {
    return val.toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" });
  }
  return String(val);
}

/** Bygger strukturerad Markdown-sammanfattning för en batch (optimerad för NotebookLM) */
export function buildBatchReportMarkdown(
  batchDocId: string,
  batch: Record<string, any>,
  controls: Array<{ id: string; data: Record<string, any> }>,
  packagingControls: Array<{ id: string; data: Record<string, any> }> = [],
  packagingScans: Array<{ id: string; data: Record<string, any> }> = []
): { filename: string; title: string; markdown: string } {
  const date = String(batch.date ?? new Date().toISOString().slice(0, 10));
  const line = String(batch.line ?? "–");
  const shift = String(batch.shift ?? "–");
  const batchCode = String(batch.batchId ?? batchDocId);
  const bancoArt = String(batch.bancoArt ?? "–");
  const name = String(batch.name ?? "–");
  const bom = (batch.receptBomSnapshot ?? {}) as Record<string, any>;

  const title = `Batchrapport ${date} ${line} ${shift} – ${bancoArt} ${name} (${batchCode})`;
  const filename = `${safeFileName(`batch_${date}_${line}_${shift}_${bancoArt}_${batchCode}`)}.md`;

  const lines: string[] = [
    `# ${title}`,
    "",
    "## Metadata",
    `- **Typ:** Batchrapport (KVA-03-01)`,
    `- **Datum:** ${date}`,
    `- **Vecka / År:** V.${batch.week ?? "–"} / ${batch.year ?? "–"}`,
    `- **Linje:** ${line}`,
    `- **Skift:** ${shift}`,
    `- **Skiftref:** ${batch.shiftRef ?? "–"}`,
    `- **BatchID:** ${batchCode}`,
    `- **Order-ID:** ${batch.orderId ?? "–"}`,
    `- **Artikel (Banco_Art):** ${bancoArt}`,
    `- **Produktnamn:** ${name}`,
    `- **Produkttyp:** ${batch.productType ?? bom.Product_Type ?? "–"}`,
    `- **GTIN:** ${batch.gtin ?? bom.GTIN ?? "–"}`,
    `- **Bäst före (BB):** ${batch.bb ?? "–"}`,
    `- **Lock-batchnr:** ${batch.lidBatchNo ?? "–"}`,
    `- **Starttid / Stopptid:** ${batch.startTime ?? "–"} – ${batch.stopTime ?? "–"}`,
    `- **Starträknare / Stoppräknare:** ${batch.startCount ?? 0} / ${batch.stopCount ?? "–"}`,
    `- **Producerat antal (batch):** ${batch.orderResult ?? 0} st`,
    `- **Planerad ordermängd:** ${batch.orderAmount ?? "–"} st`,
    `- **Orderstatus:** ${batch.orderFinished ? "Klar" : batch.handoverToNextShift ? "Överlämnad till nästa skift" : batch.finished ? "Batch avslutad (order pågår)" : "Pågående"}`,
    `- **Palltyp:** ${batch.palletType ?? bom.Pallet_Type ?? "–"}`,
    `- **Avslutad av:** ${batch.finishedBy ?? "–"} (${formatSwedishDateTime(batch.finishedAt)})`,
    "",
  ];

  if (batch.comment) {
    lines.push("## Kommentar", String(batch.comment), "");
  }

  lines.push("## Fryst BOM / Recept (" + (bom.snapshot_taken_at ? `kvitto ${bom.snapshot_taken_at}` : "dagens sanning vid batchstart") + ")");
  if (Object.keys(bom).length > 0) {
    lines.push(
      `- **Varumärke:** ${bom.Brand ?? "–"}`,
      `- **Storlek:** ${bom.Product_Size ?? "–"} ml | **DFP:** ${bom.DFP_Size ?? "–"} st | **DFP/pall:** ${bom.DFPs_Per_Pallet ?? "–"}`,
      `- **Burk:** ${bom.Can ?? "–"} | **Lock:** ${bom.Lid ?? "–"} | **Tråg:** ${bom.DFP_Tray ?? "–"}`,
      `- **Etikett på burk:** ${bom.Has_Can_Label ? `Ja (${bom.Can_Label_Name ?? "unnamed"})` : "Nej"}`,
      `- **Riktvärden:** Brix ${bom.Brix_Nominal ?? "–"} | CO2 ${bom.co2_Nominal ?? "–"} g/l | Pastör ${bom.Pasteur_Temp ?? "–"} °C`,
      `- **Receptfil (Google Drive):** ${bom.Recepie_file ? `https://drive.google.com/file/d/${bom.Recepie_file}/view` : "Saknas"}`,
      ""
    );
  } else {
    lines.push("_Ingen BOM-snapshot registrerad._", "");
  }

  lines.push(`## Kvalitetskontroller (${controls.length} st)`);
  if (controls.length === 0) {
    lines.push("_Inga timkontroller loggade._", "");
  } else {
    lines.push(
      "| Tid | Antal | Smak | Lukt | Utseende | Fyllnad | Brix | CO2 | Pastör | pH | Märkning | Signatur |",
      "| --- | ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |"
    );
    const sorted = [...controls].sort((a, b) =>
      String(a.data.time ?? "").localeCompare(String(b.data.time ?? ""))
    );
    for (const c of sorted) {
      const d = c.data;
      const marking =
        d.markingCheck === true
          ? `OK${d.markingMatchPercentage ? ` (${d.markingMatchPercentage})` : ""}`
          : d.markingCheck === false
          ? `EJ OK${d.markingMatchPercentage ? ` (${d.markingMatchPercentage})` : ""}`
          : "–";
      const sig = d.signature || (d.signatureImage ? "Signerad (bild)" : d.updatedBy ?? "–");
      lines.push(
        `| ${mdCell(d.time)} | ${mdCell(d.curAmount)} | ${mdCell(d.taste)} | ${mdCell(d.aroma)} | ${mdCell(d.appearence)} | ${mdCell(d.fillLevel)} | ${mdCell(d.brix)} | ${mdCell(d.co2)} | ${mdCell(d.pasteurReading)} | ${mdCell(d.pH)} | ${mdCell(marking)} | ${mdCell(sig)} |`
      );
    }
    lines.push("");

    const aiNotes = sorted.filter((c) => c.data.reasoning);
    if (aiNotes.length > 0) {
      lines.push("### AI-märkningsnoteringar");
      for (const c of aiNotes) {
        lines.push(`- **${c.data.time ?? "–"}:** ${c.data.reasoning}`);
      }
      lines.push("");
    }
  }

  if (packagingControls.length > 0 || packagingScans.length > 0) {
    lines.push(`## Kartongvikare / Packkontroll P02 (${packagingControls.length} st)`);
    if (packagingControls.length > 0) {
      lines.push(
        "| Kolumn | Tid | Kartong Batch | Burketikett | Limmad kartong | Krympplast Batch | Kolli/pall | Plastad pall | Pallmärkning | Körda pall | Tråg-/Kartongetikett | Sign |",
        "| --- | --- | --- | --- | --- | --- | ---: | --- | --- | ---: | --- | --- |"
      );
      const sortedPkg = [...packagingControls].sort(
        (a, b) =>
          Number(a.data.slotIndex ?? 0) - Number(b.data.slotIndex ?? 0) ||
          String(a.data.time ?? "").localeCompare(String(b.data.time ?? ""))
      );
      for (const p of sortedPkg) {
        const d = p.data;
        const colName = d.slotIndex === 0 || d.slotType === "startup" ? "Uppstart" : `Tim ${d.slotIndex}`;
        const canLbl = [d.canLabelOk, d.canLabelBatchNo].filter(Boolean).join(" / ");
        const palMark = [d.palletMarkingArticleNo, d.palletMarkingBatchNo].filter(Boolean).join(" / ");
        lines.push(
          `| ${mdCell(colName)} | ${mdCell(d.time)} | ${mdCell(d.cartonBatchNo)} | ${mdCell(canLbl)} | ${mdCell(d.gluedCartonOk)} | ${mdCell(d.shrinkFilmBatchNo)} | ${mdCell(d.casesPerPallet)} | ${mdCell(d.wrappedPalletOk)} | ${mdCell(palMark)} | ${mdCell(d.palletsProduced)} | ${mdCell(d.trayOrCartonLabelOk)} | ${mdCell(d.signature)} |`
        );
      }
      lines.push("");
    }

    if (packagingScans.length > 0) {
      lines.push(`### Skannade material- & pallflaggor (${packagingScans.length} st)`);
      lines.push(
        "| Material | Batchkod | Art.nr | Bildstatus | Fil | Skannad av |",
        "| --- | --- | --- | --- | --- | --- |"
      );
      for (const s of packagingScans) {
        const d = s.data;
        const imgStatus = d.imageReused ? "Återanvänd originalbild" : d.storageSaved ? "Ny bild sparad" : "Ingen bild";
        lines.push(
          `| ${mdCell(d.materialType)} | ${mdCell(d.batchCode)} | ${mdCell(d.articleNo)} | ${mdCell(imgStatus)} | ${mdCell(d.storagePath)} | ${mdCell(d.createdBy)} |`
        );
      }
      lines.push("");
    }
  }

  return { filename, title, markdown: lines.join("\n") };
}

/** Bygger strukturerad Markdown-sammanfattning för ett avslutat skift (optimerad för NotebookLM) */
export function buildShiftReportMarkdown(
  shiftId: string,
  shift: Record<string, any>,
  batches: Array<{ id: string; data: Record<string, any> }>,
  stops: Array<{ id: string; data: Record<string, any> }>
): { filename: string; title: string; markdown: string } {
  const date = String(shift.date ?? new Date().toISOString().slice(0, 10));
  const line = String(shift.line ?? "–");
  const shiftCode = String(shift.shift ?? "–");
  const shiftRef = String(shift.shiftRef ?? shiftId);

  const title = `Skiftrapport ${date} ${line} ${shiftCode} (${shiftRef})`;
  const filename = `${safeFileName(`shift_${date}_${line}_${shiftCode}_${shiftRef}`)}.md`;

  const crew = (shift.crew ?? {}) as Record<string, any>;
  const checklist = (shift.checklist ?? {}) as Record<string, any>;
  const avvikelser = Array.isArray(shift.avvikelser) ? shift.avvikelser : [];

  const totalProduced = batches.reduce((sum, b) => sum + Number(b.data.orderResult ?? 0), 0);
  const totalStopMin = stops.reduce((sum, s) => sum + Number(s.data.durationMin ?? 0), 0);

  const stopByType = new Map<string, number>();
  for (const s of stops) {
    const t = String(s.data.type ?? "Annat");
    stopByType.set(t, (stopByType.get(t) ?? 0) + Number(s.data.durationMin ?? 0));
  }

  const lines: string[] = [
    `# ${title}`,
    "",
    "## Översikt",
    `- **Typ:** Skiftrapport (Tappningsrapport)`,
    `- **Datum:** ${date}`,
    `- **Linje:** ${line}`,
    `- **Skift:** ${shiftCode}`,
    `- **Skiftref:** ${shiftRef}`,
    `- **Status:** ${shift.status ?? "CLOSED"}`,
    `- **Startad av:** ${shift.operatorEmail ?? "–"}`,
    `- **Avslutad av:** ${shift.endedByEmail ?? "–"} (${formatSwedishDateTime(shift.endedAt)})`,
    `- **Antal batcher:** ${batches.length}`,
    `- **Totalt producerat:** ${totalProduced} st`,
    `- **Antal stopp:** ${stops.length}`,
    `- **Total stopptid:** ${totalStopMin} min`,
    "",
  ];

  if (shift.comment) {
    lines.push("## Skiftkommentar", String(shift.comment), "");
  }

  lines.push(
    "## Bemanning",
    `- **P01 (Tappförare):** ${crew.p01 ?? shift.p01 ?? "–"}`,
    `- **P02 (Trågpackare):** ${crew.p02 ?? shift.p02 ?? "–"}`,
    `- **P03 (Avrymmare):** ${crew.p03 ?? shift.p03 ?? "–"}`,
    `- **P04 (Extra):** ${crew.p04 ?? shift.p04 ?? "–"}`,
    `- **Truck & lager:** ${crew.warehouse ?? shift.warehouse ?? "–"}`,
    `- **Blandare:** ${crew.mixer ?? shift.mixer ?? "–"}`,
    `- **Frånvarande:** ${crew.absent ?? shift.absent ?? "–"}`,
    ""
  );

  if (Object.keys(checklist).length > 0) {
    lines.push("## Uppstartskontroller");
    for (const [k, v] of Object.entries(checklist)) {
      lines.push(`- **${k}:** ${v === true || v === "1" || v === 1 ? "OK" : String(v)}`);
    }
    lines.push("");
  }

  lines.push(`## Batcher (${batches.length} st)`);
  if (batches.length === 0) {
    lines.push("_Inga batcher registrerade under detta skift._", "");
  } else {
    lines.push(
      "| BatchID | Artikel | Sort | Start | Stopp | Producerat | Status |",
      "| --- | --- | --- | --- | --- | ---: | --- |"
    );
    const sorted = [...batches].sort((a, b) =>
      String(a.data.startTime ?? "").localeCompare(String(b.data.startTime ?? ""))
    );
    for (const b of sorted) {
      const d = b.data;
      const st = d.orderFinished ? "Klar" : d.handoverToNextShift ? "Överlämnad" : d.finished ? "Avslutad" : "Pågående";
      lines.push(
        `| ${mdCell(d.batchId)} | ${mdCell(d.bancoArt)} | ${mdCell(d.name)} | ${mdCell(d.startTime)} | ${mdCell(d.stopTime)} | ${mdCell(d.orderResult ?? 0)} | ${st} |`
      );
    }
    lines.push("");
  }

  lines.push(`## Produktionsstopp (${stops.length} st, totalt ${totalStopMin} min)`);
  if (stopByType.size > 0) {
    lines.push(
      "**Fördelning per stopptyp:** " +
        [...stopByType.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([t, m]) => `${t}: ${m} min`)
          .join(" | "),
      ""
    );
  }
  if (stops.length === 0) {
    lines.push("_Inga stopp loggade under detta skift._", "");
  } else {
    lines.push(
      "| Start | Stopp | Min | Typ | Maskin | Orsak |",
      "| --- | --- | ---: | --- | --- | --- |"
    );
    const sorted = [...stops].sort((a, b) =>
      String(a.data.start ?? "").localeCompare(String(b.data.start ?? ""))
    );
    for (const s of sorted) {
      const d = s.data;
      lines.push(
        `| ${mdCell(d.start)} | ${mdCell(d.stop)} | ${mdCell(d.durationMin)} | ${mdCell(d.type)} | ${mdCell(d.machine)} | ${mdCell(d.cause)} |`
      );
    }
    lines.push("");
  }

  lines.push(`## Avvikelser (${avvikelser.length} st)`);
  if (avvikelser.length === 0) {
    lines.push("_Inga avvikelser noterade._", "");
  } else {
    for (const av of avvikelser) {
      lines.push(`- ${JSON.stringify(av)}`);
    }
    lines.push("");
  }

  return { filename, title, markdown: lines.join("\n") };
}

/** Laddar upp en Markdown-sammanfattning till Google Drive (`SubstrumNotes`) om `config/drive` är aktiverad */
async function uploadToConfiguredDrive(
  filename: string,
  title: string,
  markdown: string
): Promise<{ uploaded: boolean; fileId: string | null; status: string; error: string | null }> {
  const cfgSnap = await db.doc(CONFIG_DRIVE_PATH).get();
  const cfg = (cfgSnap.exists ? cfgSnap.data() ?? {} : {}) as DriveConfig;

  if (!cfg.enabled || !cfg.folderId) {
    return {
      uploaded: false,
      fileId: null,
      status: "pending_sysadmin_config",
      error: null,
    };
  }

  try {
    const auth = new google.auth.GoogleAuth({
      scopes: ["https://www.googleapis.com/auth/drive.file"],
    });
    const drive = google.drive({ version: "v3", auth });

    const uploadAsDoc = cfg.uploadAsGoogleDoc !== false;
    const requestBody: Record<string, any> = {
      name: uploadAsDoc ? title : filename,
      parents: [cfg.folderId],
    };
    if (uploadAsDoc) {
      requestBody.mimeType = "application/vnd.google-apps.document";
    }

    const res = await drive.files.create({
      requestBody,
      media: {
        mimeType: uploadAsDoc ? "text/plain" : "text/markdown",
        body: Readable.from([markdown]),
      },
      fields: "id, name, webViewLink",
      supportsAllDrives: true,
    });

    return {
      uploaded: true,
      fileId: res.data.id ?? null,
      status: "uploaded",
      error: null,
    };
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    console.warn("Google Drive-uppladdning (SubstrumNotes) misslyckades:", msg);
    return {
      uploaded: false,
      fileId: null,
      status: "drive_error",
      error: msg,
    };
  }
}

async function persistExport(params: {
  kind: "batch" | "shift";
  refId: string;
  date: string;
  line: string;
  shift: string;
  filename: string;
  title: string;
  markdown: string;
  actorEmail: string;
}) {
  const monthFolder = params.date.slice(0, 7) || new Date().toISOString().slice(0, 7);
  const storagePath = `${STORAGE_PREFIX}/${monthFolder}/${params.filename}`;
  let storageSaved = false;

  try {
    await getStorage()
      .bucket()
      .file(storagePath)
      .save(Buffer.from(params.markdown, "utf8"), {
        resumable: false,
        contentType: "text/markdown; charset=utf-8",
        metadata: {
          cacheControl: "no-store",
          contentDisposition: `attachment; filename="${params.filename}"`,
        },
      });
    storageSaved = true;
  } catch (err) {
    console.warn("Kunde inte spara NotebookLM-sammanfattning i Cloud Storage:", err);
  }

  const driveRes = await uploadToConfiguredDrive(params.filename, params.title, params.markdown);
  const exportDocId = `${params.kind}_${params.refId}`;

  await db
    .collection(EXPORTS_COLLECTION)
    .doc(exportDocId)
    .set(
      {
        id: exportDocId,
        kind: params.kind,
        refId: params.refId,
        title: params.title,
        filename: params.filename,
        date: params.date,
        line: params.line,
        shift: params.shift,
        storagePath,
        storageSaved,
        driveUploaded: driveRes.uploaded,
        driveFileId: driveRes.fileId,
        driveStatus: driveRes.status,
        driveError: driveRes.error,
        sizeBytes: Buffer.byteLength(params.markdown, "utf8"),
        exportedBy: params.actorEmail,
        exportedAt: new Date().toISOString(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

  return { exportDocId, storageSaved, ...driveRes, filename: params.filename, title: params.title };
}

/** Intern: exportera färdig batchrapport till Cloud Storage + ev. Drive (SubstrumNotes) */
export async function exportBatchSummaryInternal(batchDocId: string, actorEmail: string) {
  const batchRef = db.collection("batches").doc(batchDocId);
  const [batchSnap, controlsSnap, pkgControlsSnap, pkgScansSnap] = await Promise.all([
    batchRef.get(),
    batchRef.collection("controls").get(),
    batchRef.collection("packaging_controls").get(),
    batchRef.collection("packaging_scans").get(),
  ]);
  if (!batchSnap.exists) return null;
  const batch = batchSnap.data() ?? {};
  const controls = controlsSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
  const pkgControls = pkgControlsSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
  const pkgScans = pkgScansSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
  const { filename, title, markdown } = buildBatchReportMarkdown(
    batchDocId,
    batch,
    controls,
    pkgControls,
    pkgScans
  );

  return persistExport({
    kind: "batch",
    refId: batchDocId,
    date: String(batch.date ?? new Date().toISOString().slice(0, 10)),
    line: String(batch.line ?? ""),
    shift: String(batch.shift ?? ""),
    filename,
    title,
    markdown,
    actorEmail,
  });
}

/** Intern: exportera avslutat skifts rapport till Cloud Storage + ev. Drive (SubstrumNotes) */
export async function exportShiftSummaryInternal(shiftId: string, actorEmail: string) {
  const shiftRef = db.collection("shifts").doc(shiftId);
  const [shiftSnap, stopsSnap, batchesSnap] = await Promise.all([
    shiftRef.get(),
    shiftRef.collection("stops").get(),
    db.collection("batches").where("shiftId", "==", shiftId).get(),
  ]);
  if (!shiftSnap.exists) return null;
  const shift = shiftSnap.data() ?? {};
  const stops = stopsSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
  const batches = batchesSnap.docs.map((d) => ({ id: d.id, data: d.data() }));
  const { filename, title, markdown } = buildShiftReportMarkdown(shiftId, shift, batches, stops);

  return persistExport({
    kind: "shift",
    refId: shiftId,
    date: String(shift.date ?? new Date().toISOString().slice(0, 10)),
    line: String(shift.line ?? ""),
    shift: String(shift.shift ?? ""),
    filename,
    title,
    markdown,
    actorEmail,
  });
}

/** 1. Lista exporterade NotebookLM-sammanfattningar + status på `config/drive` */
export const getNotebookLmExports = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "viewer"]);

  const [cfgSnap, listSnap] = await Promise.all([
    db.doc(CONFIG_DRIVE_PATH).get(),
    db.collection(EXPORTS_COLLECTION).orderBy("exportedAt", "desc").limit(100).get(),
  ]);

  const cfg = (cfgSnap.exists ? cfgSnap.data() ?? {} : {}) as DriveConfig;

  return {
    ok: true,
    driveConfig: {
      configured: Boolean(cfg.enabled && cfg.folderId),
      folderName: cfg.folderName ?? "SubstrumNotes",
      folderIdSet: Boolean(cfg.folderId),
      authMode: cfg.authMode ?? "shared_drive",
    },
    exports: listSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        kind: data.kind,
        refId: data.refId,
        title: data.title,
        filename: data.filename,
        date: data.date,
        line: data.line,
        shift: data.shift,
        storageSaved: Boolean(data.storageSaved),
        driveUploaded: Boolean(data.driveUploaded),
        driveStatus: data.driveStatus ?? "pending_sysadmin_config",
        driveError: data.driveError ?? null,
        sizeBytes: data.sizeBytes ?? 0,
        exportedBy: data.exportedBy ?? "",
        exportedAt: data.exportedAt ?? "",
      };
    }),
  };
});

/** 2. Ladda ner Markdown-innehållet för en batch- eller skiftrapport (hämtar från Storage eller återskapar direkt) */
export const downloadNotebookLmExport = onCall(async (request) => {
  await requireRole(request, ["admin", "planner", "qa", "viewer"]);
  const { kind, refId } = (request.data ?? {}) as { kind?: "batch" | "shift"; refId?: string };
  if (!kind || !refId) {
    throw new HttpsError("invalid-argument", "'kind' och 'refId' krävs.");
  }

  let built: { filename: string; title: string; markdown: string };
  if (kind === "batch") {
    const ref = db.collection("batches").doc(refId);
    const [bSnap, cSnap, pkgCtrlSnap, pkgScanSnap] = await Promise.all([
      ref.get(),
      ref.collection("controls").get(),
      ref.collection("packaging_controls").get(),
      ref.collection("packaging_scans").get(),
    ]);
    if (!bSnap.exists) throw new HttpsError("not-found", "Hittade inte batchen.");
    built = buildBatchReportMarkdown(
      refId,
      bSnap.data() ?? {},
      cSnap.docs.map((d) => ({ id: d.id, data: d.data() })),
      pkgCtrlSnap.docs.map((d) => ({ id: d.id, data: d.data() })),
      pkgScanSnap.docs.map((d) => ({ id: d.id, data: d.data() }))
    );
  } else {
    const ref = db.collection("shifts").doc(refId);
    const [sSnap, stSnap, bSnap] = await Promise.all([
      ref.get(),
      ref.collection("stops").get(),
      db.collection("batches").where("shiftId", "==", refId).get(),
    ]);
    if (!sSnap.exists) throw new HttpsError("not-found", "Hittade inte skiftet.");
    built = buildShiftReportMarkdown(
      refId,
      sSnap.data() ?? {},
      bSnap.docs.map((d) => ({ id: d.id, data: d.data() })),
      stSnap.docs.map((d) => ({ id: d.id, data: d.data() }))
    );
  }

  return { ok: true, ...built };
});

/** 3. Manuell om-export av en batch eller ett skift till Storage + ev. Drive (SubstrumNotes) */
export const exportToNotebookLm = onCall(async (request) => {
  const user = await requireRole(request, ["admin", "planner"]);
  const { kind, refId } = (request.data ?? {}) as { kind?: "batch" | "shift"; refId?: string };
  if (!kind || !refId) {
    throw new HttpsError("invalid-argument", "'kind' och 'refId' krävs.");
  }

  const res =
    kind === "batch"
      ? await exportBatchSummaryInternal(refId, user.email)
      : await exportShiftSummaryInternal(refId, user.email);

  if (!res) {
    throw new HttpsError("not-found", "Hittade inte rapportunderlaget.");
  }
  return { ok: true, ...res };
});
