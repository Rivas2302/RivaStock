Set-StrictMode -Version Latest

function Initialize-RivaDockerWindowsEnvironment {
  # The validation runner filters credentials. Docker Desktop still needs the
  # Windows known-folder environment when it is started by a child process.
  $systemRoot = [Environment]::GetEnvironmentVariable('SystemRoot', 'Process')
  if (-not [string]::IsNullOrWhiteSpace($systemRoot)) {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable('WINDIR', 'Process'))) {
      [Environment]::SetEnvironmentVariable('WINDIR', $systemRoot, 'Process')
    }
    if ($systemRoot -match '^[A-Za-z]:\\' -and [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable('SystemDrive', 'Process'))) {
      [Environment]::SetEnvironmentVariable('SystemDrive', $systemRoot.Substring(0, 2), 'Process')
    }
  }
  try {
    $common = [Environment]::GetFolderPath([System.Environment+SpecialFolder]::CommonApplicationData)
  } catch { $common = $null }
  if ([string]::IsNullOrWhiteSpace($common) -or -not [IO.Directory]::Exists($common)) {
    # Windows PowerShell 5.1 may return an empty known folder when the parent
    # launcher has already removed ProgramData. Read the registered location.
    $common = [Environment]::GetEnvironmentVariable('ProgramData', 'Machine')
    if ([string]::IsNullOrWhiteSpace($common)) {
      try {
        $common = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders' -Name 'Common AppData' -ErrorAction Stop).'Common AppData'
      } catch { $common = $null }
    }
    if (-not [string]::IsNullOrWhiteSpace($common)) { $common = [Environment]::ExpandEnvironmentVariables($common) }
  }
  if ([string]::IsNullOrWhiteSpace($common) -or -not [IO.Directory]::Exists($common)) {
    throw 'windows_programdata_unavailable'
  }
  foreach ($name in @('ProgramData', 'ALLUSERSPROFILE')) {
    $value = [Environment]::GetEnvironmentVariable($name, 'Process')
    if ([string]::IsNullOrWhiteSpace($value)) {
      [Environment]::SetEnvironmentVariable($name, $common, 'Process')
    } elseif (-not [IO.Directory]::Exists($value)) { throw 'windows_programdata_unavailable' }
  }
}

function Get-RivaJsonPropertyValue {
  param([Parameter(Mandatory)][AllowNull()]$Target, [Parameter(Mandatory)][string]$Name)
  if ($null -eq $Target) { return $null }
  if ($Target -is [System.Collections.IDictionary]) {
    if ($Target.Contains($Name)) {
      $value = $Target[$Name]
      if ($value -is [array]) { return ,$value }
      return $value
    }
    return $null
  }
  $property = $Target.PSObject.Properties[$Name]
  if ($null -ne $property) {
    $value = $property.Value
    if ($value -is [array]) { return ,$value }
    return $value
  }
  return $null
}

function Set-RivaJsonProperty {
  param([Parameter(Mandatory)]$Target, [Parameter(Mandatory)][string]$Name, [Parameter(Mandatory)]$Value)
  if ($Target -is [System.Collections.IDictionary]) {
    $Target[$Name] = $Value
    return
  }
  $property = $Target.PSObject.Properties[$Name]
  if ($null -ne $property) { $property.Value = $Value }
  else { $Target | Add-Member -MemberType NoteProperty -Name $Name -Value $Value }
}

function ConvertTo-RivaLoopbackDaemonConfig {
  param([AllowNull()][string]$Content)
  if ([string]::IsNullOrWhiteSpace($Content)) { $config = [pscustomobject]@{} }
  else {
    try { $config = ConvertFrom-Json -InputObject $Content -ErrorAction Stop }
    catch { throw 'docker_daemon_config_invalid' }
  }
  if ($null -eq $config -or $config -is [string] -or $config -is [ValueType] -or $config -is [array]) {
    throw 'docker_daemon_config_invalid'
  }
  $networkOptions = Get-RivaJsonPropertyValue -Target $config -Name 'default-network-opts'
  if ($null -eq $networkOptions) { $networkOptions = [pscustomobject]@{} }
  if ($networkOptions -is [string] -or $networkOptions -is [ValueType] -or $networkOptions -is [array]) {
    throw 'docker_daemon_config_invalid'
  }
  $bridge = Get-RivaJsonPropertyValue -Target $networkOptions -Name 'bridge'
  if ($null -eq $bridge) { $bridge = [pscustomobject]@{} }
  if ($bridge -is [string] -or $bridge -is [ValueType] -or $bridge -is [array]) {
    throw 'docker_daemon_config_invalid'
  }
  Set-RivaJsonProperty -Target $bridge -Name 'com.docker.network.bridge.host_binding_ipv4' -Value '127.0.0.1'
  Set-RivaJsonProperty -Target $networkOptions -Name 'bridge' -Value $bridge
  Set-RivaJsonProperty -Target $config -Name 'default-network-opts' -Value $networkOptions
  return ConvertTo-Json -InputObject $config -Depth 100
}

