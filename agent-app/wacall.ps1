param(
  [Parameter(Mandatory = $true)][string]$Phone,
  [string]$Name = "",
  [string]$Known = "",
  [Parameter(Mandatory = $true)][string]$OutDir,
  [int]$TimeoutMs = 9000,
  [switch]$DryRun,
  [switch]$Send,
  [switch]$Read,
  [string]$TextFile = "",
  [string]$FilesFile = "",
  [switch]$PasteTest,
  [string]$DebugImage = ""
)
# One-click WhatsApp call (WhatsApp app for Windows). WhatsApp has no link that
# starts a call and does not expose its buttons to other programs, so:
#  1. open the chat with whatsapp://send?phone=...;
#  2. wait until WhatsApp is the window in front (bring it forward if Windows kept it behind);
#  3. read the chat header with Windows OCR and check that it shows THIS prospect:
#     the number; or the CRM name (only if it was not already on screen before);
#     or, for a contact saved under another name, a DIFFERENT chat than the one shown
#     before the link (read twice): only the link switches chats in those seconds, and
#     a link that fails (number not on WhatsApp) leaves the previous chat, so no click;
#     or the chat name learned that way for this prospect on an earlier call (-Known);
#  4. find the icons on the header's name row (video, voice call, search, menu) by
#     shape, never by position, and check the layout;
#  5. check that nothing covers the voice-call icon, then click it once.
# Any doubt: no click; the agent clicks the icon herself. Prints one JSON line of
# flags, plus the chat's name when the contact was recognised by a chat switch (Node
# keeps it on this laptop for -Known). The images stay in OutDir and are deleted by Node.
# -DryRun does everything except the click (tests).
#
# -Send (the RDV confirmation): same checks, then instead of the call icon it pastes
# the text of TextFile (UTF-8) in the message box and presses Enter, then pastes the
# files of FilesFile and presses Enter once WhatsApp shows its preview (its green Send
# button). The text is never put in the link: any doubt about the chat, no key is
# pressed and nothing is left in the message box.
# -PasteTest pastes the files and closes the preview with Esc: nothing is sent.
#
# -Read (the ad's "Ref:" of a prospect whose message came while the PC was off): same
# checks, then the open chat is read with Windows OCR. Nothing is clicked or typed.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class CmcgCall {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmRect(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmInt(IntPtr h, int attr, out int v, int size);

  public static void DpiAware() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch { }
    try { SetProcessDPIAware(); } catch { }
  }
  static bool IsWhatsApp(uint pid) {
    try { return Process.GetProcessById((int)pid).ProcessName.StartsWith("WhatsApp", StringComparison.OrdinalIgnoreCase); } catch { return false; }
  }
  // The biggest visible window of the WhatsApp app (the main window, not a call window).
  public static IntPtr Find() {
    IntPtr best = IntPtr.Zero; long bestArea = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      int cloaked = 0;
      if (DwmInt(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!IsWhatsApp(pid)) return true;
      RECT r; GetWindowRect(h, out r);
      long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
      if (area > bestArea) { bestArea = area; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static int CountWindows() {
    int n = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      int cloaked = 0;
      if (DwmInt(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (IsWhatsApp(pid)) n++;
      return true;
    }, IntPtr.Zero);
    return n;
  }
  // The visible window (without the invisible resize borders) and where it is on screen.
  public static Bitmap Shot(IntPtr h, out int left, out int top) {
    RECT wr; GetWindowRect(h, out wr);
    left = wr.Left; top = wr.Top;
    int w = wr.Right - wr.Left, ht = wr.Bottom - wr.Top;
    if (w < 200 || ht < 200) return null;
    Bitmap raw = new Bitmap(w, ht, PixelFormat.Format24bppRgb);
    using (Graphics g = Graphics.FromImage(raw)) { IntPtr dc = g.GetHdc(); try { PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); } }
    RECT fr;
    if (DwmRect(h, 9, out fr, Marshal.SizeOf(typeof(RECT))) != 0) return raw;
    Rectangle keep = Rectangle.Intersect(new Rectangle(fr.Left - wr.Left, fr.Top - wr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top), new Rectangle(0, 0, w, ht));
    if (keep.Width < 200 || keep.Height < 200 || keep.Size == raw.Size) return raw;
    Bitmap trimmed = raw.Clone(keep, PixelFormat.Format24bppRgb);
    raw.Dispose();
    left = fr.Left; top = fr.Top;
    return trimmed;
  }
  public static Bitmap Scaled(Bitmap src, Rectangle area, int scale) {
    Bitmap o = new Bitmap(area.Width * scale, area.Height * scale, PixelFormat.Format24bppRgb);
    using (Graphics g = Graphics.FromImage(o)) {
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.DrawImage(src, new Rectangle(0, 0, o.Width, o.Height), area, GraphicsUnit.Pixel);
    }
    return o;
  }
  static int Diff(Color a, Color b) { return Math.Abs(a.R - b.R) + Math.Abs(a.G - b.G) + Math.Abs(a.B - b.B); }
  // Icon blobs on the header row, from the right edge to minX: [left, right] pairs.
  public static List<int[]> Blobs(Bitmap bmp, int rowY, int half, int minX, Color bg) {
    List<int[]> blobs = new List<int[]>();
    int gap = Math.Max(4, half / 2), start = -1, last = -1;
    int y0 = Math.Max(0, rowY - half), y1 = Math.Min(bmp.Height - 1, rowY + half);
    for (int x = bmp.Width - 8; x >= minX; x--) { // not the window's own edge line
      bool ink = false;
      for (int y = y0; y <= y1 && !ink; y++) if (Diff(bmp.GetPixel(x, y), bg) > 90) ink = true;
      if (ink) {
        if (start < 0) { start = x; last = x; }
        else if (last - x > gap) { blobs.Add(new int[] { last, start }); start = x; last = x; }
        else last = x;
      }
    }
    if (start >= 0) blobs.Add(new int[] { last, start });
    return blobs;
  }
  // The icon's own top and bottom: the run of ink rows touching the row yc (gaps of
  // up to 3 px), so the header's border and the chat wallpaper below never count.
  static bool InkRow(Bitmap bmp, int x0, int x1, int y, Color bg) {
    if (y < 0 || y >= bmp.Height) return false;
    for (int x = x0; x <= x1; x++) if (Diff(bmp.GetPixel(x, y), bg) > 90) return true;
    return false;
  }
  public static int[] InkRun(Bitmap bmp, int x0, int x1, int yc, int reach, Color bg) {
    int start = -1;
    for (int d = 0; d <= reach && start < 0; d++) { if (InkRow(bmp, x0, x1, yc - d, bg)) start = yc - d; else if (InkRow(bmp, x0, x1, yc + d, bg)) start = yc + d; }
    if (start < 0) return new int[] { -1, -1 };
    int top = start, bottom = start, gap = 0;
    for (int y = start - 1; y >= yc - reach; y--) { if (InkRow(bmp, x0, x1, y, bg)) { top = y; gap = 0; } else if (++gap > 3) break; }
    gap = 0;
    for (int y = start + 1; y <= yc + reach; y++) { if (InkRow(bmp, x0, x1, y, bg)) { bottom = y; gap = 0; } else if (++gap > 3) break; }
    return new int[] { top, bottom };
  }
  // Edit distance: OCR of the same name can differ by a letter (dimmed window).
  public static int Lev(string a, string b) {
    int[] prev = new int[b.Length + 1], cur = new int[b.Length + 1];
    for (int j = 0; j <= b.Length; j++) prev[j] = j;
    for (int i = 1; i <= a.Length; i++) {
      cur[0] = i;
      for (int j = 1; j <= b.Length; j++) cur[j] = Math.Min(Math.Min(cur[j - 1] + 1, prev[j] + 1), prev[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1));
      int[] swap = prev; prev = cur; cur = swap;
    }
    return prev[b.Length];
  }
  // Keys go to the window in front: the caller checks that it is WhatsApp first.
  // Which program is in front (said when the keys are not sent because of it).
  public static string FrontName() {
    try { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }
  public static void Key(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(35); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Chord(byte mod, byte vk) {
    keybd_event(mod, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(35);
    keybd_event(vk, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(35);
    keybd_event(vk, 0, 2, UIntPtr.Zero); System.Threading.Thread.Sleep(35);
    keybd_event(mod, 0, 2, UIntPtr.Zero);
  }
  // WhatsApp's round green Send button sits in the bottom-right corner while its file
  // preview is open: the number of green points there (one point in 9) tells when.
  public static int Green(Bitmap bmp) {
    int n = 0;
    int x0 = bmp.Width - Math.Max(260, bmp.Width / 6), y0 = bmp.Height - Math.Max(200, bmp.Height / 5);
    for (int y = Math.Max(0, y0); y < bmp.Height - 4; y += 3) for (int x = Math.Max(0, x0); x < bmp.Width - 4; x += 3) {
      Color c = bmp.GetPixel(x, y);
      if (c.G > 110 && c.G - c.R > 60 && c.G - c.B > 30) n++;
    }
    return n;
  }
  public static int Lum(Bitmap bmp, int x, int y) { Color c = bmp.GetPixel(x, y); return c.R + c.G + c.B; }
  // Brings WhatsApp to the front (restored if minimized). Windows refuses a plain
  // SetForegroundWindow from a background program, so share the input of the window
  // in front for a moment; last resort, a lone Alt press (lifts that lock).
  public static bool Front(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return true;
    uint pid; uint fgThread = GetWindowThreadProcessId(fg, out pid), me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, fgThread, false); }
    if (GetForegroundWindow() == h) return true;
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    SetForegroundWindow(h);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    return GetForegroundWindow() == h;
  }
  // Clicks once at a screen point, only if WhatsApp is in front and owns that point;
  // the mouse pointer goes back where it was.
  public static string Probe(IntPtr h, int x, int y) {
    if (GetForegroundWindow() != h) return "focus";
    POINT p; p.X = x; p.Y = y;
    IntPtr under = WindowFromPoint(p);
    if (under == IntPtr.Zero || GetAncestor(under, 2) != h) return "covered";
    return "";
  }
  public static string Click(IntPtr h, int x, int y) {
    string problem = Probe(h, x, y);
    if (problem != "") return problem;
    POINT before; GetCursorPos(out before);
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(90);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); // left down
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero); // left up
    System.Threading.Thread.Sleep(60);
    SetCursorPos(before.X, before.Y);
    return "";
  }
}
"@

function Write-Result($object) { $object | ConvertTo-Json -Compress | Write-Output }
function Fold([string]$text) {
  $d = $text.Normalize([Text.NormalizationForm]::FormD)
  $sb = New-Object Text.StringBuilder
  foreach ($c in $d.ToCharArray()) { if ([Globalization.CharUnicodeInfo]::GetUnicodeCategory($c) -ne [Globalization.UnicodeCategory]::NonSpacingMark) { [void]$sb.Append($c) } }
  return (($sb.ToString().ToLowerInvariant()) -replace '\s+', ' ').Trim()
}
# The digits of a line, with the usual OCR look-alikes fixed (O -> 0, I/l/| -> 1).
function Digits([string]$text) { return (($text -replace '[Oo]', '0') -replace '[Il|]', '1') -replace '\D', '' }
# Letters and digits only (how a learned chat name is kept and compared).
function Norm([string]$text) { return ((($text -replace '[^\p{L}\p{N}]', ' ') -replace '\s+', ' ').Trim()) }
# Same name, allowing OCR slips (1 letter in 4). Two names this close count as the
# same chat: "not switched", so no click (the safe side).
function Similar([string]$a, [string]$b) {
  if (-not $a -or -not $b) { return $false }
  return [CmcgCall]::Lev($a, $b) -le [Math]::Max(1, [int](0.25 * [Math]::Max($a.Length, $b.Length)))
}

$ocrScript = Join-Path $PSScriptRoot "ocr.ps1"
$scale = 2
$n = 0
# The header band: right of the chat list, top of the window (title bar + chat header).
function Read-Header($bitmap) {
  $script:n++
  $x0 = [int]($bitmap.Width * 0.30)
  $band = [Math]::Min([Math]::Max([int]($bitmap.Height * 0.17), 120), 300)
  $area = New-Object System.Drawing.Rectangle($x0, 0, ($bitmap.Width - $x0), $band)
  $crop = [CmcgCall]::Scaled($bitmap, $area, $scale)
  $file = Join-Path $OutDir ("header-" + $script:n + ".png")
  $crop.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $crop.Dispose()
  $json = & $ocrScript -Path $file
  $lines = @()
  try { $parsed = ($json | Select-Object -Last 1) | ConvertFrom-Json; if ($parsed.lines) { $lines = @($parsed.lines) } } catch { }
  return @{ x0 = $x0; band = $band; lines = $lines }
}
# The icons on the row of a text line, right to left: menu, search, voice call, video.
# Found by shape (never a fixed position) and accepted only if they look like that row.
function Test-Layout($blobs) {
  if ($blobs.Count -lt 4) { return $false }
  $w = @($blobs | ForEach-Object { $_[1] - $_[0] + 1 })
  $icon = ($w[1] + $w[2] + $w[3]) / 3
  $gaps = @(($blobs[0][0] - $blobs[1][1]), ($blobs[1][0] - $blobs[2][1]), ($blobs[2][0] - $blobs[3][1]))
  $narrowMenu = $w[0] -lt $icon * 0.6
  $sameSize = ($w[1..3] | Where-Object { $_ -lt $icon * 0.5 -or $_ -gt $icon * 1.8 }).Count -eq 0
  $evenGaps = (($gaps | Measure-Object -Maximum).Maximum) -le 3 * [Math]::Max(1, (($gaps | Measure-Object -Minimum).Minimum))
  return ($narrowMenu -and $sameSize -and $evenGaps -and $icon -ge 8)
}
function Find-Icons($bitmap, $header, $line) {
  $rowY = [int](($line.y + $line.h / 2) / $scale)
  $half = [Math]::Max(8, [int]($line.h / $scale))
  $nameRight = $header.x0 + [int](($line.x + $line.w) / $scale)
  $minX = $nameRight + $half * 3
  $bgX = [Math]::Min($bitmap.Width - 1, $nameRight + $half * 2)
  if ($rowY -ge $bitmap.Height -or $minX -ge $bitmap.Width - 8) { return $null }
  $bg = $bitmap.GetPixel($bgX, $rowY)
  $blobs = [CmcgCall]::Blobs($bitmap, $rowY, $half, $minX, $bg)
  if (-not (Test-Layout $blobs)) { return $null }
  # The icons are centred on the whole header (name + a subtitle line), not on the
  # name: take the call icon's own middle, then look at the icons again on that row.
  $run = [CmcgCall]::InkRun($bitmap, $blobs[2][0], $blobs[2][1], $rowY, 2 * $half, $bg)
  if ($run[0] -ge 0) {
    $mid = [int](($run[0] + $run[1]) / 2)
    $iconHalf = [Math]::Max(6, [int](($run[1] - $run[0] + 1) / 2))
    $again = [CmcgCall]::Blobs($bitmap, $mid, $iconHalf, $minX, $bg)
    if (Test-Layout $again) { $blobs = $again; $rowY = $mid }
  }
  $width = $blobs[2][1] - $blobs[2][0] + 1
  $callX = [int](($blobs[2][0] + $blobs[2][1]) / 2)
  $rows = [CmcgCall]::InkRun($bitmap, $blobs[2][0], $blobs[2][1], $rowY, 2 * $half, $bg)
  $callY = $rowY
  $tall = $rows[1] - $rows[0] + 1
  # Only an icon-shaped run (about as tall as wide) moves the point; otherwise that row.
  if ($rows[0] -ge 0 -and $tall -ge 0.5 * $width -and $tall -le 1.8 * $width) { $callY = [int](($rows[0] + $rows[1]) / 2) }
  return @{ local = @($callX, $callY); bg = @($bgX, [int](($line.y + $line.h / 2) / $scale)) }
}
# The open chat's name. Lines whose row carries the header icons are the name and,
# under it, the subtitle ("en ligne", "Business Account"...); text inside the profile
# picture sits further left. So: the lines that start furthest right, then the top one.
function Header-Name($bitmap) {
  $header = Read-Header $bitmap
  $cands = @()
  foreach ($line in @($header.lines | Where-Object { ($_.text -replace '[\W_]', '').Length -ge 2 })) {
    $icons = Find-Icons $bitmap $header $line
    if ($icons) { $cands += @{ line = $line; text = [string]$line.text; key = (Fold $line.text); icons = $icons } }
  }
  if (-not $cands.Count) { return $null }
  $maxX = ($cands | ForEach-Object { $_.line.x } | Measure-Object -Maximum).Maximum
  $best = $null
  foreach ($c in $cands) {
    if ($c.line.x -lt $maxX - 24 * $scale) { continue }
    if (-not $best -or $c.line.y -lt $best.line.y) { $best = $c }
  }
  return $best
}

[CmcgCall]::DpiAware()
$digits = $Phone -replace '\D', ''
if ($digits.Length -lt 8) { Write-Result @{ called = $false; reason = "phone" }; exit 0 }
$last9 = $digits.Substring($digits.Length - [Math]::Min(9, $digits.Length))
$nameKey = Fold $Name
if ($nameKey.Length -lt 3 -or $nameKey -match '^[\d\s+]+$') { $nameKey = "" }
$knownKey = Norm (Fold $Known)
if ($knownKey.Length -lt 2) { $knownKey = "" }

# The chat shown BEFORE the link: a contact saved under another name is recognised
# because WhatsApp switches to a different chat (same name twice in a row).
$beforeShot = $null; $beforeShot2 = $null
$h0 = [CmcgCall]::Find()
if ($h0 -ne [IntPtr]::Zero) {
  $l = 0; $t = 0
  if ([CmcgCall]::IsIconic($h0)) {
    # Restored (not activated) just now: it may show an old image for a moment, so
    # the chat counts only if two pictures half a second apart show the same name.
    [void][CmcgCall]::ShowWindow($h0, 4); Start-Sleep -Milliseconds 600
    $beforeShot2 = [CmcgCall]::Shot($h0, [ref]$l, [ref]$t); Start-Sleep -Milliseconds 500
  }
  $beforeShot = [CmcgCall]::Shot($h0, [ref]$l, [ref]$t)
}

$link = "whatsapp://send?phone=" + $digits
$text = ""
if ($Send -and $TextFile -and (Test-Path -LiteralPath $TextFile)) { $text = ([IO.File]::ReadAllText($TextFile, [Text.Encoding]::UTF8)).Trim() }
try { Start-Process $link } catch { Write-Result @{ called = $false; reason = "no-app" }; exit 0 }
$clock = [Diagnostics.Stopwatch]::StartNew()
$beforeKey = ""
if ($beforeShot) { $b = Header-Name $beforeShot; if ($b) { $beforeKey = $b.key }; $beforeShot.Dispose() }
if ($beforeShot2) {
  $b2 = Header-Name $beforeShot2; $beforeShot2.Dispose()
  if (-not $b2 -or $b2.key -ne $beforeKey) { $beforeKey = "" } # not sure what was shown: no "opened" check
}
$reason = "not-found"
$found = $null
$fronts = 0; $lastFront = -5000
$lastKey = ""
$inFront = ""
while ($clock.ElapsedMilliseconds -lt $TimeoutMs) {
  Start-Sleep -Milliseconds 350
  $h = [CmcgCall]::Find()
  if ($h -eq [IntPtr]::Zero) { $reason = "not-found"; continue }
  if ([CmcgCall]::IsIconic($h) -or [CmcgCall]::GetForegroundWindow() -ne $h) {
    $reason = "focus"
    $inFront = [CmcgCall]::FrontName()
    # Windows may keep WhatsApp behind the CMCG window: bring it forward (four times at most).
    if ($fronts -lt 4 -and $clock.ElapsedMilliseconds -ge 600 -and $clock.ElapsedMilliseconds - $lastFront -ge 1000) { $fronts++; $lastFront = $clock.ElapsedMilliseconds; [void][CmcgCall]::Front($h) }
    continue
  }
  $left = 0; $top = 0
  $bitmap = [CmcgCall]::Shot($h, [ref]$left, [ref]$top)
  if (-not $bitmap) { $reason = "not-found"; continue }
  $head = Header-Name $bitmap
  if (-not $head) { $reason = "layout"; $bitmap.Dispose(); continue }
  $how = ""
  if ((Digits $head.text).Contains($last9)) { $how = "number" }
  elseif ($knownKey -and (Norm $head.key) -eq $knownKey) { $how = "known" }
  elseif ($nameKey -and $head.key.Contains($nameKey) -and -not ($beforeKey -and $beforeKey.Contains($nameKey))) { $how = "name" }
  elseif ($beforeKey -and -not (Similar $head.key $beforeKey) -and $head.key -eq $lastKey) { $how = "opened" }
  $lastKey = $head.key
  if (-not $how) {
    $reason = "not-verified"
    $bitmap.Dispose()
    # Still the chat from before after 5 s: WhatsApp did not switch (or it was already this chat).
    if ($beforeKey -and (Similar $head.key $beforeKey) -and $clock.ElapsedMilliseconds -gt 5000) { break }
    continue
  }
  $found = @{ how = $how; key = $head.key; local = $head.icons.local; bg = $head.icons.bg; h = $h }
  if ($DebugImage) {
    $g = [System.Drawing.Graphics]::FromImage($bitmap)
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::Red, 3)
    $g.DrawEllipse($pen, $found.local[0] - 14, $found.local[1] - 14, 28, 28)
    $g.Dispose()
    $x0 = [int]($bitmap.Width * 0.30)
    $area = New-Object System.Drawing.Rectangle($x0, 0, ($bitmap.Width - $x0), [Math]::Min([Math]::Max([int]($bitmap.Height * 0.17), 120), 300))
    $bitmap.Clone($area, $bitmap.PixelFormat).Save($DebugImage, [System.Drawing.Imaging.ImageFormat]::Png)
  }
  $bitmap.Dispose()
  break
}
if (-not $found) { Write-Result @{ called = $false; reason = $reason; stage = "open"; front = $(if ($reason -eq "focus") { $inFront } else { "" }); fronts = $fronts; ms = $clock.ElapsedMilliseconds }; exit 0 }

