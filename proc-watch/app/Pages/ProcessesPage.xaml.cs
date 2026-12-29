using System.Collections.ObjectModel;
using System.Diagnostics;
using ClaudeTaskManager.Core;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using VirtualKey = Windows.System.VirtualKey;

namespace ClaudeTaskManager.Pages;

public sealed class RowTemplateSelector : DataTemplateSelector
{
    public DataTemplate? Group { get; set; }
    public DataTemplate? Row { get; set; }
    protected override DataTemplate? SelectTemplateCore(object item) => item is RowItem { Kind: RowKind.Group } ? Group : Row;
    protected override DataTemplate? SelectTemplateCore(object item, DependencyObject container) => SelectTemplateCore(item);
}

public sealed partial class ProcessesPage : Page
{
    sealed record Spec(string Key, RowKind Kind, int Level, int Pid, int SessionPid, string Name, string Cwd, string Text, string Status,
        double Cpu, double Mem, string? Path, bool AutoOpen = false, string SessionId = "");

    public ObservableCollection<RowItem> Rows { get; } = [];
    readonly HashSet<string> expanded = [];
    readonly DispatcherQueueTimer timer;
    string sortCol = "Name", filter = "", flash = "";
    bool sortDesc, busy;
    DateTime flashUntil;
    WatchView? last;

    public ProcessesPage()
    {
        InitializeComponent();
        timer = DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromSeconds(1);   // Task Manager's "Normal" update speed
        timer.Tick += async (_, _) => await RefreshAsync();
        Loaded += (_, _) => Heat.Dark = ActualTheme == ElementTheme.Dark;
        ActualThemeChanged += (_, _) => { Heat.Dark = ActualTheme == ElementTheme.Dark; Rows.Clear(); Render(); };
        UpdateCommands();
    }

    public void SetActive(bool on)
    {
        if (on && !timer.IsRunning) { timer.Start(); _ = RefreshAsync(); }
        else if (!on) timer.Stop();
    }

    public string Filter { set { filter = value.Trim(); Render(); } }

    async Task RefreshAsync()
    {
        if (busy) return;
        busy = true;
        try { last = await Task.Run(App.Watcher.BuildView); Render(); }
        finally { busy = false; }
    }

    void Flash(string msg) { flash = msg; flashUntil = DateTime.Now.AddSeconds(10); UpdateSubtitle(); }

    // ------------------------------------------------------------------ model
    void Render()
    {
        if (last is null) return;
        CpuTotal.Text = $"{last.SysCpu:0}%";
        MemTotal.Text = $"{last.MemLoad}%";
        Sync(Build(last));
        UpdateCommands();
        UpdateSubtitle();
    }

    List<Spec> Build(WatchView v)
    {
        bool Match(string? t) => filter.Length == 0 || (t?.Contains(filter, StringComparison.OrdinalIgnoreCase) ?? false);
        var sessions = new List<(Spec S, List<Spec> Kids)>();
        foreach (var s in v.Sessions)
        {
            var kids = s.Procs.Select(p => new Spec($"p{p.Pid}", RowKind.Proc, 1, p.Pid, s.Pid, p.Name, s.Cwd, p.Name, "", p.Cpu, p.MemMb, p.Path)).ToList();
            bool hit = Match(s.Name) || Match(s.Cwd) || Match(s.Pid.ToString());
            if (!hit) { kids = kids.Where(k => Match(k.Name) || Match(k.Pid.ToString())).ToList(); if (kids.Count == 0) continue; }
            string? icon = s.Procs.FirstOrDefault(p => p.Pid == s.Pid)?.Path;
            sessions.Add((new Spec($"s{s.Pid}", RowKind.Session, 0, s.Pid, s.Pid, s.Name, s.Cwd, $"{s.Name} ({s.Procs.Count})",
                s.Exiting ? "Exiting" : "", s.Procs.Sum(p => p.Cpu), s.Procs.Sum(p => p.MemMb), icon, filter.Length > 0 && !hit, s.SessionId), kids));
        }
        var outp = new List<Spec> { Group("g-s", $"Claude sessions ({sessions.Count})") };
        foreach (var (s, kids) in Sort(sessions, x => x.S))
        {
            outp.Add(s);
            if (expanded.Contains(s.Key) || s.AutoOpen) outp.AddRange(Sort(kids, k => k));
        }
        var orphans = v.Orphans.Where(o => Match(o.Name) || Match(o.Pid.ToString()))
            .Select(o => new Spec($"o{o.Pid}", RowKind.Orphan, 0, o.Pid, 0, o.Name, "", o.Name, $"Orphan, {o.AgeMin} min", o.Cpu, o.MemMb, o.Path)).ToList();
        if (orphans.Count > 0)
        {
            outp.Add(Group("g-o", $"Orphans ({orphans.Count})"));
            outp.AddRange(Sort(orphans, o => o).Take(500));
        }
        return outp;
        static Spec Group(string key, string text) => new(key, RowKind.Group, 0, 0, 0, "", "", text, "", 0, 0, null);
    }

