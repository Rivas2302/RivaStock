$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'ai-docker-loopback.psm1') -Force

function Assert-RivaEqual {
  param($Expected, $Actual, [string]$Name)
  if ($Expected -cne $Actual) { throw ('Docker loopback configuration regression: ' + $Name) }
}

# Simulate the older launcher's filtered process environment without changing
# Windows settings or Docker files. Restore this test process's values afterwards.
$savedEnvironment = @{}
foreach ($name in @('ProgramData', 'ALLUSERSPROFILE', 'SystemDrive', 'WINDIR')) {
  $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
  foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
  Initialize-RivaDockerWindowsEnvironment
  Assert-RivaEqual -Expected $true -Actual ([IO.Directory]::Exists($env:ProgramData)) -Name 'restore existing ProgramData in child process'
  Assert-RivaEqual -Expected $env:ProgramData -Actual $env:ALLUSERSPROFILE -Name 'restore ALLUSERSPROFILE in child process'
  $env:ProgramData = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
  $rejected = $false
  try { Initialize-RivaDockerWindowsEnvironment } catch { $rejected = $_.Exception.Message -eq 'windows_programdata_unavailable' }
  Assert-RivaEqual -Expected $true -Actual $rejected -Name 'reject missing ProgramData directory'
} finally {
  foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process') }
}

Write-Output 'Windows Docker environment checks passed.'
