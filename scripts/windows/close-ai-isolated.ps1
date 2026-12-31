[CmdletBinding()]
param(
  [string]$Destination,
  [switch]$CheckOnly,
  [switch]$SkipLuna,
  [switch]$SkipBrowser
)

# Only dedicated validation clones under LocalApplicationData are eligible for
# reuse. Other repositories and the user's working directory are never updated.
$ErrorActionPreference = 'Stop'
$repository = 'https://github.com/Rivas2302/RivaStock.git'
$branch = 'feat/ia-unificada-luna'
$baseline = '66c0d71'
$lock = $null
$reuse = $false
$skipInstall = $false

function Invoke-RequiredCommand {
  param([string]$Executable, [string[]]$Arguments)
  $previous = $ErrorActionPreference
  try {
    # Native commands may write progress to stderr in Windows PowerShell 5.1.
    $ErrorActionPreference = 'Continue'
    & $Executable @Arguments
    $result = $LASTEXITCODE
  } finally { $ErrorActionPreference = $previous }
  if ($result -ne 0) { throw 'Falló un comando de preparación.' }
}

function Get-CommandResult {
  param([string]$Executable, [string[]]$Arguments)
  $previous = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $output = & $Executable @Arguments 2>$null
    $result = $LASTEXITCODE
    return [pscustomobject]@{ Code = $result; Output = ($output -join "`n") }
  } finally { $ErrorActionPreference = $previous }
}