    IEnumerable<T> Sort<T>(IEnumerable<T> items, Func<T, Spec> spec)
    {
        Func<T, object> key = sortCol switch
        {
            "Status" => x => spec(x).Status, "PID" => x => spec(x).Pid, "CPU" => x => spec(x).Cpu, "Memory" => x => spec(x).Mem,
            _ => x => spec(x).Name.ToLowerInvariant(),
        };
        return sortDesc ? items.OrderByDescending(key) : items.OrderBy(key);
    }

    // Update rows in place (keeps scroll position and selection); move or insert only where order changed.
    void Sync(List<Spec> specs)
    {
        var byKey = Rows.ToDictionary(r => r.Key);
        for (int i = 0; i < specs.Count; i++)
        {
            var s = specs[i];
            if (i < Rows.Count && Rows[i].Key == s.Key) { Apply(Rows[i], s); continue; }
            if (byKey.TryGetValue(s.Key, out var row))
            {
                int j = Rows.IndexOf(row);
                if (j > i) { Rows.Move(j, i); Apply(row, s); continue; }
            }
            var r = new RowItem { Key = s.Key, Kind = s.Kind, Level = s.Level, Pid = s.Pid, SessionPid = s.SessionPid, Name = s.Name, Cwd = s.Cwd, SessionId = s.SessionId };
            Apply(r, s);
            Rows.Insert(i, r);
        }
        while (Rows.Count > specs.Count) Rows.RemoveAt(Rows.Count - 1);
    }

    void Apply(RowItem r, Spec s)
    {
        r.Text = s.Text; r.Status = s.Status; r.Cpu = s.Cpu; r.Mem = s.Mem;
        if (s.Path is not null) r.Path = s.Path;
        r.Expanded = expanded.Contains(s.Key) || s.AutoOpen;
    }

    // ------------------------------------------------------------------ interaction
    void Toggle(RowItem? r, bool? open = null)
    {
        if (r is not { Expandable: true }) return;
        bool isOpen = expanded.Contains(r.Key);
        if (open == isOpen) return;
        if (isOpen) expanded.Remove(r.Key); else expanded.Add(r.Key);
        Render();
    }

    void OnChevronTapped(object sender, TappedRoutedEventArgs e) { Toggle((sender as FrameworkElement)?.DataContext as RowItem); e.Handled = true; }
    void OnDoubleTapped(object sender, DoubleTappedRoutedEventArgs e) => Toggle(List.SelectedItem as RowItem);

    void OnListKeyDown(object sender, KeyRoutedEventArgs e)
    {
        var r = List.SelectedItem as RowItem;
        switch (e.Key)
        {
            case VirtualKey.Right: Toggle(r, true); e.Handled = true; break;
            case VirtualKey.Left:
                if (r is { Kind: RowKind.Proc }) List.SelectedItem = Rows.FirstOrDefault(x => x.Key == $"s{r.SessionPid}");
                else Toggle(r, false);
                e.Handled = true; break;
            case VirtualKey.Delete: OnEndTask(this, new RoutedEventArgs()); e.Handled = true; break;
        }
    }

    void OnContainerChanging(ListViewBase sender, ContainerContentChangingEventArgs args)
    {
        bool group = args.Item is RowItem { Kind: RowKind.Group };
        args.ItemContainer.IsHitTestVisible = !group;
        args.ItemContainer.IsTabStop = !group;
    }

