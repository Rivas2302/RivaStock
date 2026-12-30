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

