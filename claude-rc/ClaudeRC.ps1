<#
ClaudeRC.ps1 - tray app that keeps `claude remote-control` running on Windows. One file.

What it does
  - Runs `claude remote-control` hidden in a folder you pick, so this PC is always reachable from the
    Claude app / claude.ai/code.
  - Restarts it when it exits: crashes back off 10s, 20s, 40s ... up to 5 min (reset after a 5-min run);
    a clean exit (e.g. spawn mode "session") restarts in 2s. 3 fast crashes in a row: red icon + popup.
  - If another Remote Control already serves the folder (a terminal `claude rc`), it waits quietly and
    takes over when that one stops.
  - Picks up Claude Code updates: restarts rc when claude was updated and no session is open.
  - Retries at once when the network comes back or the PC wakes from sleep.
  - claude runs in a Windows job object: if the tray app dies, claude and its sessions die with it.
  - Finds claude wherever it was installed: native installer (~/.local/bin), WinGet, npm (runs node + cli.js
    directly), pnpm, Scoop, Volta, or PATH; or set claudePath= in config.ini. Re-checked on every start.
  - Task Scheduler starts it at logon and every 5 min (no-op while running; revives it if it died),
    via `conhost --headless` so no window ever shows.

Tray icon: Claude logo (from the Claude desktop app if installed) + status dot: green ready, blue sessions
active, yellow starting, orange restarting, red failing, grey paused/waiting.
Left-click: status card. Right-click: Folder (current, recent Claude projects, projectsDir, Browse),
Spawn mode, Permission mode, Restart, Pause, Logs, Start with Windows, Quit (until next logon).

