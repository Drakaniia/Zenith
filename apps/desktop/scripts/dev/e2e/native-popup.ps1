# Operate only on a native popup of run.ps1's isolated CDP host. Trusted chrome uses HMENU;
# tab context menus can instead be Chromium Views widgets. No global input or desktop-wide UIA.
param([Parameter(Mandatory)][string]$Label, [Parameter(Mandatory)][int]$Port, [switch]$Dismiss, [switch]$Cef)
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
function Trace-Popup([string]$phase) { if ($Cef) { [Console]::Out.WriteLine("[$($clock.ElapsedMilliseconds) ms] $phase") } }
Trace-Popup "checking isolated CDP listener on port $Port"
$instance = Get-Process -Id ([int](Get-Content (Join-Path $env:TEMP 'zenith-dev\test-instance.pid')))
if ($instance.ProcessName -ne 'zenith' -or
    -not (Get-NetTCPConnection -State Listen -LocalPort $Port -OwningProcess $instance.Id -ErrorAction SilentlyContinue)) {
  throw "Test PID $($instance.Id) is not the Zenith CDP listener on port $Port"
}

Trace-Popup "verified PID $($instance.Id); compiling HWND helper"
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class ZenithPopup {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr wparam, IntPtr lparam, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr wparam, IntPtr lparam);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMenuString(IntPtr menu, int row, StringBuilder text, int length, uint flags);
  [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr menu, int row, uint flags);
  const uint ByPosition = 0x400, Highlight = 0x80;

  public static IntPtr Find(uint pid) {
    IntPtr h = IntPtr.Zero, popup = IntPtr.Zero;
    while ((h = FindWindowEx(IntPtr.Zero, h, "#32768", null)) != IntPtr.Zero) {
      uint owner; GetWindowThreadProcessId(h, out owner);
      if (owner != pid || !IsWindowVisible(h)) continue;
      if (popup != IntPtr.Zero) throw new InvalidOperationException("Multiple visible test popups; refusing ambiguous input");
      popup = h;
    }
    return popup;
  }

  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder cls, int length);
  [DllImport("user32.dll")] static extern uint GetWindowLong(IntPtr h, int index);
  public static IntPtr FindViews(uint pid) {
    IntPtr h = IntPtr.Zero, popup = IntPtr.Zero;
    while ((h = FindWindowEx(IntPtr.Zero, h, null, null)) != IntPtr.Zero) {
      uint owner; GetWindowThreadProcessId(h, out owner);
      if (owner != pid || !IsWindowVisible(h) || (GetWindowLong(h, -16 /* GWL_STYLE */) & 0x80000000 /* WS_POPUP */) == 0) continue;
      var cls = new StringBuilder(128); GetClassName(h, cls, cls.Capacity);
      if (!cls.ToString().StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal)) continue;
      if (popup != IntPtr.Zero) throw new InvalidOperationException("Multiple visible CEF popups; refusing ambiguous input");
      popup = h;
    }
    return popup;
  }

  public static void EscapeViews(uint pid, IntPtr popup) {
    if (FindViews(pid) == popup) PostMessage(popup, 0x0100, (IntPtr)0x1B, (IntPtr)1);
  }

  static IntPtr Send(IntPtr popup, uint message, int value) {
    IntPtr result;
    if (SendMessageTimeout(popup, message, (IntPtr)value, IntPtr.Zero, 2 /* SMTO_ABORTIFHUNG */, 1000, out result) == IntPtr.Zero)
      throw new InvalidOperationException("Native test popup did not respond");
    return result;
  }

  public static void Key(uint pid, IntPtr popup, int vk) {
    if (Find(pid) != popup || !PostMessage(popup, 0x0100 /* WM_KEYDOWN */, (IntPtr)vk, (IntPtr)1))
      throw new InvalidOperationException("Test popup changed before key input");
  }

  public static void Choose(uint pid, IntPtr popup, string label, bool dismiss) {
    if (Find(pid) != popup) throw new InvalidOperationException("Test popup changed before reading labels");
    IntPtr menu = Send(popup, 0x01E1 /* MN_GETHMENU */, 0);
    int row = -1, count = GetMenuItemCount(menu);
    var names = new List<string>();
    for (int i = 0; i < count; i++) {
      var text = new StringBuilder(512);
      GetMenuString(menu, i, text, text.Capacity, ByPosition);
      string name = text.ToString().Split('\t')[0].Replace("&&", "&");
      names.Add(name);
      if (name != label) continue;
      if (row >= 0) throw new InvalidOperationException("Ambiguous popup label: " + label);
      row = i;
    }
    if (row < 0) throw new InvalidOperationException("Missing '" + label + "' in native popup: " + String.Join(", ", names));
    if ((GetMenuState(menu, row, ByPosition) & 0x813 /* separator | submenu | disabled | grayed */) != 0)
      throw new InvalidOperationException("Not an enabled command: " + label);
    if (dismiss) { Key(pid, popup, 0x1B); return; }
    if (Find(pid) != popup || Send(popup, 0x01E1, 0) != menu) throw new InvalidOperationException("Test popup changed before selection");
    Send(popup, 0x01E5 /* MN_SELECTITEM */, row);
    if ((GetMenuState(menu, row, ByPosition) & Highlight) == 0) throw new InvalidOperationException("Native row was not highlighted: " + label);
    Key(pid, popup, 0x0D /* VK_RETURN */);
  }
}
'@