function Write-RivaUtf8Atomic {
  param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Content)
  $temporary = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
  $encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($temporary, $Content, $encoding)
  if (Test-Path -LiteralPath $Path -PathType Leaf) {
    [System.IO.File]::Replace($temporary, $Path, [NullString]::Value)
  } else {
    [System.IO.File]::Move($temporary, $Path)
  }
}

function Get-RivaTextSha256 {
  param([Parameter(Mandatory)][string]$Content)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($Content)
    return ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '')
  } finally { $sha.Dispose() }
}

function Get-RivaDaemonConfigPath {
  $home = [Environment]::GetFolderPath('UserProfile')
  if ([string]::IsNullOrWhiteSpace($home)) { throw 'docker_home_unavailable' }
  return Join-Path $home '.docker\daemon.json'
}

function Get-RivaRunningContainerIds {
  param([Parameter(Mandatory)][string]$Docker)
  $ids = & $Docker ps --quiet --no-trunc 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'docker_container_inventory_failed' }
  return @($ids | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
}

function Get-RivaRestartRiskContainerIds {
  param([Parameter(Mandatory)][string]$Docker)
  $ids = & $Docker ps --all --quiet --no-trunc 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'docker_container_inventory_failed' }
  $risk = @()
  foreach ($id in @($ids | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })) {
    $policy = & $Docker inspect $id --format '{{.HostConfig.RestartPolicy.Name}}' 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'docker_container_inventory_failed' }
    if (($policy -join '').Trim() -and ($policy -join '').Trim() -ne 'no') { $risk += $id }
  }
  return $risk
}

function Assert-RivaDockerDesktopRestartSafe {
  param([Parameter(Mandatory)][string]$Docker)
  if (@(Get-RivaRunningContainerIds -Docker $Docker).Count -gt 0) {
    throw 'docker_restart_would_interrupt_running_containers'
  }
  if (@(Get-RivaRestartRiskContainerIds -Docker $Docker).Count -gt 0) {
    throw 'docker_restart_could_restart_existing_containers'
  }
}

function Test-RivaLoopbackNetworkDefault {
  param([Parameter(Mandatory)][string]$Docker)
  $name = 'riva-ai-bind-probe-' + [guid]::NewGuid().ToString('N')
  $created = $false
  try {
    $null = & $Docker network create --driver bridge --label 'riva.ai.bind-probe=1' $name 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'docker_binding_probe_create_failed' }
    $created = $true
    $raw = & $Docker network inspect $name --format '{{json .Options}}' 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'docker_binding_probe_inspect_failed' }
    try { $options = ConvertFrom-Json -InputObject ($raw -join '') -ErrorAction Stop }
    catch { throw 'docker_binding_probe_inspect_failed' }
    $hostBinding = Get-RivaJsonPropertyValue -Target $options -Name 'com.docker.network.bridge.host_binding_ipv4'
    return $hostBinding -ceq '127.0.0.1'
  } finally {
    if ($created) {
      $null = & $Docker network rm $name 2>$null
      if ($LASTEXITCODE -ne 0) { throw 'docker_binding_probe_cleanup_failed' }
    }
  }
}

function Invoke-RivaDockerDesktopRestart {
  param([Parameter(Mandatory)][string]$Docker)
  $null = & $Docker desktop restart --timeout 120 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'docker_desktop_restart_failed' }
  for ($attempt = 0; $attempt -lt 90; $attempt++) {
    $os = & $Docker info --format '{{.OSType}}' 2>$null
    if ($LASTEXITCODE -eq 0 -and ($os -join '').Trim() -eq 'linux') { return }
    Start-Sleep -Seconds 2
  }
  throw 'docker_desktop_restart_timeout'
}

# Docker Desktop rewrites daemon.json when it restarts. Compare JSON values
# by exact key, type and array order, ignoring only formatting/object order.
function ConvertTo-RivaCanonicalJson {
  param([AllowNull()]$Value)
  if ($null -eq $Value) { return 'null' }
  if ($Value -is [array]) {
    $parts = @()
    foreach ($item in $Value) { $parts += (ConvertTo-RivaCanonicalJson -Value $item) }
    return '[' + ($parts -join ',') + ']'
  }
  if ($Value -is [pscustomobject]) {
    [string[]]$names = @($Value.PSObject.Properties.Name)
    [Array]::Sort($names, [StringComparer]::Ordinal)
    $parts = @()
    foreach ($name in $names) {
      $key = ConvertTo-Json -InputObject $name -Compress
      $child = ConvertTo-RivaCanonicalJson -Value $Value.PSObject.Properties[$name].Value
      $parts += ($key + ':' + $child)
    }
    return '{' + ($parts -join ',') + '}'
  }
  return ConvertTo-Json -InputObject $Value -Compress
}