Usage (Windows PowerShell 5.1; the C# below is compiled in memory at start, so Smart App Control allows it):
  powershell -ExecutionPolicy Bypass -File ClaudeRC.ps1 install     copy to ~/.claude/claude-rc, register task, start
  powershell -ExecutionPolicy Bypass -File ClaudeRC.ps1 uninstall   stop, remove the task and ~/.claude/claude-rc
  powershell -ExecutionPolicy Bypass -File ClaudeRC.ps1 quit        stop the running copy cleanly
  (no argument = run the tray app; the task does this)
This file can live anywhere (repo, gist): the task runs the installed copy. After editing, run `install` again.
~/.claude/claude-rc ($env:CLAUDE_CONFIG_DIR/claude-rc if set) holds config.ini, tray.log, rc.log (claude's output).

Notes
  - On start rc tries to resume its last session; when that session has ended it prints "Session failed",
    which is ignored for the first 20s. Never delete rc's bridge-pointer.json: it also holds the environment
    id rc needs to take the folder back after a restart.
  - A folder must be trusted once: run `claude` there in a terminal first.
#>
param([string]$Command = '')

# Native Windows menus (WinForms ContextMenu/MenuItem) only exist in .NET Framework = Windows PowerShell 5.1.
if ($PSVersionTable.PSEdition -ne 'Desktop') {
  & "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath $Command
  exit $LASTEXITCODE
}

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, System.Core, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace ClaudeRC {

// ============================================================ entry point
public static class Program {
  public static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
  public static readonly string ClaudeDir = Env("CLAUDE_CONFIG_DIR") ?? Path.Combine(Home, ".claude");
  public static readonly string DataDir = Path.Combine(ClaudeDir, "claude-rc");
  public const string QuitEvent = @"Local\ClaudeRemoteControlTray.Quit";
  public const string MutexName = @"Local\ClaudeRemoteControlTray";
  public const string TaskName = "Claude Remote Control";

  public static string Env(string name) { var v = Environment.GetEnvironmentVariable(name); return string.IsNullOrEmpty(v) ? null : v; }

  // Called by the PowerShell wrapper (on its STA thread) with the command and the script's own path.
  public static int Run(string cmd, string script) {
    Directory.CreateDirectory(DataDir);
    switch ((cmd ?? "").TrimStart('-').ToLowerInvariant()) {
      case "install": return Installer.Install(script);
      case "uninstall": return Installer.Uninstall();
      case "quit": return QuitRunning() ? 0 : 1;
    }

    bool created; var mutex = new Mutex(true, MutexName, out created);
    if (!created) return 0;
    if (QuitUntilLogon()) return 0;

    Native.SetProcessDPIAware();
    try { Native.SetPreferredAppMode(1); Native.FlushMenuThemes(); } catch { }   // native menus follow dark mode
    Application.EnableVisualStyles();
    Application.Run(new TrayApp());
    GC.KeepAlive(mutex);
    return 0;
  }

  // "Quit" holds until the next logon; explorer's start time stands in for the logon time.
  static bool QuitUntilLogon() {
    string flag = Path.Combine(DataDir, "quit.flag");
    if (!File.Exists(flag)) return false;
    DateTime logon = DateTime.MaxValue;
    foreach (var p in Process.GetProcessesByName("explorer")) { try { if (p.StartTime < logon) logon = p.StartTime; } catch { } }
    if (logon != DateTime.MaxValue && File.GetLastWriteTime(flag) > logon) return true;
    try { File.Delete(flag); } catch { }
    return false;
  }

  // Asks the running copy to exit cleanly (removes its tray icon) and waits until it is gone.
  public static bool QuitRunning() {
    EventWaitHandle ev; if (EventWaitHandle.TryOpenExisting(QuitEvent, out ev)) ev.Set();
    for (int i = 0; i < 50; i++) {
      Mutex m; if (!Mutex.TryOpenExisting(MutexName, out m)) return true;
      m.Dispose(); Thread.Sleep(200);
    }
    return false;
  }
}

// ============================================================ install / uninstall
static class Installer {
  static void Say(string s) { Console.WriteLine(s); }
  static string Sys(string f) { return Path.Combine(Environment.SystemDirectory, f); }
  static string Schtasks(string args, out int code) { return Native.Run("schtasks.exe", args + " /TN \"" + Program.TaskName + "\"", out code); }

  public static int Install(string script) {
    if (!Program.QuitRunning()) Say("note: the running copy did not exit in time");
    string installed = Path.Combine(Program.DataDir, "ClaudeRC.ps1");
    if (!string.Equals(Path.GetFullPath(script), installed, StringComparison.OrdinalIgnoreCase)) File.Copy(script, installed, true);
    Say("installed " + installed);

    // conhost --headless: no console window and no Windows Terminal tab at logon
    string ps = Sys(@"WindowsPowerShell\v1.0\powershell.exe");
    string args = "--headless \"" + ps + "\" -NoProfile -ExecutionPolicy Bypass -File \"" + installed + "\"";
    string xml = Path.Combine(Path.GetTempPath(), "ClaudeRC-task.xml");
    File.WriteAllText(xml, TaskXml(Sys("conhost.exe"), args, Program.DataDir), Encoding.Unicode);
    int code; string o = Schtasks("/Create /F /XML \"" + xml + "\"", out code);
    try { File.Delete(xml); } catch { }
    if (code != 0) { Say("task registration failed: " + o.Trim()); return 1; }
    Say("task \"" + Program.TaskName + "\": at logon + every 5 min");

    try { File.Delete(Path.Combine(Program.DataDir, "quit.flag")); } catch { }
    Schtasks("/Run", out code);
    Say(code == 0 ? "started" : "start failed");
    Say(PinIcon(ps) ? "tray icon pinned to the taskbar" : "tray icon not pinned (drag it out of the ^ area once)");
    return 0;
  }

  public static int Uninstall() {
    Program.QuitRunning();
    int code; string o = Schtasks("/Delete /F", out code);
    if (code != 0) Say(o.Trim());
    try { Directory.Delete(Program.DataDir, true); } catch { }
    Say("stopped; removed the task and " + Program.DataDir);
    return 0;
  }

  // Windows creates the icon's settings key the first time it shows; IsPromoted=1 keeps it on the taskbar.
  // Paths there use known-folder GUIDs ({...}\WindowsPowerShell\...), so match the tail plus our tooltip.
  static bool PinIcon(string exe) {
    string tail = exe.Substring(Environment.SystemDirectory.Length);
    for (int i = 0; i < 30; i++) {
      Thread.Sleep(500);
      try {
        using (var root = Registry.CurrentUser.OpenSubKey(@"Control Panel\NotifyIconSettings")) {
          if (root == null) return false;
          foreach (var name in root.GetSubKeyNames())
            using (var k = root.OpenSubKey(name, true))
              if (k != null && ("" + k.GetValue("ExecutablePath")).EndsWith(tail, StringComparison.OrdinalIgnoreCase)
                  && ("" + k.GetValue("InitialTooltip")).StartsWith("Claude RC")) {
                k.SetValue("IsPromoted", 1, RegistryValueKind.DWord); return true;
              }
        }
      } catch { }
    }
    return false;
  }

  static string TaskXml(string exe, string args, string workDir) {
    Func<string, string> x = SecurityElement.Escape;
    string user = x(Environment.UserDomainName + "\\" + Environment.UserName);
    return "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n" +
      "<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">" +
      "<RegistrationInfo><Description>Keeps claude remote-control running (ClaudeRC.ps1 tray app).</Description></RegistrationInfo>" +
      "<Triggers>" +
        "<LogonTrigger><Enabled>true</Enabled><UserId>" + user + "</UserId></LogonTrigger>" +
        "<TimeTrigger><Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>" +
          "<StartBoundary>" + DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss") + "</StartBoundary><Enabled>true</Enabled></TimeTrigger>" +
      "</Triggers>" +
      "<Principals><Principal id=\"Author\"><UserId>" + user + "</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>" +
      "<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>" +
        "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable>" +
        "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>5</Priority><Enabled>true</Enabled></Settings>" +
      "<Actions Context=\"Author\"><Exec><Command>" + x(exe) + "</Command><Arguments>" + x(args) + "</Arguments>" +
        "<WorkingDirectory>" + x(workDir) + "</WorkingDirectory></Exec></Actions>" +
      "</Task>";
  }
}

// ============================================================ settings (config.ini, key=value)
class Config {
  public string WorkDir, Spawn = "same-dir", PermissionMode = "", ProjectsDir = @"C:\git", ClaudePath = "";
  public readonly string Path_;

  public Config(string path) {
    Path_ = path;
    string ch = Path.Combine(Program.Home, "claude-home");
    WorkDir = Directory.Exists(ch) ? ch : Program.Home;
    if (!File.Exists(path)) return;
    foreach (var line in File.ReadAllLines(path)) {
      int i = line.IndexOf('=');
      if (i > 0) Set(line.Substring(0, i).Trim(), line.Substring(i + 1).Trim(), false);
    }
  }

  public string Get(string k) {
    switch (k) { case "spawn": return Spawn; case "permissionMode": return PermissionMode; default: return WorkDir; }
  }

  public void Set(string k, string v, bool save = true) {
    switch (k) {
      case "workDir": WorkDir = v; break;
      case "spawn": Spawn = v; break;
      case "permissionMode": PermissionMode = v; break;
      case "projectsDir": ProjectsDir = v; break;
      case "claudePath": ClaudePath = v; break;
    }
    if (save) Save();
  }

  public void Save() {
    File.WriteAllLines(Path_, new[] { "workDir=" + WorkDir, "spawn=" + Spawn, "permissionMode=" + PermissionMode,
                                      "projectsDir=" + ProjectsDir, "claudePath=" + ClaudePath });
  }
}

// ============================================================ logs
class Logger {
  public readonly string TrayLog = Path.Combine(Program.DataDir, "tray.log");
  public readonly string RcLog = Path.Combine(Program.DataDir, "rc.log");
  readonly object gate = new object();
  StreamWriter rc; long rcBytes;

  public void Log(string msg) {
    lock (gate) {
      try {
        Rotate(TrayLog, 1 << 20);
        File.AppendAllText(TrayLog, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + msg + "\r\n");
      } catch { }
    }
  }

  public void BeginRc() {
    lock (gate) {
      CloseRc();
      try {
        Rotate(RcLog, 5 << 20);
        var fs = new FileStream(RcLog, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
        rc = new StreamWriter(fs, new UTF8Encoding(false)) { AutoFlush = true };
        rcBytes = fs.Length;
        rc.WriteLine("---- " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " start");
      } catch { rc = null; }
    }
  }

  public void Rc(string line) {
    lock (gate) {
      if (rc == null) return;
      try { rc.WriteLine(line); rcBytes += line.Length + 2; } catch { }
      if (rcBytes > (5 << 20)) BeginRc();
    }
  }

  public void CloseRc() { lock (gate) { if (rc != null) { try { rc.Dispose(); } catch { } rc = null; } } }

  static void Rotate(string path, long max) {
    try { if (File.Exists(path) && new FileInfo(path).Length > max) { File.Delete(path + ".old"); File.Move(path, path + ".old"); } } catch { }
  }
}

// ============================================================ finding claude
class ClaudeLaunch {
  public string File;      // what to run
  public string Prefix;    // arguments before ours (cli.js for node)
  public string Watch;     // file whose timestamp changes when Claude Code updates
}

static class ClaudeLocator {
  // config.ini claudePath= wins (an .exe, .cmd/.bat, or cli.js run with node), then the known install locations, then PATH.
  public static ClaudeLaunch Find(string configured) {
    string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
    var candidates = new List<string>();
    if (configured != "") candidates.Add(configured);
    candidates.AddRange(new[] {
      Path.Combine(Program.Home, @".local\bin\claude.exe"),                                   // native installer
      Path.Combine(local, @"Microsoft\WinGet\Links\claude.exe"),                               // winget
      Path.Combine(roaming, @"npm\node_modules\@anthropic-ai\claude-code\cli.js"),            // npm -g (run node directly)
      Path.Combine(local, @"pnpm\global\5\node_modules\@anthropic-ai\claude-code\cli.js"),    // pnpm -g
      Path.Combine(Program.Home, @"scoop\shims\claude.exe"),                                  // scoop
      Path.Combine(local, @"Volta\bin\claude.exe"),                                           // volta
      OnPath("claude.exe"), OnPath("claude.cmd"), OnPath("claude.bat"),
    });
    foreach (var f in candidates) {
      if (f == null || !System.IO.File.Exists(f)) continue;
      if (!f.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) return new ClaudeLaunch { File = f, Prefix = "", Watch = f };
      string node = OnPath("node.exe") ?? new[] { Program.Env("ProgramFiles") + @"\nodejs\node.exe", Path.Combine(local, @"Volta\bin\node.exe") }
                                            .FirstOrDefault(System.IO.File.Exists);
      if (node != null) return new ClaudeLaunch { File = node, Prefix = "\"" + f + "\" ", Watch = f };
    }
    return null;
  }

  static string OnPath(string name) {
    foreach (var d in (Program.Env("PATH") ?? "").Split(';')) {
      try { string f = Path.Combine(d.Trim().Trim('"'), name); if (d.Trim() != "" && System.IO.File.Exists(f)) return f; } catch { }
    }
    return null;
  }
}

// ============================================================ supervisor: runs and watches `claude remote-control`
class Rc {
  static readonly Regex Ansi = new Regex(@"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07");
  static readonly Regex StatusRx = new Regex(@"\u00B7\S*\u00B7\s+([A-Za-z][A-Za-z ]*?)\s+\u00B7");   // "·✔︎· Ready · folder"
  static readonly Regex CapRx = new Regex(@"Capacity:\s*(\d+)/(\d+)");
  static readonly Regex FailRx = new Regex(@"Session failed: (.*)");

  public event Action Changed;                       // raised on the UI thread
  public event Action<string, ToolTipIcon> Notify;   // balloon text

  readonly Config cfg; readonly Logger log; readonly Control ui; readonly IntPtr job;
  Process proc;
  DateTime startedAt = DateTime.Now, lastUpdateCheck = DateTime.Now;
  DateTime? nextStart = DateTime.Now;
  int delay = 5, fails;
  bool blocked;                                      // another Remote Control serves the folder
  string watchFile; DateTime watchStamp;
  volatile string word = "", lastErrLine = "", lastSessFail = "";
  volatile int used, cap;
  string lastExit = "";

  public int Restarts { get; private set; }
  public bool Paused { get; private set; }
  public bool Running { get { return proc != null; } }
  public DateTime StartedAt { get { return startedAt; } }
  public int Used { get { return used; } }
  public int Cap { get { return cap; } }

  public Rc(Config cfg, Logger log, Control ui) {
    this.cfg = cfg; this.log = log; this.ui = ui;
    job = Native.NewKillOnCloseJob();
  }

  // ---- control
  public void Restart() { Stop(); delay = 5; fails = 0; Paused = false; Start(); }

  public void TogglePause() {
    if (Paused) { Restart(); return; }
    Paused = true; nextStart = null; Stop(); log.Log("paused"); Fire();
  }

  public void RetrySoon(string why) {
    if (Paused || proc != null || !nextStart.HasValue) return;
    log.Log(why + ": retrying now");
    delay = 5; nextStart = DateTime.Now.AddSeconds(2);
  }

  public void Stop() {
    var p = proc; proc = null;
    if (p == null) return;
    log.Log("stop pid " + p.Id);
    if (job != IntPtr.Zero) Native.TerminateJobObject(job, 1); else { try { p.Kill(); } catch { } }
    try { p.WaitForExit(3000); } catch { }
    p.Dispose();
  }

  // Called every second from the UI timer.
  public void Tick() {
    if (!Paused && proc == null && nextStart.HasValue && DateTime.Now >= nextStart.Value) Start();
    if (proc != null && (DateTime.Now - lastUpdateCheck).TotalSeconds >= 60) {
      lastUpdateCheck = DateTime.Now;
      if (used == 0 && (DateTime.Now - startedAt).TotalMinutes > 2 && StampOf(watchFile) != watchStamp) {
        log.Log("Claude Code was updated; restarting while no session is open");
        Restart();
      }
    }
  }

  // ---- status
  public string Key() {
    if (Paused) return "paused";
    if (proc == null) return blocked ? "waiting" : lastExit == "" ? "starting" : fails >= 3 ? "error" : "retry";
    if (word == "Ready" || word == "Connected" || (word == "" && Uptime.TotalSeconds > 30)) return used > 0 ? "busy" : "ready";
    return "starting";
  }

  public string StatusText() {
    int secs = nextStart.HasValue ? Math.Max(0, (int)Math.Ceiling((nextStart.Value - DateTime.Now).TotalSeconds)) : 0;
    switch (Key()) {
      case "ready": return word == "" ? "Running" : "Ready";
      case "busy": return "Active \u00B7 " + used + (used == 1 ? " session" : " sessions");
      case "retry": return "Restarting in " + secs + "s";
      case "error": return "Failing \u00B7 retry in " + secs + "s";
      case "waiting": return "Waiting \u00B7 another Remote Control serves this folder";
      case "paused": return "Paused";
      default: return word != "" ? word : "Starting\u2026";
    }
  }

  public string LastError() { return lastSessFail != "" ? "session: " + lastSessFail : blocked ? "" : lastExit; }
  public TimeSpan Uptime { get { return proc != null ? DateTime.Now - startedAt : TimeSpan.Zero; } }

  // ---- internals
  void Fire() { var h = Changed; if (h != null) h(); }
  void Say(string text, ToolTipIcon icon) { var h = Notify; if (h != null) h(text, icon); }
  static DateTime StampOf(string f) { try { return f == null ? DateTime.MinValue : File.GetLastWriteTimeUtc(f); } catch { return DateTime.MinValue; } }

  void Start() {
    nextStart = null; word = ""; lastSessFail = ""; lastErrLine = ""; used = 0; cap = 0; blocked = false;
    startedAt = lastUpdateCheck = DateTime.Now;
    var c = ClaudeLocator.Find(cfg.ClaudePath);
    string args = "remote-control --spawn " + cfg.Spawn + (cfg.PermissionMode != "" ? " --permission-mode " + cfg.PermissionMode : "");
    log.BeginRc();
    log.Log("start in " + cfg.WorkDir + ": " + (c == null ? "claude" : c.File + " " + c.Prefix) + args);
    try {
      if (c == null) throw new Exception("claude not found (install Claude Code, or set claudePath= in config.ini)");
      if (!Directory.Exists(cfg.WorkDir)) throw new Exception("folder not found: " + cfg.WorkDir);
      watchFile = c.Watch; watchStamp = StampOf(c.Watch);
      bool batch = c.File.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) || c.File.EndsWith(".bat", StringComparison.OrdinalIgnoreCase);
      var psi = new ProcessStartInfo(batch ? "cmd.exe" : c.File, batch ? "/d /s /c \"\"" + c.File + "\" " + args + "\"" : c.Prefix + args) {
        UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = cfg.WorkDir,
        RedirectStandardOutput = true, RedirectStandardError = true,
        StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
      };
      psi.EnvironmentVariables.Remove("WT_SESSION");   // not a terminal tab (keeps tab-restore hooks out of it)
      var p = new Process { StartInfo = psi, EnableRaisingEvents = true };
      p.OutputDataReceived += (s, e) => { if (e.Data != null) OnLine(e.Data, false); };
      p.ErrorDataReceived += (s, e) => { if (e.Data != null) OnLine(e.Data, true); };
      p.Exited += delegate { ui.BeginInvoke((Action)(() => OnExited(p))); };
      p.Start();
      if (job != IntPtr.Zero) Native.AssignProcessToJobObject(job, p.Handle);
      p.BeginOutputReadLine(); p.BeginErrorReadLine();
      proc = p;
      log.Log("pid " + p.Id);
    } catch (Exception ex) {
      proc = null; lastExit = ex.Message; log.Log("launch error: " + ex.Message); Backoff();
    }
    Fire();
  }

  // Worker thread: every line claude prints.
  void OnLine(string raw, bool isErr) {
    string line = Ansi.Replace(raw, "");
    log.Rc(isErr ? "[err] " + line : line);
    if (isErr) { if (line.Trim() != "") lastErrLine = line.Trim(); return; }
    Match m;
    if ((m = StatusRx.Match(line)).Success) word = m.Groups[1].Value;
    if ((m = CapRx.Match(line)).Success) { used = int.Parse(m.Groups[1].Value); cap = int.Parse(m.Groups[2].Value); }
    // Right after start this is rc failing to resume its previous, ended session: expected.
    if ((m = FailRx.Match(line)).Success && (DateTime.Now - startedAt).TotalSeconds > 20) lastSessFail = m.Groups[1].Value.Trim();
  }

  void OnExited(Process p) {
    if (p != proc) return;   // stopped on purpose
    int code = -1; try { code = p.ExitCode; } catch { }
    try { p.WaitForExit(500); } catch { }   // let the last output lines arrive
    proc = null; p.Dispose(); Restarts++;
    lastExit = "code " + code + (lastErrLine != "" ? ": " + lastErrLine : "");
    if (Paused) { Fire(); return; }

    if (lastErrLine.Contains("already served")) {          // a terminal `claude rc` owns the folder: wait quietly
      blocked = true; nextStart = DateTime.Now.AddSeconds(60);
      log.Log("folder served by another Remote Control; checking again in 60s");
    } else if (code == 0) {                                // clean exit (e.g. spawn mode "session"): just go again
      delay = 5; fails = 0; nextStart = DateTime.Now.AddSeconds(2);
      log.Log("exited cleanly; restarting");
    } else Backoff();
    Fire();
  }

  void Backoff() {
    double ran = (DateTime.Now - startedAt).TotalSeconds;
    if (ran > 300) { delay = 5; fails = 0; } else { delay = Math.Min(delay * 2, 300); fails++; }
    nextStart = DateTime.Now.AddSeconds(delay);
    log.Log(string.Format("exited ({0}) after {1}s; restart in {2}s", lastExit, (int)ran, delay));
    if (fails == 3) Say(lastExit, ToolTipIcon.Error);
  }
}

// ============================================================ tray icon + menu
class TrayApp : ApplicationContext {
  public static readonly Dictionary<string, Color> DotColors = new Dictionary<string, Color> {
    { "ready", Color.FromArgb(40, 200, 80) }, { "busy", Color.FromArgb(40, 140, 255) },
    { "starting", Color.FromArgb(250, 210, 40) }, { "retry", Color.FromArgb(250, 150, 30) },
    { "error", Color.FromArgb(230, 40, 40) }, { "paused", Color.FromArgb(150, 150, 150) },
    { "waiting", Color.FromArgb(150, 150, 150) },
  };

  public readonly Config Cfg;
  public readonly Rc Rc;
  readonly Logger log = new Logger();
  readonly Control ui = new Control();   // marshals background events onto the UI thread
  readonly NotifyIcon ni;
  readonly Dictionary<string, Icon> icons = new Dictionary<string, Icon>();
  readonly MenuItem miPause, miAuto;
  readonly Card card;
  string shownKey, shownTip;

  public TrayApp() {
    ui.CreateControl(); var h = ui.Handle;
    Cfg = new Config(Path.Combine(Program.DataDir, "config.ini"));
    Rc = new Rc(Cfg, log, ui);

    Image logo = Icons.LoadLogo();
    foreach (var kv in DotColors) icons[kv.Key] = Icons.Make(logo, kv.Value);

    var menu = new ContextMenu();
    var miFolder = new MenuItem("Folder");
    miFolder.MenuItems.Add("(loading)");
    miFolder.Popup += delegate { FillFolders(miFolder); };
    menu.MenuItems.Add(miFolder);
    menu.MenuItems.Add(Choice("Spawn mode", "spawn", new[] { "same-dir", "worktree", "session" }));
    menu.MenuItems.Add(Choice("Permission mode", "permissionMode", new[] { "", "default", "acceptEdits", "auto", "plan" }));
    menu.MenuItems.Add("-");
    menu.MenuItems.Add("Restart", delegate { Rc.Restart(); });
    miPause = menu.MenuItems.Add("Pause", delegate { Rc.TogglePause(); });
    menu.MenuItems.Add("-");
    var logs = new MenuItem("Logs");
    logs.MenuItems.Add("Remote Control output", delegate { Open(log.RcLog); });
    logs.MenuItems.Add("Tray log", delegate { Open(log.TrayLog); });
    logs.MenuItems.Add("Settings (config.ini)", delegate { Cfg.Save(); Open(Cfg.Path_); });
    logs.MenuItems.Add("Open folder", delegate { Open(Program.DataDir); });
    menu.MenuItems.Add(logs);
    miAuto = menu.MenuItems.Add("Start with Windows", delegate { ToggleAuto(); });
    menu.MenuItems.Add("Quit (until next logon)", delegate { Exit(true); });

    ni = new NotifyIcon { Icon = icons["starting"], Text = "Claude RC", ContextMenu = menu, Visible = true };
    card = new Card(this);
    ni.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) card.Toggle(ni); };

    Rc.Changed += UpdateUi;
    Rc.Notify += (text, icon) => Balloon("Claude RC keeps failing", text, icon);

    // Clean exit on request (install/quit) so no ghost icon is left behind.
    var quitEv = new EventWaitHandle(false, EventResetMode.AutoReset, Program.QuitEvent);
    new Thread(() => { quitEv.WaitOne(); ui.BeginInvoke((Action)(() => Exit(false))); }) { IsBackground = true }.Start();

    // Network back or PC resumed: don't sit out the backoff.
    System.Net.NetworkInformation.NetworkChange.NetworkAvailabilityChanged += (s, e) => {
      if (e.IsAvailable) ui.BeginInvoke((Action)(() => Rc.RetrySoon("network back")));
    };
    SystemEvents.PowerModeChanged += (s, e) => {
      if (e.Mode == PowerModes.Resume) ui.BeginInvoke((Action)(() => Rc.RetrySoon("resumed from sleep")));
    };

    var tick = new System.Windows.Forms.Timer { Interval = 1000 };
    tick.Tick += delegate { Rc.Tick(); UpdateUi(); };
    tick.Start();

    log.Log("tray up");
    RefreshAuto();
    Rc.Tick();   // first start
  }

  // Touches the shell only when something visible changed.
  void UpdateUi() {
    string key = Rc.Key();
    if (key != shownKey) {
      if (shownKey == "error" && (key == "ready" || key == "busy")) Balloon("Claude RC", "Back online", ToolTipIcon.Info);
      ni.Icon = icons[key]; shownKey = key;
      miPause.Text = Rc.Paused ? "Resume" : "Pause";
    }
    string tip = "Claude RC: " + Rc.StatusText() + " \u00B7 " + Path.GetFileName(Cfg.WorkDir.TrimEnd('\\'));
    if (tip.Length > 63) tip = tip.Substring(0, 63);
    if (tip != shownTip) { ni.Text = tip; shownTip = tip; }
    if (card.Visible) card.Fill();
  }

  void Balloon(string title, string text, ToolTipIcon icon) {
    text = string.IsNullOrEmpty(text) ? " " : text.Length > 250 ? text.Substring(0, 250) : text;
    try { ni.ShowBalloonTip(5000, title, text, icon); } catch { }
  }

  MenuItem Choice(string title, string key, string[] values) {
    var mi = new MenuItem(title);
    foreach (var v in values) {
      string val = v;
      mi.MenuItems.Add(new MenuItem(v == "" ? "default (settings)" : v, delegate { Cfg.Set(key, val); Rc.Restart(); }) { RadioCheck = true });
    }
    mi.Popup += delegate { for (int i = 0; i < values.Length; i++) mi.MenuItems[i].Checked = values[i] == Cfg.Get(key); };
    return mi;
  }

  void FillFolders(MenuItem mi) {
    mi.MenuItems.Clear();
    Action<Menu, string> add = (parent, dir) => {
      string d = dir;
      parent.MenuItems.Add(new MenuItem(d, delegate { Cfg.Set("workDir", d); Rc.Restart(); }) {
        RadioCheck = true, Checked = string.Equals(d, Cfg.WorkDir, StringComparison.OrdinalIgnoreCase) });
    };
    add(mi, Cfg.WorkDir);
    foreach (var d in Projects.Recent(12).Where(d => !string.Equals(d, Cfg.WorkDir, StringComparison.OrdinalIgnoreCase))) add(mi, d);
    mi.MenuItems.Add("-");
    string[] all = new string[0];
    try { if (Cfg.ProjectsDir != "") all = Directory.GetDirectories(Cfg.ProjectsDir); } catch { }
    if (all.Length > 0) {
      var sub = new MenuItem(Cfg.ProjectsDir);
      foreach (var d in all) add(sub, d);
      mi.MenuItems.Add(sub);
    }
    mi.MenuItems.Add("Browse\u2026", delegate {
      using (var fd = new FolderBrowserDialog { SelectedPath = Cfg.WorkDir })
        if (fd.ShowDialog() == DialogResult.OK) { Cfg.Set("workDir", fd.SelectedPath); Rc.Restart(); }
    });
  }

  // Task Scheduler state, read off the UI thread (schtasks takes ~0.5 s).
  void RefreshAuto() {
    ThreadPool.QueueUserWorkItem(delegate {
      int code; string xml = Native.Run("schtasks.exe", "/Query /XML /TN \"" + Program.TaskName + "\"", out code);
      bool on = code == 0 && !xml.Contains("<Enabled>false</Enabled>");
      ui.BeginInvoke((Action)(() => miAuto.Checked = on));
    });
  }

  void ToggleAuto() {
    bool turnOn = !miAuto.Checked;
    miAuto.Checked = turnOn;
    ThreadPool.QueueUserWorkItem(delegate {
      int code; string o = Native.Run("schtasks.exe", "/Change " + (turnOn ? "/ENABLE" : "/DISABLE") + " /TN \"" + Program.TaskName + "\"", out code);
      if (code != 0) ui.BeginInvoke((Action)(() => Balloon("Claude RC", "Start with Windows: " + o.Trim() + " (run ClaudeRC.ps1 install)", ToolTipIcon.Warning)));
      RefreshAuto();
    });
  }

  static void Open(string path) {
    try {
      if (Directory.Exists(path)) Process.Start("explorer.exe", "\"" + path + "\"");
      else if (File.Exists(path)) Process.Start("notepad.exe", "\"" + path + "\"");
    } catch { }
  }

  void Exit(bool untilLogon) {
    log.Log(untilLogon ? "quit" : "exit");
    if (untilLogon) { try { File.WriteAllText(Path.Combine(Program.DataDir, "quit.flag"), DateTime.Now.ToString("o")); } catch { } }
    Rc.Stop();
    ni.Visible = false; ni.Dispose();
    log.CloseRc();
    ExitThread();
  }
}

// ============================================================ recent Claude projects (from ~/.claude.json)
static class Projects {
  static DateTime cachedStamp; static List<string> cached = new List<string>();

  public static List<string> Recent(int max) {
    string f = Program.Env("CLAUDE_CONFIG_DIR") != null ? Path.Combine(Program.ClaudeDir, ".claude.json") : Path.Combine(Program.Home, ".claude.json");
    try {
      var stamp = File.GetLastWriteTimeUtc(f);
      if (stamp == cachedStamp) return cached;
      var root = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(File.ReadAllText(f)) as Dictionary<string, object>;
      object o; var projects = root != null && root.TryGetValue("projects", out o) ? o as Dictionary<string, object> : null;
      // skip temp/scratch folders, Windows, and the home folder or its parents (C:\Users, C:\)
      string temp = Path.GetTempPath().TrimEnd('\\'), win = Program.Env("WINDIR") ?? @"C:\Windows";
      Func<string, bool> junk = d => d.StartsWith(temp, StringComparison.OrdinalIgnoreCase) || d.StartsWith(win, StringComparison.OrdinalIgnoreCase)
                                     || (Program.Home + "\\").StartsWith(d.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
      cached = (projects ?? new Dictionary<string, object>())
        .Select(kv => new { Dir = kv.Key.Replace('/', '\\'), Last = LastStart(kv.Value) })
        .Where(p => !junk(p.Dir) && Directory.Exists(p.Dir))
        .OrderByDescending(p => p.Last).Take(max).Select(p => p.Dir).ToList();
      cachedStamp = stamp;
    } catch { }
    return cached;
  }

  static long LastStart(object project) {
    var d = project as Dictionary<string, object>; object v;
    try { return d != null && d.TryGetValue("lastStartTime", out v) && v != null ? Convert.ToInt64(v) : 0; } catch { return 0; }
  }
}

// ============================================================ icons
static class Icons {
  // Logo of the Claude desktop app (Store/MSIX install), found via the per-user package repository.
  public static Image LoadLogo() {
    try {
      const string repo = @"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages";
      using (var root = Registry.CurrentUser.OpenSubKey(repo)) {
        if (root == null) return null;
        foreach (var name in root.GetSubKeyNames().Where(n => n.StartsWith("Claude_")).OrderByDescending(n => n))
          using (var k = root.OpenSubKey(name)) {
            string dir = k == null ? null : k.GetValue("PackageRootFolder") as string;
            if (dir == null) continue;
            foreach (var f in new[] { @"assets\Square44x44Logo.targetsize-256_altform-unplated.png", @"assets\Square44x44Logo.targetsize-256.png", @"assets\Square150x150Logo.png" }) {
              string p = Path.Combine(dir, f);
              if (File.Exists(p)) using (var img = Image.FromFile(p)) return new Bitmap(img);
            }
          }
      }
    } catch { }
    return null;
  }

  // Logo (or an orange tile with a white spark) with a status dot in the bottom-right corner.
  public static Icon Make(Image logo, Color dot) {
    int n = Math.Max(16, SystemInformation.SmallIconSize.Width);
    using (var b = new Bitmap(n, n)) {
      using (var g = Graphics.FromImage(b)) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        if (logo != null) g.DrawImage(logo, 0, 0, n, n);
        else {
          using (var br = new SolidBrush(Color.FromArgb(217, 119, 87))) g.FillRectangle(br, 0, 0, n, n);
          using (var pen = new Pen(Color.White, Math.Max(1.5f, n / 12f)) { StartCap = LineCap.Round, EndCap = LineCap.Round }) {
            float c = n / 2f, r = n * 0.36f;
            for (int i = 0; i < 6; i++) {
              float dx = (float)Math.Cos(i * Math.PI / 6) * r, dy = (float)Math.Sin(i * Math.PI / 6) * r;
              g.DrawLine(pen, c - dx, c - dy, c + dx, c + dy);
            }
          }
        }
        int d = (int)Math.Round(n * 0.5), o = n - d, w = Math.Max(1, n / 16);
        using (var br = new SolidBrush(Color.FromArgb(32, 32, 32))) g.FillEllipse(br, o, o, d, d);
        using (var br = new SolidBrush(dot)) g.FillEllipse(br, o + w, o + w, d - 2 * w, d - 2 * w);
      }
      return Icon.FromHandle(b.GetHicon());
    }
  }
}

// ============================================================ status card (left-click)
// Pops out from the tray icon like a Windows flyout: slides + fades in, closes when it loses focus.
class Card : Form {
  readonly TrayApp app;
  readonly TableLayoutPanel grid;
  readonly Label title, state;
  readonly Dictionary<string, Label[]> rows = new Dictionary<string, Label[]>();
  readonly System.Windows.Forms.Timer anim = new System.Windows.Forms.Timer { Interval = 10 };
  readonly float scale;
  int animStep, targetY, slide;
  DateTime hiddenAt = DateTime.MinValue;

  int S(double px) { return (int)Math.Round(px * scale); }

  public Card(TrayApp app) {
    this.app = app;
    using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;
    FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true;
    StartPosition = FormStartPosition.Manual; AutoSize = true; AutoSizeMode = AutoSizeMode.GrowAndShrink;
    Font = new Font("Segoe UI", 9f);
    Padding = new Padding(S(14), S(12), S(14), S(12));
    grid = new TableLayoutPanel { AutoSize = true, ColumnCount = 2, Margin = Padding.Empty, Location = new Point(Padding.Left, Padding.Top) };
    Controls.Add(grid);   // (AutoSize forms ignore left/top padding, hence the explicit location)

    title = Lbl("Claude Remote Control", new Font("Segoe UI Semibold", 11f));
    state = Lbl("", new Font("Segoe UI Semibold", 10f));
    state.Margin = new Padding(0, S(2), 0, S(6));
    grid.Controls.Add(title, 0, 0); grid.SetColumnSpan(title, 2);
    grid.Controls.Add(state, 0, 1); grid.SetColumnSpan(state, 2);
    int r = 2;
    foreach (var k in new[] { "Folder", "Mode", "Sessions", "Uptime", "Restarts", "Last error" }) {
      var kl = Lbl(k, null); var vl = Lbl("", null);
      grid.Controls.Add(kl, 0, r); grid.Controls.Add(vl, 1, r); rows[k] = new[] { kl, vl }; r++;
    }

    anim.Tick += delegate {
      animStep++;
      double t = Math.Min(1.0, animStep / 12.0), ease = 1 - Math.Pow(1 - t, 3);
      Top = targetY + (int)((1 - ease) * slide); Opacity = ease;
      if (t >= 1) anim.Stop();
    };
    Deactivate += delegate { Hide(); };
    VisibleChanged += delegate { if (!Visible) { anim.Stop(); hiddenAt = DateTime.Now; } };
  }

  Label Lbl(string text, Font font) {
    var l = new Label { Text = text, AutoSize = true, MaximumSize = new Size(S(360), 0), Margin = new Padding(0, S(1), S(12), S(1)) };
    if (font != null) l.Font = font;
    return l;
  }

  protected override CreateParams CreateParams {
    get { var cp = base.CreateParams; cp.ExStyle |= 0x80; return cp; }   // WS_EX_TOOLWINDOW: no Alt-Tab entry
  }

  protected override void OnHandleCreated(EventArgs e) {
    base.OnHandleCreated(e);
    int round = 2; Native.DwmSetWindowAttribute(Handle, 33, ref round, 4);   // Windows 11 rounded corners
  }

  void ApplyTheme() {
    bool dark = Native.DarkMode();
    Color bg = dark ? Color.FromArgb(43, 43, 43) : Color.FromArgb(249, 249, 249);
    Color fg = dark ? Color.FromArgb(240, 240, 240) : Color.FromArgb(26, 26, 26);
    Color muted = dark ? Color.FromArgb(160, 160, 160) : Color.FromArgb(100, 100, 100);
    BackColor = grid.BackColor = bg; title.ForeColor = fg;
    foreach (var kv in rows) { kv.Value[0].ForeColor = muted; kv.Value[1].ForeColor = fg; }
  }

  static string Span(TimeSpan t) {
    if (t.TotalDays >= 1) return (int)t.TotalDays + "d " + t.Hours + "h";
    if (t.TotalHours >= 1) return t.Hours + "h " + t.Minutes + "m";
    return (int)t.TotalMinutes + "m";
  }

  public void Fill() {
    var rc = app.Rc; var cfg = app.Cfg;
    state.Text = "\u25CF  " + rc.StatusText();
    state.ForeColor = TrayApp.DotColors[rc.Key()];
    rows["Folder"][1].Text = cfg.WorkDir;
    rows["Mode"][1].Text = cfg.Spawn + ", permissions: " + (cfg.PermissionMode != "" ? cfg.PermissionMode : "from settings");
    rows["Sessions"][1].Text = rc.Cap > 0 ? rc.Used + " of " + rc.Cap : "-";
    rows["Uptime"][1].Text = rc.Running ? Span(rc.Uptime) : "-";
    rows["Restarts"][1].Text = rc.Restarts.ToString();
    string err = rc.LastError();
    rows["Last error"][1].Text = err;
    rows["Last error"][0].Visible = rows["Last error"][1].Visible = err != "";
  }

  public void Toggle(NotifyIcon ni) {
    if (Visible) { Hide(); return; }
    if ((DateTime.Now - hiddenAt).TotalMilliseconds < 300) return;   // the click that just closed it
    ApplyTheme(); Fill();
    Opacity = 0; Show(); PerformLayout();
    var ir = Native.IconRect(ni);
    Point pt = ir.HasValue ? new Point(ir.Value.X + ir.Value.Width / 2, ir.Value.Y) : Cursor.Position;
    var wa = Screen.FromPoint(pt).WorkingArea;
    int m = S(12);
    int x = Math.Min(Math.Max(wa.Left + m, pt.X - Width / 2), wa.Right - Width - m);
    bool top = pt.Y < wa.Top + wa.Height / 2;   // taskbar at the top: drop down instead
    targetY = top ? wa.Top + m : wa.Bottom - Height - m;
    slide = top ? -S(16) : S(16);
    Location = new Point(x, targetY + slide);
    animStep = 0; Activate(); anim.Start();
  }
}

// ============================================================ Win32
static class Native {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("uxtheme.dll", EntryPoint = "#135")] public static extern int SetPreferredAppMode(int mode);
  [DllImport("uxtheme.dll", EntryPoint = "#136")] public static extern void FlushMenuThemes();
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int val, int size);

  [StructLayout(LayoutKind.Sequential)] struct NII { public int cbSize; public IntPtr hWnd; public uint uID; public Guid guidItem; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref NII id, out RECT r);

  [StructLayout(LayoutKind.Sequential)] struct BASIC_LIMIT {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit;
    public UIntPtr Affinity; public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong R, W, O, RB, WB, OB; }
  [StructLayout(LayoutKind.Sequential)] struct EXT_LIMIT {
    public BASIC_LIMIT Basic; public IO_COUNTERS Io;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, ref EXT_LIMIT info, int len);
  [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll")] public static extern bool TerminateJobObject(IntPtr job, uint code);

  // Job that kills claude and everything it spawned when terminated or when this process dies.
  public static IntPtr NewKillOnCloseJob() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return job;
    var info = new EXT_LIMIT(); info.Basic.LimitFlags = 0x2000;   // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    return SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(EXT_LIMIT))) ? job : IntPtr.Zero;
  }

  // Screen rect of a tray icon, or null (e.g. when it sits in the overflow area).
  public static Rectangle? IconRect(NotifyIcon ni) {
    try {
      var t = typeof(NotifyIcon); var f = BindingFlags.NonPublic | BindingFlags.Instance;
      var w = (NativeWindow)t.GetField("window", f).GetValue(ni);
      var id = new NII { cbSize = Marshal.SizeOf(typeof(NII)), hWnd = w.Handle, uID = (uint)Convert.ToInt32(t.GetField("id", f).GetValue(ni)) };
      RECT r; return Shell_NotifyIconGetRect(ref id, out r) == 0 ? Rectangle.FromLTRB(r.L, r.T, r.R, r.B) : (Rectangle?)null;
    } catch { return null; }
  }

  public static bool DarkMode() {
    try {
      using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
        return k != null && Convert.ToInt32(k.GetValue("SystemUsesLightTheme", 1)) == 0;
    } catch { return false; }
  }

  public static string Run(string exe, string args, out int code) {
    code = -1;
    try {
      var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
      using (var p = Process.Start(psi)) {
        var err = p.StandardError.ReadToEndAsync();
        string o = p.StandardOutput.ReadToEnd(); p.WaitForExit(); code = p.ExitCode;
        return o + err.Result;
      }
    } catch (Exception ex) { return ex.Message; }
  }
}

}
'@

exit [ClaudeRC.Program]::Run($Command, $PSCommandPath)
