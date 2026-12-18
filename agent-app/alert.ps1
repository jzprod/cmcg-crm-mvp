# CMCG Agent - the "new prospect: call now" window (started by lib/alert.js), and the same
# window for a callback whose time has come ("c'est l'heure de rappeler").
#
# A WhatsApp prospect nobody has contacted yet has just arrived and the agent is free: this
# window comes over every other program, with one big button, a clock that runs since the
# prospect wrote, and her series of calls started at once. It only ANSWERS; lib/alert.js
# starts the call. One line on the standard output, as soon as she answers:
#   call:space | call:click   the big button (Space works even when another program has the keyboard)
#   later                     "in 5 min"
#   later:<minutes>           a callback put off: one of its delay buttons, or her own delay
#   call:enter                the big button by the Enter key, when Enter is its key
#   call:alt                  the other way to call (SIM instead of WhatsApp, or the reverse), button or key
# Space is always a WhatsApp call and Enter a normal one: "enter" says which button Enter presses.
#   close                     the cross, "Fermer" or Esc
#   hide                      a call that comes in (theme "incoming"): the cross or Esc; the window
#                             leaves and the phone goes on ringing ("close" is then "Refuser")
#   timeout                   nobody answered
# After "call" the window stays a moment to say bravo, then closes by itself.
# Every text shown comes from lib/alert.js (CMCG_ALERT: JSON in base64), so this file is plain ASCII.
# -Shot <file.png> draws the window in a picture without showing it; -Shot <file.png> -Won
# draws the bravo screen, -Shot <file.png> -Custom the row of her own delay (design checks).
param([string]$Shot = "", [switch]$Won, [switch]$Custom)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml

$d = $null
try { $d = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$env:CMCG_ALERT)) | ConvertFrom-Json } catch {}
if (-not $d) { [Console]::Out.WriteLine("error:data"); exit 2 }
function Num($value, [int]$fallback, [int]$min, [int]$max) { $n = 0; if ([int]::TryParse([string]$value, [ref]$n)) { [Math]::Max($min, [Math]::Min($max, $n)) } else { $fallback } }
$armMs = Num $d.armMs 1200 300 5000
$timeoutSec = Num $d.timeoutSec 45 5 300
$idleWaitSec = Num $d.idleWaitSec 6 0 20
$sinceSec = Num $d.sinceSec 0 0 864000
$streak = Num $d.streak 0 0 100000
$laters = @(); if ($d.laters) { $laters = @($d.laters) }
$chips = @(); if ($d.custom -and $d.custom.chips) { $chips = @($d.custom.chips) }
$customMax = 1440; $customSec = 60
if ($d.custom) { $customMax = Num $d.custom.max 1440 1 10080; $customSec = Num $d.custom.sec 60 15 300 }

Add-Type -ReferencedAssemblies @([System.Windows.Interop.HwndSource].Assembly.Location, [System.Windows.Threading.Dispatcher].Assembly.Location, [System.Xaml.XamlReader].Assembly.Location) -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Interop;
public static class CmcgAlert {
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  const int ID = 0x4C4D;
  static HwndSource source;
  public static event Action Space;
  public static event Action Enter;
  const int ID2 = 0x4C4F;
  // Space (and Enter, when it calls too) for this window alone, whatever program has the keyboard, while the window is there.
  public static bool Grab(IntPtr h, bool enter) {
    if (source != null) return true;
    source = HwndSource.FromHwnd(h);
    if (source == null) return false;
    source.AddHook(Hook);
    if (enter) RegisterHotKey(h, ID2, 0x4000, 0x0D); // VK_RETURN
    if (RegisterHotKey(h, ID, 0x4000, 0x20)) return true; // no repeat, VK_SPACE
    UnregisterHotKey(h, ID2);
    source.RemoveHook(Hook); source = null;
    return false;
  }
  public static void Release(IntPtr h) {
    if (source == null) return;
    UnregisterHotKey(h, ID); UnregisterHotKey(h, ID2);
    source.RemoveHook(Hook); source = null;
  }
  static IntPtr Hook(IntPtr h, int msg, IntPtr w, IntPtr l, ref bool handled) {
    if (msg == 0x0312 && w.ToInt32() == ID) { handled = true; Action e = Space; if (e != null) e(); }
    if (msg == 0x0312 && w.ToInt32() == ID2) { handled = true; Action e = Enter; if (e != null) e(); }
    return IntPtr.Zero;
  }
  // Milliseconds since the last key or mouse move, anywhere in Windows.
  public static uint IdleMs() {
    LASTINPUTINFO i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    return GetLastInputInfo(ref i) ? unchecked((uint)Environment.TickCount - i.dwTime) : 0;
  }
  // In front, with the keyboard. Windows refuses a plain request from a background program:
  // share the input of the window in front, then (last resort) a tap on Alt.
  public static bool Front(IntPtr h) {
    if (h == IntPtr.Zero) return false;
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return true;
    uint me = GetCurrentThreadId();
    uint other = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, IntPtr.Zero);
    bool attached = other != 0 && other != me && AttachThreadInput(me, other, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(me, other, false); }
    if (GetForegroundWindow() == h) return true;
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    SetForegroundWindow(h);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    return GetForegroundWindow() == h;
  }
  // The app's own window: a Chrome or Edge "app" window whose title is the app's name.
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
}
"@

