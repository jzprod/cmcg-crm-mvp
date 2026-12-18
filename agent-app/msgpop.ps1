# CMCG Agent - the small window in the corner of the screen when an old prospect writes again
# (started by lib/msgpop.js). It stays over every program for a moment and never takes the
# keyboard: what she is typing goes on where she was typing it. One line on the standard output:
#   reply     her conversation opens in WhatsApp on this PC (this window opens it itself)
#   call      call her back: the app does it
#   open      a click on her name or on her message: the app comes in front with her status
#   later     the cross
#   timeout   nobody answered: the prospect stays on top of the list
# Every text comes from lib/msgpop.js (CMCG_MSGPOP: JSON in base64): this file is plain ASCII.
# -Shot <file.png> draws the window in a picture without showing it.
param([string]$Shot = "")
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml
$d = $null
try { $d = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$env:CMCG_MSGPOP)) | ConvertFrom-Json } catch {}
if (-not $d) { [Console]::Out.WriteLine("error"); exit 2 }
$sec = 25; try { $sec = [Math]::Max(5, [Math]::Min(120, [int]$d.sec)) } catch {}

Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class CmcgPop {
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  // No keyboard, no line in the taskbar.
  public static void Quiet(IntPtr h) { SetWindowLong(h, -20, GetWindowLong(h, -20) | 0x08000000 | 0x00000080); }
  public static bool Front(IntPtr h) {
    if (h == IntPtr.Zero) return false;
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow(); if (fg == h) return true;
    uint pid, me = GetCurrentThreadId(), other = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out pid);
    bool attached = other != 0 && other != me && AttachThreadInput(me, other, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, other, false); }
    if (GetForegroundWindow() == h) return true;
    keybd_event(0x12, 0, 0, UIntPtr.Zero); SetForegroundWindow(h); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    return GetForegroundWindow() == h;
  }
  public static IntPtr AppWindow(string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      StringBuilder cls = new StringBuilder(80); GetClassName(h, cls, 80);
      if (!cls.ToString().StartsWith("Chrome_WidgetWin")) return true;
      StringBuilder text = new StringBuilder(200); GetWindowText(h, text, 200);
      if (text.ToString() != title) return true;
      found = h; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static bool FrontIs(string program) {
    uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    try { return Process.GetProcessById((int)pid).ProcessName.StartsWith(program, StringComparison.OrdinalIgnoreCase); } catch { return false; }
  }
  public static bool FrontProgram(string program) {
    foreach (Process p in Process.GetProcesses()) {
      try { if (p.ProcessName.StartsWith(program, StringComparison.OrdinalIgnoreCase) && p.MainWindowHandle != IntPtr.Zero) return Front(p.MainWindowHandle); } catch { }
    }
    return false;
  }
}
"@

