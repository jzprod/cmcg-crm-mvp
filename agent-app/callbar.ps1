# CMCG Agent - the small "call in progress" window (started by lib/callbar.js).
# It stays over every program, without taking the keyboard, while a call runs. Space or its
# red button hangs up. Space is taken from the other programs only while she is NOT typing in
# one of them (a text box has the keyboard: the key keeps its space); in the app's own window
# the page has the same button and the same key, and this window leaves the place to it.
# Over WhatsApp's conversations it is shorter, at the bottom of their list: never on the box where
# she types, and Space is always a space there. With WhatsApp's call window in front it goes to the
# top of the screen: that window has its own buttons at its bottom. Once she has moved it, it stays
# where she put it.
# One line on the standard output each time:
#   hang:space | hang:click   (where = phone) hang up, please: the app does it on the phone
#   hung | failed | over      (where = pc) WhatsApp's red button was touched and its call window
#                             is gone | it could not be | the call ended by itself
#   hide                      its cross: the window leaves, the call goes on
# On the standard input: "hang" (the page asks it), "failed" (the phone did not hang up).
# Every text comes from lib/callbar.js (CMCG_CALLBAR: JSON in base64): this file is plain ASCII.
# -Shot <file.png> draws the window in a picture without showing it (-Short: as over WhatsApp).
# CMCG_CALLBAR_APP: the name of the program looked at instead of WhatsApp (checks only).
param([string]$Shot = "", [switch]$Short)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml, System.Drawing, UIAutomationClient, UIAutomationTypes
$d = $null
try { $d = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$env:CMCG_CALLBAR)) | ConvertFrom-Json } catch {}
if (-not $d) { exit 2 }
$pc = $d.where -eq "pc"
$program = if ($env:CMCG_CALLBAR_APP) { [string]$env:CMCG_CALLBAR_APP } else { "WhatsApp" }

