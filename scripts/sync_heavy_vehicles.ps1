param(
  [string]$ProjectRoot = "c:\Users\yalvi\Downloads\kowloon-drive-hk"
)

$ErrorActionPreference = "Stop"

$vehSrcDir = Join-Path $ProjectRoot "assets\source\vehicles"
New-Item -ItemType Directory -Force $vehSrcDir | Out-Null

function Invoke-GdriveDownload([string]$FileId, [string]$OutPath) {
  if ((Test-Path $OutPath) -and ((Get-Item $OutPath).Length -gt 0)) {
    $mb = [math]::Round((Get-Item $OutPath).Length / 1MB, 2)
    Write-Host "EXISTS ($(Split-Path $OutPath -Leaf)): $mb MB"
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
      $mb = [math]::Round((Get-Item $OutPath).Length / 1MB, 2)
      Write-Host "DOWNLOADED ($(Split-Path $OutPath -Leaf)): $mb MB"
      return
    }
    if (Test-Path $OutPath) { Remove-Item $OutPath -Force -ErrorAction SilentlyContinue }
    if ($i -eq $delays.Count) {
      throw "Failed to download $FileId -> $OutPath : $res"
    }
    $wait = $delays[$i]
    Write-Host "Rate limited or error on $FileId ($OutPath) [code=$code]: $res — retrying in ${wait}s..."
    Start-Sleep -Seconds $wait
  }
}

$files = @(
  @{ name = "HK bus2.glb"; id = "1opb5lDXTM5XPgJvvxdqfbjUgbjI244lA" },
  @{ name = "hong_kong_taxi.glb"; id = "1bQiGMgsPN2YH42bQWfFvUtg4qfokyRI8" },
  @{ name = "toyota_fortuner_2021.glb"; id = "1Z2L2IvqKP_DAN0aUBc6k931KhAadYBWI" },
  @{ name = "toyota_alphard_2025.glb"; id = "1br71_0tET4PMDKTawD8d_lW9SZLUWZBr" }
)

foreach ($f in $files) {
  $dest = Join-Path $vehSrcDir $f.name
  Invoke-GdriveDownload $f.id $dest
  Start-Sleep -Milliseconds 800
}

Write-Host "SYNC_HEAVY_VEHICLES_COMPLETE"
Get-ChildItem $vehSrcDir | Select-Object Name, Length