[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="CMCG Agent - message" Width="468" SizeToContent="Height" WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        Topmost="True" ShowInTaskbar="False" ResizeMode="NoResize" ShowActivated="False" FontFamily="Segoe UI" UseLayoutRounding="True">
  <Window.Resources>
    <Style x:Key="Big" TargetType="Button">
      <Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Foreground" Value="White"/><Setter Property="Height" Value="44"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="B" CornerRadius="14" Background="#128C4B" Padding="18,0"><ContentPresenter VerticalAlignment="Center" HorizontalAlignment="Center"/></Border>
        <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Background" Value="#0B7A3E"/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key="Soft" TargetType="Button">
      <Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Foreground" Value="#0B5F31"/><Setter Property="Height" Value="44"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="B" CornerRadius="14" Background="White" BorderBrush="#8CCBA6" BorderThickness="1.5" Padding="16,0"><ContentPresenter VerticalAlignment="Center" HorizontalAlignment="Center"/></Border>
        <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Background" Value="#E3F4EA"/></Trigger></ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
  </Window.Resources>
  <Grid x:Name="Root" Margin="18">
    <Border CornerRadius="22" Background="White" BorderBrush="#BFE3CD" BorderThickness="1"><Border.Effect><DropShadowEffect BlurRadius="20" ShadowDepth="5" Direction="270" Opacity="0.34" Color="#062B19"/></Border.Effect></Border>
    <StackPanel Margin="18,14,14,14">
      <DockPanel LastChildFill="True">
        <Button x:Name="Close" DockPanel.Dock="Right" Focusable="False" Cursor="Hand" Width="30" Height="30">
          <Button.Template><ControlTemplate TargetType="Button"><Border Background="Transparent"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="11" Text="&#xE8BB;" Foreground="#56637F" HorizontalAlignment="Center" VerticalAlignment="Center"/></Border></ControlTemplate></Button.Template>
        </Button>
        <Border DockPanel.Dock="Left" Width="30" Height="30" CornerRadius="10" Background="#128C4B">
          <Viewbox Width="18" Height="18" FlowDirection="LeftToRight"><Path Fill="White" Data="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.15l-.3-.18-3 .78.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.25-.12-1.46-.72-1.69-.8-.23-.08-.39-.12-.56.12-.16.25-.64.8-.78.97-.14.16-.29.18-.54.06a6.7 6.7 0 0 1-3.3-2.9c-.25-.43.25-.4.71-1.33a.45.45 0 0 0-.02-.43c-.06-.12-.56-1.35-.77-1.85-.2-.48-.41-.42-.56-.42h-.48a.92.92 0 0 0-.66.31 2.8 2.8 0 0 0-.87 2.07 4.86 4.86 0 0 0 1.02 2.58 11.1 11.1 0 0 0 4.25 3.76c1.58.68 2.2.74 2.99.62.48-.07 1.46-.6 1.67-1.17.2-.58.2-1.07.14-1.18-.06-.1-.22-.16-.47-.28Z"/></Viewbox>
        </Border>
        <TextBlock x:Name="Badge" FontSize="12.5" FontWeight="Bold" Foreground="#128C4B" VerticalAlignment="Center" Margin="10,0,8,0" TextTrimming="CharacterEllipsis"/>
      </DockPanel>
      <Border x:Name="Body" Background="Transparent" Cursor="Hand" Padding="0,8,6,0">
        <StackPanel>
          <TextBlock x:Name="Name" FontSize="20" FontWeight="Bold" Foreground="#0E1A3D" TextTrimming="CharacterEllipsis"/>
          <TextBlock x:Name="Sub" FontSize="13" Foreground="#3C4A6E" TextTrimming="CharacterEllipsis" Margin="0,1,0,0"/>
          <Border x:Name="QuoteBox" CornerRadius="4,14,14,14" Background="#E7F8EE" Padding="12,8" Margin="0,9,0,0" HorizontalAlignment="Left"><TextBlock x:Name="Quote" FontSize="14.5" Foreground="#0E1A3D" TextWrapping="Wrap" MaxHeight="62" TextTrimming="CharacterEllipsis"/></Border>
        </StackPanel>
      </Border>
      <Grid Margin="0,12,6,0">
        <Grid.ColumnDefinitions><ColumnDefinition Width="1.5*"/><ColumnDefinition Width="10"/><ColumnDefinition Width="1*"/></Grid.ColumnDefinitions>
        <Button x:Name="Reply" Style="{StaticResource Big}"><StackPanel Orientation="Horizontal"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="15" Text="&#xE8BD;" VerticalAlignment="Center" Margin="0,1,9,0"/><TextBlock x:Name="ReplyText" FontSize="16" FontWeight="Bold"/></StackPanel></Button>
        <Button x:Name="Call" Grid.Column="2" Style="{StaticResource Soft}"><StackPanel Orientation="Horizontal"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="15" Text="&#xE717;" VerticalAlignment="Center" Margin="0,1,9,0"/><TextBlock x:Name="CallText" FontSize="15" FontWeight="SemiBold"/></StackPanel></Button>
      </Grid>
      <DockPanel Margin="0,10,6,0" LastChildFill="True">
        <TextBlock x:Name="More" DockPanel.Dock="Right" FontSize="12.5" FontWeight="SemiBold" Foreground="#128C4B" Margin="10,0,0,0"/>
        <Border x:Name="Track" Height="4" CornerRadius="2" Background="#E3EEE7" VerticalAlignment="Center"><Border x:Name="Bar" HorizontalAlignment="Left" Background="#1DC264" CornerRadius="2"/></Border>
      </DockPanel>
    </StackPanel>
  </Grid>
</Window>
"@
$win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
function Part([string]$name) { $win.FindName($name) }
if ($d.rtl) { (Part "Root").FlowDirection = "RightToLeft" }
(Part "Badge").Text = [string]$d.badge; (Part "Name").Text = [string]$d.name; (Part "Sub").Text = [string]$d.sub; (Part "ReplyText").Text = [string]$d.reply
if ($d.quote) { (Part "Quote").Text = [string]$d.quote } else { (Part "QuoteBox").Visibility = "Collapsed" }
if ($d.call) { (Part "CallText").Text = [string]$d.call } else { (Part "Call").Visibility = "Collapsed"; [Windows.Controls.Grid]::SetColumnSpan((Part "Reply"), 3) }
if ($d.more) { (Part "More").Text = [string]$d.more }

if ($Shot) {
  $root = $win.Content
  $root.Measure((New-Object Windows.Size($win.Width, 1000))); $size = New-Object Windows.Size($win.Width, $root.DesiredSize.Height)
  $root.Arrange((New-Object Windows.Rect($size))); $root.UpdateLayout(); (Part "Bar").Width = (Part "Track").ActualWidth * 0.7; $root.UpdateLayout()
  $bmp = New-Object Windows.Media.Imaging.RenderTargetBitmap([int]$size.Width, [int][Math]::Ceiling($size.Height), 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
  $bmp.Render($root); $png = New-Object Windows.Media.Imaging.PngBitmapEncoder
  $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp)); $file = [IO.File]::Create($Shot); $png.Save($file); $file.Close()
  [Console]::Out.WriteLine("shot"); exit 0
}

