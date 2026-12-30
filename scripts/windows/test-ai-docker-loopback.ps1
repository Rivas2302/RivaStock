$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'ai-docker-loopback.psm1') -Force

function Assert-RivaEqual {
  param($Expected, $Actual, [string]$Name)
  if ($Expected -cne $Actual) { throw ('Docker loopback configuration regression: ' + $Name) }
}

$source = '{"debug":true,"default-network-opts":{"bridge":{"com.docker.network.driver.mtu":"1400","com.docker.network.bridge.host_binding_ipv4":"0.0.0.0"}},"features":{"buildkit":true}}'
$result = ConvertTo-RivaLoopbackDaemonConfig -Content $source | ConvertFrom-Json
Assert-RivaEqual -Expected $true -Actual $result.debug -Name 'preserve daemon values'
Assert-RivaEqual -Expected '1400' -Actual $result.'default-network-opts'.bridge.'com.docker.network.driver.mtu' -Name 'preserve bridge options'
Assert-RivaEqual -Expected '127.0.0.1' -Actual $result.'default-network-opts'.bridge.'com.docker.network.bridge.host_binding_ipv4' -Name 'force IPv4 loopback'
Assert-RivaEqual -Expected $true -Actual $result.features.buildkit -Name 'preserve feature flags'

$empty = ConvertTo-RivaLoopbackDaemonConfig -Content '' | ConvertFrom-Json
Assert-RivaEqual -Expected '127.0.0.1' -Actual $empty.'default-network-opts'.bridge.'com.docker.network.bridge.host_binding_ipv4' -Name 'create minimal safe defaults'

foreach ($invalid in @('{', '[]', '"invalid"', '{"default-network-opts":"invalid"}', '{"default-network-opts":{"bridge":[]}}')) {
  $rejected = $false
  try { $null = ConvertTo-RivaLoopbackDaemonConfig -Content $invalid }
  catch { $rejected = $_.Exception.Message -eq 'docker_daemon_config_invalid' }
  if (-not $rejected) { throw ('Docker loopback configuration regression: reject malformed config ' + $invalid) }
}

Write-Output 'Windows Docker loopback configuration checks passed.'
