using System.Windows.Input;
using ClaudeTaskManager.Core;
using H.NotifyIcon;
using H.NotifyIcon.Core;
using Microsoft.UI;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace ClaudeTaskManager;

public partial class App : Application
{
    public static Watcher Watcher { get; private set; } = null!;
    public static MainWindow Main { get; private set; } = null!;
    public static DispatcherQueue UI { get; private set; } = null!;
    public static bool Exiting { get; private set; }

    const string ShowEventName = @"Local\ClaudeTaskManager.Show";
    Mutex? mutex;               // same name the PowerShell watcher used: ensure.ps1 checks it
    EventWaitHandle? showEvent;
    TaskbarIcon? tray;
    ToggleMenuFlyoutItem? pauseItem;
    readonly List<KillReport> pendingKills = [];
    DispatcherQueueTimer? killTimer;

    public App()
    {
        InitializeComponent();
        UnhandledException += (_, e) => { CrashLog("ui", e.Exception); e.Handled = true; };
        DebugSettings.XamlResourceReferenceFailed += (_, e) => CrashLog("xaml-resource", new Exception(e.Message));
        DebugSettings.BindingFailed += (_, e) => CrashLog("binding", new Exception(e.Message));
        AppDomain.CurrentDomain.UnhandledException += (_, e) => CrashLog("domain", e.ExceptionObject as Exception);
        TaskScheduler.UnobservedTaskException += (_, e) => { CrashLog("task", e.Exception); e.SetObserved(); };
    }