[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="CMCG Agent" Width="840" Height="700" WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        Topmost="True" ShowInTaskbar="False" ResizeMode="NoResize" WindowStartupLocation="CenterScreen" ShowActivated="True"
        FontFamily="Segoe UI" UseLayoutRounding="True" SnapsToDevicePixels="True">
  <Window.Resources>
    <Style x:Key="CallButton" TargetType="Button">
      <Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Foreground" Value="White"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="B" CornerRadius="48">
          <Border.Background><LinearGradientBrush StartPoint="0,0" EndPoint="1,1"><GradientStop Color="#1DC264" Offset="0"/><GradientStop Color="#0B7A3E" Offset="1"/></LinearGradientBrush></Border.Background>
          <Border.Effect><DropShadowEffect BlurRadius="28" ShadowDepth="9" Direction="270" Opacity="0.42" Color="#0B7A3E"/></Border.Effect>
          <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
        </Border>
        <ControlTemplate.Triggers>
          <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Opacity" Value="0.94"/></Trigger>
          <Trigger Property="IsPressed" Value="True"><Setter TargetName="B" Property="Opacity" Value="0.82"/></Trigger>
        </ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key="SoftButton" TargetType="Button">
      <Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Foreground" Value="#56637F"/>
      <Setter Property="FontSize" Value="15"/><Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="B" CornerRadius="21" Background="Transparent" BorderBrush="#D5DCE6" BorderThickness="1.2" Padding="20,0">
          <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
        </Border>
        <ControlTemplate.Triggers>
          <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Background" Value="#EEF1F6"/></Trigger>
        </ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key="PlainButton" TargetType="Button">
      <Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Foreground" Value="#6B7791"/>
      <Setter Property="FontSize" Value="15"/><Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="B" CornerRadius="21" Background="Transparent" Padding="18,0">
          <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
        </Border>
        <ControlTemplate.Triggers>
          <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Background" Value="#EEF1F6"/></Trigger>
        </ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
    <Style x:Key="HeadButton" TargetType="Button">
      <Setter Property="Focusable" Value="False"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Foreground" Value="White"/>
      <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
        <Border x:Name="B" CornerRadius="20" Background="#26FFFFFF" Width="40" Height="40">
          <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
        </Border>
        <ControlTemplate.Triggers>
          <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="B" Property="Background" Value="#55FFFFFF"/></Trigger>
        </ControlTemplate.Triggers>
      </ControlTemplate></Setter.Value></Setter>
    </Style>
  </Window.Resources>
  <Viewbox Stretch="Uniform"><Grid Width="840" Height="700">
  <Grid x:Name="Root" Margin="40" RenderTransformOrigin="0.5,0.5">
    <Grid.RenderTransform><ScaleTransform x:Name="RootScale" ScaleX="1" ScaleY="1"/></Grid.RenderTransform>
    <Border CornerRadius="30" Background="White">
      <Border.Effect><DropShadowEffect BlurRadius="44" ShadowDepth="12" Direction="270" Opacity="0.42" Color="#062B19"/></Border.Effect>
    </Border>
    <Grid>
      <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
      <Border x:Name="Head" Grid.Row="0" CornerRadius="30,30,0,0" Padding="30,18,22,18">
        <Border.Background><LinearGradientBrush StartPoint="0,0" EndPoint="1,0.6"><GradientStop Color="#0B7A3E" Offset="0"/><GradientStop Color="#17A555" Offset="0.62"/><GradientStop Color="#7BC043" Offset="1"/></LinearGradientBrush></Border.Background>
        <DockPanel LastChildFill="False">
          <Border DockPanel.Dock="Left" CornerRadius="17" Background="#2EFFFFFF" Padding="14,6,16,6" VerticalAlignment="Center">
            <StackPanel Orientation="Horizontal">
              <Ellipse x:Name="Dot" Width="11" Height="11" Fill="#FFE27A" VerticalAlignment="Center" Margin="0,0,9,0"/>
              <TextBlock x:Name="Badge" Foreground="White" FontSize="15" FontWeight="Bold" VerticalAlignment="Center"/>
            </StackPanel>
          </Border>
          <Button x:Name="CloseX" DockPanel.Dock="Right" Style="{StaticResource HeadButton}"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="14" Text="&#xE8BB;"/></Button>
          <Border DockPanel.Dock="Right" CornerRadius="20" Background="#33062B19" Padding="14,5,16,6" Margin="0,0,12,0" VerticalAlignment="Center">
            <StackPanel Orientation="Horizontal">
              <TextBlock FontFamily="Segoe MDL2 Assets" FontSize="16" Text="&#xE916;" Foreground="White" VerticalAlignment="Center" Margin="0,1,8,0"/>
              <TextBlock x:Name="Ago" Foreground="#E6FFFFFF" FontSize="14" VerticalAlignment="Center" Margin="0,0,7,0"/>
              <TextBlock x:Name="Clock" Foreground="White" FontSize="19" FontWeight="Bold" FontFamily="Consolas" VerticalAlignment="Center"/>
            </StackPanel>
          </Border>
        </DockPanel>
      </Border>
      <StackPanel x:Name="Body" Grid.Row="1" Margin="40,18,40,10" VerticalAlignment="Center">
        <TextBlock x:Name="Name" FontSize="36" FontWeight="Bold" Foreground="#0E1A3D" TextAlignment="Center" TextTrimming="CharacterEllipsis"/>
        <TextBlock x:Name="Sub" FontSize="17" Foreground="#56637F" TextAlignment="Center" Margin="0,4,0,0" TextTrimming="CharacterEllipsis"/>
        <Border x:Name="QuoteBox" CornerRadius="14" Background="#F3F8F5" Padding="16,9" Margin="0,12,0,0" HorizontalAlignment="Center" MaxWidth="640">
          <TextBlock x:Name="Quote" FontSize="15.5" FontStyle="Italic" Foreground="#3C4A6E" TextAlignment="Center" TextWrapping="Wrap" MaxHeight="44" TextTrimming="CharacterEllipsis"/>
        </Border>
        <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" Margin="0,14,0,0">
          <Border x:Name="StreakChip" CornerRadius="17" Background="#FFF1DE" Padding="12,6,15,6" Margin="5,0">
            <StackPanel Orientation="Horizontal">
              <Viewbox Width="18" Height="18" Margin="0,0,7,0"><Path Data="M12,2 C12,2 17.5,7 17.5,13.5 C17.5,18 15,21.5 12,21.5 C9,21.5 6.5,18.5 6.5,14.5 C6.5,11.5 8.5,9.5 9.8,7.2 C10.3,9.2 11,10.2 12,10.6 C12.2,8 11.4,5 12,2 Z" Fill="#F97316"/></Viewbox>
              <TextBlock x:Name="StreakText" FontSize="15" FontWeight="Bold" Foreground="#B45309" VerticalAlignment="Center"/>
            </StackPanel>
          </Border>
          <Border x:Name="TodayChip" CornerRadius="17" Background="#E3F4EA" Padding="12,6,15,6" Margin="5,0">
            <StackPanel Orientation="Horizontal">
              <Viewbox Width="16" Height="18" Margin="0,0,7,0"><Path Data="M13,2 L5,13.5 L11,13.5 L10,22 L19,10 L13,10 Z" Fill="#0B7A3E"/></Viewbox>
              <TextBlock x:Name="TodayText" FontSize="15" FontWeight="Bold" Foreground="#0B7A3E" VerticalAlignment="Center"/>
            </StackPanel>
          </Border>
          <Border x:Name="RankChip" CornerRadius="17" Background="#FFF3C4" Padding="12,6,15,6" Margin="5,0">
            <StackPanel Orientation="Horizontal">
              <Viewbox Width="18" Height="18" Margin="0,0,7,0"><Path Data="M7,3 H17 V5 H20 V8 C20,10.2 18.4,12 16.3,12.4 C15.5,13.9 14.2,15 12.7,15.3 V18 H16 V21 H8 V18 H11.3 V15.3 C9.8,15 8.5,13.9 7.7,12.4 C5.6,12 4,10.2 4,8 V5 H7 Z" Fill="#D99A00"/></Viewbox>
              <TextBlock x:Name="RankText" FontSize="15" FontWeight="Bold" Foreground="#8A5A00" VerticalAlignment="Center"/>
            </StackPanel>
          </Border>
          <Border x:Name="BestChip" CornerRadius="17" Background="#ECEBFB" Padding="12,6,15,6" Margin="5,0">
            <StackPanel Orientation="Horizontal">
              <Viewbox Width="18" Height="18" Margin="0,0,7,0"><Path Data="M12,2 L14.9,8.6 L22,9.3 L16.6,14 L18.2,21 L12,17.3 L5.8,21 L7.4,14 L2,9.3 L9.1,8.6 Z" Fill="#5B50D6"/></Viewbox>
              <TextBlock x:Name="BestText" FontSize="15" FontWeight="Bold" Foreground="#4338CA" VerticalAlignment="Center"/>
            </StackPanel>
          </Border>
        </StackPanel>
        <TextBlock x:Name="Cheer" FontSize="18" FontWeight="SemiBold" Foreground="#0B7A3E" TextAlignment="Center" Margin="0,14,0,0" TextWrapping="Wrap"/>
        <Grid Height="134" Margin="0,6,0,0">
          <Border x:Name="Pulse1" Width="610" Height="96" CornerRadius="48" Background="#1DC264" Opacity="0" RenderTransformOrigin="0.5,0.5"><Border.RenderTransform><ScaleTransform x:Name="Pulse1Scale"/></Border.RenderTransform></Border>
          <Border x:Name="Pulse2" Width="610" Height="96" CornerRadius="48" Background="#1DC264" Opacity="0" RenderTransformOrigin="0.5,0.5"><Border.RenderTransform><ScaleTransform x:Name="Pulse2Scale"/></Border.RenderTransform></Border>
          <Grid Width="610" Height="96" RenderTransformOrigin="0.5,0.5">
            <Grid.RenderTransform><ScaleTransform x:Name="CallScale"/></Grid.RenderTransform>
            <Button x:Name="Call" Style="{StaticResource CallButton}">
              <StackPanel Orientation="Horizontal">
                <TextBlock x:Name="CallIcon" FontFamily="Segoe MDL2 Assets" FontSize="32" Text="&#xE717;" VerticalAlignment="Center" Margin="0,2,18,0" RenderTransformOrigin="0.5,0.5">
                  <TextBlock.RenderTransform><RotateTransform x:Name="CallIconTurn"/></TextBlock.RenderTransform>
                </TextBlock>
                <StackPanel VerticalAlignment="Center">
                  <TextBlock x:Name="CallText" FontSize="29" FontWeight="Bold"/>
                  <TextBlock x:Name="CallSub" FontSize="14" Foreground="#E6FFFFFF" Margin="1,-1,0,0"/>
                </StackPanel>
                <Border x:Name="Key" CornerRadius="9" Background="#30FFFFFF" BorderBrush="#AAFFFFFF" BorderThickness="1.5" Padding="14,5,14,7" Margin="26,0,0,0" VerticalAlignment="Center" Opacity="0.4">
                  <TextBlock x:Name="KeyText" FontSize="16" FontWeight="Bold"/>
                </Border>
              </StackPanel>
            </Button>
            <Grid IsHitTestVisible="False">
              <Grid.Clip><RectangleGeometry Rect="0,0,610,96" RadiusX="48" RadiusY="48"/></Grid.Clip>
              <Rectangle x:Name="Shine" Width="150" HorizontalAlignment="Left" Opacity="0.55">
                <Rectangle.Fill><LinearGradientBrush StartPoint="0,0" EndPoint="1,0"><GradientStop Color="#00FFFFFF" Offset="0"/><GradientStop Color="#70FFFFFF" Offset="0.5"/><GradientStop Color="#00FFFFFF" Offset="1"/></LinearGradientBrush></Rectangle.Fill>
                <Rectangle.RenderTransform><TransformGroup><SkewTransform AngleX="-22"/><TranslateTransform x:Name="ShineMove" X="-260"/></TransformGroup></Rectangle.RenderTransform>
              </Rectangle>
            </Grid>
          </Grid>
        </Grid>
        <Button x:Name="Alt" Style="{StaticResource SoftButton}" Foreground="#0B7A3E" FontSize="16" Height="46" HorizontalAlignment="Center" Margin="0,-6,0,10" Visibility="Collapsed">
          <StackPanel Orientation="Horizontal"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="16" Text="&#xE717;" VerticalAlignment="Center" Margin="0,1,10,0"/><TextBlock x:Name="AltText" VerticalAlignment="Center"/>
            <Border x:Name="AltKey" CornerRadius="8" Background="#E3F4EA" BorderBrush="#8CCBA6" BorderThickness="1.3" Padding="10,2,10,4" Margin="14,0,-6,0" VerticalAlignment="Center" Opacity="0.4" Visibility="Collapsed"><TextBlock x:Name="AltKeyText" FontSize="14" FontWeight="Bold"/></Border></StackPanel>
        </Button>
        <StackPanel x:Name="Choices" Orientation="Horizontal" HorizontalAlignment="Center">
          <Button x:Name="Later" Style="{StaticResource SoftButton}" Height="42">
            <StackPanel Orientation="Horizontal"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="15" Text="&#xE823;" VerticalAlignment="Center" Margin="0,1,9,0"/><TextBlock x:Name="LaterText" VerticalAlignment="Center"/></StackPanel>
          </Button>
          <Button x:Name="Later2" Style="{StaticResource SoftButton}" Height="42" Margin="8,0,0,0" Visibility="Collapsed">
            <StackPanel Orientation="Horizontal"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="15" Text="&#xE823;" VerticalAlignment="Center" Margin="0,1,9,0"/><TextBlock x:Name="Later2Text" VerticalAlignment="Center"/></StackPanel>
          </Button>
          <Button x:Name="Custom" Style="{StaticResource SoftButton}" Height="42" Margin="8,0,0,0" Visibility="Collapsed">
            <StackPanel Orientation="Horizontal"><TextBlock FontFamily="Segoe MDL2 Assets" FontSize="15" Text="&#xE70F;" VerticalAlignment="Center" Margin="0,1,9,0"/><TextBlock x:Name="CustomText" VerticalAlignment="Center"/></StackPanel>
          </Button>
          <Button x:Name="Close" Style="{StaticResource PlainButton}" Height="42" Margin="8,0,0,0"><TextBlock x:Name="CloseText"/></Button>
        </StackPanel>
        <StackPanel x:Name="CustomRow" HorizontalAlignment="Center" Visibility="Collapsed">
          <TextBlock x:Name="CustomTitle" FontSize="15" FontWeight="SemiBold" Foreground="#56637F" TextAlignment="Center" Margin="0,0,0,8"/>
          <StackPanel Orientation="Horizontal" HorizontalAlignment="Center">
            <Button x:Name="Chip1" Style="{StaticResource SoftButton}" Height="42" Margin="0,0,8,0" Visibility="Collapsed"><TextBlock x:Name="Chip1Text"/></Button>
            <Button x:Name="Chip2" Style="{StaticResource SoftButton}" Height="42" Margin="0,0,8,0" Visibility="Collapsed"><TextBlock x:Name="Chip2Text"/></Button>
            <Button x:Name="Chip3" Style="{StaticResource SoftButton}" Height="42" Margin="0,0,8,0" Visibility="Collapsed"><TextBlock x:Name="Chip3Text"/></Button>
            <Border x:Name="CustomEdge" CornerRadius="21" BorderBrush="#D5DCE6" BorderThickness="1.5" Background="White" Height="42" Padding="12,0,14,0">
              <StackPanel Orientation="Horizontal">
                <TextBox x:Name="CustomBox" Width="58" MaxLength="4" FontSize="19" FontWeight="Bold" Foreground="#0E1A3D" BorderThickness="0" Background="Transparent" VerticalAlignment="Center" TextAlignment="Center" Padding="0"/>
                <TextBlock x:Name="CustomUnit" FontSize="15" FontWeight="SemiBold" Foreground="#56637F" VerticalAlignment="Center" Margin="2,0,0,0"/>
              </StackPanel>
            </Border>
            <Button x:Name="CustomOk" Style="{StaticResource CallButton}" Width="74" Height="42" Margin="8,0,0,0"><TextBlock x:Name="CustomOkText" FontSize="16" FontWeight="Bold"/></Button>
            <Button x:Name="CustomBack" Style="{StaticResource PlainButton}" Height="42" Margin="4,0,0,0"><TextBlock x:Name="CustomBackText"/></Button>
          </StackPanel>
        </StackPanel>
        <TextBlock x:Name="Lose" FontSize="13.5" Foreground="#8A93A8" TextAlignment="Center" Margin="0,7,0,0" Visibility="Collapsed"/>
        <TextBlock x:Name="Note" FontSize="14" Foreground="#B45309" FontWeight="SemiBold" TextAlignment="Center" Margin="0,7,0,0" Visibility="Collapsed"/>
      </StackPanel>
      <Border Grid.Row="2" x:Name="Track" Height="6" CornerRadius="3" Background="#E3EEE7" Margin="40,0,40,18">
        <Border x:Name="Bar" HorizontalAlignment="Left" Background="#1DC264" CornerRadius="3"/>
      </Border>
      <Border x:Name="Win" Grid.Row="1" Grid.RowSpan="2" Background="White" CornerRadius="0,0,30,30" Visibility="Collapsed">
        <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center">
          <Grid Width="116" Height="116" RenderTransformOrigin="0.5,0.5">
            <Grid.RenderTransform><ScaleTransform x:Name="WinBadge" ScaleX="1" ScaleY="1"/></Grid.RenderTransform>
            <Ellipse><Ellipse.Fill><LinearGradientBrush StartPoint="0,0" EndPoint="1,1"><GradientStop Color="#1DC264" Offset="0"/><GradientStop Color="#0B7A3E" Offset="1"/></LinearGradientBrush></Ellipse.Fill></Ellipse>
            <Path Data="M34,60 L52,78 L84,42" Stroke="White" StrokeThickness="11" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
          </Grid>
          <TextBlock x:Name="WinTitle" FontSize="42" FontWeight="Bold" Foreground="#0E1A3D" TextAlignment="Center" Margin="0,16,0,0"/>
          <TextBlock x:Name="WinSpeed" FontSize="20" Foreground="#56637F" TextAlignment="Center" Margin="0,4,0,0"/>
          <Border x:Name="WinStreakChip" CornerRadius="24" Background="#FFF1DE" Padding="20,9,24,9" Margin="0,18,0,0" HorizontalAlignment="Center">
            <StackPanel Orientation="Horizontal">
              <Viewbox Width="26" Height="26" Margin="0,0,10,0"><Path Data="M12,2 C12,2 17.5,7 17.5,13.5 C17.5,18 15,21.5 12,21.5 C9,21.5 6.5,18.5 6.5,14.5 C6.5,11.5 8.5,9.5 9.8,7.2 C10.3,9.2 11,10.2 12,10.6 C12.2,8 11.4,5 12,2 Z" Fill="#F97316"/></Viewbox>
              <TextBlock x:Name="WinStreak" FontSize="24" FontWeight="Bold" Foreground="#B45309" VerticalAlignment="Center"/>
            </StackPanel>
          </Border>
          <TextBlock x:Name="WinRecord" FontSize="17" FontWeight="Bold" Foreground="#4338CA" TextAlignment="Center" Margin="0,12,0,0" Visibility="Collapsed"/>
          <TextBlock x:Name="WinRank" FontSize="19" FontWeight="Bold" Foreground="#8A5A00" TextAlignment="Center" Margin="0,10,0,0" Visibility="Collapsed"/>
          <TextBlock x:Name="WinNote" FontSize="14" Foreground="#B45309" FontWeight="SemiBold" TextAlignment="Center" Margin="0,12,0,0" Visibility="Collapsed"/>
        </StackPanel>
      </Border>
      <Canvas x:Name="Confetti" Grid.RowSpan="3" IsHitTestVisible="False" ClipToBounds="True"/>
    </Grid>
  </Grid>
  </Grid></Viewbox>
</Window>
"@
$win = [Windows.Markup.XamlReader]::Load((New-Object System.Xml.XmlNodeReader $xaml))
function Part([string]$name) { $win.FindName($name) }
function Text([string]$name, $value) { (Part $name).Text = [string]$value }
function ClockText([int]$seconds) {
  if ($seconds -ge 3600) { "{0}:{1:00}:{2:00}" -f [Math]::Floor($seconds / 3600), ([Math]::Floor($seconds / 60) % 60), ($seconds % 60) }
  else { "{0:00}:{1:00}" -f [Math]::Floor($seconds / 60), ($seconds % 60) }
}

Text "Badge" $d.badge; Text "Ago" $d.ago; Text "Clock" (ClockText $sinceSec); Text "Name" $d.name; Text "Sub" $d.sub; Text "Cheer" $d.cheer
Text "CallText" $d.call; Text "CallSub" $d.callSub; Text "KeyText" $d.key; Text "CloseText" $d.close
# Later: one button ("later"), or one per delay of a callback ("later:<minutes>") and her own delay.
if ($laters.Count -ge 1) { Text "LaterText" $laters[0].label } elseif ($d.later) { Text "LaterText" $d.later } else { (Part "Later").Visibility = "Collapsed" }
if ($laters.Count -ge 2) { Text "Later2Text" $laters[1].label; (Part "Later2").Visibility = "Visible" }
if ($d.custom) {
  Text "CustomText" $d.custom.label; (Part "Custom").Visibility = "Visible"
  Text "CustomTitle" $d.custom.title; Text "CustomUnit" $d.custom.unit; Text "CustomOkText" $d.custom.ok; Text "CustomBackText" $d.custom.back
  for ($i = 0; $i -lt [Math]::Min(3, $chips.Count); $i++) { Text ("Chip{0}Text" -f ($i + 1)) $chips[$i].label; (Part ("Chip{0}" -f ($i + 1))).Visibility = "Visible" }
}
if ($d.alt) { Text "AltText" $d.alt; (Part "Alt").Visibility = "Visible"; if ($d.altKey) { Text "AltKeyText" $d.altKey; (Part "AltKey").Visibility = "Visible" } }
# What each key answers ("" : nothing). Enter works only when there is a normal call to make.
$spaceSays = "call:space"; $enterSays = ""
if ($d.enter -eq "call") { $enterSays = "call:enter"; $spaceSays = $(if ($d.alt) { "call:alt" } else { "" }) } elseif ($d.enter -eq "alt" -and $d.alt) { $enterSays = "call:alt" }
if ($d.rtl) { (Part "Root").FlowDirection = "RightToLeft"; (Part "Clock").FlowDirection = "LeftToRight" }
# A callback: the amber of the "A rappeler" status (the call button stays green).
function Paint([string]$hex) { New-Object Windows.Media.SolidColorBrush([Windows.Media.ColorConverter]::ConvertFromString($hex)) }
if ($d.theme -eq "callback") {
  $head = New-Object Windows.Media.LinearGradientBrush
  $head.StartPoint = New-Object Windows.Point(0, 0); $head.EndPoint = New-Object Windows.Point(1, 0.6)
  foreach ($stop in @(@("#9A3F06", 0), @("#D97706", 0.62), @("#F5A524", 1))) { [void]$head.GradientStops.Add((New-Object Windows.Media.GradientStop([Windows.Media.ColorConverter]::ConvertFromString($stop[0]), [double]$stop[1]))) }
  (Part "Head").Background = $head
  (Part "Dot").Fill = Paint "#FFFFFF"
  (Part "QuoteBox").Background = Paint "#FFF6E9"
  (Part "Cheer").Foreground = Paint "#9A3F06"
  (Part "Track").Background = Paint "#F4E6D2"
  (Part "Bar").Background = Paint "#E8890C"
}
# A call that comes in: blue, and "Refuser" in red. Its cross only hides the window.
$away = "close"
if ($d.theme -eq "incoming") {
  $away = "hide"
  $head = New-Object Windows.Media.LinearGradientBrush
  $head.StartPoint = New-Object Windows.Point(0, 0); $head.EndPoint = New-Object Windows.Point(1, 0.6)
  foreach ($stop in @(@("#0B3B6F", 0), @("#1565C0", 0.62), @("#2F8DEB", 1))) { [void]$head.GradientStops.Add((New-Object Windows.Media.GradientStop([Windows.Media.ColorConverter]::ConvertFromString($stop[0]), [double]$stop[1]))) }
  (Part "Head").Background = $head
  (Part "Dot").Fill = Paint "#FFFFFF"
  (Part "Cheer").Foreground = Paint "#0B3B6F"
  (Part "Track").Background = Paint "#DCE9F8"
  (Part "Bar").Background = Paint "#1565C0"
  (Part "Close").Foreground = Paint "#C62828"; (Part "Close").FontSize = 17; (Part "Close").FontWeight = "Bold"
}
if ($d.quote) { Text "Quote" $d.quote } else { (Part "QuoteBox").Visibility = "Collapsed" }
foreach ($chip in "Streak", "Today", "Rank", "Best") { $value = $d.("{0}Text" -f $chip.ToLower()); if ($value) { Text "${chip}Text" $value } else { (Part "${chip}Chip").Visibility = "Collapsed" } }
if ($d.lose) { Text "Lose" $d.lose; (Part "Lose").Visibility = "Visible" }
if ($d.note) { Text "Note" $d.note; (Part "Note").Visibility = "Visible"; Text "WinNote" $d.note; (Part "WinNote").Visibility = "Visible" }
if (-not $d.key) { (Part "Key").Visibility = "Collapsed" }

# The bravo screen: how fast she answered, and her series with this call in it.
function ShowWon([int]$seconds) {
  Text "WinTitle" $d.winTitle
  $speed = if ($seconds -ge 90) { ([string]$d.winSpeedMin).Replace("{n}", [string][Math]::Round($seconds / 60)) } else { ([string]$d.winSpeedSec).Replace("{n}", [string]$seconds) }
  Text "WinSpeed" $speed
  if ($d.winStreak) { Text "WinStreak" (([string]$d.winStreak).Replace("{n}", [string]($streak + 1))) } else { (Part "WinStreakChip").Visibility = "Collapsed" }
  if ($d.winRecord -and ($streak + 1) -gt (Num $d.best 0 0 100000)) { Text "WinRecord" $d.winRecord; (Part "WinRecord").Visibility = "Visible" }
  # Her place among the agents once this prospect is called at once.
  if ($d.winRank) { Text "WinRank" $d.winRank; (Part "WinRank").Visibility = "Visible" }
  (Part "Win").Visibility = "Visible"
}

if ($Shot) {
  (Part "Key").Opacity = 1; (Part "AltKey").Opacity = 1
  if ($Won) { ShowWon 8 }
  if ($Custom -and $d.custom) { (Part "Choices").Visibility = "Collapsed"; (Part "Alt").Visibility = "Collapsed"; (Part "Lose").Visibility = "Collapsed"; (Part "CustomRow").Visibility = "Visible"; (Part "CustomBox").Text = "45" }
  $root = $win.Content
  $size = New-Object Windows.Size($win.Width, $win.Height)
  $root.Measure($size); $root.Arrange((New-Object Windows.Rect($size))); $root.UpdateLayout()
  (Part "Bar").Width = (Part "Track").ActualWidth * 0.7; (Part "ShineMove").X = 190; $root.UpdateLayout()
  $bmp = New-Object Windows.Media.Imaging.RenderTargetBitmap([int]$win.Width, [int]$win.Height, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
  $bmp.Render($root)
  $png = New-Object Windows.Media.Imaging.PngBitmapEncoder
  $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp))
  $file = [IO.File]::Create($Shot); $png.Save($file); $file.Close()
  [Console]::Out.WriteLine("shot"); exit 0
}