# Inspect UIA only beneath the identified Chromium popup HWND, never the page/chrome tree.
function Choose-ViewsItem([IntPtr]$popup) {
  Trace-Popup "CEF Views HWND $popup; loading UIA"
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  Trace-Popup 'looking up menu items'
  $cond = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)
  $timer = [Diagnostics.Stopwatch]::StartNew()
  do {
    if ([ZenithPopup]::FindViews($instance.Id) -ne $popup) { throw 'CEF popup changed before reading items' }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($popup)
    $rows = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    $items = @($rows | Where-Object { !$_.Current.IsOffscreen -and $_.Current.Name -ceq $Label })
    if ($items.Count) { break }
    Start-Sleep -Milliseconds 80
  } while ($timer.Elapsed.TotalSeconds -lt 3)
  if ($items.Count -ne 1) {
    $names = ($rows | ForEach-Object { $_.Current.Name }) -join ', '
    throw "Expected one '$Label' CEF menu item, got $($items.Count); menu: $names"
  }
  if (!$items[0].Current.IsEnabled -or [ZenithPopup]::FindViews($instance.Id) -ne $popup) { throw 'CEF menu item unavailable' }
  if ($Dismiss) { [ZenithPopup]::EscapeViews($instance.Id, $popup); return }
  Trace-Popup "invoking '$Label'"
  $items[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  Trace-Popup 'invoked; waiting for dismissal'
}

Trace-Popup 'searching for PID-owned popup'
$views = [IntPtr]::Zero
$limit = [Diagnostics.Stopwatch]::StartNew()
do {
  $hwnd = [ZenithPopup]::Find($instance.Id)
  if ($hwnd -ne [IntPtr]::Zero) { break }
  if ($Cef) {
    $views = [ZenithPopup]::FindViews($instance.Id)
    if ($views -ne [IntPtr]::Zero) { break }
  }
  Start-Sleep -Milliseconds 50
} while ($limit.Elapsed.TotalSeconds -lt 6)
if ($views -ne [IntPtr]::Zero) {
  try {
    Choose-ViewsItem $views
    $limit.Restart()
    while ([ZenithPopup]::FindViews($instance.Id) -eq $views) {
      if ($limit.Elapsed.TotalSeconds -ge 4) { throw "CEF popup did not close ($Label)" }
      Start-Sleep -Milliseconds 50
    }
  } finally { [ZenithPopup]::EscapeViews($instance.Id, $views) }
  return
}
if ($hwnd -eq [IntPtr]::Zero) { throw "No visible native popup for test PID $($instance.Id) (expected '$Label'; CEF allowed: $($Cef.IsPresent))" }

try {
  Trace-Popup "Win32 HMENU HWND $hwnd; selecting '$Label'"
  [ZenithPopup]::Choose($instance.Id, $hwnd, $Label, $Dismiss.IsPresent)
  $limit.Restart()
  while ([ZenithPopup]::Find($instance.Id) -ne [IntPtr]::Zero) {
    if ($limit.Elapsed.TotalSeconds -ge 4) { throw "Native test popup did not close ($Label)" }
    Start-Sleep -Milliseconds 50
  }
} finally {
  # Don't leave the host blocked in TrackPopupMenu after a failed assertion.
  if ([ZenithPopup]::Find($instance.Id) -eq $hwnd) { [ZenithPopup]::Key($instance.Id, $hwnd, 0x1B) }
}