function Test-InstalledDependencies {
  param([string]$Path)
  foreach ($file in @('node_modules\supabase\dist\supabase.js','node_modules\tsx\dist\cli.mjs',
    'tools\rivastock-ai-bridge\node_modules\.package-lock.json','node_modules\.package-lock.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $Path $file) -PathType Leaf)) { return $false }
  }
  $app = Get-CommandResult $npm @('--prefix',$Path,'ls','--depth=0','--no-audit','--no-fund')
  $bridge = Get-CommandResult $npm @('--prefix',(Join-Path $Path 'tools\rivastock-ai-bridge'),'ls','--depth=0','--no-audit','--no-fund')
  return $app.Code -eq 0 -and $bridge.Code -eq 0
}

try {
  $git = (Get-Command git.exe -ErrorAction Stop).Source
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
  $docker = (Get-Command docker.exe -ErrorAction Stop).Source
  $major = Get-CommandResult $node @('-p','process.versions.node.split(String.fromCharCode(46))[0]')
  if ($major.Code -ne 0 -or $major.Output -ne '24') { throw 'Se requiere Node.js 24.' }
  $endpoint = Get-CommandResult $docker @('context','inspect','--format','{{.Endpoints.docker.Host}}')
  if ($endpoint.Code -ne 0 -or $endpoint.Output -notmatch '^npipe:////\./pipe/[a-zA-Z0-9_.-]+$') {
    throw 'Docker debe usar un contexto local de Docker Desktop.'
  }
  $os = Get-CommandResult $docker @('info','--format','{{.OSType}}')
  if ($os.Code -ne 0 -or $os.Output -ne 'linux') { throw 'Iniciá Docker Desktop en modo Linux.' }
  $codexHome = $env:AI_BRIDGE_CODEX_HOME
  if ([string]::IsNullOrWhiteSpace($codexHome)) {
    $codexHome = Join-Path $env:USERPROFILE '.rivastock-ai-bridge\codex'
  }
  if (-not $CheckOnly -and -not $SkipLuna -and -not (Test-Path -LiteralPath (Join-Path $codexHome 'auth.json') -PathType Leaf)) {
    throw 'Falta la sesión local autorizada de Codex en el directorio del Bridge.'
  }
  $parent = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'RivaStock-AI-Validation'
  if ([string]::IsNullOrWhiteSpace($Destination)) {
    if (Test-Path -LiteralPath $parent -PathType Container) {
      $candidates = @(Get-ChildItem -LiteralPath $parent -Directory -Filter 'close-*' |
        Where-Object { $_.Name -match '^close-[0-9a-f]{32}$' -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
        Sort-Object LastWriteTime -Descending)
      foreach ($candidate in $candidates) {
        $path = $candidate.FullName
        $gitDir = Join-Path $path '.git'
        if (-not (Test-Path -LiteralPath $gitDir -PathType Container)) { continue }
        if ((Get-Item -LiteralPath $gitDir).Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        $candidateLock = $null
        try {
          $candidateLock = [IO.File]::Open((Join-Path $gitDir 'riva-ai-validation.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
          $remote = Get-CommandResult $git @('-C',$path,'remote','get-url','origin')
          $current = Get-CommandResult $git @('-C',$path,'branch','--show-current')
          $dirty = Get-CommandResult $git @('-C',$path,'status','--porcelain')
          if ($remote.Code -ne 0 -or $remote.Output -notin @($repository, $repository.Replace('.git','')) -or
            $current.Code -ne 0 -or $current.Output -ne $branch -or $dirty.Code -ne 0 -or $dirty.Output) { continue }
          $hooks = Join-Path $gitDir 'ai-empty-hooks'
          $null = New-Item -ItemType Directory -Path $hooks -Force
          $old = Get-CommandResult $git @('-C',$path,'rev-parse','HEAD')
          $fetch = Get-CommandResult $git @('-c',('core.hooksPath=' + $hooks),'-C',$path,'fetch','origin',('refs/heads/' + $branch))
          if ($old.Code -ne 0 -or $fetch.Code -ne 0) { continue }
          $ancestor = Get-CommandResult $git @('-C',$path,'merge-base','--is-ancestor','HEAD','FETCH_HEAD')
          $base = Get-CommandResult $git @('-C',$path,'merge-base','--is-ancestor',$baseline,'FETCH_HEAD')
          if ($ancestor.Code -ne 0 -or $base.Code -ne 0) { continue }
          $dependencyDiff = Get-CommandResult $git @('-C',$path,'diff','--name-only',$old.Output,'FETCH_HEAD','--',
            'package.json','package-lock.json','tools/rivastock-ai-bridge/package.json','tools/rivastock-ai-bridge/package-lock.json')
          if ($dependencyDiff.Code -ne 0) { continue }
          $merge = Get-CommandResult $git @('-c',('core.hooksPath=' + $hooks),'-C',$path,'merge','--ff-only','FETCH_HEAD')
          if ($merge.Code -ne 0) { continue }
          $Destination = $path
          $lock = $candidateLock
          $candidateLock = $null
          $reuse = $true
          $skipInstall = (-not $dependencyDiff.Output) -and (Test-InstalledDependencies $path)
          break
        } catch {
          # A locked or unsuitable clone is left untouched. Try the next one.
        } finally { if ($null -ne $candidateLock) { $candidateLock.Dispose() } }
      }
    }
    if (-not $reuse) { $Destination = Join-Path $parent ('close-' + [guid]::NewGuid().ToString('N')) }
  }
  $Destination = [IO.Path]::GetFullPath($Destination)
  if (-not $reuse) {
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
    $null = New-Item -ItemType Directory -Path $hooks -Force
    Invoke-RequiredCommand $git @('-C',$Destination,'merge-base','--is-ancestor',$baseline,('origin/' + $branch))
    Invoke-RequiredCommand $git @('-c',('core.hooksPath=' + $hooks),'-C',$Destination,'checkout','--no-recurse-submodules',$branch)
    $lock = [IO.File]::Open((Join-Path $Destination '.git\riva-ai-validation.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
  }
  $dirty = Get-CommandResult $git @('-C',$Destination,'status','--porcelain')
  if ($dirty.Code -ne 0 -or $dirty.Output) { throw 'La copia de validación no está limpia.' }
  Write-Host ('Copia independiente preparada en ' + $Destination)
  if ($skipInstall) { Write-Host 'Se reutilizan las dependencias instaladas y verificadas.' }
  else { Write-Host 'Se prepararán las dependencias necesarias.' }

  $shell = (Get-Command powershell.exe -ErrorAction Stop).Source
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $shell
  $start.WorkingDirectory = $Destination
  $start.UseShellExecute = $false
  $script = Join-Path $Destination 'scripts\windows\validate-ai-integral.ps1'
  $start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $script + '"'
  if ($CheckOnly) { $start.Arguments += ' -CheckOnly' }
  if ($SkipLuna) { $start.Arguments += ' -SkipLuna' }
  if ($SkipBrowser) { $start.Arguments += ' -SkipBrowser' }
  if ($skipInstall) { $start.Arguments += ' -SkipInstall' }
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
} catch {
  Write-Error -Message 'No se pudo completar la preparación. Revisá Git, Node 24, Docker Desktop local y la sesión de Codex si corresponde. La carpeta de trabajo original no se modifica.' -ErrorAction Continue
  $code = 1
} finally {
  if ($null -ne $lock) { $lock.Dispose() }
}
exit $code
