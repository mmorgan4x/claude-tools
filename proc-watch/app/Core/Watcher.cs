using System.Diagnostics;
using System.Text.Json;

namespace ClaudeTaskManager.Core;

public sealed record ProcRow(int Pid, string Name, double Cpu, double MemMb, string? Path, int AgeMin);
public sealed record SessionView(int Pid, string SessionId, string Name, string Cwd, string Entry, bool Exiting, IReadOnlyList<ProcRow> Procs);
public sealed record WatchView(IReadOnlyList<SessionView> Sessions, IReadOnlyList<ProcRow> Orphans, double SysCpu, uint MemLoad, bool Paused, bool DryRun);
public sealed record KillReport(string Why, IReadOnlyList<string> Names, bool DryRun);
public sealed record WatchSummary(int Sessions, int Procs, int Orphans, bool Paused, bool DryRun, DateTime Updated);

/// <summary>
/// Puts every Claude session (~/.claude/sessions/&lt;pid&gt;.json) in its own job object so everything it starts is tracked
/// even after a parent dies; ends what is left GraceSec after the session exits; ends hung git inside live sessions and
/// old orphans (dead parent). Jobs are NOT kill-on-close: if this app dies, nothing is killed, only cleanup stops.
/// Writes state.json (read by /procs and the statusline) and watch.log in the same formats as the old PowerShell watcher.
/// </summary>
public sealed class Watcher : IDisposable
{
    static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    public static readonly string Root = Path.Combine(Home, ".claude", "proc-watch");
    public static readonly string SessDir = Path.Combine(Home, ".claude", "sessions");
    public static readonly string RegFile = Path.Combine(Home, ".claude", "proc-registry.json");
    public static readonly string LogFile = Path.Combine(Root, "watch.log");
    public static readonly string StateFile = Path.Combine(Root, "state.json");
    public static readonly string PauseFile = Path.Combine(Root, "paused");
    public static readonly string ConfigFile = Path.Combine(Root, "config.json");

    sealed class Session
    {
        public int Pid; public nint Job; public required Process Proc; public string SessionId = "", Name = "", Cwd = "", Entry = "", File = "";
        public DateTime? ExitAt;
    }
    sealed record Snap(Dictionary<int, (int Parent, string Name)> Procs, Dictionary<int, long> Created);

    readonly object gate = new(), tickGate = new(), createdGate = new(), logGate = new();
    readonly Dictionary<int, Session> tracked = [];
    readonly HashSet<string> skipped = [];
    readonly Dictionary<int, (string Name, long Create)> created = [];
    readonly Timer timer;
    readonly FileSystemWatcher? fsw;
    volatile bool rescan = true;
    DateTime nextState = DateTime.MinValue, nextRescan = DateTime.MinValue, nextSweep = DateTime.Now.AddMinutes(1);

    public Config Cfg { get; private set; }
    public event Action<string>? LogLine;
    public event Action<KillReport>? Killed;

    public Watcher()
    {
        Directory.CreateDirectory(Root);
        Directory.CreateDirectory(SessDir);
        Cfg = Config.Load(ConfigFile);
        Log($"start watcher pid={Environment.ProcessId} (ClaudeTaskManager)");
        // New session files are picked up right away; a 10 s rescan covers missed events.
        fsw = new FileSystemWatcher(SessDir, "*.json") { NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite };
        fsw.Created += Poke; fsw.Changed += Poke; fsw.Renamed += Poke;
        fsw.EnableRaisingEvents = true;
        timer = new Timer(_ => Tick(), null, 0, 2000);
    }

    void Poke(object? s, FileSystemEventArgs e) { rescan = true; timer.Change(300, 2000); }

    public bool Paused => File.Exists(PauseFile);
    public void SetPaused(bool on)
    {
        if (on) File.WriteAllText(PauseFile, ""); else File.Delete(PauseFile);
        Log(on ? "cleanup paused" : "cleanup resumed");
        nextState = DateTime.MinValue; timer.Change(100, 2000);   // refresh state/tray now
    }
    public void SaveConfig(Config c) { c.Save(ConfigFile); Cfg = c; }

