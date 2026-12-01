param(
  [string]$Process = "",
  [string]$Title = "",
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
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

function Get-Title([IntPtr]$h) {
  $sb = New-Object System.Text.StringBuilder 512
  [void][FbWin]::GetWindowText($h, $sb, 512)
  return $sb.ToString()
}

# Find and activate the requested window so we observe what the user is working in,
# not whatever happens to be in front while this script starts.
$target = [IntPtr]::Zero
if ($Process -ne "" -or $Title -ne "") {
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
    [void][FbWin]::ShowWindow($target, 9)
    [void][FbWin]::SetForegroundWindow($target)
    Start-Sleep -Milliseconds 350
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
    $r = $cur.BoundingRectangle
    [void]$nodes.Add([ordered]@{
      i       = $nodes.Count
      role    = $role
      name    = $name
      value   = $value
      rect    = @([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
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
    rect    = @($rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
  }
  stats    = [ordered]@{ nodes = $nodes.Count; visited = $visited; truncated = ($queue.Count -gt 0) }
  elements = $nodes
}

$result | ConvertTo-Json -Compress -Depth 8