$script:answer = ""
$script:custom = $false
$script:armed = $false
$script:amber = $false
$script:handle = [IntPtr]::Zero
$script:shownAt = [DateTime]::UtcNow
$script:players = @()
# A sound file: .wav by Windows' own player, the others (mp3, m4a) by the media player.
function PlaySound([string]$file) {
  try {
    if (-not $file -or -not (Test-Path -LiteralPath $file)) { return }
    if ([IO.Path]::GetExtension($file) -ieq ".wav") { $player = New-Object System.Media.SoundPlayer $file; $player.Play() }
    else { $player = New-Object System.Windows.Media.MediaPlayer; $player.Volume = 1; $player.Open((New-Object Uri $file)); $player.Play() }
    $script:players += $player
  } catch {}
}
function Animate($target, $property, [double]$from, [double]$to, [int]$ms, [int]$beginMs = 0, [switch]$Forever, [switch]$Back, $ease = $null) {
  $a = New-Object Windows.Media.Animation.DoubleAnimation($from, $to, (New-Object Windows.Duration([TimeSpan]::FromMilliseconds($ms))))
  $a.BeginTime = [TimeSpan]::FromMilliseconds($beginMs)
  if ($Forever) { $a.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever }
  if ($Back) { $a.AutoReverse = $true }
  if ($ease) { $a.EasingFunction = $ease }
  $target.BeginAnimation($property, $a)
}
function Frames([int]$totalMs, $points) {
  $k = New-Object Windows.Media.Animation.DoubleAnimationUsingKeyFrames
  $k.Duration = New-Object Windows.Duration([TimeSpan]::FromMilliseconds($totalMs))
  $k.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
  foreach ($p in $points) { [void]$k.KeyFrames.Add((New-Object Windows.Media.Animation.LinearDoubleKeyFrame([double]$p[1], [Windows.Media.Animation.KeyTime]::FromTimeSpan([TimeSpan]::FromMilliseconds([int]$p[0]))))) }
  $k
}
function Seconds() { $sinceSec + [int][Math]::Floor(([DateTime]::UtcNow - $script:shownAt).TotalSeconds) }
$bye = New-Object Windows.Threading.DispatcherTimer
$bye.Interval = [TimeSpan]::FromMilliseconds(1700)
$bye.Add_Tick({ $bye.Stop(); $win.Close() })
function Celebrate {
  ShowWon (Seconds)
  PlaySound ([string]$d.winSound)
  $out = New-Object Windows.Media.Animation.CubicEase; $out.EasingMode = "EaseOut"
  $back = New-Object Windows.Media.Animation.BackEase; $back.EasingMode = "EaseOut"; $back.Amplitude = 0.9
  $scale = [Windows.Media.ScaleTransform]
  Animate (Part "Win") ([Windows.UIElement]::OpacityProperty) 0 1 160 0 -ease $out
  Animate (Part "WinBadge") ($scale::ScaleXProperty) 0.3 1 420 0 -ease $back
  Animate (Part "WinBadge") ($scale::ScaleYProperty) 0.3 1 420 0 -ease $back
  $canvas = Part "Confetti"
  $colors = "#1DC264", "#7BC043", "#F97316", "#FFC83D", "#5B50D6", "#EC4899", "#38BDF8"
  $rnd = New-Object Random
  $width = [double]$canvas.ActualWidth; $height = [double]$canvas.ActualHeight
  for ($i = 0; $i -lt 46; $i++) {
    $piece = New-Object Windows.Shapes.Rectangle
    $piece.Width = 7 + $rnd.Next(7); $piece.Height = 10 + $rnd.Next(9); $piece.RadiusX = 2; $piece.RadiusY = 2
    $piece.Fill = New-Object Windows.Media.SolidColorBrush([Windows.Media.ColorConverter]::ConvertFromString($colors[$rnd.Next($colors.Length)]))
    $move = New-Object Windows.Media.TranslateTransform; $turn = New-Object Windows.Media.RotateTransform
    $group = New-Object Windows.Media.TransformGroup; [void]$group.Children.Add($turn); [void]$group.Children.Add($move)
    $piece.RenderTransform = $group; $piece.RenderTransformOrigin = New-Object Windows.Point(0.5, 0.5)
    [Windows.Controls.Canvas]::SetLeft($piece, $rnd.NextDouble() * $width); [Windows.Controls.Canvas]::SetTop($piece, -24)
    [void]$canvas.Children.Add($piece)
    $delay = $rnd.Next(380); $fall = 1100 + $rnd.Next(700)
    Animate $move ([Windows.Media.TranslateTransform]::YProperty) 0 ($height + 60) $fall $delay
    Animate $move ([Windows.Media.TranslateTransform]::XProperty) 0 ($rnd.Next(-90, 90)) $fall $delay
    Animate $turn ([Windows.Media.RotateTransform]::AngleProperty) 0 ($rnd.Next(-540, 540)) $fall $delay
  }
  $bye.Start()
}
function Finish([string]$answer) {
  if ($script:answer) { return }
  $script:answer = $answer
  # The answer first: the call starts while the window says bravo.
  [Console]::Out.WriteLine($answer); [Console]::Out.Flush()
  $arm.Stop(); $end.Stop(); $tick.Stop()
  try { [CmcgAlert]::Release($script:handle) } catch {}
  if ($answer -notlike "call*") { $win.Close(); return }
  # The call is noted in the app: its window comes in front while this program still may ask for it.
  if ($d.front) {
    try {
      $app = [CmcgAlert]::AppWindow([string]$d.appTitle)
      if ($app -ne [IntPtr]::Zero) { [void][CmcgAlert]::Front($app) }
      elseif ($d.open -and (Test-Path -LiteralPath ([string]$d.open))) { Start-Process -FilePath "wscript.exe" -ArgumentList ('"' + [string]$d.open + '"') }
    } catch {}
  }
  try { Celebrate } catch { $win.Close() }
}
# The line that empties while the window waits for an answer.
function RunBar([int]$seconds) {
  $bar = Part "Bar"
  $bar.BeginAnimation([Windows.FrameworkElement]::WidthProperty, $null)
  $bar.Width = (Part "Track").ActualWidth
  Animate $bar ([Windows.FrameworkElement]::WidthProperty) (Part "Track").ActualWidth 0 ($seconds * 1000)
}
function Wait([int]$seconds) { $end.Stop(); $end.Interval = [TimeSpan]::FromSeconds($seconds); $end.Start(); RunBar $seconds }
# Her own delay: the buttons give way to a row where she types minutes. While it is open
# Space types nothing and calls nobody, Enter answers, Esc comes back to the buttons.
function OpenCustom {
  if ($script:answer -or $script:custom) { return }
  $script:custom = $true
  try { [CmcgAlert]::Release($script:handle) } catch {}
  foreach ($name in "Choices", "Alt", "Lose") { (Part $name).Visibility = "Collapsed" }
  (Part "CustomRow").Visibility = "Visible"
  Wait $customSec
  [void]$win.Activate(); [void](Part "CustomBox").Focus()
}
function CloseCustom {
  if (-not $script:custom) { return }
  $script:custom = $false
  (Part "CustomRow").Visibility = "Collapsed"; (Part "Choices").Visibility = "Visible"
  if ($d.alt) { (Part "Alt").Visibility = "Visible" }
  if ($d.lose) { (Part "Lose").Visibility = "Visible" }
  if ($script:armed) { try { [void][CmcgAlert]::Grab($script:handle, [bool]$enterSays) } catch {} }
  Wait $timeoutSec
}
function CustomAnswer {
  $minutes = 0
  if ([int]::TryParse(([string](Part "CustomBox").Text).Trim(), [ref]$minutes) -and $minutes -ge 1 -and $minutes -le $customMax) { Finish "later:$minutes" }
  else { (Part "CustomEdge").BorderBrush = Paint "#DC2626"; [void](Part "CustomBox").Focus() }
}
[CmcgAlert]::add_Space([Action]{ if ($script:armed -and -not $script:custom -and $spaceSays) { Finish $spaceSays } })
[CmcgAlert]::add_Enter([Action]{ if ($script:armed -and -not $script:custom -and $enterSays) { Finish $enterSays } })
(Part "Call").Add_Click({ Finish "call:click" })
(Part "Alt").Add_Click({ Finish "call:alt" })
(Part "Later").Add_Click({ if ($laters.Count -ge 1) { Finish ("later:{0}" -f (Num $laters[0].minutes 5 1 $customMax)) } else { Finish "later" } })
(Part "Later2").Add_Click({ if ($laters.Count -ge 2) { Finish ("later:{0}" -f (Num $laters[1].minutes 10 1 $customMax)) } })
(Part "Custom").Add_Click({ OpenCustom })
(Part "Chip1").Add_Click({ if ($chips.Count -ge 1) { Finish ("later:{0}" -f (Num $chips[0].minutes 15 1 $customMax)) } })
(Part "Chip2").Add_Click({ if ($chips.Count -ge 2) { Finish ("later:{0}" -f (Num $chips[1].minutes 30 1 $customMax)) } })
(Part "Chip3").Add_Click({ if ($chips.Count -ge 3) { Finish ("later:{0}" -f (Num $chips[2].minutes 60 1 $customMax)) } })
(Part "CustomOk").Add_Click({ CustomAnswer })
(Part "CustomBack").Add_Click({ CloseCustom })
(Part "CustomBox").Add_PreviewTextInput({ param($sender, $e) $e.Handled = -not ([string]$e.Text -match '^[0-9]+$') })
(Part "CustomBox").Add_TextChanged({ (Part "CustomEdge").BorderBrush = Paint "#D5DCE6" })
(Part "Close").Add_Click({ Finish "close" })
(Part "CloseX").Add_Click({ Finish $away })
$win.Add_PreviewKeyDown({
  param($sender, $e)
  if ($script:custom) {
    if ($e.Key -eq "Escape") { $e.Handled = $true; CloseCustom }
    elseif ($e.Key -eq "Return") { $e.Handled = $true; CustomAnswer }
    elseif ($e.Key -eq "Space") { $e.Handled = $true }
    return
  }
  if ($e.Key -eq "Escape") { $e.Handled = $true; Finish $away }
  elseif ($e.Key -eq "Space") { $e.Handled = $true; if ($script:armed -and -not $e.IsRepeat -and $spaceSays) { Finish $spaceSays } }
  elseif ($e.Key -eq "Return") { $e.Handled = $true; if ($script:armed -and -not $e.IsRepeat -and $enterSays) { Finish $enterSays } }
})
$win.Add_MouseLeftButtonDown({ try { $win.DragMove() } catch {} })