    // ------------------------------------------------------------------ main loop (every 2 s)
    void Tick()
    {
        if (!Monitor.TryEnter(tickGate)) return;
        try
        {
            var now = DateTime.Now;
            if (rescan || now >= nextRescan) { rescan = false; nextRescan = now.AddSeconds(10); AdoptAll(); }
            bool paused = Paused;
            var due = new List<Session>();
            lock (gate)
                foreach (var s in tracked.Values)
                {
                    if (s.ExitAt is null) { if (Exited(s.Proc)) s.ExitAt = now; }
                    else if (!paused && (now - s.ExitAt.Value).TotalSeconds >= Cfg.GraceSec) due.Add(s);
                }
            foreach (var s in due) Reap(s);

            if (now < nextState) return;
            nextState = now.AddSeconds(30);
            Cfg = Config.Load(ConfigFile);
            var snap = TakeSnap();
            if (!paused)
            {
                var hung = HungGit(snap);
                if (hung.Count > 0 && Stop(hung, Protected(null, noJobs: true), $"hung-git >{Cfg.HungGitMin}min") > 0) snap = TakeSnap();
            }
            var orphans = Orphans(snap);
            if (now >= nextSweep)
            {
                nextSweep = now.AddMinutes(Cfg.SweepMin);
                List<int> old = paused ? [] : orphans.Where(o => o.Age >= Cfg.OrphanMin).Select(o => o.Pid).ToList();
                if (old.Count > 0 && Stop(old, Protected(null), "orphan-sweep") > 0) { snap = TakeSnap(); orphans = Orphans(snap); }
            }
            WriteState(snap, orphans, paused);
        }
        catch (Exception ex) { Log($"error {ex.GetType().Name}: {ex.Message}"); }
        finally { Monitor.Exit(tickGate); }
    }

    static bool Exited(Process p) { try { return p.WaitForExit(0); } catch { return true; } }

    // ------------------------------------------------------------------ snapshot with cached creation times
    Snap TakeSnap()
    {
        var procs = Native.Snapshot();
        lock (createdGate)
        {
            foreach (int pid in created.Keys.Where(k => !procs.ContainsKey(k)).ToList()) created.Remove(pid);
            foreach (var (pid, p) in procs)
                // Name change = pid reused since the last snapshot.
                if (!created.TryGetValue(pid, out var c) || c.Name != p.Name) created[pid] = (p.Name, Native.Times(pid)?.Create ?? 0);
            return new Snap(procs, created.ToDictionary(kv => kv.Key, kv => kv.Value.Create));
        }
    }

    // Parent gone, or the pid was reused by a newer process.
    static bool ParentDead(Snap s, int pid)
    {
        int parent = s.Procs[pid].Parent;
        if (!s.Procs.ContainsKey(parent)) return true;
        long pc = s.Created.GetValueOrDefault(parent), cc = s.Created.GetValueOrDefault(pid);
        return pc != 0 && cc != 0 && pc > cc;
    }
    static int AgeMin(Snap s, int pid)
    {
        long c = s.Created.GetValueOrDefault(pid);
        return c == 0 ? 0 : (int)(DateTime.UtcNow - DateTime.FromFileTimeUtc(c)).TotalMinutes;
    }
    static List<int> Descendants(Snap s, int root)
    {
        var kids = s.Procs.GroupBy(kv => kv.Value.Parent).ToDictionary(g => g.Key, g => g.Select(kv => kv.Key).ToList());
        var outp = new List<int>(); var stack = new Stack<int>([root]);
        while (stack.Count > 0)
        {
            int id = stack.Pop(); long pc = s.Created.GetValueOrDefault(id);
            foreach (int c in kids.GetValueOrDefault(id) ?? [])
            {
                if (c == id) continue;
                long cc = s.Created.GetValueOrDefault(c);
                if (pc != 0 && cc != 0 && cc < pc) continue;   // older than its "parent": pid reuse
                outp.Add(c); stack.Push(c);
            }
        }
        return outp;
    }

