# CMCG Agent - follows the conversations of WhatsApp Desktop (started by lib/wawatch.js).
# It only READS, as a screen reader does: the list of conversations (name, time, number of
# unread messages, first words) and the name at the top of the open one. It never clicks, types,
# opens or moves anything, takes no picture, and writes no file: each change is one line of JSON on the
# standard output, for the app, which keeps only what concerns its own prospects.
#
# WhatsApp shows its window with the web engine of Windows (WebView2). That engine describes its
# page to the programs that help people read the screen, once one of them has asked (WM_GETOBJECT,
# object 1): from then on UI Automation gives the page's elements with their ids. The ids used are
# WhatsApp's own: "pane-side" (the list of conversations) and "main" (the open one).
#
# One line: { "s": state, "f": 1 when WhatsApp is the window in front, "i": seconds since the last key
# or mouse, "h": [the top of the open conversation], "r": [{ "y", "h", "n": [a conversation] }] }
#   state: none (WhatsApp is not open), wait (its page does not answer yet), nolist (no list: it is
#          starting, or logged out), ok
#   an element: [kind, text, x, y, width, height]   kind: T text, B button, I image, G group, D row or cell
# The standard input closed means that the app is gone: so does this script.
# CMCG_WAWATCH_APP / CMCG_WAWATCH_WINDOW (a program's name, a window's number) and -Once: checks only.
param([switch]$Once)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -ReferencedAssemblies @([System.Windows.Automation.AutomationElement].Assembly.Location, [System.Windows.Automation.ControlType].Assembly.Location, [System.Windows.Rect].Assembly.Location) -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Automation;
public static class CmcgWatch {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr r);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUT { public uint Size, Time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUT i);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PROC {
    public uint Size, Usage, Pid; public IntPtr Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Exe;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool First(IntPtr s, ref PROC p);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Next(IntPtr s, ref PROC p);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  public static void DpiAware() { try { SetProcessDPIAware(); } catch { } }

