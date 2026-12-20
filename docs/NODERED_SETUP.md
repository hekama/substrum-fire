# Node-RED → Substrum (Live PLC-telemetri)

Substrum har en färdig HTTPS-endpoint (`ingestTelemetry`) som tar emot live-data från er lokala Node-RED-server och:
1. Uppdaterar **Live Linjestatus** (`linjestatus/{line}`) i realtid på operatörernas skärmar (Batchlog & mobil).
2. Loggar en kompakt **Brix- och räknarserie** (`telemetri_serier/{activeBatchId}`) för aktiv batch (throttlad till max 1 punkt / 30 s om inte Brix ändras ≥ 0,05 eller driftstatus slår om).
3. Skapar automatiskt ett **oklassificerat produktionsstopp** efter **2 minuters stillestånd** (`fillerRunning: false`) under aktiv batch och stänger det automatiskt när tappmaskinen startar igen.

---

## Steg 1: Sätt en API-token i Firestore (1 minut)

1. Generera en slumpad nyckel på minst 32 tecken (t.ex. i PowerShell):
   ```powershell
   -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 40 | ForEach-Object {[char]$_})
   ```
2. Öppna **Firebase Console → Firestore Database → `config` → `exports`**.
3. Lägg till fältet:
   - **Fältnamn:** `noderedToken`
   - **Typ:** `string`
   - **Värde:** `<din slumpade token>`
4. Spara *(ingen omdeploy behövs – funktionen läser nya token inom högst 60 sekunder)*.

---

## Steg 2: Endpoint & Payload-format

- **URL:** `POST https://ingesttelemetry-vlav4vhi6a-ew.a.run.app`  
  *(Alternativ URL: `https://europe-west1-substrum-fire.cloudfunctions.net/ingestTelemetry`)*
- **Autentisering (välj ett av formaten):**
  - Header `x-api-key: <din-noderedToken>` *(rekommenderas)*
  - eller Header `Authorization: Bearer <din-noderedToken>`
- **Content-Type:** `application/json`
- **Rekommenderat intervall:** Skicka var **5–10:e sekund** per aktiv linje.

### JSON-body

```json
{
  "line": "B01",
  "unitsCount": 14250,
  "fillerRunning": true,
  "brix": 1.45,
  "cansPerMinute": 420,
  "co2": 5.02,
  "pasteurTemp": 73.4
}
```

| Fält | Typ | Obligatoriskt | Beskrivning |
| --- | --- | --- | --- |
| `line` | `"B01" \| "B02" \| "P01"` | **Ja** | Produktionslinje |
| `unitsCount` | `number` | **Ja** | Aktuellt räkneverk (antal burkar/flaskor) |
| `fillerRunning` | `boolean` | **Ja** | `true` om tappmaskinen kör, `false` vid stopp (≥ 2 min skapar auto-stopp) |
| `brix` | `number` | Nej | Live Brix-värde |
| `cansPerMinute` | `number` | Nej | Takt (burkar/flaskor per minut) |
| `co2` | `number` | Nej | Live CO2 (g/l) |
| `pasteurTemp` | `number` | Nej | Live pastörstemperatur (°C) |
| `timestamp` | `string (ISO-8601)` | Nej | Valfri tidsstämpel (annars används servertid) |

---

## Steg 3: Testa direkt från den lokala servern (PowerShell)

Kör detta testkommando på servern där Node-RED ligger (byt ut `<DIN_TOKEN>`):

```powershell
$Headers = @{
  "x-api-key"    = "<DIN_TOKEN>"
  "Content-Type" = "application/json"
}
$Body = @{
  line          = "B01"
  unitsCount    = 12500
  fillerRunning = $true
  brix          = 1.50
  cansPerMinute = 400
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "https://ingesttelemetry-vlav4vhi6a-ew.a.run.app" `
  -Headers $Headers `
  -Body $Body
```

Förväntat svar (`200 OK`):
```json
{
  "ok": true,
  "line": "B01",
  "updatedAt": "2026-12-20T18:10:00.000Z",
  "autoStopAction": "none",
  "activeAutoStopId": null,
  "seriesSampleCount": 1,
  "activeBatch": null
}
```

---

## Steg 4: Importera färdigt flöde i Node-RED

