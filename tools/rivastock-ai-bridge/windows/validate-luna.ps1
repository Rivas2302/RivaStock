param(
    [string]$OutputDirectory = '',
    [switch]$IncludeMemory
)

$ErrorActionPreference = 'Stop'
$bridgeRoot = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $bridgeRoot 'test\semantic-eval\validate-real.mjs'
if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path $env:USERPROFILE '.rivastock-ai-bridge\validation'
}
$OutputDirectory = [System.IO.Path]::GetFullPath($OutputDirectory)
& node $runner --output-directory $OutputDirectory
$semanticExit = $LASTEXITCODE
if (-not $IncludeMemory -or $semanticExit -eq 2) { exit $semanticExit }

$memoryOutput = Join-Path $OutputDirectory 'memory'
Push-Location $bridgeRoot
try {
    & node --import tsx test\memory-eval\eval.ts --offline-models --output-directory $memoryOutput
    $memoryExit = $LASTEXITCODE
} finally {
    Pop-Location
}
if ($semanticExit -ne 0) { exit $semanticExit }
exit $memoryExit
