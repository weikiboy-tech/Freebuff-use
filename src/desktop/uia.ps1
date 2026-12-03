param(
  [string]$Process = "",
  [string]$Title = "",
  [long]$Hwnd = 0,
  [int]$MaxDepth = 14,
  [int]$MaxNodes = 700
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FbWin {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool alt);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

function Get-Title([IntPtr]$h) {
  $sb = New-Object System.Text.StringBuilder 512
  [void][FbWin]::GetWindowText($h, $sb, 512)
  return $sb.ToString()
}

# A UI Automation element can report an infinite bounding rectangle (virtualized
# content, off-screen hosts). Casting that to Int32 throws "Cannot convert value
# 8 to type System.Int32" and used to take the whole observation down; such
# bounds become 0 instead, so the element is listed without a usable rectangle.
function ConvertTo-FbRect($r) {
  if ($null -eq $r) { return @(0, 0, 0, 0) }
  $out = New-Object System.Collections.ArrayList
  foreach ($v in @([double]$r.X, [double]$r.Y, [double]$r.Width, [double]$r.Height)) {
    if ([double]::IsNaN($v) -or [double]::IsInfinity($v) -or $v -lt -2147483648 -or $v -gt 2147483647) { [void]$out.Add(0) }
    else { [void]$out.Add([int][Math]::Round($v)) }
  }
  return $out.ToArray()
}

# Windows blocks SetForegroundWindow from a background process; attaching this
# thread to the foreground thread and, failing that, a synthetic Alt press, are
# the two accepted ways around it.
function Show-FbWindow([IntPtr]$h) {
  if ([FbWin]::GetForegroundWindow() -eq $h) { return }
  if ([FbWin]::IsIconic($h)) { [void][FbWin]::ShowWindow($h, 9) } else { [void][FbWin]::ShowWindow($h, 5) }
  $fgPid = 0
  $hPid = 0
  $fgThread = [FbWin]::GetWindowThreadProcessId([FbWin]::GetForegroundWindow(), [ref]$fgPid)
  $hThread = [FbWin]::GetWindowThreadProcessId($h, [ref]$hPid)
  $ourThread = [FbWin]::GetCurrentThreadId()
  $attached = New-Object System.Collections.ArrayList
  foreach ($t in @($fgThread, $hThread)) {
    if ($t -ne 0 -and $t -ne $ourThread -and -not $attached.Contains($t)) {
      if ([FbWin]::AttachThreadInput($ourThread, $t, $true)) { [void]$attached.Add($t) }
    }
  }
  try {
    [void][FbWin]::BringWindowToTop($h)
    [void][FbWin]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040)
    [void][FbWin]::SetForegroundWindow($h)
    [void][FbWin]::SetFocus($h)
    if ([FbWin]::GetForegroundWindow() -ne $h) {
      [FbWin]::keybd_event(0x12, 0, 0, [IntPtr]::Zero)
      [FbWin]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
      [void][FbWin]::SetForegroundWindow($h)
    }
    if ([FbWin]::GetForegroundWindow() -ne $h) { [FbWin]::SwitchToThisWindow($h, $true) }
  } finally {
    foreach ($t in $attached) { [void][FbWin]::AttachThreadInput($ourThread, $t, $false) }
  }
  Start-Sleep -Milliseconds 250
}

