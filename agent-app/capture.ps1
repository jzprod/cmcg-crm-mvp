param(
  [Parameter(Mandatory = $true)][string]$OutDir,
  [string]$Match = "WhatsApp",
  [string]$Exclude = "CMCG Agent",
  [int]$Left = -1,
  [int]$Top = 0,
  [int]$Right = -1,
  [switch]$Full
)
# Captures the WhatsApp window for the chat-list reading, even when it is behind
# other windows (PrintWindow) or minimized (shown without focus, then minimized
# again). Prints one JSON line. The PNG files stay in OutDir on this PC: Node reads
# them and deletes the folder right after. Nothing is sent anywhere.
#  -Left/-Top/-Right: the chat-list area in window pixels (from the agent's frame);
#   the crop runs to the bottom of the window. -Full also saves the whole window
#   (only for drawing that frame).
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class CmcgShot {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct PLACEMENT { public int length; public int flags; public int showCmd; public POINT minPos; public POINT maxPos; public RECT normal; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr hWnd, ref PLACEMENT wp);
  [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr hWnd, ref PLACEMENT wp);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmRect(IntPtr hWnd, int attr, out RECT rect, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmInt(IntPtr hWnd, int attr, out int value, int size);

  // Real pixels on scaled screens (125 %, 150 %), so the frame matches the image.
  public static void DpiAware() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return; } catch { }
    try { SetProcessDPIAware(); } catch { }
  }
  public static List<IntPtr> Windows() {
    List<IntPtr> list = new List<IntPtr>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
      int cloaked = 0; // hidden UWP frames and other virtual desktops
      if (DwmInt(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static string Title(IntPtr h) { StringBuilder sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  static Bitmap Shot(IntPtr h) {
    RECT wr; GetWindowRect(h, out wr);
    int w = wr.Right - wr.Left, ht = wr.Bottom - wr.Top;
    if (w < 50 || ht < 50) return null;
    Bitmap raw = new Bitmap(w, ht, PixelFormat.Format24bppRgb);
    using (Graphics g = Graphics.FromImage(raw)) {
      IntPtr dc = g.GetHdc();
      try { PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); } // 2 = PW_RENDERFULLCONTENT (browsers, WhatsApp)
    }
    // Drop the invisible resize borders around the visible window.
    RECT fr;
    if (DwmRect(h, 9, out fr, Marshal.SizeOf(typeof(RECT))) != 0) return raw;
    Rectangle keep = Rectangle.Intersect(new Rectangle(fr.Left - wr.Left, fr.Top - wr.Top, fr.Right - fr.Left, fr.Bottom - fr.Top), new Rectangle(0, 0, w, ht));
    if (keep.Width < 50 || keep.Height < 50 || keep.Size == raw.Size) return raw;
    Bitmap trimmed = raw.Clone(keep, PixelFormat.Format24bppRgb);
    raw.Dispose();
    return trimmed;
  }
  public static bool Blank(Bitmap bmp) {
    if (bmp == null) return true;
    Color first = bmp.GetPixel(bmp.Width / 2, bmp.Height / 2);
    for (int i = 1; i < 12; i++) for (int j = 1; j < 12; j++) {
      Color c = bmp.GetPixel(bmp.Width * i / 12, bmp.Height * j / 12);
      if (Math.Abs(c.R - first.R) + Math.Abs(c.G - first.G) + Math.Abs(c.B - first.B) > 24) return false;
    }
    return true;
  }
  public static Bitmap Grab(IntPtr h, out bool wasMinimized) {
    wasMinimized = IsIconic(h);
    PLACEMENT wp = new PLACEMENT();
    wp.length = Marshal.SizeOf(typeof(PLACEMENT));
    if (wasMinimized) { GetWindowPlacement(h, ref wp); ShowWindow(h, 4); Thread.Sleep(700); } // 4 = show without taking focus
    Bitmap bmp = null;
    try {
      bmp = Shot(h);
      if (Blank(bmp)) { Thread.Sleep(900); if (bmp != null) bmp.Dispose(); bmp = Shot(h); }
    } finally {
      if (wasMinimized) { wp.showCmd = 7; SetWindowPlacement(h, ref wp); } // minimized again, focus untouched
    }
    return bmp;
  }
  public static Bitmap Crop(Bitmap src, int left, int top, int right, int scale) {
    Rectangle area = Rectangle.Intersect(new Rectangle(left, top, right - left, src.Height - top), new Rectangle(0, 0, src.Width, src.Height));
    if (area.Width < 40 || area.Height < 40) return null;
    Bitmap outBmp = new Bitmap(area.Width * scale, area.Height * scale, PixelFormat.Format24bppRgb);
    using (Graphics g = Graphics.FromImage(outBmp)) {
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.DrawImage(src, new Rectangle(0, 0, outBmp.Width, outBmp.Height), area, GraphicsUnit.Pixel);
    }
    return outBmp;
  }
}
"@

function Write-Result($object) { $object | ConvertTo-Json -Compress | Write-Output }

[CmcgShot]::DpiAware()
$browsers = @("msedge", "chrome", "firefox", "brave", "opera", "vivaldi")
$best = $null
foreach ($handle in [CmcgShot]::Windows()) {
  $title = [CmcgShot]::Title($handle)
  if ($title.IndexOf($Match, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
  if ($Exclude -and $title.IndexOf($Exclude, [StringComparison]::OrdinalIgnoreCase) -ge 0) { continue }
  $procId = [uint32]0
  [void][CmcgShot]::GetWindowThreadProcessId($handle, [ref]$procId)
  $name = ""
  try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { }
  # The WhatsApp app first, then a browser whose open tab is WhatsApp Web.
  $score = 0
  if ($name -like "WhatsApp*") { $score = 3 }
  elseif ($name -eq "ApplicationFrameHost" -and $title.StartsWith($Match, [StringComparison]::OrdinalIgnoreCase)) { $score = 2 }
  elseif ($browsers -contains $name.ToLower()) { $score = 1 }
  if ($score -eq 0) { continue }
  if (-not $best -or $score -gt $best.score) { $best = @{ handle = $handle; title = $title; process = $name; score = $score } }
}
if (-not $best) { Write-Result @{ error = "not-found" }; exit 0 }

$minimized = $false
$bitmap = [CmcgShot]::Grab($best.handle, [ref]$minimized)
if ([CmcgShot]::Blank($bitmap)) { Write-Result @{ error = "blank"; title = $best.title }; exit 0 }

$result = [ordered]@{ title = $best.title; process = $best.process; width = $bitmap.Width; height = $bitmap.Height; minimized = $minimized; scale = 1; full = ""; crop = "" }
if ($Full) {
  $result.full = Join-Path $OutDir "window.png"
  $bitmap.Save($result.full, [System.Drawing.Imaging.ImageFormat]::Png)
}
if ($Left -ge 0 -and $Right -gt $Left) {
  # Small text reads better twice as big; Node scales the positions back.
  $scale = 1
  if (($Right - $Left) -lt 900) { $scale = 2 }
  $crop = [CmcgShot]::Crop($bitmap, $Left, $Top, $Right, $scale)
  if ($crop) {
    $result.crop = Join-Path $OutDir "chats.png"
    $result.scale = $scale
    $crop.Save($result.crop, [System.Drawing.Imaging.ImageFormat]::Png)
    $crop.Dispose()
  }
}
$bitmap.Dispose()
Write-Result $result