  static HashSet<uint> mains = new HashSet<uint>(), webs = new HashSet<uint>();
  static IntPtr web = IntPtr.Zero, given = IntPtr.Zero;
  static AutomationElement side, main;
  static uint foundAt, askedAt;
  static bool asked;
  public static void Given(long h) { given = new IntPtr(h); }
  static string Cls(IntPtr h) { StringBuilder s = new StringBuilder(80); GetClassName(h, s, 80); return s.ToString(); }
  static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static int Idle() { LASTINPUT i = new LASTINPUT(); i.Size = 8; return GetLastInputInfo(ref i) ? (int)((GetTickCount() - i.Time) / 1000) : 0; }
  // WhatsApp's processes, and the web engine's started by them.
  static void Processes(string app) {
    mains.Clear(); webs.Clear();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    if (snap == new IntPtr(-1)) return;
    try {
      List<PROC> all = new List<PROC>(); PROC p = new PROC(); p.Size = (uint)Marshal.SizeOf(typeof(PROC));
      for (bool more = First(snap, ref p); more; more = Next(snap, ref p)) all.Add(p);
      foreach (PROC one in all) if (one.Exe.StartsWith(app, StringComparison.OrdinalIgnoreCase)) mains.Add(one.Pid);
      foreach (PROC one in all) if (mains.Contains(one.Parent) && one.Exe.StartsWith("msedgewebview2", StringComparison.OrdinalIgnoreCase)) webs.Add(one.Pid);
    } finally { CloseHandle(snap); }
  }
  // The window that draws WhatsApp's page: the largest one, when there are several (a call has its own).
  static void FindWeb(string app) {
    web = IntPtr.Zero; side = null; main = null; asked = false; foundAt = GetTickCount();
    if (given != IntPtr.Zero) { uint owner = Pid(given); mains.Clear(); mains.Add(owner); EnumChildWindows(given, delegate (IntPtr k, IntPtr l) { if (Cls(k) == "Chrome_RenderWidgetHostHWND") web = k; return true; }, IntPtr.Zero); return; }
    Processes(app);
    if (mains.Count == 0) return;
    long best = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      uint pid = Pid(h);
      if (!webs.Contains(pid) && !mains.Contains(pid)) return true;
      EnumProc look = delegate (IntPtr k, IntPtr m) {
        if (Cls(k) != "Chrome_RenderWidgetHostHWND") return true;
        RECT r; GetWindowRect(k, out r); long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
        if (area > best) { best = area; web = k; }
        return true;
      };
      EnumChildWindows(h, look, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
  }
  // The question a screen reader asks: the engine describes its page from then on (asked again when it stopped).
  static void Ask() {
    if (asked && GetTickCount() - askedAt < 8000) return;
    asked = true; askedAt = GetTickCount();
    IntPtr r; SendMessageTimeout(web, 0x003D, IntPtr.Zero, new IntPtr(1), 2, 2000, out r);
  }
  // Searched among every element, the plain boxes of the page too (its ids are on them).
  static CacheRequest raw;
  static AutomationElement Seek(AutomationElement root, AutomationProperty what, object value) {
    if (raw == null) { raw = new CacheRequest(); raw.TreeFilter = Automation.RawViewCondition; }
    using (raw.Activate()) return root.FindFirst(TreeScope.Descendants, new PropertyCondition(what, value));
  }
  static AutomationElement ById(AutomationElement root, string id) { return Seek(root, AutomationElement.AutomationIdProperty, id); }
  static bool Alive(AutomationElement e, string id) { if (e == null) return false; try { return e.Current.AutomationId == id; } catch { return false; } }
  static string Kind(ControlType t) {
    if (t == ControlType.Text) return "T"; if (t == ControlType.Button || t == ControlType.MenuItem || t == ControlType.Hyperlink) return "B";
    if (t == ControlType.Image) return "I"; if (t == ControlType.DataItem || t == ControlType.ListItem || t == ControlType.TreeItem) return "D";
    return "G";
  }
  static CacheRequest wanted;
  static CacheRequest Wanted() {
    if (wanted != null) return wanted;
    wanted = new CacheRequest(); wanted.Add(AutomationElement.NameProperty); wanted.Add(AutomationElement.ControlTypeProperty); wanted.Add(AutomationElement.BoundingRectangleProperty);
    wanted.TreeScope = TreeScope.Subtree; wanted.TreeFilter = Automation.RawViewCondition; wanted.AutomationElementMode = AutomationElementMode.None;
    return wanted;
  }
  static void Word(StringBuilder o, string s) {
    o.Append('"');
    int n = 0;
    foreach (char c in s) {
      if (++n > 200) break;
      if (c == '"' || c == '\\') o.Append('\\').Append(c);
      else if (c < ' ') o.Append(' ');
      else o.Append(c);
    }
    o.Append('"');
  }
  static string Num(double v) { return double.IsInfinity(v) || double.IsNaN(v) ? "0" : Math.Round(v).ToString(CultureInfo.InvariantCulture); }
  static void Item(StringBuilder o, string kind, string name, Rect r) {
    if (o[o.Length - 1] != '[') o.Append(',');
    o.Append("[\"").Append(kind).Append("\","); Word(o, name);
    o.Append(',').Append(Num(r.X)).Append(',').Append(Num(r.Y)).Append(',').Append(Num(r.Width)).Append(',').Append(Num(r.Height)).Append(']');
  }
  // Every element that has a text, in the order of the page.
  static void Inside(StringBuilder o, AutomationElement e, ref int left) {
    foreach (AutomationElement k in e.CachedChildren) {
      if (left <= 0) return;
      string name = k.Cached.Name;
      if (!string.IsNullOrEmpty(name)) { left--; Item(o, Kind(k.Cached.ControlType), name, k.Cached.BoundingRectangle); }
      Inside(o, k, ref left);
    }
  }
  // A conversation: a row of the list (the first of the nested rows and cells), never a whole page of them.
  static void Rows(StringBuilder o, AutomationElement e, Rect all, ref int left) {
    foreach (AutomationElement k in e.CachedChildren) {
      if (left <= 0) return;
      Rect r = k.Cached.BoundingRectangle;
      if (Kind(k.Cached.ControlType) == "D" && r.Width > all.Width * 0.5 && r.Height > 30 && r.Height < 400) {
        left--;
        if (o[o.Length - 1] != '[') o.Append(',');
        o.Append("{\"y\":").Append(Num(r.Y)).Append(",\"h\":").Append(Num(r.Height)).Append(",\"n\":[");
        int words = 40; Inside(o, k, ref words);
        o.Append("]}");
      } else Rows(o, k, all, ref left);
    }
  }
  // The top of the open conversation: its first elements only, never its messages.
  static void Top(StringBuilder o) {
    TreeWalker walk = TreeWalker.RawViewWalker;
    AutomationElement first = Seek(main, AutomationElement.ControlTypeProperty, ControlType.Button);
    if (first == null) return;
    Rect page = main.Current.BoundingRectangle, at = first.Current.BoundingRectangle;
    if (at.Y - page.Y > 160) return; // a button further down: this page has no header
    // Up from that button to the whole header: the largest of its parents that is still a strip.
    AutomationElement head = first;
    for (AutomationElement up = walk.GetParent(first); up != null; up = walk.GetParent(up)) {
      if (up.Current.AutomationId == "main") break;
      Rect r = up.Current.BoundingRectangle;
      if (r.Height > 220) break;
      head = up;
    }
    int words = 30; Inside(o, head.GetUpdatedCache(Wanted()), ref words);
  }
  static string last = "";
  static uint saidAt;
  // One look: the line to say, or "" when nothing changed since the last one (it is said again every minute).
  public static string Look(string app) {
    uint now = GetTickCount();
    string state = "ok"; bool front = false; StringBuilder h = new StringBuilder("["), r = new StringBuilder("[");
    try {
      if (web == IntPtr.Zero || !IsWindow(web)) { if (foundAt == 0 || now - foundAt > 4000) FindWeb(app); }
      if (web == IntPtr.Zero) state = mains.Count == 0 ? "none" : "wait";
      else {
        uint pid = Pid(GetForegroundWindow()); front = mains.Contains(pid) || webs.Contains(pid);
        if (!Alive(side, "pane-side") || !Alive(main, "main")) {
          if (!Alive(side, "pane-side")) { side = null; Ask(); }
          AutomationElement root = AutomationElement.FromHandle(web);
          if (side == null) side = ById(root, "pane-side");
          main = side == null ? null : ById(root, "main");
          if (side == null) state = ById(root, "app") == null ? "wait" : "nolist";
        }
        if (side != null) {
          AutomationElement list = side.GetUpdatedCache(Wanted());
          int rows = 60; Rows(r, list, list.Cached.BoundingRectangle, ref rows);
          if (main != null) { try { Top(h); } catch { main = null; h.Length = 1; } }
        }
        if (side == null && now - foundAt > 30000) web = IntPtr.Zero; // looked for again: WhatsApp may have changed its window
      }
    } catch { state = "wait"; side = null; main = null; h.Length = 1; r.Length = 1; }
    h.Append(']'); r.Append(']');
    string core = "\"s\":\"" + state + "\",\"f\":" + (front ? "1" : "0") + ",\"h\":" + h + ",\"r\":" + r;
    if (core == last && now - saidAt < 60000) return "";
    last = core; saidAt = now;
    return "{\"i\":" + Idle() + "," + core + "}";
  }
  public static bool Front { get { return last.IndexOf("\"f\":1") >= 0; } }
  public static bool Open { get { return web != IntPtr.Zero; } }
}
"@
[CmcgWatch]::DpiAware()
$app = if ($env:CMCG_WAWATCH_APP) { [string]$env:CMCG_WAWATCH_APP } else { "WhatsApp" }
if ($env:CMCG_WAWATCH_WINDOW) { [CmcgWatch]::Given([long]$env:CMCG_WAWATCH_WINDOW) }
function Say([string]$line) { if ($line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() } }
if ($Once) {
  $kept = ""
  foreach ($try in 1..12) { $line = [CmcgWatch]::Look($app); if ($line) { $kept = $line }; if ($kept -match '"s":"ok"' -and $kept -match '"r":\[\{') { break }; Start-Sleep -Milliseconds 500 }
  Say $kept
  exit 0
}
$reader = New-Object IO.StreamReader([Console]::OpenStandardInput())
$ended = $reader.ReadLineAsync()
while (-not $ended.IsCompleted) {
  Say ([CmcgWatch]::Look($app))
  $pause = if ([CmcgWatch]::Front) { 1500 } elseif ([CmcgWatch]::Open) { 4000 } else { 5000 }
  [void]$ended.Wait($pause)
}
exit 0
