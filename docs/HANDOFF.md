# Substrum – Överlämningsguide för Sysadmin (Google Workspace)

Substrum är byggt **100 % på Firebase** (Hosting + Cloud Functions v2 i `europe-west1` + Firestore + Cloud Storage) utan beroenden mot Cloud SQL MySQL i löpande drift.

## Arkitekturöversikt
```mermaid
flowchart LR
  UI["Frontend (Lit + Vite, Hosting)"] --> Auth["Google Workspace Auth + users/{email}"]
  UI --> FS["Firestore (realtid)"]
  UI --> CF["Cloud Functions v2 (europe-west1)"]
  CF --> FS
  CF --> ST["Cloud Storage (låst)"]
  CF --> AI["Gemini API (@google/genai)"]
  CF --> NL["HTTPS /articlesCsv → NiceLabel"]
  CF --> GD["Google Drive API → SubstrumNotes (NotebookLM)"]
  AS["Apps Script (receptmail)"] --> CF
  PLC["Node-RED / PLC"] --> CF
```

## Firestore-samlingar
| Samling | Syfte |
| --- | --- |
| `users/{email}` | Aktiva användare och roller (`admin`, `planner`, `op1`, `op2`, `wh`, `viewer`) |
| `articles/{bancoArt}` | Artikelregister (427 migrerade från MySQL `Artiklar`) |
| `article_change_log` | Fullständig ändringslogg (inkl. migrerad MySQL `change_log` + Gemini + Substrum) |
| `orders/{orderId}` | Publicerat live-körschema för Batchlog & Formulärvy |
| `planering/{year}-{week}` | Delat reaktivt utkast för Produktionsplanering (låst för operatörer) |
| `planering_live/{year}-{week}` | Operatörssignal som stämplas enbart vid **Publicera** |
| `global/backlog` | Delad utkast-backlog för Produktionsplanering |
| `staff/{id}` | Personalregister |
| `machines/{maskinId}` | Maskinregister per linje (`B01`, `B02`, `P01`) |
| `teams/{teamId}` & `staff_schedule/{weekId}` | Skiftlag & veckoschema |
| `lines/{lineId}` | Aktivt linjetillstånd (skift, batch, stopp) |
| `shifts/{shiftId}` (+ `stops`) | Skiftlogg, Tappningsrapport & produktionsstopp |
| `batches/{batchId}` (+ `controls`) | Batchlogg (inkl. fryst `receptBomSnapshot`) & KVA-03-01 kvalitetskontroller |
| `linjestatus` & `telemetri_serier` | Live PLC/Node-RED-telemetri |
| `notebooklm_exports` | Metadata för genererade NotebookLM-sammanfattningar (`.md`) |
| `meta/nicelabel_csv` | Metadata & SHA-256 för senaste `artiklar.csv` |
| `config/exports` | Tokens för `articlesCsv` (`nicelabelToken`) och `ingestRecipeArticle` (`recipeIngestToken`) |
| `config/drive` | Google Drive-konfiguration för `SubstrumNotes` (NotebookLM) |
| `batches_history` (+ `controls`), `stops_history`, `deviations_history` | Migrerad MySQL-historik (separat från live-samlingar) |

## HTTPS-endpoints (Cloud Functions v2, `europe-west1`)
- `articlesCsv`: `GET https://europe-west1-substrum-fire.cloudfunctions.net/articlesCsv` (Bearer-token: `config/exports.nicelabelToken`)
- `ingestRecipeArticle`: `POST https://europe-west1-substrum-fire.cloudfunctions.net/ingestRecipeArticle` (Bearer-token: `config/exports.recipeIngestToken`)
- `ingestTelemetry`: `POST https://ingesttelemetry-vlav4vhi6a-ew.a.run.app`
- `calendarIcs`: `GET https://calendarics-vlav4vhi6a-ew.a.run.app`

## 1. Koppla Google Drive (`SubstrumNotes`) för NotebookLM
Substrum skapar redan idag rena Markdown-sammanfattningar vid varje avslutat skift och batch (sparas i Cloud Storage `reports/notebooklm/YYYY-MM/` och kan laddas ner under **Rapporter → NotebookLM (.md)**).

För automatisk uppladdning till Google Workspace **Delad enhet `SubstrumNotes`**:
1. Skapa en **Delad enhet** (*Shared Drive*) med namnet **`SubstrumNotes`** i Google Workspace.
2. Lägg till Cloud Functions servicekonto (`substrum-fire@appspot.gserviceaccount.com`, eller motsvarande i ert nya projekt) som **Innehållsansvarig**.
3. Kopiera mappens/enhetens **ID** från URL:en (`.../folders/<FOLDER_ID>`).
4. Skapa Firestore-dokumentet **`config/drive`**:
   ```json
   {
     "enabled": true,
     "folderId": "<FOLDER_ID>",
     "folderName": "SubstrumNotes",
     "authMode": "shared_drive",
     "uploadAsGoogleDoc": true
   }
   ```
   *(Om ni hellre laddar upp råa `.md`-filer i stället för konverterade Google Docs, sätt `"uploadAsGoogleDoc": false`.)*
5. Öppna NotebookLM och lägg till filerna från **`SubstrumNotes`** som källor.

> **Obs:** Ett servicekonto har 0 GB egen lagringskvot på *Min enhet* – därför ska **`SubstrumNotes`** skapas som en **Delad enhet** (alternativt via Domain-Wide Delegation).

## 2. Loftware NiceLabel – atomisk synk av `artiklar.csv`
Se komplett guide och färdigt PowerShell-skript i [`docs/NICELABEL_SYNC.md`](./NICELABEL_SYNC.md).

## 3. Apps Script (`AutoINSERT_Recept`) & nyckelrotation
1. Flytta/dela Apps Script-projektet till företagets Workspace-konto och koppla tidsutlösaren till `processTappreceptEmails`.
2. Rotera samtliga nycklar/lösenord vid överlämningen:
   - `config/exports.recipeIngestToken` (samt `SUBSTRUM_INGEST_TOKEN` i Apps Script)
   - `config/exports.nicelabelToken` (samt etikett-PC:ns `SUBSTRUM_NICELABEL_TOKEN`)
   - `GEMINI_API_KEY` i Apps Script och eventuella Firebase Secrets (`GEMINI_API_KEY`)
   - Gamla Cloud SQL `DB_USER`/`DB_PASSWORD` (tills MySQL stängs ner)

## 4. Slutlig driftsättning & Fas 5 (städning)
1. När ni är redo att slå över skarpt från gamla AppSheet/MySQL: kör sista delta-migreringen via **hamburgermenyn → Inställningar → Kör skarp migrering** (admin).
2. När allt är verifierat live (efter godkännande) – ta bort:
   - `functions/src/migrate.ts` & exporten `migrateMysqlToFirestore`
   - `functions/src/db/mysqlAdapter.ts` & `functions/src/db/sqlRepository.ts`
   - `pingSql` och `secrets: [dbUser, dbPassword]` i `functions/src/index.ts`
   - `syncToMySQL`-aliaset i `functions/src/planning.ts`
   - Admin-migreringspanelen i `frontend/src/substrum-app.ts`
   - MySQL-beroenden ur `functions/package.json` (`mysql2`, `@google-cloud/cloud-sql-connector`)
   - Cloud SQL-instansen (behåll gärna en sista dump/snapshot)
