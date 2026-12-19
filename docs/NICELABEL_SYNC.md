# Loftware NiceLabel – Automatisk synk av `artiklar.csv`

Substrum genererar automatiskt en färdig **`artiklar.csv`** varje gång en artikel skapas, ändras, godkänns, arkiveras eller återställs i Firestore (`articles`).

## Filformat
- **Teckenkodning:** UTF-8 med BOM (`\uFEFF`) – säkerställer korrekta `å`, `ä`, `ö` i Loftware NiceLabel och Excel.
- **Avgränsare:** Semikolon (`;`)
- **Radslut:** CRLF (`\r\n`)
- **Innehåll:** Enbart aktiva artiklar (`active != false`), sorterade numeriskt på `Banco_Art`.
- **Förberäknade fält:** `Units_Per_Pallet` (`DFP_Size * DFPs_Per_Pallet`) ingår färdigräknad.
- **Kolumner:**
  `Banco_Art;Customer_Art;Name;Name_Print;GTIN;GTIN_DFP;GTIN_Pallet;BB;Batch;Brand;Product_Size;Product_Type;DFP_Tray;DFP_Size;DFPs_Per_Pallet;Units_Per_Pallet;Pallet_Type;Lid;Can;Has_Can_Label;Can_Label_Name;Pasteur_Temp;Brix_Nominal;co2_Nominal;Notes;Status;Updated_At`

## Cloud Storage & HTTPS-endpoint
- **Cloud Storage:** `exports/artiklar.csv` (atomiskt överskriven; låst i `storage.rules`).
- **Metadata i Firestore:** `meta/nicelabel_csv` (`rowCount`, `sizeBytes`, `sha256`, `lastExportedAt`, `lastExportedBy`, `trigger`, `storageSaved`).
- **Token-skyddad endpoint (för etikett-PC:n):**
  `GET https://europe-west1-substrum-fire.cloudfunctions.net/articlesCsv`
  - Skicka token som header `Authorization: Bearer <TOKEN>` (rekommenderas) eller query-parameter `?token=<TOKEN>`.
  - Stödjer `ETag` / `If-None-Match` (`304 Not Modified`) för minimal bandbredd vid polling.

## Steg för sysadmin: Skapa / rotera synk-token
1. Logga in som `admin` i Substrum och anropa Cloud Function **`rotateNicelabelToken`** (eller sätt `config/exports.nicelabelToken` i Firestore Console till en slumpad sträng på minst 32 tecken).
2. Spara token säkert i etikett-PC:ns lokala konfig/skript (inte i Git).

## Atomisk synk på etikett-PC (Windows PowerShell)
Spara som t.ex. `C:\Substrum\Sync-ArtiklarCsv.ps1`. Skriptet laddar först ner till en temporär fil (`artiklar.csv.tmp`), verifierar storlek och `ETag`, och byter sedan ut `artiklar.csv` atomiskt med `Move-Item -Force` så Loftware NiceLabel aldrig läser en halvskriven fil.

```powershell
param(
    [string]$Endpoint = "https://europe-west1-substrum-fire.cloudfunctions.net/articlesCsv",
    [string]$Token    = $env:SUBSTRUM_NICELABEL_TOKEN,
    [string]$DestDir  = "C:\NiceLabel\Data"
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($Token)) {
    throw "SUBSTRUM_NICELABEL_TOKEN saknas."
}

New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
$TargetFile = Join-Path $DestDir "artiklar.csv"
$TempFile   = Join-Path $DestDir "artiklar.csv.tmp"
$EtagFile   = Join-Path $DestDir ".artiklar.etag"

$Headers = @{ Authorization = "Bearer $Token" }
if ((Test-Path $TargetFile) -and (Test-Path $EtagFile)) {
    $LastEtag = (Get-Content -Raw $EtagFile).Trim()
    if ($LastEtag) { $Headers["If-None-Match"] = $LastEtag }
}

try {
    $Resp = Invoke-WebRequest -Uri $Endpoint -Headers $Headers -OutFile $TempFile -PassThru -UseBasicParsing
    if ($Resp.StatusCode -eq 200) {
        $Info = Get-Item $TempFile
        if ($Info.Length -lt 50) {
            Remove-Item -Force $TempFile -ErrorAction SilentlyContinue
            throw "Nedladdad artiklar.csv är oväntat liten ($($Info.Length) byte)."
        }
        Move-Item -Path $TempFile -Destination $TargetFile -Force
        if ($Resp.Headers["ETag"]) {
            Set-Content -Path $EtagFile -Value ($Resp.Headers["ETag"] | Select-Object -First 1) -NoNewline
        }
        Write-Host "[$(Get-Date -Format o)] Uppdaterade $TargetFile ($($Resp.Headers['X-Row-Count']) rader)."
    }
} catch {
    $Code = $_.Exception.Response.StatusCode.value__
    if ($Code -eq 304) {
        Remove-Item -Force $TempFile -ErrorAction SilentlyContinue
        Write-Host "[$(Get-Date -Format o)] Ingen ändring (304 Not Modified)."
        exit 0
    }
    Remove-Item -Force $TempFile -ErrorAction SilentlyContinue
    throw
}
```

## Schemalägg i Windows Task Scheduler (var 2:a minut)
```powershell
$Action  = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -File C:\Substrum\Sync-ArtiklarCsv.ps1"
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 2)
Register-ScheduledTask -TaskName "Substrum-NiceLabel-Sync" -Action $Action -Trigger $Trigger -Description "Atomisk synk av artiklar.csv från Substrum Firestore"
```

## Tips för NiceLabel
- Peka NiceLabel-databaskopplingen till `C:\NiceLabel\Data\artiklar.csv` med kodning **UTF-8** och avgränsare **semikolon (`;`)**.
- Använd `Banco_Art` som primärnyckel/sökfält och `GTIN` / `GTIN_DFP` / `GTIN_Pallet` för streckkoder.
