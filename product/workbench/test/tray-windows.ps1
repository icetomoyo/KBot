# Run in an interactive Windows desktop. Pass the built KBot.exe to test distribution.
param([string]$Executable)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class TrayTest {
  [DllImport("user32", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, IntPtr title);
  [DllImport("user32")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32")] public static extern bool PostMessage(IntPtr window, uint msg, UIntPtr id, IntPtr data);
  [DllImport("user32")] public static extern bool LockSetForegroundWindow(uint code);
  [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32", CharSet=CharSet.Unicode)] public static extern IntPtr CreateWindowEx(uint ex, string cls, string title,uint style,int x,int y,int width,int height,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr data);
  [DllImport("user32")] public static extern bool DestroyWindow(IntPtr window);
  [DllImport("user32")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32")] public static extern bool SetPhysicalCursorPos(int x,int y);
  [DllImport("user32")] public static extern IntPtr WindowFromPoint(long xy);
  [DllImport("user32")] public static extern void mouse_event(uint flags,int dx,int dy,uint data,UIntPtr info);
}
'@
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$profileDir = Join-Path ([IO.Path]::GetTempPath()) ('kbot-tray-' + [guid]::NewGuid())
$start = @{ WindowStyle = 'Hidden'; PassThru = $true }
if (!$Executable) {
  $Executable = (Resolve-Path (Join-Path $project '../../node_modules/electron/dist/electron.exe')).Path
  $start.ArgumentList = '"{0}"' -f $project
}
$previousHome = $env:KBOT_WORKBENCH_HOME
$foreground = [IntPtr]::Zero
try {
  $env:KBOT_WORKBENCH_HOME = $profileDir
  $desktop = Start-Process -FilePath $Executable @start
  $ui = [Windows.Automation.AutomationElement]
  $owned = [Windows.Automation.PropertyCondition]::new($ui::ProcessIdProperty, $desktop.Id)
  $quitName = [Windows.Automation.PropertyCondition]::new($ui::NameProperty, '退出 KBot')
  $deadline = (Get-Date).AddSeconds(15)
  do {
    $icon = [IntPtr]::Zero
    do {
      $icon = [TrayTest]::FindWindowEx([IntPtr]::Zero, $icon, 'Electron_NotifyIconHostWindow', [IntPtr]::Zero)
      $processId = [uint32]0
      [void][TrayTest]::GetWindowThreadProcessId($icon, [ref]$processId)
    } while ($icon -ne [IntPtr]::Zero -and $processId -ne $desktop.Id)
    $hostProcess = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($desktop.Id)" |
      Where-Object { $_.CommandLine -match 'host\.mjs' } | Select-Object -First 1
    if ($icon -ne [IntPtr]::Zero -and $hostProcess) { break }
    Start-Sleep -Milliseconds 100
  } while ((Get-Date) -lt $deadline)
  if ($icon -eq [IntPtr]::Zero -or !$hostProcess) { throw 'The isolated tray and Host did not start.' }
  $hostHandle = Get-Process -Id $hostProcess.ProcessId
  # Closing the workbench window exercises its normal hide-to-tray path.
  $mainWindow = [IntPtr]::Zero
  $deadline = (Get-Date).AddSeconds(8)
  do {
    $mainWindow = [TrayTest]::FindWindowEx([IntPtr]::Zero,$mainWindow,'Chrome_WidgetWin_1',[IntPtr]::Zero)
    $processId = [uint32]0
    [void][TrayTest]::GetWindowThreadProcessId($mainWindow,[ref]$processId)
    if ($mainWindow -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 100 }
  } while ($processId -ne $desktop.Id -and (Get-Date) -lt $deadline)
  if ($processId -ne $desktop.Id) { throw 'Workbench window unavailable.' }
  [void][TrayTest]::PostMessage($mainWindow,0x10,[UIntPtr]::Zero,[IntPtr]::Zero)
  Start-Sleep -Milliseconds 150
  [void][TrayTest]::SetThreadDpiAwarenessContext([IntPtr](-4))
  $foreground = [TrayTest]::CreateWindowEx(8,'BUTTON','KBot tray regression',[uint32]0x90800000L,
    100,100,190,65,[IntPtr]::Zero,[IntPtr]::Zero,[IntPtr]::Zero,[IntPtr]::Zero)
  $point = [Windows.Forms.Cursor]::Position
  if ([TrayTest]::WindowFromPoint(([long]132 -shl 32) -bor 150) -ne $foreground) { throw 'Test focus target obscured.' }
  [void][TrayTest]::SetPhysicalCursorPos(150,132)
  [TrayTest]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  [TrayTest]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  for ($i=0; $i -lt 30 -and [TrayTest]::GetForegroundWindow() -ne $foreground; $i++) {
    [Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 20
  }
  [Windows.Forms.Cursor]::Position = $point
  if ([TrayTest]::GetForegroundWindow() -ne $foreground -or ![TrayTest]::LockSetForegroundWindow(1)) {
    throw 'Cannot establish the foreground lock on this desktop.'
  }
  # Electron 45 Windows NotifyIconHost: WM_APP+1, first tray ID 3, WM_RBUTTONDOWN.
  [void][TrayTest]::PostMessage($icon, 0x8001, [UIntPtr]3, [IntPtr]0x204)
  $deadline = (Get-Date).AddSeconds(5)
  do {
    [Windows.Forms.Application]::DoEvents()
    foreach ($window in $ui::RootElement.FindAll('Children', $owned)) {
      $item = $window.FindFirst('Descendants', $quitName)
      if ($item -and !$item.Current.IsOffscreen) { break }
    }
    if ($item -and !$item.Current.IsOffscreen) { break }
    Start-Sleep -Milliseconds 50
  } while ((Get-Date) -lt $deadline)
  if (!$item -or $item.Current.IsOffscreen) { throw 'No visible Quit menu item after tray right-click.' }
  [void][TrayTest]::LockSetForegroundWindow(2)
  $item.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  if (!$desktop.WaitForExit(8000) -or $desktop.ExitCode -ne 0 -or !$hostHandle.WaitForExit(8000)) {
    throw 'Quit did not shut down the desktop and Host cleanly.'
  }
  'PASS: right-click with foreground locked, native Quit, desktop and Host exited.'
} finally {
  [void][TrayTest]::LockSetForegroundWindow(2)
  if ($foreground -ne [IntPtr]::Zero) { [void][TrayTest]::DestroyWindow($foreground) }
  $env:KBOT_WORKBENCH_HOME = $previousHome
  if ($desktop -and !$desktop.HasExited) { $desktop.Kill() }
}