# WhatsApp can darken its window for a moment while the chat opens: click only once
# the header colour has stopped changing and is at its brightest (overlay gone).
$samples = @()
$stable = $false
for ($i = 0; $i -lt 12 -and -not $stable; $i++) {
  Start-Sleep -Milliseconds 250
  $left = 0; $top = 0
  $shot = [CmcgCall]::Shot($found.h, [ref]$left, [ref]$top)
  if (-not $shot) { break }
  $samples += [CmcgCall]::Lum($shot, $found.bg[0], $found.bg[1])
  $shot.Dispose()
  if ($samples.Count -ge 3) {
    $last = $samples[-1]; $prev = $samples[-2]; $max = ($samples | Measure-Object -Maximum).Maximum
    if ([Math]::Abs($last - $prev) -le 6 -and $last -ge $max - 6) { $stable = $true }
  }
}
if (-not $stable -and -not $DryRun) { Write-Result @{ called = $false; reason = "busy"; ms = $clock.ElapsedMilliseconds }; exit 0 }
# Last check on the still screen: the header still shows the chat that was verified,
# and the icon is taken from this very image (with where the window is now).
$left = 0; $top = 0
$shot = [CmcgCall]::Shot($found.h, [ref]$left, [ref]$top)
$final = $null
if ($shot) {
  $final = Header-Name $shot
  if ($DebugImage -and $final) { # tests: the header of this last image, with the click point
    $g = [System.Drawing.Graphics]::FromImage($shot)
    $g.DrawEllipse((New-Object System.Drawing.Pen([System.Drawing.Color]::Red, 3)), $final.icons.local[0] - 14, $final.icons.local[1] - 14, 28, 28)
    $g.Dispose()
    $x0 = [int]($shot.Width * 0.30)
    $shot.Clone((New-Object System.Drawing.Rectangle($x0, 0, ($shot.Width - $x0), [Math]::Min([Math]::Max([int]($shot.Height * 0.17), 120), 300))), $shot.PixelFormat).Save($DebugImage, [System.Drawing.Imaging.ImageFormat]::Png)
  }
  $shot.Dispose()
}
$same = $final -and ($final.key -eq $found.key -or (Similar $final.key $found.key))
if ($same -and $found.how -eq "number") { $same = (Digits $final.text).Contains($last9) }
if ($same -and $found.how -eq "opened") { $same = -not (Similar $final.key $beforeKey) }
if ($same -and $found.how -eq "known") { $same = (Norm $final.key) -eq $knownKey }
$chat = ""
if ($same -and ($found.how -eq "opened" -or $found.how -eq "known")) { $chat = Norm $final.key }
$probe = "none"
if ($DryRun -and $final) { $probe = [CmcgCall]::Probe($found.h, $left + $final.icons.local[0], $top + $final.icons.local[1]); if (-not $probe) { $probe = "ok" } }
if ($DryRun) { Write-Result @{ called = $false; dryRun = $true; send = [bool]$Send; verified = $found.how; point = $(if ($final) { $final.icons.local } else { $found.local }); screen = @(($left + $found.local[0]), ($top + $found.local[1])); click = $probe; stable = $stable; confirmed = [bool]$same; chat = $chat; samples = $samples; ms = $clock.ElapsedMilliseconds }; exit 0 }
if (-not $same) { Write-Result @{ called = $false; reason = "not-verified"; ms = $clock.ElapsedMilliseconds }; exit 0 }

