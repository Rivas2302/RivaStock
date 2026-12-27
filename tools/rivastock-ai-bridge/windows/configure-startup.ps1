param(
  [Parameter(Mandatory = $true)][ValidateSet('install', 'remove')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$LauncherRoot
)

$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
if (!$startup) { throw 'No se encontró la carpeta de inicio.' }
$shortcutPath = Join-Path $startup 'RivaStock AI Bridge.lnk'
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
$startScript = Join-Path $LauncherRoot 'launcher\start.vbs'
$shell = New-Object -ComObject WScript.Shell
try {
  if (Test-Path -LiteralPath $shortcutPath) {
    $existing = $shell.CreateShortcut($shortcutPath)
    $owned = $existing.TargetPath -ieq $wscript -and
      ($existing.Arguments -match '(?i)start-background\.vbs' -or
       $existing.Arguments -match '(?i)RivaStock\\AI-Bridge\\launcher\\start\.vbs')
    if (!$owned) { throw 'El acceso de inicio existente no pertenece al Bridge reconocido.' }
    [Runtime.InteropServices.Marshal]::ReleaseComObject($existing) | Out-Null
  }
  if ($Mode -eq 'remove') {
    if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath -Force }
  } else {
    if (!(Test-Path -LiteralPath $startScript -PathType Leaf)) { throw 'Falta el lanzador.' }
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $wscript
    $shortcut.Arguments = '//B //NoLogo "' + $startScript + '"'
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'RivaStock AI Bridge'
    $shortcut.Save()
    [Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) | Out-Null
  }
} finally {
  [Runtime.InteropServices.Marshal]::ReleaseComObject($shell) | Out-Null
}