$arm = New-Object Windows.Threading.DispatcherTimer
$arm.Interval = [TimeSpan]::FromMilliseconds($armMs)
$arm.Add_Tick({
  $arm.Stop()
  $script:armed = $true
  # Space for this window even when another program has the keyboard; refused by Windows
  # (another program holds it): Space still works while this window has the keyboard.
  $everywhere = $false
  if (-not $script:custom) { try { $everywhere = [CmcgAlert]::Grab($script:handle, [bool]$enterSays) } catch {} }
  if ($d.debug) { [Console]::Error.WriteLine("armed: space everywhere=$everywhere") }
  Animate (Part "Key") ([Windows.UIElement]::OpacityProperty) 0.4 1 220
  Animate (Part "AltKey") ([Windows.UIElement]::OpacityProperty) 0.4 1 220
})
$end = New-Object Windows.Threading.DispatcherTimer
$end.Interval = [TimeSpan]::FromSeconds($timeoutSec)
$end.Add_Tick({ $end.Stop(); Finish "timeout" })
# The clock since the prospect wrote: it turns amber after a minute.
$tick = New-Object Windows.Threading.DispatcherTimer
$tick.Interval = [TimeSpan]::FromMilliseconds(250)
$tick.Add_Tick({
  $seconds = Seconds
  $clock = Part "Clock"
  $clock.Text = ClockText $seconds
  if ($seconds -ge 60 -and -not $script:amber) { $script:amber = $true; $clock.Foreground = New-Object Windows.Media.SolidColorBrush([Windows.Media.ColorConverter]::ConvertFromString("#FFE27A")) }
})