# -Read: the verified chat is read right of the chat list (from the chat's picture,
# just left of its name in the header) and under the header. Prints the lines read,
# top to bottom; the image stays in OutDir and is deleted by Node.
if ($Read) {
  $left = 0; $top = 0
  $shot = [CmcgCall]::Shot($found.h, [ref]$left, [ref]$top)
  if (-not $shot) { Write-Result @{ read = $false; reason = "not-found"; ms = $clock.ElapsedMilliseconds }; exit 0 }
  $x0 = [int]($shot.Width * 0.30)
  $band = [Math]::Min([Math]::Max([int]($shot.Height * 0.17), 120), 300)
  $cx = [Math]::Max($x0, $x0 + [int]($final.line.x / $scale) - 72)
  $texts = @()
  if ($shot.Width - $cx -ge 120 -and $shot.Height - $band -ge 80) {
    $crop = [CmcgCall]::Scaled($shot, (New-Object System.Drawing.Rectangle($cx, $band, ($shot.Width - $cx), ($shot.Height - $band))), $scale)
    $file = Join-Path $OutDir "chat.png"
    $crop.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $crop.Dispose()
    $json = & $ocrScript -Path $file
    try { $parsed = ($json | Select-Object -Last 1) | ConvertFrom-Json; if ($parsed.lines) { $texts = @($parsed.lines | Sort-Object { [int]$_.y }, { [int]$_.x } | ForEach-Object { [string]$_.text }) } } catch { }
  }
  $shot.Dispose()
  Write-Result @{ read = $true; verified = $found.how; chat = $chat; lines = @($texts | Select-Object -First 300); ms = $clock.ElapsedMilliseconds }
  exit 0
}
$found.local = $final.icons.local