function Test-RivaNormalizedTemporaryConfig {
  param([Parameter(Mandatory)]$Journal, [Parameter(Mandatory)][string]$CurrentPath)
  try {
    $originalText = ''
    if ($Journal.had_file) {
      [byte[]]$bytes = [Convert]::FromBase64String($Journal.original_base64)
      $sha = [Security.Cryptography.SHA256]::Create()
      try { $hash = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '') }
      finally { $sha.Dispose() }
      if ($hash -ne $Journal.original_sha256) { return $false }
      $stream = [IO.MemoryStream]::new($bytes)
      $reader = [IO.StreamReader]::new($stream, $true)
      try { $originalText = $reader.ReadToEnd() } finally { $reader.Dispose() }
    }
    $expectedText = ConvertTo-RivaLoopbackDaemonConfig -Content $originalText
    if ((Get-RivaTextSha256 -Content $expectedText) -ne $Journal.temporary_sha256) { return $false }
    $expected = ConvertFrom-Json -InputObject $expectedText -ErrorAction Stop
    $current = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($CurrentPath)) -ErrorAction Stop
    if ($current -isnot [pscustomobject]) { return $false }
    return (ConvertTo-RivaCanonicalJson -Value $expected) -ceq (ConvertTo-RivaCanonicalJson -Value $current)
  } catch { return $false }
}

function Restore-RivaDockerConfigFromJournal {
  param([Parameter(Mandatory)][string]$JournalPath)
  if (-not (Test-Path -LiteralPath $JournalPath -PathType Leaf)) { return $false }
  try { $journal = Get-Content -LiteralPath $JournalPath -Raw | ConvertFrom-Json -ErrorAction Stop }
  catch { throw 'docker_recovery_journal_invalid' }
  $expectedPath = Get-RivaDaemonConfigPath
  if ($journal.schema -ne 1 -or $journal.path -ne $expectedPath -or
    ($journal.had_file -isnot [bool]) -or ($journal.had_file -and $journal.original_base64 -notmatch '^[A-Za-z0-9+/]*={0,2}$') -or
    $journal.temporary_sha256 -notmatch '^[A-Fa-f0-9]{64}$') {
    throw 'docker_recovery_journal_invalid'
  }
  if (Test-Path -LiteralPath $expectedPath -PathType Leaf) {
    $currentHash = (Get-FileHash -LiteralPath $expectedPath -Algorithm SHA256).Hash
    if ($currentHash -ne $journal.temporary_sha256 -and
      (-not $journal.had_file -or $currentHash -ne $journal.original_sha256) -and
      -not (Test-RivaNormalizedTemporaryConfig -Journal $journal -CurrentPath $expectedPath)) {
      throw 'docker_recovery_config_changed'
    }
  } elseif ($journal.had_file) { throw 'docker_recovery_config_missing' }
  if ($journal.had_file) {
    $bytes = [Convert]::FromBase64String($journal.original_base64)
    $temporary = $expectedPath + '.' + [guid]::NewGuid().ToString('N') + '.restore'
    [System.IO.File]::WriteAllBytes($temporary, $bytes)
    if (Test-Path -LiteralPath $expectedPath -PathType Leaf) { [System.IO.File]::Replace($temporary, $expectedPath, [NullString]::Value) }
    else { [System.IO.File]::Move($temporary, $expectedPath) }
  } elseif (Test-Path -LiteralPath $expectedPath -PathType Leaf) {
    Remove-Item -LiteralPath $expectedPath -Force
  }
  return $true
}