    // ------------------------------------------------------------------ sessions
    void AdoptAll()
    {
        Snap? snap = null;
        foreach (string f in Directory.EnumerateFiles(SessDir, "*.json"))
        {
            if (!int.TryParse(Path.GetFileNameWithoutExtension(f), out int pid)) continue;
            lock (gate) if (tracked.ContainsKey(pid)) continue;
            JsonElement j;
            try { using var doc = JsonDocument.Parse(File.ReadAllText(f)); j = doc.RootElement.Clone(); }
            catch { continue; }   // half-written: retried on the next rescan
            string Str(string k) => j.TryGetProperty(k, out var v) ? (v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : v.GetRawText()) : "";
            string procStart = Str("procStart"), key = $"{pid}:{procStart}";
            if (skipped.Contains(key)) continue;
            Process p;
            try { p = Process.GetProcessById(pid); if (procStart != "" && p.StartTime.ToFileTimeUtc().ToString() != procStart) throw new(); }
            catch { skipped.Add(key); continue; }
            nint job = Native.CreateJobObject(0, null);
            int err = Native.Assign(job, pid);
            if (err != 0) { Log($"adopt-fail pid={pid} err={err} name={Str("name")}"); Native.CloseHandle(job); skipped.Add(key); continue; }
            // Children started before adoption (MCP servers etc.) don't inherit the job; add them now.
            snap ??= TakeSnap();
            int n = Descendants(snap, pid).Count(c => Native.Assign(job, c) == 0);
            var s = new Session { Pid = pid, Job = job, Proc = p, File = f, SessionId = Str("sessionId"), Name = Str("name"), Cwd = Str("cwd"), Entry = Str("entrypoint") };
            lock (gate) tracked[pid] = s;
            Log($"adopt pid={pid} name=\"{s.Name}\" entry={s.Entry} existing-children={n} cwd={s.Cwd}");
        }
    }

    void RefreshName(Session s)
    {
        try { using var doc = JsonDocument.Parse(File.ReadAllText(s.File)); if (doc.RootElement.TryGetProperty("name", out var v) && v.GetString() is { Length: > 0 } n) s.Name = n; }
        catch { }
    }

    void Reap(Session s)
    {
        Stop(Native.JobPids(s.Job), Protected(s), $"session-exit pid={s.Pid} name=\"{s.Name}\"");
        lock (gate) tracked.Remove(s.Pid);
        Native.CloseHandle(s.Job);
    }