$script:answer = ""
function ShowApp {
  $app = [CmcgPop]::AppWindow([string]$d.appTitle)
  if ($app -ne [IntPtr]::Zero) { [void][CmcgPop]::Front($app) }
  elseif ($d.open -and (Test-Path -LiteralPath ([string]$d.open))) { Start-Process -FilePath "wscript.exe" -ArgumentList ('"' + [string]$d.open + '"') }
}
function Finish([string]$answer) {
  if ($script:answer) { return }
  $script:answer = $answer
  $end.Stop()
  if ($answer -eq "reply") {
    # Only WhatsApp, alone or on a number: nothing else is ever opened from here.
    if ([string]$d.test -eq "True") { $answer = "reply" }
    elseif ([string]$d.chat -notmatch '^whatsapp://(send\?phone=[0-9]{6,15})?$') { $answer = "error" }
    else { try { Start-Process ([string]$d.chat) } catch { $answer = "no-app" } }
  }
  [Console]::Out.WriteLine($answer); [Console]::Out.Flush()
  if (-not $d.test -and ($answer -eq "open" -or ($answer -eq "call" -and $d.front))) { try { ShowApp } catch {} }
  if ($answer -ne "reply" -or $d.test) { $win.Close(); return }
  # WhatsApp may open behind (Windows keeps the place of the program in front): it is brought forward.
  $win.Hide()
  $script:tries = 0
  $fore = New-Object Windows.Threading.DispatcherTimer
  $fore.Interval = [TimeSpan]::FromMilliseconds(400)
  $fore.Add_Tick({
    $script:tries += 1
    if ([CmcgPop]::FrontIs("WhatsApp") -or $script:tries -ge 20) { $fore.Stop(); $win.Close(); return }
    if ($script:tries -ge 3) { try { [void][CmcgPop]::FrontProgram("WhatsApp") } catch {} }
  }.GetNewClosure())
  $script:fore = $fore
  $fore.Start()
}
(Part "Reply").Add_Click({ Finish "reply" })
(Part "Call").Add_Click({ Finish "call" })
(Part "Close").Add_Click({ Finish "later" })
(Part "Body").Add_MouseLeftButtonUp({ Finish "open" })
$end = New-Object Windows.Threading.DispatcherTimer
$end.Interval = [TimeSpan]::FromSeconds($sec)
$end.Add_Tick({ Finish "timeout" })
function Run-Bar {
  $line = New-Object Windows.Media.Animation.DoubleAnimation((Part "Track").ActualWidth, 0, (New-Object Windows.Duration([TimeSpan]::FromSeconds($sec))))
  (Part "Bar").BeginAnimation([Windows.FrameworkElement]::WidthProperty, $line)
}
# While the mouse is on it, it waits.
$win.Add_MouseEnter({ $end.Stop(); (Part "Bar").BeginAnimation([Windows.FrameworkElement]::WidthProperty, $null); (Part "Bar").Width = (Part "Track").ActualWidth })
$win.Add_MouseLeave({ if (-not $script:answer) { $end.Start(); Run-Bar } })
$win.Add_SourceInitialized({ # before it is drawn for the first time: nothing flashes elsewhere
  [CmcgPop]::Quiet((New-Object Windows.Interop.WindowInteropHelper($win)).Handle)
  $work = [Windows.SystemParameters]::WorkArea
  $win.Left = $(if ($d.rtl) { $work.Left + 2 } else { $work.Right - $win.Width - 2 }); $win.Top = $work.Top + 44
  (Part "Root").Opacity = 0
})
$win.Add_Loaded({
  $soft = New-Object Windows.Media.Animation.CubicEase; $soft.EasingMode = "EaseOut"
  $come = New-Object Windows.Media.Animation.DoubleAnimation(0, 1, (New-Object Windows.Duration([TimeSpan]::FromMilliseconds(220)))); $come.EasingFunction = $soft
  (Part "Root").BeginAnimation([Windows.UIElement]::OpacityProperty, $come)
  $end.Start(); Run-Bar
  if ($d.sound -and (Test-Path -LiteralPath ([string]$d.sound))) { try { $script:player = New-Object System.Media.SoundPlayer ([string]$d.sound); $script:player.Play() } catch {} }
})
[void]$win.ShowDialog()
if (-not $script:answer) { [Console]::Out.WriteLine("later") }
exit 0
