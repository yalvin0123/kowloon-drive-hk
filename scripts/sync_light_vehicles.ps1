param(
  [string]$ProjectRoot = "c:\Users\yalvi\Downloads\kowloon-drive-hk"
)

$ErrorActionPreference = "Stop"

$vehSrcDir = Join-Path $ProjectRoot "assets\source\vehicles"
New-Item -ItemType Directory -Force $vehSrcDir | Out-Null

function Invoke-GdriveDownload([string]$FileId, [string]$OutPath) {
  if ((Test-Path $OutPath) -and ((Get-Item $OutPath).Length -gt 0)) {
    $mb = [math]::Round(((Get-Item $OutPath).Length / 1MB), 2)
    Write-Host "EXISTS ($mb MB): $OutPath"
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
      $mb = [math]::Round(((Get-Item $OutPath).Length / 1MB), 2)
      Write-Host "DOWNLOADED ($mb MB): $OutPath"
      return
    }
    if (Test-Path $OutPath) { Remove-Item $OutPath -Force -ErrorAction SilentlyContinue }
    if ($i -eq $delays.Count) {
      throw "Failed to download $FileId -> $OutPath : $res"
    }
    $wait = $delays[$i]
    Write-Host "Rate limited or error on $FileId, retrying in ${wait}s... ($res)"
    Start-Sleep -Seconds $wait
  }
}

$files = @(
  @{ name = "HK bus.glb"; id = "11vdZ4ckZZC9d7PnvwMfD9TsEEOPTLkm0" },
  @{ name = "tesla_2018_model_3.glb"; id = "1vZBkPE7YAM9u7_khZ9HsdVdEU46T6iii" }
)

foreach ($f in $files) {
  $dest = Join-Path $vehSrcDir $f.name
  Invoke-GdriveDownload $f.id $dest
  Start-Sleep -Milliseconds 800
}

Write-Host "SYNC_LIGHT_VEHICLES_COMPLETE"