    /// <summary>Never killed: proc-registry Keep entries, live session pids, members of other live sessions' jobs
    /// (noJobs skips the last: the hung-git sweep targets processes inside live sessions on purpose).</summary>
    HashSet<int> Protected(Session? except, bool noJobs = false)
    {
        var set = new HashSet<int>();
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(RegFile));
            var items = doc.RootElement.ValueKind == JsonValueKind.Array ? doc.RootElement.EnumerateArray().ToList() : [doc.RootElement];
            foreach (var e in items)
                if (e.TryGetProperty("Keep", out var k) && k.ValueKind == JsonValueKind.True && e.TryGetProperty("ProcId", out var p)) set.Add(p.GetInt32());
        }
        catch { }
        foreach (string f in Directory.EnumerateFiles(SessDir, "*.json"))
            if (int.TryParse(Path.GetFileNameWithoutExtension(f), out int pid)) set.Add(pid);
        if (!noJobs)
            lock (gate)
                foreach (var s in tracked.Values)
                    if (s != except && s.ExitAt is null) set.UnionWith(Native.JobPids(s.Job));
        return set;
    }

    /// <summary>Ends pids not protected and not in neverKill; dry run (automatic cleanup only) logs instead.</summary>
    int Stop(IEnumerable<int> pids, HashSet<int> prot, string why, bool manual = false)
    {
        var names = Native.Snapshot();
        bool dry = Cfg.DryRun && !manual;
        var killed = new List<(int Pid, string Name)>();
        foreach (int pid in pids.Distinct())
        {
            if (prot.Contains(pid) || !names.TryGetValue(pid, out var p)) continue;
            if (Cfg.NeverKill.Contains(p.Name, StringComparer.OrdinalIgnoreCase)) continue;
            if (dry || Native.Kill(pid)) killed.Add((pid, p.Name));
        }
        if (killed.Count == 0) return 0;
        string sum = string.Join(' ', killed.GroupBy(k => k.Name).Select(g => $"{g.Key}x{g.Count()}"));
        Log($"{(dry ? "would-kill" : "kill")} {why} count={killed.Count} [{sum}] pids={string.Join(',', killed.Select(k => $"{k.Name}#{k.Pid}"))}");
        Killed?.Invoke(new KillReport(why, killed.Select(k => k.Name).ToList(), dry));
        return killed.Count;
    }

    List<int> HungGit(Snap snap)
    {
        var outp = new List<int>();
        lock (gate)
            foreach (var s in tracked.Values.Where(s => s.ExitAt is null))
                foreach (int pid in Native.JobPids(s.Job))
                    if (snap.Procs.TryGetValue(pid, out var p) && p.Name.Equals("git", StringComparison.OrdinalIgnoreCase)
                        && AgeMin(snap, pid) >= Cfg.HungGitMin && ParentDead(snap, pid)) outp.Add(pid);
        return outp;
    }

    List<(int Pid, string Name, int Age)> Orphans(Snap snap)
    {
        var inJobs = new HashSet<int>();
        lock (gate) foreach (var s in tracked.Values) inJobs.UnionWith(Native.JobPids(s.Job));
        var names = new HashSet<string>(Cfg.OrphanNames, StringComparer.OrdinalIgnoreCase);
        return snap.Procs
            .Where(kv => names.Contains(kv.Value.Name) && !inJobs.Contains(kv.Key) && snap.Created.GetValueOrDefault(kv.Key) != 0 && ParentDead(snap, kv.Key))
            .Select(kv => (kv.Key, kv.Value.Name, AgeMin(snap, kv.Key))).ToList();
    }

    void WriteState(Snap snap, List<(int Pid, string Name, int Age)> orphans, bool paused)
    {
        static object Row(int pid, string name) => new { pid, name, mb = (int)(Native.MemoryAndPath(pid, false).PrivateWs / 1048576) };
        List<object> sessions;
        lock (gate)
            sessions = tracked.Values.Select(s =>
            {
                RefreshName(s);
                var procs = Native.JobPids(s.Job).Where(snap.Procs.ContainsKey).Select(p => Row(p, snap.Procs[p].Name)).ToList();
                return (object)new { pid = s.Pid, sessionId = s.SessionId, name = s.Name, cwd = s.Cwd, entry = s.Entry, exiting = s.ExitAt is not null, count = procs.Count, procs };
            }).ToList();
        var state = new
        {
            updated = DateTimeOffset.Now.ToUnixTimeSeconds(), watcherPid = Environment.ProcessId, paused, dryRun = Cfg.DryRun, sessions,
            orphans = orphans.Select(o => new { pid = o.Pid, name = o.Name, ageMin = o.Age, mb = (int)(Native.MemoryAndPath(o.Pid, false).PrivateWs / 1048576) })
        };
        string tmp = StateFile + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(state, new JsonSerializerOptions { WriteIndented = true }));
        // Statuslines of every session read state.json; replace fails while one has it open, so retry briefly.
        for (int i = 0; ; i++)
        {
            try { File.Move(tmp, StateFile, true); break; }
            catch (Exception ex) when (i < 9 && ex is UnauthorizedAccessException or IOException) { Thread.Sleep(50); }
        }
        int procCount; lock (gate) procCount = tracked.Values.Sum(s => Native.JobPids(s.Job).Length);
        Summary = new WatchSummary(sessions.Count, procCount, orphans.Count, paused, Cfg.DryRun, DateTime.Now);
        StateWritten?.Invoke();
    }

    public WatchSummary Summary { get; private set; } = new(0, 0, 0, false, false, DateTime.MinValue);
    public event Action? StateWritten;

    public void Log(string msg)
    {
        string line = $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {msg}";
        lock (logGate)
        {
            try
            {
                if (File.Exists(LogFile) && new FileInfo(LogFile).Length > 1 << 20) File.Move(LogFile, LogFile + ".old", true);
                File.AppendAllText(LogFile, line + Environment.NewLine);
            }
            catch { }
        }
        LogLine?.Invoke(line);
    }

    // ------------------------------------------------------------------ UI API
    readonly Dictionary<(int, long), (long Cpu, long At)> prevCpu = [];
    readonly Dictionary<(int, long), string?> paths = [];
    readonly object viewGate = new();

    /// <summary>Live view for the window: sessions with their processes, orphans, CPU % since the previous call.</summary>
    public WatchView BuildView()
    {
        lock (viewGate)
        {
            List<(Session S, int[] Pids)> list;
            lock (gate) list = tracked.Values.Select(s => (s, Native.JobPids(s.Job))).ToList();
            var snap = TakeSnap();
            var orphans = Orphans(snap);
            long now = Stopwatch.GetTimestamp();
            var seen = new HashSet<(int, long)>();
            ProcRow Row(int pid, int age)
            {
                var key = (pid, snap.Created.GetValueOrDefault(pid)); seen.Add(key);
                var t = Native.Times(pid);
                double cpu = 0;
                if (t is { } tt)
                {
                    if (prevCpu.TryGetValue(key, out var pv))
                    {
                        double elapsed100ns = (now - pv.At) * 1e7 / Stopwatch.Frequency;
                        if (elapsed100ns > 0) cpu = Math.Max(0, (tt.Cpu - pv.Cpu) / elapsed100ns / Environment.ProcessorCount * 100);
                    }
                    prevCpu[key] = (tt.Cpu, now);
                }
                bool needPath = !paths.ContainsKey(key);
                var (ws, path) = Native.MemoryAndPath(pid, needPath);
                if (needPath) paths[key] = path;
                return new ProcRow(pid, snap.Procs[pid].Name, cpu, ws / 1048576.0, paths[key], age);
            }
            var sessions = list.Select(x => new SessionView(x.S.Pid, x.S.SessionId, x.S.Name, x.S.Cwd, x.S.Entry, x.S.ExitAt is not null,
                x.Pids.Where(snap.Procs.ContainsKey).Select(p => Row(p, AgeMin(snap, p))).ToList())).ToList();
            var orph = orphans.Select(o => Row(o.Pid, o.Age)).ToList();
            foreach (var k in prevCpu.Keys.Where(k => !seen.Contains(k)).ToList()) { prevCpu.Remove(k); paths.Remove(k); }
            return new WatchView(sessions, orph, Native.SystemCpu(), Native.MemoryLoad(), Paused, Cfg.DryRun);
        }
    }

    public string EndSession(int sessionPid)
    {
        Session? s; int[] pids;
        lock (gate) { if (!tracked.TryGetValue(sessionPid, out s)) return "That session is no longer tracked"; pids = Native.JobPids(s.Job); }
        var prot = Protected(s); prot.Remove(sessionPid);
        int n = Stop(pids, prot, $"end-task session pid={sessionPid} name=\"{s.Name}\"", manual: true);
        return $"Ended {n} process{(n == 1 ? "" : "es")} of \"{s.Name}\"";
    }

    public bool EndProcess(int pid, string name) =>
        Native.Snapshot().TryGetValue(pid, out var p) && p.Name == name && Stop([pid], [], $"end-task pid={pid}", manual: true) > 0;

    public int EndOrphans() => Stop(Orphans(TakeSnap()).Select(o => o.Pid), Protected(null), "end-orphans", manual: true);

    public void Dispose() { fsw?.Dispose(); timer.Dispose(); }
}