    static void CrashLog(string kind, Exception? ex)
    {
        try { File.AppendAllText(Path.Combine(Watcher.Root, "crash.log"), $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {kind}: {ex}\r\n\r\n"); } catch { }
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        mutex = new Mutex(true, @"Local\ClaudeProcWatch", out bool created);
        if (!created)
        {
            // Already running: ask it to show its window, then quit.
            try { EventWaitHandle.OpenExisting(ShowEventName).Set(); } catch { }
            Exit(); return;
        }
        UI = DispatcherQueue.GetForCurrentThread();
        showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName);
        ThreadPool.RegisterWaitForSingleObject(showEvent, (_, _) => UI.TryEnqueue(ShowMain), null, -1, false);

        Watcher = new Watcher();
        Main = new MainWindow();
        CreateTray();
        Watcher.StateWritten += () => UI.TryEnqueue(UpdateTray);
        Watcher.Killed += r => UI.TryEnqueue(() => QueueKillNotice(r));
        UpdateTray();
        if (Environment.GetCommandLineArgs().Contains("--show")) ShowMain();
    }

    public static void ShowMain() => Main.ShowAndActivate();

    public static void ExitApp()
    {
        Exiting = true;
        ((App)Current).tray?.Dispose();
        Watcher.Dispose();
        Current.Exit();
    }

    // ------------------------------------------------------------------ tray
    void CreateTray()
    {
        var menu = new MenuFlyout();
        var open = new MenuFlyoutItem { Text = "Open Claude Task Manager", Icon = new FontIcon { Glyph = "" } };
        open.Click += (_, _) => ShowMain();
        pauseItem = new ToggleMenuFlyoutItem { Text = "Pause cleanup" };
        pauseItem.Click += (_, _) => { Watcher.SetPaused(pauseItem.IsChecked); UpdateTray(); };
        var log = new MenuFlyoutItem { Text = "Open log", Icon = new FontIcon { Glyph = "" } };
        log.Click += (_, _) => { ShowMain(); Main.Navigate("log"); };
        var exit = new MenuFlyoutItem { Text = "Exit (restarts with next Claude session)", Icon = new FontIcon { Glyph = "" } };
        exit.Click += (_, _) => ExitApp();
        var orphans = new MenuFlyoutItem { Text = "End all orphans", Icon = new FontIcon { Glyph = "" } };
        orphans.Click += async (_, _) => { int n = await Task.Run(Watcher.EndOrphans); tray?.ShowNotification("Claude Task Manager", $"Ended {n} orphan{(n == 1 ? "" : "s")}"); };
        var settings = new MenuFlyoutItem { Text = "Settings", Icon = new FontIcon { Glyph = "" } };
        settings.Click += (_, _) => { ShowMain(); Main.Navigate("settings"); };
        menu.Items.Add(open); menu.Items.Add(orphans); menu.Items.Add(new MenuFlyoutSeparator());
        menu.Items.Add(pauseItem); menu.Items.Add(log); menu.Items.Add(settings); menu.Items.Add(new MenuFlyoutSeparator()); menu.Items.Add(exit);
        menu.Opening += (_, _) =>
        {
            pauseItem.IsChecked = Watcher.Paused;
            int n = Watcher.Summary.Orphans;
            orphans.Text = $"End all orphans ({n})"; orphans.IsEnabled = n > 0;
        };

        tray = new TaskbarIcon
        {
            ToolTipText = "Claude Task Manager",
            NoLeftClickDelay = true,
            ContextMenuMode = ContextMenuMode.SecondWindow,
            ContextFlyout = menu,
            LeftClickCommand = new Command(ShowMain),
        };
        tray.ForceCreate(false);   // false: efficiency mode would throttle the watcher
    }

    string iconKey = "";
    void UpdateTray()
    {
        if (tray is null) return;
        var s = Watcher.Summary;
        bool stale = (DateTime.Now - s.Updated).TotalSeconds > 120;
        var (color, text) = stale ? (Windows.UI.Color.FromArgb(255, 200, 60, 60), "!")
            : s.Paused ? (Windows.UI.Color.FromArgb(255, 110, 110, 110), Count(s.Orphans))
            : s.Orphans >= 50 ? (Windows.UI.Color.FromArgb(255, 200, 60, 60), Count(s.Orphans))
            : s.Orphans > 0 ? (Windows.UI.Color.FromArgb(255, 205, 150, 0), Count(s.Orphans))
            : (Windows.UI.Color.FromArgb(255, 46, 140, 70), "0");
        string key = $"{color}|{text}";
        if (key != iconKey)
        {
            iconKey = key;
            tray.IconSource = new GeneratedIconSource
            {
                Text = text, FontSize = text.Length >= 3 ? 34 : text.Length == 2 ? 44 : 56, FontWeight = Microsoft.UI.Text.FontWeights.Bold,
                Foreground = new SolidColorBrush(Colors.White), Background = new SolidColorBrush(color),
            };
        }
        string tip = stale ? "Claude Task Manager: watcher not updating"
            : $"Claude: {s.Sessions} sessions, {s.Procs} procs, {s.Orphans} orphans{(s.Paused ? ", PAUSED" : "")}{(s.DryRun ? ", DRY RUN" : "")}";
        tray.ToolTipText = tip.Length > 127 ? tip[..127] : tip;
        static string Count(int n) => n > 99 ? "99+" : n.ToString();
    }

    // Kills arrive in bursts (one log line per batch); one notification per 2 s window.
    void QueueKillNotice(KillReport r)
    {
        if (r.DryRun || !Watcher.Cfg.Notify) return;
        pendingKills.Add(r);
        killTimer ??= CreateKillTimer();
        killTimer.Stop(); killTimer.Start();
    }
    DispatcherQueueTimer CreateKillTimer()
    {
        var t = UI.CreateTimer(); t.Interval = TimeSpan.FromSeconds(2); t.IsRepeating = false;
        t.Tick += (_, _) =>
        {
            int total = pendingKills.Sum(k => k.Names.Count);
            string names = string.Join(", ", pendingKills.SelectMany(k => k.Names).GroupBy(n => n).OrderByDescending(g => g.Count()).Select(g => $"{g.Key} x{g.Count()}"));
            string why = string.Join("; ", pendingKills.Select(k => Describe(k.Why)).Distinct().Take(3));
            pendingKills.Clear();
            tray?.ShowNotification($"Cleaned up {total} process{(total == 1 ? "" : "es")}", $"{names}\n{why}");
        };
        return t;
    }
    static string Describe(string why) =>
        why.StartsWith("session-exit") ? "leftovers of " + System.Text.RegularExpressions.Regex.Match(why, "name=\"([^\"]*)\"").Groups[1].Value
        : why.StartsWith("hung-git") ? "hung git" : why.StartsWith("orphan-sweep") ? "old orphans" : why;

    sealed class Command(Action run) : ICommand
    {
        public event EventHandler? CanExecuteChanged { add { } remove { } }
        public bool CanExecute(object? p) => true;
        public void Execute(object? p) => run();
    }
}
