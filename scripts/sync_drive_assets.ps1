param(
  [string]$ProjectRoot = "c:\Users\yalvi\Downloads\kowloon-drive-hk",
  [string]$ScratchCache = "C:\Users\yalvi\.gemini\antigravity\brain\9b29cfc6-3f04-46e7-98aa-4bf951a0ae7e\scratch"
)

$ErrorActionPreference = "Stop"

$srcRoot = Join-Path $ProjectRoot "assets\source"
$signSrcDir = Join-Path $srcRoot "Road Sign"
$signPubDir = Join-Path $ProjectRoot "public\assets\signs"
$overviewDir = Join-Path $srcRoot "overview"

New-Item -ItemType Directory -Force $srcRoot, $signSrcDir, $signPubDir, $overviewDir | Out-Null

function Invoke-GdriveDownload([string]$FileId, [string]$OutPath) {
  if ((Test-Path $OutPath) -and ((Get-Item $OutPath).Length -gt 0)) {
    return
  }
  $delays = @(5, 10, 20, 30, 45)
  for ($i = 0; $i -le $delays.Count; $i++) {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $res = & gdrive readonly download $FileId --out $OutPath 2>&1
    $code = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($code -eq 0 -and (Test-Path $OutPath) -and ((Get-Item $OutPath).Length -gt 0)) {
      return
    }
    if (Test-Path $OutPath) { Remove-Item $OutPath -Force -ErrorAction SilentlyContinue }
    if ($i -eq $delays.Count) {
      throw "Failed to download $FileId -> $OutPath : $res"
    }
    $wait = $delays[$i]
    Write-Host "Rate limited or error on $FileId, retrying in ${wait}s..."
    Start-Sleep -Seconds $wait
  }
}

# 1. Hero Patrol GT-R .glb
$gtrDest = Join-Path $srcRoot "2013_nissan_gt-r_black_edition_ultimate_-_patrol.glb"
$gtrCache = Join-Path $ScratchCache "patrol_gtr.glb"
if (-not (Test-Path $gtrDest)) {
  if (Test-Path $gtrCache) {
    Copy-Item -Path $gtrCache -Destination $gtrDest -Force
    Write-Host "COPIED cached hero GT-R -> $gtrDest"
  } else {
    Invoke-GdriveDownload "1Thb-dD5Mo9XixwO5lYmXRBLTqzPEdt2B" $gtrDest
    Write-Host "DOWNLOADED hero GT-R -> $gtrDest"
  }
} else {
  Write-Host "EXISTS hero GT-R -> $gtrDest"
}

# 2. Overview 4K maps
$mapFiles = @(
  @{ name = "Whole_Map_HighDensity_Outline_4K.png"; id = "1PZcmg5JcJOPfI7QqvZlah65rGFjKByE_" },
  @{ name = "Whole_Map_Aerospace_4K.jpg"; id = "1bxKdi4kujBEuwK-eIikDWUQ2QJBMN-oe" }
)
foreach ($mf in $mapFiles) {
  $dest = Join-Path $overviewDir $mf.name
  $cache = Join-Path $ScratchCache ("maps\" + $mf.name)
  if (-not (Test-Path $dest)) {
    if (Test-Path $cache) {
      Copy-Item -Path $cache -Destination $dest -Force
      Write-Host "COPIED cached $($mf.name)"
    } else {
      Invoke-GdriveDownload $mf.id $dest
      Write-Host "DOWNLOADED $($mf.name)"
    }
  }
}

# 3. Official 43 HK TD Chapter 8 .PNG signs (NEVER touch Road Sign (Old Draft))
$invPath = Join-Path $ScratchCache "drive_inventory_full.json"
if (Test-Path $invPath) {
  $inv = Get-Content $invPath -Raw | ConvertFrom-Json
  $roadSignItems = @($inv.'Road Sign'.items)
} else {
  $raw = gdrive readonly ls "1I9h3tAh_CbyX2DYbjy681lpoVh1N2zFH" --max 200 --json
  if ($LASTEXITCODE -ne 0) { throw "Failed to list Road Sign folder" }
  $roadSignItems = @((($raw | Out-String) | ConvertFrom-Json))
}

# Deduplicate by name choosing latest modifiedTime, filter .png only, exclude Old Draft
$signMap = @{}
foreach ($item in $roadSignItems) {
  if ($item.name -match '(?i)old\s*draft') { continue }
  if ($item.name -notmatch '\.png$') { continue }
  if (-not $signMap.ContainsKey($item.name)) {
    $signMap[$item.name] = $item
  } else {
    if ([string]$item.modifiedTime -gt [string]$signMap[$item.name].modifiedTime) {
      $signMap[$item.name] = $item
    }
  }
}

$sortedNames = @($signMap.Keys | Sort-Object)
Write-Host ("Syncing {0} official HK TD .PNG signs..." -f $sortedNames.Count)
$downloaded = 0
foreach ($name in $sortedNames) {
  $item = $signMap[$name]
  $dest = Join-Path $signSrcDir $name
  $pubDest = Join-Path $signPubDir $name
  if (-not (Test-Path $dest) -or (Get-Item $dest).Length -eq 0) {
    # Reuse sample if present
    $samplePath = Join-Path $ScratchCache ("sign_samples\" + $name)
    if (Test-Path $samplePath) {
      Copy-Item -Path $samplePath -Destination $dest -Force
      Write-Host "  COPIED cached sign: $name"
    } else {
      Invoke-GdriveDownload $item.id $dest
      $downloaded++
      Write-Host "  DL [$downloaded]: $name"
      Start-Sleep -Milliseconds 600
    }
  }
  Copy-Item -Path $dest -Destination $pubDest -Force
}

$count = (Get-ChildItem $signSrcDir -Filter '*.png').Count
Write-Host "SYNC_COMPLETE: Road Sign PNG count = $count"
if ($count -ne 43) {
  throw "Expected exactly 43 official HK TD .PNG signs, found $count"
}