Add-Type -ReferencedAssemblies @([System.Windows.Interop.HwndSource].Assembly.Location, [System.Windows.Threading.Dispatcher].Assembly.Location, [System.Xaml.XamlReader].Assembly.Location, [System.Drawing.Bitmap].Assembly.Location) -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Interop;
public static class CmcgBar {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] struct PLACE { public int Length, Flags, Cmd; public POINT Min, Max; public RECT Normal; }
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h, ref PLACE p);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmInt(IntPtr h, int attr, out int v, int size);
  const int ID = 0x4C4E;
  static HwndSource source;
  static bool held;
  public static event Action Space;
  public static void DpiAware() { try { SetProcessDPIAware(); } catch { } }
  // Never the keyboard: a click on the button leaves the program in front where it is.
  public static void Quiet(IntPtr h) { SetWindowLong(h, -20, GetWindowLong(h, -20) | 0x08000000 | 0x00000080); }
  public static bool Grab(IntPtr h) {
    if (held) return true;
    if (source == null) { source = HwndSource.FromHwnd(h); if (source == null) return false; source.AddHook(Hook); }
    held = RegisterHotKey(h, ID, 0x4000, 0x20);
    return held;
  }
  public static void Release(IntPtr h) { if (held) { UnregisterHotKey(h, ID); held = false; } }
  static IntPtr Hook(IntPtr h, int msg, IntPtr w, IntPtr l, ref bool handled) {
    if (msg == 0x0312 && w.ToInt32() == ID) { handled = true; Action e = Space; if (e != null) e(); }
    return IntPtr.Zero;
  }
  public static bool IsApp(IntPtr h, string title) {
    StringBuilder cls = new StringBuilder(80); GetClassName(h, cls, 80);
    if (!cls.ToString().StartsWith("Chrome_WidgetWin")) return false;
    StringBuilder text = new StringBuilder(200); GetWindowText(h, text, 200);
    return text.ToString().StartsWith(title);
  }
  // The visible windows of WhatsApp, the largest (its main window) first: by their normal size,
  // so that a main window made small in the taskbar, or a call window made large, changes nothing.
  static List<IntPtr> Windows(string program) {
    List<IntPtr> all = new List<IntPtr>(); Dictionary<IntPtr, long> area = new Dictionary<IntPtr, long>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      int cloaked = 0;
      if (!IsWindowVisible(h) || (DwmInt(h, 14, out cloaked, 4) == 0 && cloaked != 0)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      try { if (!Process.GetProcessById((int)pid).ProcessName.StartsWith(program, StringComparison.OrdinalIgnoreCase)) return true; } catch { return true; }
      RECT r; GetWindowRect(h, out r);
      PLACE place = new PLACE(); place.Length = Marshal.SizeOf(typeof(PLACE)); if (GetWindowPlacement(h, ref place)) r = place.Normal;
      all.Add(h); area[h] = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
      return true;
    }, IntPtr.Zero);
    all.Sort(delegate (IntPtr a, IntPtr b) { return area[b].CompareTo(area[a]); });
    return all;
  }
  public static int Count(string program) { return Windows(program).Count; }
  // 0: not a window of WhatsApp. 1: its main window (the conversations). 2: another one (a call).
  public static int Kind(IntPtr h, string program) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    try { if (!Process.GetProcessById((int)pid).ProcessName.StartsWith(program, StringComparison.OrdinalIgnoreCase)) return 0; } catch { return 0; }
    List<IntPtr> all = Windows(program);
    return all.Count == 0 || all[0] == h ? 1 : 2;
  }
  // Where a window is, as far as its own screen shows it (a large one goes past the edges).
  [StructLayout(LayoutKind.Sequential)] struct SCREEN { public int Size; public RECT All, Work; public uint Flags; }
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref SCREEN s);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint flags);
  public static int[] Box(IntPtr h) {
    RECT r; GetWindowRect(h, out r);
    SCREEN s = new SCREEN(); s.Size = Marshal.SizeOf(typeof(SCREEN));
    if (GetMonitorInfo(MonitorFromWindow(h, 2), ref s)) { r.Left = Math.Max(r.Left, s.Work.Left); r.Top = Math.Max(r.Top, s.Work.Top); r.Right = Math.Min(r.Right, s.Work.Right); r.Bottom = Math.Min(r.Bottom, s.Work.Bottom); }
    return new int[] { r.Left, r.Top, r.Right, r.Bottom };
  }
  static void Move(IntPtr h, int x, int y) { SetWindowPos(h, IntPtr.Zero, x, y, 0, 0, 0x0015); } // (its size, its level and the keyboard stay)
  static bool Red(byte r, byte g, byte b) { return r > 190 && g < 95 && b < 115 && r - g > 110; }
  // The red button in a picture of the window: one solid red shape, as large as a button, not longer than a strip.
  static bool FindRed(IntPtr h, out int x, out int y) {
    x = y = 0;
    RECT wr; GetWindowRect(h, out wr);
    int w = wr.Right - wr.Left, ht = wr.Bottom - wr.Top;
    if (w < 120 || ht < 80) return false;
    using (Bitmap shot = new Bitmap(w, ht, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(shot)) { IntPtr dc = g.GetHdc(); try { PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); } }
      BitmapData data = shot.LockBits(new Rectangle(0, 0, w, ht), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      byte[] px = new byte[data.Stride * ht]; int stride = data.Stride;
      Marshal.Copy(data.Scan0, px, 0, px.Length); shot.UnlockBits(data);
      bool[] seen = new bool[w * ht]; Stack<int> todo = new Stack<int>(); int best = 0;
      for (int i = 0; i < w * ht; i++) {
        if (seen[i]) continue; seen[i] = true;
        int o = (i / w) * stride + (i % w) * 3;
        if (!Red(px[o + 2], px[o + 1], px[o])) continue;
        int n = 0, x0 = w, x1 = 0, y0 = ht, y1 = 0; todo.Push(i);
        while (todo.Count > 0) {
          int p = todo.Pop(); int cx = p % w, cy = p / w; n++;
          if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
          for (int k = 0; k < 4; k++) {
            int nx = cx + (k == 0 ? 1 : k == 1 ? -1 : 0), ny = cy + (k == 2 ? 1 : k == 3 ? -1 : 0);
            if (nx < 0 || ny < 0 || nx >= w || ny >= ht) continue;
            int q = ny * w + nx; if (seen[q]) continue; seen[q] = true;
            int s = ny * stride + nx * 3; if (Red(px[s + 2], px[s + 1], px[s])) todo.Push(q);
          }
        }
        int bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        if (bw < 24 || bh < 24 || bw > 260 || bh > 130 || bw > bh * 4 || bh > bw * 2 || n < bw * bh * 0.45) continue;
        if (n > best) { best = n; x = wr.Left + (x0 + x1) / 2; y = wr.Top + y0 + (int)((y1 - y0) * 0.22); }
      }
      return best > 0;
    }
  }
  // Touches the red button of the call window (never of the main window, where a picture may be red).
  // own: this small window, which steps aside for a moment when it is the one that covers the button.
  public static bool HangUp(string program, IntPtr own) {
    List<IntPtr> all = Windows(program);
    for (int i = all.Count - 1; i >= 1; i--) {
      IntPtr h = all[i];
      if (IsIconic(h)) { ShowWindow(h, 9); System.Threading.Thread.Sleep(350); }
      int x, y; if (!FindRed(h, out x, out y)) continue;
      BringWindowToTop(h); SetForegroundWindow(h); System.Threading.Thread.Sleep(150);
      POINT p; p.X = x; p.Y = y;
      RECT mine = new RECT(); bool aside = GetAncestor(WindowFromPoint(p), 2) == own && GetWindowRect(own, out mine);
      if (aside) { Move(own, mine.Left, -4000); System.Threading.Thread.Sleep(80); }
      if (GetAncestor(WindowFromPoint(p), 2) != GetAncestor(h, 2)) { if (aside) Move(own, mine.Left, mine.Top); continue; } // something else covers it: nothing is touched
      POINT was; GetCursorPos(out was);
      SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
      mouse_event(2, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(40); mouse_event(4, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(60); SetCursorPos(was.X, was.Y);
      if (aside) Move(own, mine.Left, mine.Top);
      return true;
    }
    return false;
  }
}
"@
[CmcgBar]::DpiAware()

[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="CMCG Agent - call" Width="600" Height="116" WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        Topmost="True" ShowInTaskbar="False" ResizeMode="NoResize" ShowActivated="False" FontFamily="Segoe UI" UseLayoutRounding="True">
  <Grid x:Name="Root" Margin="18">
    <Border CornerRadius="40" Background="#0E2A1C"><Border.Effect><DropShadowEffect BlurRadius="18" ShadowDepth="4" Direction="270" Opacity="0.4" Color="#062B19"/></Border.Effect></Border>
    <DockPanel Margin="24,0,14,0" LastChildFill="True">
      <Button x:Name="Close" DockPanel.Dock="Right" Focusable="False" Cursor="Hand" Width="30" Height="30" Margin="10,0,0,0">
        <Button.Template><ControlTemplate TargetType="Button"><Border Background="Transparent"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="11" Text="&#xE8BB;" Foreground="#A9C7B6" HorizontalAlignment="Center" VerticalAlignment="Center"/></Border></ControlTemplate></Button.Template>
      </Button>
      <Button x:Name="Hang" DockPanel.Dock="Right" Focusable="False" Cursor="Hand" Height="54">
        <Button.Template><ControlTemplate TargetType="Button">
          <Border x:Name="B" CornerRadius="27" Background="#DC2626" Padding="20,0,14,0"><ContentPresenter VerticalAlignment="Center" HorizontalAlignment="Center"/></Border>
          <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Background" Value="#B91C1C"/></Trigger></ControlTemplate.Triggers>
        </ControlTemplate></Button.Template>
        <StackPanel Orientation="Horizontal">
          <TextBlock FontFamily="Segoe MDL2 Assets" FontSize="19" Text="&#xE778;" Foreground="White" VerticalAlignment="Center" Margin="0,1,10,0"/>
          <TextBlock x:Name="HangText" Foreground="White" FontSize="18" FontWeight="Bold" VerticalAlignment="Center"/>
          <Border x:Name="Key" CornerRadius="8" Background="#30FFFFFF" BorderBrush="#AAFFFFFF" BorderThickness="1.3" Padding="10,3,10,5" Margin="14,0,0,0" VerticalAlignment="Center" Opacity="0.35"><TextBlock x:Name="KeyText" Foreground="White" FontSize="13.5" FontWeight="Bold"/></Border>
        </StackPanel>
      </Button>
      <StackPanel VerticalAlignment="Center">
        <StackPanel Orientation="Horizontal"><Ellipse x:Name="Dot" Width="10" Height="10" Fill="#35D07F" VerticalAlignment="Center" Margin="0,1,8,0"/><TextBlock x:Name="Name" Foreground="White" FontSize="17" FontWeight="Bold" MaxWidth="180" TextTrimming="CharacterEllipsis"/></StackPanel>
        <TextBlock x:Name="Sub" Foreground="#BFE0CD" FontSize="13" Margin="0,1,0,0" TextTrimming="CharacterEllipsis" TextWrapping="Wrap" MaxHeight="36"/>
      </StackPanel>
    </DockPanel>
  </Grid>
</Window>
"@
$win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
function Part([string]$name) { $win.FindName($name) }
function ClockText([int]$s) { if ($s -ge 3600) { "{0}:{1:00}:{2:00}" -f [Math]::Floor($s / 3600), ([Math]::Floor($s / 60) % 60), ($s % 60) } else { "{0:00}:{1:00}" -f [Math]::Floor($s / 60), ($s % 60) } }
if ($d.rtl) { (Part "Root").FlowDirection = "RightToLeft" }
$named = [bool]$d.name
(Part "Name").Text = $(if ($named) { [string]$d.name } else { [string]$d.title })
(Part "HangText").Text = [string]$d.hang; (Part "KeyText").Text = [string]$d.key
$script:startedAt = [DateTime]::UtcNow.AddSeconds(-[int]$d.sinceSec)
$script:wrong = ""
function Say { if ($script:wrong) { (Part "Sub").Text = $script:wrong } else { $t = ClockText ([int][Math]::Floor(([DateTime]::UtcNow - $script:startedAt).TotalSeconds)); (Part "Sub").Text = $(if ($named) { "$($d.title)  $t" } else { $t }) } }
Say
function Shape([bool]$small) {
  (Part "Name").MaxWidth = $(if ($small) { 96 } else { 180 })
  (Part "Name").FontSize = $(if ($small -and -not $named) { 13 } else { 17 }) # (no name: the title takes its place, in full)
  (Part "Key").Visibility = $(if ($small -or $script:hanging) { "Collapsed" } else { "Visible" })
  $script:isSmall = $small
  $win.Width = $(if ($small) { 384 } else { 600 }) # (last: the window is drawn again at once, with all the rest in place)
}
$script:hanging = $false; $script:isSmall = $false
if ($Shot) {
  Shape ([bool]$Short)
  (Part "Key").Opacity = 1
  $root = $win.Content; $size = New-Object Windows.Size($win.Width, $win.Height)
  $root.Measure($size); $root.Arrange((New-Object Windows.Rect($size))); $root.UpdateLayout()
  $bmp = New-Object Windows.Media.Imaging.RenderTargetBitmap([int]$win.Width, [int]$win.Height, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
  $bmp.Render($root); $png = New-Object Windows.Media.Imaging.PngBitmapEncoder
  $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp)); $file = [IO.File]::Create($Shot); $png.Save($file); $file.Close()
  exit 0
}

function Out([string]$word) { [Console]::Out.WriteLine($word); [Console]::Out.Flush() }
$script:handle = [IntPtr]::Zero
$script:clickedAt = $null
$script:lost = 0
# She is typing: a text box (or a page that may hold one) has the keyboard. In doubt, yes.
function Typing {
  try {
    $has = [System.Windows.Automation.AutomationElement]::FocusedElement
    if (-not $has) { return $true }
    $type = $has.Current.ControlType
    $kinds = [System.Windows.Automation.ControlType]
    if ($type -eq $kinds::Edit -or $type -eq $kinds::Document -or $type -eq $kinds::ComboBox -or $type -eq $kinds::Custom) { return $true }
    $pattern = $null
    if ($has.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) { return $true }
    return $false
  } catch { return $true }
}
function HangNow([string]$how) {
  if ($script:hanging) { return }
  $script:hanging = $true; $script:wrong = ""
  (Part "HangText").Text = [string]$d.hanging; (Part "Key").Visibility = "Collapsed"
  if (-not $pc) { Out "hang:$how"; return }
  $ok = $false
  try { $ok = [CmcgBar]::HangUp($program, $script:handle) } catch {}
  if ($ok) { $script:clickedAt = [DateTime]::UtcNow } else { NotHung; Out "failed" }
}
function NotHung {
  $script:hanging = $false; $script:clickedAt = $null
  (Part "HangText").Text = [string]$d.hang; (Part "Key").Visibility = $(if ($script:isSmall) { "Collapsed" } else { "Visible" })
  $script:wrong = [string]$d.failed; Say
}
[CmcgBar]::add_Space([Action]{ if (-not $script:hanging) { HangNow "space" } })
(Part "Hang").Add_Click({ HangNow "click" })
(Part "Close").Add_Click({ Out "hide"; $win.Close() })
$script:moved = $false
$win.Add_MouseLeftButtonDown({ $from = "$($win.Left) $($win.Top)"; try { $win.DragMove() } catch {}; if ("$($win.Left) $($win.Top)" -ne $from) { $script:moved = $true } })
# Where it is: "screen" (at the bottom, in the middle), "chats" (over WhatsApp's conversations), "call" (at the
# top: WhatsApp's call window is in front), "app" (not drawn).
$script:where = ""
function Put([string]$where) {
  $box = $(if ($where -eq "chats") { [CmcgBar]::Box($script:front) } else { @(0, 0, 0, 0) })
  $now = "$where $($box -join ' ')"
  if ($now -eq $script:where) { return }
  $script:where = $now
  (Part "Root").Visibility = $(if ($where -eq "app") { "Hidden" } else { "Visible" }) # (nothing drawn: the clicks go through)
  if ($where -eq "app") { return }
  Shape ($where -eq "chats")
  if ($script:moved) { return }
  if ($where -eq "chats") {
    $unit = [Windows.PresentationSource]::FromVisual($win).CompositionTarget.TransformFromDevice.M11
    # The list takes two fifths of the window. When that is too narrow for this one: at the top, over the search.
    $wide = ($box[2] - $box[0]) * $unit * 0.4 -ge $win.Width + 30
    $win.Left = $box[0] * $unit + $(if ($wide) { 48 } else { 0 }) # (beside the column of icons)
    $win.Top = $(if ($wide) { $box[3] * $unit - $win.Height + 8 } else { $box[1] * $unit - 14 })
  } else {
    $work = [Windows.SystemParameters]::WorkArea
    $win.Left = $work.Left + ($work.Width - $win.Width) / 2
    $win.Top = $(if ($where -eq "call") { $work.Top - 10 } else { $work.Bottom - $win.Height - 4 })
  }
}
# What is in front, and so where this window is.
function Look {
  $front = [CmcgBar]::GetForegroundWindow()
  $none = $front -eq [IntPtr]::Zero
  if ($front -ne $script:front) { $script:front = $front; $script:kind = $(if ($none) { 0 } else { [CmcgBar]::Kind($front, $program) }) }
  $script:inApp = -not $none -and [CmcgBar]::IsApp($front, [string]$d.appTitle)
  if ($front -eq $script:handle -or ($none -and $script:where)) { return } # (nothing in front: one window leaves, the next one comes)
  Put $(if ($script:inApp) { "app" } elseif ($script:kind -eq 1) { "chats" } elseif ($script:kind -eq 2) { "call" } else { "screen" })
}

$armAt = [DateTime]::UtcNow.AddMilliseconds([int]$d.armMs)
$reader = New-Object IO.StreamReader([Console]::OpenStandardInput())
$script:line = $reader.ReadLineAsync()
$script:turn = 0
$tick = New-Object Windows.Threading.DispatcherTimer
$tick.Interval = [TimeSpan]::FromMilliseconds(200)
$tick.Add_Tick({
  $script:turn += 1
  if ($script:line.IsCompleted) {
    $word = $script:line.Result
    if ($null -eq $word) { $win.Close(); return } # the app is gone
    $script:line = $reader.ReadLineAsync()
    if ($word -eq "hang") { HangNow "app" } elseif ($word -eq "failed") { NotHung }
  }
  Say
  Look; $front = $script:front; $inApp = $script:inApp
  # Whose key is Space now?
  $free = $false
  if (-not $script:hanging -and [DateTime]::UtcNow -ge $armAt) {
    if ($front -eq [IntPtr]::Zero -or $front -eq $script:handle) { $free = $true }
    elseif ($inApp) { $free = $false; (Part "Key").Opacity = 1 }
    elseif ($script:kind -eq 1) { $free = $false } # she writes there
    else { $free = -not (Typing) }
    if ($free) { $free = [CmcgBar]::Grab($script:handle); (Part "Key").Opacity = $(if ($free) { 1 } else { 0.35 }) }
    elseif (-not $inApp) { (Part "Key").Opacity = 0.35 }
  }
  if (-not $free) { [CmcgBar]::Release($script:handle) }
  if ($pc -and $script:turn % 3 -eq 0) {
    # The call lasts as long as WhatsApp has its second window.
    if ([CmcgBar]::Count($program) -ge 2) {
      $script:lost = 0
      if ($script:clickedAt -and ([DateTime]::UtcNow - $script:clickedAt).TotalSeconds -gt 4) { NotHung; Out "failed" }
    } else {
      $script:lost += 1
      if ($script:lost -ge 2) { Out $(if ($script:clickedAt) { "hung" } else { "over" }); $win.Close() }
    }
  }
})
$win.Add_SourceInitialized({ # before it is drawn for the first time: nothing flashes elsewhere
  $script:handle = (New-Object Windows.Interop.WindowInteropHelper($win)).Handle
  [CmcgBar]::Quiet($script:handle)
  $script:front = [IntPtr]::Zero; $script:kind = 0
  Look
})
$win.Add_Loaded({
  $blink = New-Object Windows.Media.Animation.DoubleAnimation(1, 0.25, (New-Object Windows.Duration([TimeSpan]::FromMilliseconds(700))))
  $blink.AutoReverse = $true; $blink.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
  (Part "Dot").BeginAnimation([Windows.UIElement]::OpacityProperty, $blink)
  $tick.Start()
})
$win.Add_Closed({ $tick.Stop(); try { [CmcgBar]::Release($script:handle) } catch {} })
[void]$win.ShowDialog()
exit 0