if ($Send -or $PasteTest) {
  $files = @()
  if ($FilesFile -and (Test-Path -LiteralPath $FilesFile)) { $files = @([IO.File]::ReadAllLines($FilesFile, [Text.Encoding]::UTF8) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }) }
  $out = @{ called = $false; sent = $false; verified = $found.how; chat = $chat; text = $false; files = 0; preview = $false; back = $false }
  function Front-Ok { return [CmcgCall]::GetForegroundWindow() -eq $found.h }
  function Green-Count {
    $l2 = 0; $t2 = 0
    $s = [CmcgCall]::Shot($found.h, [ref]$l2, [ref]$t2)
    if (-not $s) { return -1 }
    $n = [CmcgCall]::Green($s); $s.Dispose()
    return $n
  }
  # A key goes to the window in front, so WhatsApp must be there for each one. If another
  # window came in front, WhatsApp is brought back (three times at most in one send) and
  # the chat is read again: the same chat, or nothing more is typed.
  $script:regained = 0
  $script:lostTo = ""
  function Hold-Front {
    if (Front-Ok) { return $true }
    $script:lostTo = [CmcgCall]::FrontName()
    while ($script:regained -lt 3) {
      $script:regained++
      [void][CmcgCall]::Front($found.h); Start-Sleep -Milliseconds 450
      if (-not (Front-Ok)) { continue }
      $l2 = 0; $t2 = 0; $again = $null
      $s = [CmcgCall]::Shot($found.h, [ref]$l2, [ref]$t2)
      if ($s) { $again = Header-Name $s; $s.Dispose() }
      return [bool]($again -and $again.key -eq $found.key -and (Front-Ok))
    }
    return $false
  }
  function Stop-Focus([string]$stage) { $out.reason = "focus"; $out.stage = $stage; $out.front = $script:lostTo; $out.regained = $script:regained; $out.sent = [bool]($out.text -or $out.files -gt 0); $out.ms = $clock.ElapsedMilliseconds; Write-Result $out; exit 0 }
  if (-not (Hold-Front)) { Stop-Focus "start" }
  if ($text -and -not $PasteTest) {
    $g0 = Green-Count
    Set-Clipboard -Value $text
    Start-Sleep -Milliseconds 200
    if (-not (Hold-Front)) { Stop-Focus "text" }
    [CmcgCall]::Chord(0x11, 0x56) # Ctrl+V: the text, in the message box the link focused
    Start-Sleep -Milliseconds 600
    $g1 = Green-Count
    # The text is written: Enter must follow, or a draft stays in the box and the next
    # message would be glued to it. "enter" = written but not sent (said to the agent).
    if (-not (Hold-Front)) { Stop-Focus "enter" }
    [CmcgCall]::Key(0x0D) # Enter: send it
    $out.text = $true
    Start-Sleep -Milliseconds 900
    # Seen on screen: the green Send button came with the text and left with it.
    $g2 = Green-Count
    $out.textSeen = [bool]($g0 -ge 0 -and $g1 -ge $g0 + 100 -and $g2 -le $g1 - 100)
  }
  if ($files.Count) {
    $clipText = $null
    if ($PasteTest) { try { $clipText = Get-Clipboard -Raw } catch { } }
    Set-Clipboard -LiteralPath $files
    Start-Sleep -Milliseconds 200
    if (-not (Hold-Front)) { Stop-Focus "files" }
    $base = Green-Count
    [CmcgCall]::Chord(0x11, 0x56) # Ctrl+V
    # WhatsApp shows the files in a preview with a big green Send button: wait for it.
    $t0 = $clock.ElapsedMilliseconds
    while ($clock.ElapsedMilliseconds - $t0 -lt 20000 -and -not $out.preview) { # a video takes a few seconds to show
      Start-Sleep -Milliseconds 250
      $g = Green-Count
      if ($base -ge 0 -and $g -ge $base + 200) { $out.preview = $true }
    }
    $out.previewMs = $clock.ElapsedMilliseconds - $t0
    if ($PasteTest) { $l2 = 0; $t2 = 0; $s = [CmcgCall]::Shot($found.h, [ref]$l2, [ref]$t2); if ($s) { $s.Save((Join-Path $OutDir "paste.png"), [System.Drawing.Imaging.ImageFormat]::Png); $s.Dispose() } }
    if ($out.preview) { Start-Sleep -Milliseconds 600 }
    if (Hold-Front) {
      if ($PasteTest) { [CmcgCall]::Key(0x1B) } else { [CmcgCall]::Key(0x0D) } # Esc (test) / Enter: send the files
      # Done: the preview closes, its green button goes away.
      $t0 = $clock.ElapsedMilliseconds; $again = $false
      while ($out.preview -and $clock.ElapsedMilliseconds - $t0 -lt 15000 -and -not $out.back) {
        Start-Sleep -Milliseconds 300
        $g = Green-Count
        if ($g -ge 0 -and $g -le $base + 60) { $out.back = $true; break }
        if (-not $PasteTest -and -not $again -and $clock.ElapsedMilliseconds - $t0 -gt 5000 -and (Front-Ok)) { $again = $true; [CmcgCall]::Key(0x0D) } # it was not ready: once more
      }
      $out.backMs = $clock.ElapsedMilliseconds - $t0
      if (-not $PasteTest) { $out.files = $files.Count }
    } else { $out.reason = "focus"; $out.stage = "send-files"; $out.front = $script:lostTo } # the files wait in WhatsApp's preview
    if ($PasteTest) { $l2 = 0; $t2 = 0; $s = [CmcgCall]::Shot($found.h, [ref]$l2, [ref]$t2); if ($s) { $s.Save((Join-Path $OutDir "after.png"), [System.Drawing.Imaging.ImageFormat]::Png); $s.Dispose() } }
    if ($PasteTest -and $clipText) { try { Set-Clipboard -Value $clipText } catch { } }
  }
  $out.sent = [bool]((-not $PasteTest) -and ($out.text -or $out.files -gt 0))
  $out.regained = $script:regained
  $out.ms = $clock.ElapsedMilliseconds
  Write-Result $out
  exit 0
}

$windowsBefore = [CmcgCall]::CountWindows()
$problem = [CmcgCall]::Click($found.h, $left + $found.local[0], $top + $found.local[1])
if ($problem) { Write-Result @{ called = $false; reason = $problem; ms = $clock.ElapsedMilliseconds }; exit 0 }
# A call opens its own WhatsApp window: say whether it appeared.
$callWindow = $false
for ($i = 0; $i -lt 8 -and -not $callWindow; $i++) { Start-Sleep -Milliseconds 250; if ([CmcgCall]::CountWindows() -gt $windowsBefore) { $callWindow = $true } }
Write-Result @{ called = $true; verified = $found.how; chat = $chat; callWindow = $callWindow; ms = $clock.ElapsedMilliseconds }