    // ------------------------------------------------------------------ context menus
    void OnRowContextRequested(UIElement sender, ContextRequestedEventArgs e)
    {
        var src = e.OriginalSource as FrameworkElement;
        var r = (src as ListViewItem)?.Content as RowItem ?? src?.DataContext as RowItem ?? List.SelectedItem as RowItem;
        if (r is null || r.Kind == RowKind.Group) return;
        List.SelectedItem = r;
        var m = RowMenu(r);
        if (e.TryGetPosition(List, out var pt)) m.ShowAt(List, new Microsoft.UI.Xaml.Controls.Primitives.FlyoutShowOptions { Position = pt });
        else m.ShowAt(List.ContainerFromItem(r) as FrameworkElement ?? List);
        e.Handled = true;
    }

    MenuFlyout RowMenu(RowItem r)
    {
        var m = new MenuFlyout();
        bool hasPath = !string.IsNullOrEmpty(r.Path), hasCwd = r.Cwd.Length > 0;
        string exe = r.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? r.Name : r.Name + ".exe";
        if (r.Kind == RowKind.Session)
        {
            m.Items.Add(Menus.Item(r.Expanded ? "Collapse" : "Expand", r.Expanded ? "" : "", () => Toggle(r)));
            m.Items.Add(new MenuFlyoutSeparator());
            m.Items.Add(Menus.Item("End session…", "", () => OnEndTask(this, new RoutedEventArgs()), key: "Del"));
            m.Items.Add(new MenuFlyoutSeparator());
            m.Items.Add(Menus.Item("Open folder", "", () => Menus.OpenFolder(r.Cwd), hasCwd));
            m.Items.Add(Menus.Item("Open terminal here", "", () => Menus.Terminal(r.Cwd), hasCwd));
            m.Items.Add(Menus.Item("Open file location", "", () => Menus.OpenFileLocation(r.Path), hasPath));
            m.Items.Add(new MenuFlyoutSeparator());
            m.Items.Add(Menus.CopySub(("Session name", r.Name), ("Session ID", r.SessionId), ("PID", r.Pid.ToString()), ("Folder", r.Cwd),
                ("Resume command", r.SessionId.Length > 0 ? $"claude --resume {r.SessionId}" : null)));
        }
        else
        {
            m.Items.Add(Menus.Item("End task", "", () => OnEndTask(this, new RoutedEventArgs()), key: "Del"));
            if (r.Kind == RowKind.Orphan)
                m.Items.Add(Menus.Item($"End all orphans ({last?.Orphans.Count ?? 0})", "", () => OnKillOrphans(this, new RoutedEventArgs())));
            else
                m.Items.Add(Menus.Item("Go to session", "", () => { var s = Rows.FirstOrDefault(x => x.Key == $"s{r.SessionPid}"); if (s is not null) { List.SelectedItem = s; List.ScrollIntoView(s); } }));
            m.Items.Add(new MenuFlyoutSeparator());
            m.Items.Add(Menus.Item("Open file location", "", () => Menus.OpenFileLocation(r.Path), hasPath));
            if (r.Kind == RowKind.Proc) m.Items.Add(Menus.Item("Open session folder", "", () => Menus.OpenFolder(r.Cwd), hasCwd));
            m.Items.Add(Menus.Item("Search online", "", () => Menus.SearchOnline(exe)));
            m.Items.Add(Menus.Item("Properties", "", () => Menus.Properties(r.Path), hasPath));
            m.Items.Add(new MenuFlyoutSeparator());
            m.Items.Add(Menus.CopySub(("Name", r.Name), ("PID", r.Pid.ToString()), ("Path", r.Path)));
        }
        return m;
    }

    void OnHeaderContextRequested(UIElement sender, ContextRequestedEventArgs e)
    {
        var m = new MenuFlyout();
        foreach (var col in new[] { "Name", "Status", "PID", "CPU", "Memory" })
        {
            var i = new RadioMenuFlyoutItem { Text = $"Sort by {col}", GroupName = "sort", IsChecked = col == sortCol, Tag = col };
            i.Click += OnSort;
            m.Items.Add(i);
        }
        m.Items.Add(new MenuFlyoutSeparator());
        var desc = new ToggleMenuFlyoutItem { Text = "Descending", IsChecked = sortDesc };
        desc.Click += (_, _) => { sortDesc = desc.IsChecked; ShowSortGlyph(); Render(); };
        m.Items.Add(desc);
        m.Items.Add(new MenuFlyoutSeparator());
        m.Items.Add(Menus.Item("Expand all", "", () => { foreach (var r in Rows.Where(x => x.Kind == RowKind.Session)) expanded.Add(r.Key); Render(); }));
        m.Items.Add(Menus.Item("Collapse all", "", () => { expanded.Clear(); Render(); }));
        if (e.TryGetPosition((UIElement)sender, out var pt)) m.ShowAt((UIElement)sender, new Microsoft.UI.Xaml.Controls.Primitives.FlyoutShowOptions { Position = pt });
        else m.ShowAt((FrameworkElement)sender);
        e.Handled = true;
    }

