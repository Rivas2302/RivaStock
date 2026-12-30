[CmdletBinding()]
param(
  [string]$Destination,
  [switch]$CheckOnly,
  [switch]$SkipLuna
)

# Run from any directory. A new clone is retained for inspection and private reports
# stay outside the repository. Existing directories are never removed or updated.
$ErrorActionPreference = 'Stop'
$repository = 'https://github.com/Rivas2302/RivaStock.git'
$branch = 'feat/ia-unificada-luna'
$baseline = '66c0d71'

function Invoke-RequiredCommand {
  param([string]$Executable, [string[]]$Arguments)
  & $Executable @Arguments
  if ($LASTEXITCODE -ne 0) { throw 'Falló un comando de preparación.' }
}

try {
  $git = (Get-Command git.exe -ErrorAction Stop).Source
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $null = Get-Command npm.cmd -ErrorAction Stop
  $docker = (Get-Command docker.exe -ErrorAction Stop).Source
  $major = & $node -p 'process.versions.node.split(String.fromCharCode(46))[0]'
  if ($LASTEXITCODE -ne 0 -or $major -ne '24') { throw 'Se requiere Node.js 24.' }
  $endpoint = & $docker context inspect --format '{{.Endpoints.docker.Host}}' 2>$null
  if ($LASTEXITCODE -ne 0 -or $endpoint -notmatch '^npipe://') {
    throw 'Docker debe usar un contexto local de Docker Desktop.'
  }
  $os = & $docker info --format '{{.OSType}}' 2>$null
  if ($LASTEXITCODE -ne 0 -or $os -ne 'linux') { throw 'Iniciá Docker Desktop en modo Linux.' }
  $codexHome = $env:AI_BRIDGE_CODEX_HOME
  if ([string]::IsNullOrWhiteSpace($codexHome)) {
    $codexHome = Join-Path $env:USERPROFILE '.rivastock-ai-bridge\codex'
  }
  if (-not $CheckOnly -and -not $SkipLuna -and -not (Test-Path -LiteralPath (Join-Path $codexHome 'auth.json') -PathType Leaf)) {
    throw 'Falta la sesión local autorizada de Codex en el directorio del Bridge.'
  }
  if ([string]::IsNullOrWhiteSpace($Destination)) {
    $parent = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'RivaStock-AI-Validation'
    $Destination = Join-Path $parent ('close-' + [guid]::NewGuid().ToString('N'))
  }
  $Destination = [IO.Path]::GetFullPath($Destination)
  if (Test-Path -LiteralPath $Destination) { throw 'El destino ya existe. Elegí una carpeta nueva.' }
  $ancestor = [IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($Destination))
  while ($null -ne $ancestor) {
    if (Test-Path -LiteralPath (Join-Path $ancestor.FullName '.git')) {
      throw 'El destino debe quedar fuera de cualquier repositorio existente.'
    }
    $ancestor = $ancestor.Parent
  }
  $null = New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($Destination)) -Force
  Invoke-RequiredCommand $git @('clone','--no-checkout','--no-recurse-submodules','--single-branch','--no-tags','--branch',$branch,$repository,$Destination)
  $hooks = Join-Path $Destination '.git\ai-empty-hooks'
  $null = New-Item -ItemType Directory -Path $hooks
  Invoke-RequiredCommand $git @('-C',$Destination,'merge-base','--is-ancestor',$baseline,('origin/' + $branch))
  Invoke-RequiredCommand $git @('-c',('core.hooksPath=' + $hooks),'-C',$Destination,'checkout','--no-recurse-submodules',$branch)
  $dirty = & $git -C $Destination status --porcelain
  if ($LASTEXITCODE -ne 0 -or $dirty) { throw 'La copia nueva no está limpia.' }
  Write-Host ('Copia independiente preparada en ' + $Destination)

  # Do not inherit application, channel, Supabase or production credentials.
  $shell = (Get-Command powershell.exe -ErrorAction Stop).Source
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $shell
  $start.WorkingDirectory = $Destination
  $start.UseShellExecute = $false
  $script = Join-Path $Destination 'scripts\windows\validate-ai-integral.ps1'
  $start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $script + '"'
  if ($CheckOnly) { $start.Arguments += ' -CheckOnly' }
  if ($SkipLuna) { $start.Arguments += ' -SkipLuna' }
  $start.EnvironmentVariables.Clear()
  foreach ($key in @('PATH','SystemRoot','SystemDrive','WINDIR','ProgramData','ALLUSERSPROFILE','ComSpec','PATHEXT','HOME','USERPROFILE','TEMP','TMP',
    'LOCALAPPDATA','APPDATA','AI_BRIDGE_CODEX_HOME','CODEX_CLI_PATH')) {
    $value = [Environment]::GetEnvironmentVariable($key, 'Process')
    if ($value) { $start.EnvironmentVariables[$key] = $value }
  }
  $process = [System.Diagnostics.Process]::Start($start)
  $process.WaitForExit()
  $code = $process.ExitCode
  if ($code -eq 2 -and -not $CheckOnly) {
    Write-Host 'Validaciones disponibles terminadas. La aceptación integral requiere revisión.'
  }
  Write-Host ('La copia se conserva en ' + $Destination)
  exit $code
} catch {
  # Avoid printing arbitrary command output or credentials.
  Write-Error -Message 'No se pudo completar la preparación. Revisá Git, Node 24, Docker Desktop local y la sesión de Codex. La carpeta existente no se modifica.' -ErrorAction Continue
  exit 1
}
