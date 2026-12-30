[CmdletBinding()]
param(
  [switch]$SkipInstall,
  [switch]$SkipLuna,
  [switch]$SkipBrowser,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $root
try {
  $branch = & git branch --show-current
  if ($LASTEXITCODE -ne 0 -or $branch -ne 'feat/ia-unificada-luna') {
    throw 'Abrí una copia de la rama feat/ia-unificada-luna.'
  }
  $changes = & git status --porcelain
  if ($LASTEXITCODE -ne 0 -or $changes) { throw 'La copia debe estar limpia antes de validar.' }
  # Windows PowerShell 5.1 turns redirected native stderr into error records.
  # Git writes normal fetch progress to stderr; use the actual process exit code.
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    & git fetch origin refs/heads/feat/ia-unificada-luna *> $null
    $fetchExit = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previousPreference }
  if ($fetchExit -ne 0) { throw 'No se pudo verificar la rama remota.' }
  $remote = & git rev-parse FETCH_HEAD
  $head = & git rev-parse HEAD
  if ($LASTEXITCODE -ne 0 -or $head -ne $remote) {
    throw 'Actualizá esta rama con git pull --ff-only y volvé a ejecutar.'
  }
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $major = & $node -p 'process.versions.node.split(String.fromCharCode(46))[0]'
  if ($LASTEXITCODE -ne 0 -or $major -ne '24') { throw 'Se requiere Node.js 24.' }
  if (-not $SkipInstall) {
    $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
    & $npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Falló npm ci en la aplicación.' }
    if (-not $CheckOnly) {
      Push-Location (Join-Path $root 'tools\rivastock-ai-bridge')
      try {
        & $npm ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Falló npm ci en el Bridge.' }
      } finally { Pop-Location }
      if (-not $SkipBrowser) {
        & $node 'node_modules\@playwright\test\cli.js' install chromium
        if ($LASTEXITCODE -ne 0) { throw 'No se pudo instalar Chromium.' }
      }
    }
  }
  # The test process receives only local system paths and the optional Luna
  # location. Application, Supabase and channel credentials are not inherited.
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $node
  $start.WorkingDirectory = $root
  $start.UseShellExecute = $false
  $start.Arguments = '--import tsx scripts/validate-ai-isolated.mjs --check'
  if (-not $CheckOnly) {
    $flags = '--run'
    if (-not $SkipLuna) { $flags += ' --luna' }
    if (-not $SkipBrowser) { $flags += ' --browser' }
    $start.Arguments = '--import tsx scripts/validate-ai-isolated.mjs ' + $flags
  }
  $start.EnvironmentVariables.Clear()
  foreach ($key in @('PATH','SystemRoot','ComSpec','PATHEXT','HOME','USERPROFILE','TEMP','TMP',
    'LOCALAPPDATA','APPDATA','AI_BRIDGE_CODEX_HOME','CODEX_CLI_PATH')) {
    $value = [Environment]::GetEnvironmentVariable($key, 'Process')
    if ($value) { $start.EnvironmentVariables[$key] = $value }
  }
  $process = [System.Diagnostics.Process]::Start($start)
  $process.WaitForExit()
  $code = $process.ExitCode
  if ($code -eq 2 -and -not $CheckOnly) {
    Write-Host 'Los recorridos disponibles terminaron. La aceptación integral sigue pendiente.'
  } elseif ($code -ne 0) {
    Write-Host 'Validación bloqueada o fallida. Revisá el informe privado indicado.'
  }
  exit $code
} finally { Pop-Location }
