param(
  [Parameter(Mandatory = $true)][ValidateSet('install', 'remove')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$LauncherRoot
)

$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
if (!$startup) { throw 'No se encontró la carpeta de inicio.' }
$shortcutPath = Join-Path $startup 'RivaStock AI Bridge.lnk'
$programs = [Environment]::GetFolderPath('Programs')
if (!$programs) { throw 'No se encontró el menú Inicio.' }
$uninstallShortcutPath = Join-Path $programs 'RivaStock AI Bridge - Desinstalar.lnk'
$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
$startScript = Join-Path $LauncherRoot 'launcher\start.vbs'
$uninstallScript = Join-Path $LauncherRoot 'launcher\uninstall.vbs'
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
  if (Test-Path -LiteralPath $uninstallShortcutPath) {
    $existingUninstall = $shell.CreateShortcut($uninstallShortcutPath)
    $ownedUninstall = $existingUninstall.TargetPath -ieq $wscript -and
      $existingUninstall.Arguments.IndexOf($uninstallScript, [StringComparison]::OrdinalIgnoreCase) -ge 0
    [Runtime.InteropServices.Marshal]::ReleaseComObject($existingUninstall) | Out-Null
    if (!$ownedUninstall) { throw 'El acceso de desinstalación existente no pertenece al Bridge reconocido.' }
  }
  if ($Mode -eq 'remove') {
    if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath -Force }
    if (Test-Path -LiteralPath $uninstallShortcutPath) { Remove-Item -LiteralPath $uninstallShortcutPath -Force }
  } else {
    if (!(Test-Path -LiteralPath $startScript -PathType Leaf) -or !(Test-Path -LiteralPath $uninstallScript -PathType Leaf)) {
      throw 'Falta el lanzador o el desinstalador.'
    }
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $wscript
    $shortcut.Arguments = '//B //NoLogo "' + $startScript + '"'
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'RivaStock AI Bridge'
    $shortcut.Save()
    [Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) | Out-Null
    $uninstallShortcut = $shell.CreateShortcut($uninstallShortcutPath)
    $uninstallShortcut.TargetPath = $wscript
    $uninstallShortcut.Arguments = '//B //NoLogo "' + $uninstallScript + '"'
    $uninstallShortcut.WindowStyle = 7
    $uninstallShortcut.Description = 'Desinstalar RivaStock AI Bridge'
    $uninstallShortcut.Save()
    [Runtime.InteropServices.Marshal]::ReleaseComObject($uninstallShortcut) | Out-Null
  }
} finally {
  [Runtime.InteropServices.Marshal]::ReleaseComObject($shell) | Out-Null
}