    void OnSort(object sender, RoutedEventArgs e)
    {
        string col = (string)((FrameworkElement)sender).Tag;
        if (sender is RadioMenuFlyoutItem) { if (col != sortCol) { sortCol = col; sortDesc = col is "CPU" or "Memory"; } }
        else if (col == sortCol) sortDesc = !sortDesc; else { sortCol = col; sortDesc = col is "CPU" or "Memory"; }
        ShowSortGlyph();
        Render();
    }

    void ShowSortGlyph()
    {
        foreach (var (name, icon) in new[] { ("Name", SortName), ("Status", SortStatus), ("PID", SortPid), ("CPU", SortCpu), ("Memory", SortMem) })
        {
            icon.Visibility = name == sortCol ? Visibility.Visible : Visibility.Collapsed;
            icon.Glyph = sortDesc ? "" : "";
        }
    }

    void OnSelectionChanged(object sender, SelectionChangedEventArgs e) => UpdateCommands();

    void UpdateCommands()
    {
        var r = List.SelectedItem as RowItem;
        EndTaskButton.IsEnabled = r is not null && r.Kind != RowKind.Group;
        FolderButton.IsEnabled = !string.IsNullOrEmpty(r?.Cwd);
        OrphansButton.IsEnabled = last?.Orphans.Count > 0;
        bool paused = App.Watcher.Paused;
        PauseButton.IsChecked = paused;
        PauseButton.Label = paused ? "Resume cleanup" : "Pause cleanup";
    }

    void UpdateSubtitle()
    {
        var parts = new List<string>();
        if (last?.Paused == true) parts.Add("Cleanup paused");
        if (last?.DryRun == true) parts.Add("Dry run: logging, not ending");
        if (flash.Length > 0 && DateTime.Now < flashUntil) parts.Add(flash);
        Subtitle.Text = string.Join("   ·   ", parts);
    }

    async void OnEndTask(object sender, RoutedEventArgs e)
    {
        if (List.SelectedItem is not RowItem r || r.Kind == RowKind.Group) return;
        if (r.Kind == RowKind.Session)
        {
            var dlg = new ContentDialog
            {
                XamlRoot = XamlRoot, Title = $"End {r.Name}?",
                Content = "This ends the Claude session and every process it started. Unsaved work in that session is lost.",
                PrimaryButtonText = "End session", CloseButtonText = "Cancel", DefaultButton = ContentDialogButton.Close,
            };
            if (await dlg.ShowAsync() != ContentDialogResult.Primary) return;
            Flash(await Task.Run(() => App.Watcher.EndSession(r.Pid)));
        }
        else Flash(await Task.Run(() => App.Watcher.EndProcess(r.Pid, r.Name)) ? $"Ended {r.Name} ({r.Pid})" : $"Could not end {r.Name} ({r.Pid})");
        await RefreshAsync();
    }

    async void OnKillOrphans(object sender, RoutedEventArgs e)
    {
        int n = await Task.Run(App.Watcher.EndOrphans);
        Flash($"Ended {n} orphan{(n == 1 ? "" : "s")}");
        await RefreshAsync();
    }

    void OnOpenFolder(object sender, RoutedEventArgs e)
    {
        if (List.SelectedItem is RowItem { Cwd.Length: > 0 } r) Process.Start(new ProcessStartInfo("explorer.exe", $"\"{r.Cwd}\"") { UseShellExecute = true });
    }

    void OnPause(object sender, RoutedEventArgs e)
    {
        App.Watcher.SetPaused(PauseButton.IsChecked == true);
        Flash(PauseButton.IsChecked == true ? "Cleanup paused: still tracking, ending nothing" : "Cleanup resumed");
        UpdateCommands();
    }
}
