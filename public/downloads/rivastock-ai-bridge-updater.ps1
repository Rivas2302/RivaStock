param(
  [Parameter(Mandatory = $true)]
  [string]$PackageUrl,
  [string]$DeviceId = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms

function Show-Message([string]$Message, [string]$Title, $Buttons, $Icon) {
  [System.Windows.Forms.MessageBox]::Show($Message, $Title, $Buttons, $Icon) | Out-Null
}

function Read-ConfigValue([string]$ConfigPath, [string]$Name) {
  $match = [regex]::Match((Get-Content -LiteralPath $ConfigPath -Raw), '(?m)^\s*' + [regex]::Escape($Name) + '\s*=\s*([^\r\n#]+)')
  if (!$match.Success) { return '' }
  return $match.Groups[1].Value.Trim()
}

function Read-WorkerId([string]$ConfigPath) {
  return Read-ConfigValue $ConfigPath 'AI_BRIDGE_WORKER_ID'
}

function Invoke-BridgeAction([string]$Endpoint, [string]$Token, [string]$Action, [string]$WorkerId) {
  $body = @{ action = $Action; worker_id = $WorkerId } | ConvertTo-Json -Compress
  return Invoke-RestMethod -Uri $Endpoint -Method Post -Headers @{ Authorization = "Bearer $Token" } `
    -ContentType 'application/json' -Body $body -TimeoutSec 20 -MaximumRedirection 0
}

function Get-InstallCandidates([string]$ExpectedDeviceId) {
  if (!$ExpectedDeviceId) { return @() }
  $roots = @(
    (Join-Path $env:USERPROFILE 'Downloads'),
    (Join-Path $env:USERPROFILE 'Desktop'),
    (Join-Path $env:USERPROFILE 'Documents'),
    (Join-Path $env:LOCALAPPDATA 'RivaStock'),
    (Join-Path $env:APPDATA 'RivaStock')
  ) | Where-Object { Test-Path -LiteralPath $_ -PathType Container }

  $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  $candidates = [System.Collections.Generic.List[object]]::new()
  foreach ($root in $roots) {
    $directories = @((Get-Item -LiteralPath $root))
    $directories += Get-ChildItem -LiteralPath $root -Directory -Force -Recurse -Depth 5 -ErrorAction SilentlyContinue
    foreach ($directory in $directories) {
      if (!$seen.Add($directory.FullName)) { continue }
      $configPath = Join-Path $directory.FullName '.env'
      $manifestPath = Join-Path $directory.FullName 'package\package.json'
      if (!(Test-Path -LiteralPath $configPath -PathType Leaf) -or !(Test-Path -LiteralPath $manifestPath -PathType Leaf)) { continue }
      if ($ExpectedDeviceId -and (Read-WorkerId $configPath) -ne $ExpectedDeviceId) { continue }
      try {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        if ($manifest.name -ne 'rivastock-ai-bridge') { continue }
        $version = [version]$manifest.version
        $candidates.Add([pscustomobject]@{
          Directory = $directory.FullName
          Version = $version
          LastWriteTime = (Get-Item -LiteralPath $manifestPath).LastWriteTime
        })
      } catch {
        continue
      }
    }
  }
  return $candidates
}

function Select-InstallDirectory([string]$ExpectedDeviceId) {
  $candidates = @(Get-InstallCandidates $ExpectedDeviceId)
  if ($candidates.Count -gt 0) {
    $selected = $candidates | Sort-Object `
      @{ Expression = { $_.Version }; Descending = $true }, `
      @{ Expression = { $_.LastWriteTime }; Descending = $true } | Select-Object -First 1
    Write-Host ('Instalación encontrada: ' + $selected.Directory)
    Write-Host ('Versión instalada: ' + $selected.Version)
    return $selected.Directory
  }

  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = 'No encontré automáticamente la instalación vinculada. Elegí la carpeta que contiene .env y package.'
  $dialog.ShowNewFolderButton = $false
  if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { return $null }

  $directory = $dialog.SelectedPath
  $configPath = Join-Path $directory '.env'
  $manifestPath = Join-Path $directory 'package\package.json'
  if (!(Test-Path -LiteralPath $configPath -PathType Leaf) -or !(Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw 'La carpeta elegida no parece una instalación de RivaStock AI Bridge.'
  }
  if ($ExpectedDeviceId -and (Read-WorkerId $configPath) -ne $ExpectedDeviceId) {
    throw 'La instalación elegida no corresponde a la PC vinculada en RivaStock.'
  }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($manifest.name -ne 'rivastock-ai-bridge') { throw 'La carpeta elegida no contiene RivaStock AI Bridge.' }
  return $directory
}

# Migrate legacy installs without replacing or force-stopping their files.
$temp = $null; $ownsLock = $false; $prepared = $false; $installed = $false; $wasRunning = $false
try {
  $uri = [uri]$PackageUrl
  if ($uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or
      $uri.AbsolutePath -ne '/downloads/rivastock-ai-bridge-latest.tgz' -or
      $DeviceId -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') { throw 'Invalid request' }
  $node = Get-Command node.exe -ErrorAction Stop
  $npm = Get-Command npm.cmd -ErrorAction Stop
  $tar = Get-Command tar.exe -ErrorAction Stop
  $state = Join-Path $env:USERPROFILE '.rivastock-ai-bridge'
  $managed = Join-Path $env:LOCALAPPDATA 'RivaStock\AI-Bridge'
  $launcher = Join-Path $managed 'launcher\bridge-launcher.mjs'
  if (Test-Path -LiteralPath (Join-Path $managed 'active.json')) {
    if ((Read-WorkerId (Join-Path $state 'bridge.env')) -ne $DeviceId) { throw 'Different device' }
    & $node.Source $launcher update
    if ($LASTEXITCODE -ne 0) { throw 'Request failed' }
    Show-Message 'Actualizacion solicitada. Consulta el estado en RivaStock.' 'RivaStock' 0 64
    exit 0
  }
  $dir = Select-InstallDirectory $DeviceId
  if (!$dir) { exit 0 }
  $old = Join-Path $dir 'package'
  foreach ($path in @($dir,$old)) {
    if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe path' }
  }
  $config = Join-Path $dir '.env'
  $oldStart = Join-Path $old 'windows\start-background.ps1'
  if (!(Test-Path -LiteralPath $oldStart -PathType Leaf)) { throw 'Unsupported legacy install' }
  $worker = Read-WorkerId $config
  $endpoint = Read-ConfigValue $config 'AI_BRIDGE_ENDPOINT'
  $token = Read-ConfigValue $config 'AI_BRIDGE_TOKEN'
  $ep = [uri]$endpoint
  if ($worker -ne $DeviceId -or $token.Length -lt 32 -or $ep.Scheme -ne 'https' -or
      $ep.UserInfo -or $ep.Query -or $ep.Fragment -or $ep.AbsolutePath -notmatch '^/functions/v1/ai-bridge/?$') { throw 'Invalid binding' }
  $version = (Get-Content -LiteralPath (Join-Path $old 'package.json') -Raw | ConvertFrom-Json).version
  New-Item -ItemType Directory -Path $state -Force | Out-Null
  $lock = Join-Path $state 'legacy-migration.lock'
  New-Item -ItemType Directory -Path $lock -ErrorAction Stop | Out-Null
  $ownsLock = $true
  $temp = Join-Path $env:TEMP ('rivastock-bridge-migrate-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $temp | Out-Null
  $archive = Join-Path $temp 'package.tgz'
  $keyFile = Join-Path $temp 'key.pem'
  $verifier = Join-Path $temp 'verify.mjs'
  # On first migration the trust root is HTTPS (same origin as the updater).
  # Subsequent updates use the public key pinned inside the verified package.
  $source = @'
import { createHash, createPublicKey, verify } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
const [origin,current,archive,keyFile]=process.argv.slice(2);
function cmp(a,b){
  if (![a,b].every(v=>/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v))) throw Error();
  const x=a.split('.').map(BigInt),y=b.split('.').map(BigInt);
  for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i]?1:-1;
  return 0;
}
async function get(path,max){
  const url=new URL(path,origin);
  if(url.protocol!=='https:'||url.origin!==origin||url.username||url.password||url.search||url.hash)throw Error();
  const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(120000)});
  if(!r.ok||!r.body||Number(r.headers.get('content-length'))>max)throw Error();
  let size=0;const chunks=[];
  for await(const chunk of r.body){size+=chunk.length;if(size>max)throw Error();chunks.push(Buffer.from(chunk));}
  return Buffer.concat(chunks,size);
}
try{
  const key=createPublicKey(await get('/downloads/rivastock-ai-bridge-public-key.pem',4096));
  const env=JSON.parse(await get('/downloads/rivastock-ai-bridge-manifest.json',65536));
  if(env.schema!==1||key.asymmetricKeyType!=='ed25519'||typeof env.payload!=='string'||typeof env.signature!=='string')throw Error();
  const payload=Buffer.from(env.payload,'base64');
  if(!verify(null,payload,key,Buffer.from(env.signature,'base64')))throw Error();
  const m=JSON.parse(payload);
  if(m.channel!=='stable'||cmp(m.version,current)<=0||cmp(m.minimumNodeVersion,process.versions.node.split('-')[0])>0||
    cmp(m.minimumLauncherVersion,'2.0.0')>0||m.packageUrl!=='/downloads/rivastock-ai-bridge-'+m.version+'.tgz'||
    !Number.isSafeInteger(m.bytes)||m.bytes<1||m.bytes>64*1024*1024||!/^[a-f0-9]{64}$/.test(m.sha256))throw Error();
  const bytes=await get(m.packageUrl,m.bytes);
  if(bytes.length!==m.bytes||createHash('sha256').update(bytes).digest('hex')!==m.sha256)throw Error();
  await writeFile(archive,bytes,{flag:'wx'});
  await writeFile(keyFile,key.export({type:'spki',format:'pem'}),{flag:'wx'});
  console.log(m.version);
}catch{process.exitCode=1;}
'@
  [IO.File]::WriteAllText($verifier,$source,[Text.UTF8Encoding]::new($false))
  $origin = $uri.GetLeftPart([UriPartial]::Authority)
  $target = & $node.Source $verifier $origin $version $archive $keyFile
  if ($LASTEXITCODE -ne 0 -or $target -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid signed package' }
  $entries = @(& $tar.Source -tzf $archive)
  if ($LASTEXITCODE -ne 0 -or !$entries.Count -or ($entries | Where-Object {
    $_ -notmatch '^package/' -or $_ -match '(^|/)\.\.?(/|$)|[\\:<>"|?*]'
  })) { throw 'Unsafe archive' }
  $details = @(& $tar.Source -tvzf $archive)
  if ($LASTEXITCODE -ne 0 -or ($details | Where-Object { $_ -notmatch '^[-d]' })) { throw 'Unsafe archive entry' }
  & $tar.Source -xzf $archive -C $temp
  if ($LASTEXITCODE -ne 0) { throw 'Extraction failed' }
  $package = Join-Path $temp 'package'
  $pkg = Get-Content -LiteralPath (Join-Path $package 'package.json') -Raw | ConvertFrom-Json
  $embedded = Join-Path $package 'windows\trusted-update-key.pem'
  if ($pkg.name -ne 'rivastock-ai-bridge' -or $pkg.version -ne $target -or
      (Get-Content -LiteralPath $embedded -Raw).Trim() -ne (Get-Content -LiteralPath $keyFile -Raw).Trim()) { throw 'Package identity mismatch' }
  Write-Host 'Preparando componentes sin modificar la version instalada...'
  Push-Location $package
  try {
    & $npm.Source ci --include=dev --no-audit --no-fund *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Dependency preparation failed' }
    & $node.Source --import tsx -e "import('./src/providers.ts').catch(()=>process.exit(1))" *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Smoke test failed' }
  } finally { Pop-Location }
  $newConfig = Join-Path $temp 'bridge.env'
  $contents = [regex]::Replace([IO.File]::ReadAllText($config),'(?m)^AI_BRIDGE_UPDATE_MANIFEST_URL=.*(?:\r?\n|$)','')
  [IO.File]::WriteAllText($newConfig,($contents.TrimEnd()+[Environment]::NewLine+"AI_BRIDGE_UPDATE_MANIFEST_URL=$origin/downloads/rivastock-ai-bridge-manifest.json"+[Environment]::NewLine),[Text.UTF8Encoding]::new($false))
  $workerLock = Join-Path $state 'worker.lock'
  $wasRunning = Test-Path -LiteralPath $workerLock
  $deadline = [DateTime]::UtcNow.AddMinutes(5)
  do {
    $reservation = Invoke-BridgeAction $endpoint $token 'worker_update_prepare' $worker
    if ($reservation.data.ready -eq $true) { $prepared = $true; break }
    Write-Host 'Esperando a que termine la tarea activa...'
    Start-Sleep -Seconds 3
  } while ([DateTime]::UtcNow -lt $deadline)
  if (!$prepared) { throw 'Bridge busy' }
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  while ((Test-Path -LiteralPath $workerLock) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Seconds 1 }
  if (Test-Path -LiteralPath $workerLock) { throw 'Legacy worker did not stop' }
  $startTime = [DateTime]::UtcNow
  & $node.Source (Join-Path $package 'windows\bridge-launcher.mjs') install $newConfig
  if ($LASTEXITCODE -ne 0) { throw 'Install failed' }
  $installed = $true
  $deadline = [DateTime]::UtcNow.AddSeconds(90); $connected = $false
  do {
    $statusPath = Join-Path $state 'status.json'
    if (Test-Path -LiteralPath $statusPath) {
      try {
        $status = Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json
        $connected = $status.version -eq $target -and $status.state -eq 'connected' -and
          (Get-Item -LiteralPath $statusPath).LastWriteTimeUtc -ge $startTime
      } catch { $connected = $false }
    }
    if (!$connected) { Start-Sleep -Seconds 2 }
  } while (!$connected -and [DateTime]::UtcNow -lt $deadline)
  if (!$connected) { throw 'Readiness not confirmed' }
  Show-Message 'Bridge actualizado. Se conservaron tus datos y la instalacion anterior.' 'RivaStock' 0 64
} catch {
  if ($installed -and (Test-Path -LiteralPath $launcher)) {
    try { & $node.Source $launcher uninstall --confirm-uninstall *> $null } catch {}
  }
  if ($prepared) {
    try { Invoke-BridgeAction $endpoint $token 'worker_start' $worker | Out-Null } catch {}
    if ($wasRunning -and !(Test-Path -LiteralPath (Join-Path $state 'worker.lock')) -and
        !(Test-Path -LiteralPath (Join-Path $managed 'active.json'))) {
      try {
        $ps = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
        & $ps -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -STA -File $oldStart -InstallStartup *> $null
      } catch {}
    }
  }
  Show-Message 'No se pudo completar la actualizacion. Los archivos anteriores no se reemplazaron. Consulta el estado en RivaStock.' 'RivaStock' 0 16
  exit 1
} finally {
  if ($ownsLock) { Remove-Item -LiteralPath $lock -Force -ErrorAction SilentlyContinue }
  if ($temp -and (Test-Path -LiteralPath $temp)) {
    $resolved = [IO.Path]::GetFullPath($temp)
    $prefix = [IO.Path]::Combine([IO.Path]::GetFullPath($env:TEMP),'rivastock-bridge-migrate-')
    if ($resolved.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -and
        $resolved.Substring($prefix.Length) -match '^[a-f0-9]{32}$') {
      Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}
