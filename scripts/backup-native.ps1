[CmdletBinding()]
param([string] $ProjectRef = 'nkfqhuqrgrpfufdymkcr')

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$linkedFile = Join-Path $root 'supabase\.temp\project-ref'
$poolerFile = Join-Path $root 'supabase\.temp\pooler-url'
if ($ProjectRef -notmatch '^[a-z0-9]{20}$' -or
    -not (Test-Path -LiteralPath $linkedFile) -or
    (Get-Content -LiteralPath $linkedFile -Raw).Trim() -ne $ProjectRef -or
    -not (Test-Path -LiteralPath $poolerFile)) {
  throw 'El proyecto vinculado no coincide con el proyecto solicitado.'
}
$pooler = [Uri](Get-Content -LiteralPath $poolerFile -Raw).Trim()
$user = [Uri]::UnescapeDataString($pooler.UserInfo.Split(':')[0])
if ($pooler.Scheme -notin @('postgres','postgresql') -or
    $pooler.Port -ne 5432 -or
    $pooler.AbsolutePath -ne '/postgres' -or
    $pooler.Host -notmatch '^[a-z0-9.-]+\.pooler\.supabase\.com$' -or
    $user -ne ('postgres.' + $ProjectRef)) {
  throw 'Se requiere la conexión de sesión del proyecto vinculado.'
}
$previousUrl = [Environment]::GetEnvironmentVariable('RIVASTOCK_BACKUP_DATABASE_URL', 'Process')
$previousRef = [Environment]::GetEnvironmentVariable('SUPABASE_PROJECT_REF', 'Process')
$pointer = [IntPtr]::Zero
$secure = $null
$pushed = $false
try {
  if (-not $previousUrl) {
    $secure = Read-Host 'Contraseña de PostgreSQL de Supabase (entrada oculta)' -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    if ([string]::IsNullOrEmpty($password)) { throw 'Falta la contraseña de PostgreSQL.' }
    $url = 'postgresql://' + [Uri]::EscapeDataString($user) + ':' +
      [Uri]::EscapeDataString($password) + '@' + $pooler.Host + ':5432/postgres?sslmode=require'
    [Environment]::SetEnvironmentVariable('RIVASTOCK_BACKUP_DATABASE_URL', $url, 'Process')
    $password = $null
    $url = $null
  }
  [Environment]::SetEnvironmentVariable('SUPABASE_PROJECT_REF', $ProjectRef, 'Process')
  Push-Location -LiteralPath $root
  $pushed = $true
  & (Get-Command npm.cmd -ErrorAction Stop).Source run backup:db -- --with-storage
  if ($LASTEXITCODE -ne 0) { throw 'El respaldo no quedó verificado.' }
} finally {
  if ($pushed) { Pop-Location }
  [Environment]::SetEnvironmentVariable('RIVASTOCK_BACKUP_DATABASE_URL', $previousUrl, 'Process')
  [Environment]::SetEnvironmentVariable('SUPABASE_PROJECT_REF', $previousRef, 'Process')
  if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
  if ($secure) { $secure.Dispose() }
}