$win.Add_Loaded({
  $script:handle = (New-Object Windows.Interop.WindowInteropHelper($win)).Handle
  $script:shownAt = [DateTime]::UtcNow
  $inFront = $false
  # (checks only: "behind" leaves the keyboard to the program that has it)
  if (-not $d.behind) { try { $inFront = [CmcgAlert]::Front($script:handle) } catch {}; [void]$win.Activate() }
  if ($d.debug) { [Console]::Error.WriteLine("shown: in front=$inFront") }
  $out = New-Object Windows.Media.Animation.CubicEase; $out.EasingMode = "EaseOut"
  $soft = New-Object Windows.Media.Animation.SineEase; $soft.EasingMode = "EaseInOut"
  $back = New-Object Windows.Media.Animation.BackEase; $back.EasingMode = "EaseOut"; $back.Amplitude = 0.5
  $scale = [Windows.Media.ScaleTransform]
  Animate (Part "Root") ([Windows.UIElement]::OpacityProperty) 0 1 200 0 -ease $out
  Animate (Part "RootScale") ($scale::ScaleXProperty) 0.9 1 320 0 -ease $back
  Animate (Part "RootScale") ($scale::ScaleYProperty) 0.9 1 320 0 -ease $back
  # The button: rings that leave it, a slow breath, a light that crosses it, the handset that rings.
  foreach ($n in 1, 2) {
    $begin = ($n - 1) * 800
    Animate (Part "Pulse$n") ([Windows.UIElement]::OpacityProperty) 0.42 0 1600 $begin -Forever -ease $out
    Animate (Part "Pulse${n}Scale") ($scale::ScaleXProperty) 1 1.09 1600 $begin -Forever -ease $out
    Animate (Part "Pulse${n}Scale") ($scale::ScaleYProperty) 1 1.42 1600 $begin -Forever -ease $out
  }
  Animate (Part "CallScale") ($scale::ScaleXProperty) 1 1.022 850 0 -Forever -Back -ease $soft
  Animate (Part "CallScale") ($scale::ScaleYProperty) 1 1.022 850 0 -Forever -Back -ease $soft
  (Part "ShineMove").BeginAnimation([Windows.Media.TranslateTransform]::XProperty, (Frames 2600 @(@(0, -260), @(900, 760), @(2600, 760))))
  (Part "CallIconTurn").BeginAnimation([Windows.Media.RotateTransform]::AngleProperty, (Frames 1700 @(@(0, 0), @(70, -18), @(160, 16), @(250, -14), @(340, 12), @(430, -8), @(520, 0), @(1700, 0))))
  $blink = New-Object Windows.Media.Animation.DoubleAnimation(1, 0.25, (New-Object Windows.Duration([TimeSpan]::FromMilliseconds(700))))
  $blink.AutoReverse = $true; $blink.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
  (Part "Dot").BeginAnimation([Windows.UIElement]::OpacityProperty, $blink)
  RunBar $timeoutSec
  # The sound of a sale: the file linked in the settings, else the app's own.
  PlaySound ([string]$d.sound)
  $arm.Start(); $end.Start(); $tick.Start()
  if ($d.openCustom -and $d.custom) { OpenCustom }
})
$win.Add_Closed({ $arm.Stop(); $end.Stop(); $tick.Stop(); $bye.Stop(); try { [CmcgAlert]::Release($script:handle) } catch {} })

# A pause in what she is doing (keys, mouse), so that the window does not land under a key
# she was about to press; after a few seconds it comes anyway.
$until = [DateTime]::UtcNow.AddSeconds($idleWaitSec)
while ([DateTime]::UtcNow -lt $until -and [CmcgAlert]::IdleMs() -lt 1200) { Start-Sleep -Milliseconds 150 }

# Never larger than the screen: on a small laptop, or with the text scaled up in Windows, the whole window shrinks.
$work = [Windows.SystemParameters]::WorkArea
$fit = [Math]::Min(1.0, [Math]::Min($work.Width / $win.Width, $work.Height / $win.Height))
if ($fit -lt 1) { $win.Width = [Math]::Floor($win.Width * $fit); $win.Height = [Math]::Floor($win.Height * $fit) }
(Part "Root").Opacity = 0
if ($d.behind) { $win.ShowActivated = $false }
[void]$win.ShowDialog()
if (-not $script:answer) { [Console]::Out.WriteLine($away) }
exit 0