# Find and activate the requested window so we observe what the user is working in,
# not whatever happens to be in front while this script starts.
$target = [IntPtr]::Zero
if ($Hwnd -ne 0 -and [FbWin]::IsWindow([IntPtr]$Hwnd)) {
  $target = [IntPtr]$Hwnd
  Show-FbWindow $target
  Start-Sleep -Milliseconds 100
} elseif ($Process -ne "" -or $Title -ne "") {
  $found = [IntPtr]::Zero
  $cb = [FbWin+EnumProc]{
    param($h, $p)
    if (-not [FbWin]::IsWindowVisible($h)) { return $true }
    $t = Get-Title $h
    if ($t -eq "") { return $true }
    $winPid = 0
    [void][FbWin]::GetWindowThreadProcessId($h, [ref]$winPid)
    $pr = Get-Process -Id $winPid -ErrorAction SilentlyContinue
    $procName = if ($pr) { $pr.ProcessName } else { "" }
    $okTitle = ($Title -ne "") -and ($t -like "*$Title*")
    $okProc = ($Process -ne "") -and ($procName -like "*$Process*")
    if ($okTitle -or $okProc) { $script:found = $h; return $false }
    return $true
  }
  [void][FbWin]::EnumWindows($cb, [IntPtr]::Zero)
  if ($script:found -ne [IntPtr]::Zero) {
    $target = $script:found
    Show-FbWindow $target
    Start-Sleep -Milliseconds 100
  } else {
    # Never fall back to whatever happens to be in front: a filter that matches
    # nothing has to fail, or the agent would work in the wrong window.
    $want = @()
    if ($Process -ne "") { $want += "process=$Process" }
    if ($Title -ne "") { $want += "title=$Title" }
    throw ("no visible window matches " + ($want -join " "))
  }
}
if ($target -eq [IntPtr]::Zero) { $target = [FbWin]::GetForegroundWindow() }

$title = Get-Title $target
$procId = 0
[void][FbWin]::GetWindowThreadProcessId($target, [ref]$procId)
$proc = Get-Process -Id $procId -ErrorAction SilentlyContinue

$rect = New-Object FbWin+RECT
[void][FbWin]::GetWindowRect($target, [ref]$rect)

$root = [System.Windows.Automation.AutomationElement]::FromHandle($target)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$nodes = New-Object System.Collections.ArrayList
$queue = New-Object System.Collections.Queue
$seed = New-Object object[] 2
$seed[0] = $root
$seed[1] = 0
$queue.Enqueue($seed)
$visited = 0

while ($queue.Count -gt 0 -and $nodes.Count -lt $MaxNodes) {
  $pair = $queue.Dequeue()
  $el = $pair[0]
  $depth = [int]$pair[1]
  $visited++

  try { $cur = $el.Current } catch { continue }
  $role = ($cur.ControlType.ProgrammaticName -replace '^ControlType\.', '')
  $name = [string]$cur.Name
  $value = ""
  if ($role -eq "Edit" -or $role -eq "ComboBox" -or $role -eq "Document") {
    try {
      $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      if ($vp) { $value = [string]$vp.Current.Value }
    } catch { }
  }

  if (-not $cur.IsOffscreen -and ($name -ne "" -or $value -ne "" -or $depth -eq 0)) {
    $r = $null
    try { $r = $cur.BoundingRectangle } catch { }
    [void]$nodes.Add([ordered]@{
      i       = $nodes.Count
      role    = $role
      name    = $name
      value   = $value
      rect    = (ConvertTo-FbRect $r)
      focus   = [bool]$cur.HasKeyboardFocus
      enabled = [bool]$cur.IsEnabled
    })
  }

  if ($depth -lt $MaxDepth) {
    $child = $walker.GetFirstChild($el)
    $guard = 0
    while ($child -ne $null -and $guard -lt 400) {
      $next = New-Object object[] 2
      $next[0] = $child
      $next[1] = $depth + 1
      $queue.Enqueue($next)
      $child = $walker.GetNextSibling($child)
      $guard++
    }
  }
}

$result = [ordered]@{
  active = [ordered]@{
    title   = $title
    process = $(if ($proc) { $proc.ProcessName } else { "" })
    pid     = [int]$procId
    hwnd    = [int64]$target
    rect    = @($rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
  }
  stats    = [ordered]@{ nodes = $nodes.Count; visited = $visited; truncated = ($queue.Count -gt 0) }
  elements = $nodes
}

$result | ConvertTo-Json -Compress -Depth 8