function Enter-RivaDockerLoopbackDefaults {
  param([Parameter(Mandatory)][string]$Docker)
  Initialize-RivaDockerWindowsEnvironment
  if (-not [string]::IsNullOrWhiteSpace($env:DOCKER_HOST) -and $env:DOCKER_HOST -notmatch '^npipe://') {
    throw 'docker_context_not_local'
  }
  $endpoint = & $Docker context inspect --format '{{.Endpoints.docker.Host}}' 2>$null
  if ($LASTEXITCODE -ne 0 -or ($endpoint -join '').Trim() -notmatch '^npipe://') {
    throw 'docker_context_not_local'
  }
  $os = & $Docker info --format '{{.OSType}}' 2>$null
  if ($LASTEXITCODE -ne 0 -or ($os -join '').Trim() -ne 'linux') { throw 'docker_linux_containers_required' }
  $journalDirectory = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'RivaStock-AI-Validation'
  $null = New-Item -ItemType Directory -Path $journalDirectory -Force
  $journalPath = Join-Path $journalDirectory 'docker-loopback-recovery.json'
  $mutex = New-Object System.Threading.Mutex($false, 'Local\RivaStock-AI-DockerLoopback')
  $locked = $false
  $keepLock = $false
  try {
    try { $locked = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'docker_loopback_setup_in_progress' }
    if (Test-Path -LiteralPath $journalPath -PathType Leaf) {
      Assert-RivaDockerDesktopRestartSafe -Docker $Docker
      $restored = Restore-RivaDockerConfigFromJournal -JournalPath $journalPath
      if ($restored) {
        Invoke-RivaDockerDesktopRestart -Docker $Docker
        Remove-Item -LiteralPath $journalPath -Force
      }
    }
    if (Test-RivaLoopbackNetworkDefault -Docker $Docker) {
      return [pscustomobject]@{ managed = $false; journal = $journalPath }
    }
    Assert-RivaDockerDesktopRestartSafe -Docker $Docker
    $configPath = Get-RivaDaemonConfigPath
    $hadFile = Test-Path -LiteralPath $configPath -PathType Leaf
    $originalBytes = if ($hadFile) { [System.IO.File]::ReadAllBytes($configPath) } else { [byte[]]@() }
    $originalText = if ($hadFile) { [System.IO.File]::ReadAllText($configPath) } else { '' }
    $updated = ConvertTo-RivaLoopbackDaemonConfig -Content $originalText
    $originalHash = if ($hadFile) { (Get-FileHash -LiteralPath $configPath -Algorithm SHA256).Hash } else { $null }
    $temporaryHash = Get-RivaTextSha256 -Content $updated
    $journal = [pscustomobject]@{ schema = 1; path = $configPath; had_file = [bool]$hadFile;
      original_base64 = [Convert]::ToBase64String($originalBytes);
      original_sha256 = $originalHash; temporary_sha256 = $temporaryHash }
    Write-RivaUtf8Atomic -Path $journalPath -Content (ConvertTo-Json -InputObject $journal -Depth 4 -Compress)
    try {
      $null = New-Item -ItemType Directory -Path (Split-Path -Parent $configPath) -Force
      Write-RivaUtf8Atomic -Path $configPath -Content $updated
      Invoke-RivaDockerDesktopRestart -Docker $Docker
      if (-not (Test-RivaLoopbackNetworkDefault -Docker $Docker)) { throw 'docker_loopback_default_not_effective' }
      $keepLock = $true
      return [pscustomobject]@{ managed = $true; journal = $journalPath; mutex = $mutex }
    } catch {
      try {
        $null = Restore-RivaDockerConfigFromJournal -JournalPath $journalPath
      } catch { throw 'docker_loopback_setup_recovery_required' }
      try { Invoke-RivaDockerDesktopRestart -Docker $Docker } catch {
        if (Test-Path -LiteralPath $journalPath -PathType Leaf) { Remove-Item -LiteralPath $journalPath -Force }
        throw 'docker_desktop_restart_failed_config_restored'
      }
      Remove-Item -LiteralPath $journalPath -Force
      throw 'docker_loopback_setup_failed'
    }
  } finally {
    if ($locked -and -not $keepLock) {
      $mutex.ReleaseMutex()
      $mutex.Dispose()
    }
  }
}

function Exit-RivaDockerLoopbackDefaults {
  param([Parameter(Mandatory)][string]$Docker, [Parameter(Mandatory)]$State)
  if (-not $State.managed) { return 'unchanged' }
  try {
    $null = Restore-RivaDockerConfigFromJournal -JournalPath $State.journal
    $running = @(Get-RivaRunningContainerIds -Docker $Docker)
    $restartRisk = @(Get-RivaRestartRiskContainerIds -Docker $Docker)
    if ($running.Count -gt 0 -or $restartRisk.Count -gt 0) {
      Remove-Item -LiteralPath $State.journal -Force
      return 'restored_on_disk_runtime_loopback_until_next_restart'
    }
    try {
      Invoke-RivaDockerDesktopRestart -Docker $Docker
      Remove-Item -LiteralPath $State.journal -Force
      return 'restored'
    } catch {
      if (Test-Path -LiteralPath $State.journal -PathType Leaf) { Remove-Item -LiteralPath $State.journal -Force }
      return 'restored_on_disk_runtime_loopback_until_next_restart'
    }
  } finally {
    if ($State.mutex) {
      try { $State.mutex.ReleaseMutex() } catch { }
      $State.mutex.Dispose()
    }
  }
}

Export-ModuleMember -Function Initialize-RivaDockerWindowsEnvironment, ConvertTo-RivaLoopbackDaemonConfig, Enter-RivaDockerLoopbackDefaults, Exit-RivaDockerLoopbackDefaults
