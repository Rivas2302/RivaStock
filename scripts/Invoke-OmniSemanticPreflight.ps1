# Run from a clean checkout of the proposed change. This script never deploys.
[CmdletBinding()]
param(
  [string] $RecoveryScript = (Join-Path $env:USERPROFILE 'Desktop\IA\RivaStock\scripts\luna-recovery\Invoke-LunaRecovery.ps1')
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bridge = Join-Path $root 'tools\rivastock-ai-bridge'
if (-not (Test-Path -LiteralPath $RecoveryScript -PathType Leaf)) {
  throw 'No se encontro el procedimiento local de respaldo. Indica su ruta con -RecoveryScript.'
}
$docker = (Get-Command docker.exe -ErrorAction Stop).Source
$previousPreference = $ErrorActionPreference
try {
  $ErrorActionPreference = 'Continue'
  $dockerType = & $docker info --format '{{.OSType}}' 2>$null
  $dockerExit = $LASTEXITCODE
} finally { $ErrorActionPreference = $previousPreference }
if ($dockerExit -ne 0 -or ($dockerType -join '').Trim() -ne 'linux') {
  throw 'Inicia Docker Desktop en modo Linux y verifica el acceso desde esta terminal.'
}
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$git = (Get-Command git.exe -ErrorAction Stop).Source
$commit = (& $git -C $root rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0) { throw 'No se pudo identificar la candidata.' }
Write-Host "Candidata $commit"
Push-Location $bridge
try {
  & $npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'Fallo la instalacion del Bridge.' }
  & $npm run eval:conversation -- --real
  if ($LASTEXITCODE -ne 0) { throw 'La evaluacion real con Luna fallo. No se ejecuto el respaldo.' }
} finally { Pop-Location }
Write-Host 'Evaluacion real aprobada. Iniciando respaldo y restauracion aislada.'
$recoveryPath = (Resolve-Path -LiteralPath $RecoveryScript).Path
$started = [DateTime]::UtcNow
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $recoveryPath
if ($LASTEXITCODE -ne 0) { throw 'El respaldo o su restauracion no se verificaron.' }
$backupRoot = Join-Path $env:USERPROFILE 'rivastock-backups\luna-recovery'
$runs = @(Get-ChildItem -LiteralPath $backupRoot -Directory | Where-Object {
  $_.CreationTimeUtc -ge $started -and $_.Name -match '^\d{8}T\d{6}Z-[a-f0-9]{32}$' -and
  (Test-Path -LiteralPath (Join-Path $_.FullName 'backup-index.json') -PathType Leaf)
})
if ($runs.Count -ne 1) { throw 'No se pudo identificar un unico respaldo verificado.' }
$index = Get-Content -LiteralPath (Join-Path $runs[0].FullName 'backup-index.json') -Raw | ConvertFrom-Json
$verification = Get-Content -LiteralPath (Join-Path $runs[0].FullName 'restore-verification.json') -Raw | ConvertFrom-Json
if ($index.projectRef -ne 'nkfqhuqrgrpfufdymkcr' -or $index.status -ne 'database_storage_verified' -or
  $verification.status -ne 'database_and_storage_verified') { throw 'El respaldo no figura como verificado.' }
Write-Host 'Reproduciendo conversaciones del respaldo privado con Luna.'
Push-Location $bridge
try {
  $snapshot = Join-Path $runs[0].FullName 'data.sql'
  & node.exe --import tsx test/semantic-eval/replay.mjs --real --snapshot $snapshot
  if ($LASTEXITCODE -ne 0) { throw 'La revision de conversaciones reales no fue aprobada.' }
} finally { Pop-Location }
Write-Host "Evaluacion y restauracion terminadas. Respaldo privado $($runs[0].FullName). No se modifico produccion."
