Option Explicit
If WScript.Arguments.Count <> 2 Then WScript.Quit 2
Dim shell, executable, script, command, result
executable = WScript.Arguments(0)
script = WScript.Arguments(1)
If InStr(executable, Chr(34)) Or InStr(script, Chr(34)) Then WScript.Quit 2
Set shell = CreateObject("WScript.Shell")
command = Chr(34) & executable & Chr(34) & " -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File " & Chr(34) & script & Chr(34)
result = shell.Run(command, 0, True)
WScript.Quit result