1. Öppna Node-RED → menyn uppe till höger → **Import**.
2. Klistra in JSON-flödet nedan och klicka **Import**.
3. Öppna **Function-noden** (`Bygg Substrum payload`) och byt `<DIN_NODERED_TOKEN>` mot din token (eller lagra den i Node-RED `env.get("SUBSTRUM_NODERED_TOKEN")` i `settings.js`).
4. Ersätt **Inject-noden** med era riktiga PLC-taggar (t.ex. OPC-UA / S7 / Modbus) som skickar `msg.payload` med `unitsCount`, `fillerRunning`, `brix`, `cansPerMinute`.
5. Klicka **Deploy** i Node-RED och kontrollera svaret i **Debug**-fliken + **Live Linjestatus** i Substrum Batchlog!

```json
[
  {
    "id": "sub_tab_1",
    "type": "tab",
    "label": "Substrum Telemetri",
    "disabled": false
  },
  {
    "id": "sub_inj_1",
    "type": "inject",
    "z": "sub_tab_1",
    "name": "Var 10:e sek (byt mot PLC)",
    "props": [{ "p": "payload" }],
    "repeat": "10",
    "once": false,
    "payload": "{\"unitsCount\":12500,\"fillerRunning\":true,\"brix\":1.45,\"cansPerMinute\":410}",
    "payloadType": "json",
    "x": 180,
    "y": 120,
    "wires": [["sub_fn_1"]]
  },
  {
    "id": "sub_fn_1",
    "type": "function",
    "z": "sub_tab_1",
    "name": "Bygg Substrum payload (B01)",
    "func": "const token = env.get('SUBSTRUM_NODERED_TOKEN') || '<DIN_NODERED_TOKEN>';\nconst src = msg.payload || {};\n\nmsg.headers = {\n  'Content-Type': 'application/json',\n  'x-api-key': token\n};\n\nmsg.payload = {\n  line: 'B01',\n  unitsCount: Number(src.unitsCount || 0),\n  fillerRunning: Boolean(src.fillerRunning),\n  ...(src.brix != null ? { brix: Number(src.brix) } : {}),\n  ...(src.cansPerMinute != null ? { cansPerMinute: Number(src.cansPerMinute) } : {}),\n  ...(src.co2 != null ? { co2: Number(src.co2) } : {}),\n  ...(src.pasteurTemp != null ? { pasteurTemp: Number(src.pasteurTemp) } : {})\n};\n\nreturn msg;",
    "outputs": 1,
    "x": 450,
    "y": 120,
    "wires": [["sub_http_1"]]
  },
  {
    "id": "sub_http_1",
    "type": "http request",
    "z": "sub_tab_1",
    "name": "POST ingestTelemetry",
    "method": "POST",
    "ret": "obj",
    "paytoqs": "ignore",
    "url": "https://ingesttelemetry-vlav4vhi6a-ew.a.run.app",
    "tls": "",
    "persist": false,
    "proxy": "",
    "insecureHTTPParser": false,
    "authType": "",
    "senderr": false,
    "headers": [],
    "x": 710,
    "y": 120,
    "wires": [["sub_dbg_1"]]
  },
  {
    "id": "sub_dbg_1",
    "type": "debug",
    "z": "sub_tab_1",
    "name": "Substrum svar",
    "active": true,
    "tosidebar": true,
    "complete": "payload",
    "x": 940,
    "y": 120,
    "wires": []
  }
]
```

---

## Felsökning

| HTTP-kod | Orsak | Åtgärd |
| --- | --- | --- |
| `503` | `noderedToken` saknas i `config/exports` | Lägg in fältet `noderedToken` i Firestore `config/exports` |
| `401` | Fel eller saknad `x-api-key` / `Bearer`-token | Kontrollera att token i Node-RED matchar `config/exports.noderedToken` exakt |
| `400` | Saknar `line`, `unitsCount` (tal) eller `fillerRunning` (boolean) | Kontrollera datatyper i Function-noden (`Number(...)`, `Boolean(...)`) |
| Nätverksfel / timeout | Utgående HTTPS (port 443) blockerad | Tillåt utgående HTTPS till `*.a.run.app` / `europe-west1-substrum-fire.cloudfunctions.net` i brandväggen |
