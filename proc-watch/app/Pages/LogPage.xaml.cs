using System.Collections.ObjectModel;
using System.Diagnostics;
using ClaudeTaskManager.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;

namespace ClaudeTaskManager.Pages;

public sealed class LogEntry { public string Time { get; set; } = ""; public string Message { get; set; } = ""; public Brush? Brush { get; set; } }

public sealed partial class LogPage : Page
{
    const int Max = 2000;
    public ObservableCollection<LogEntry> Lines { get; } = [];
    bool loaded, active;

    public LogPage()
    {
        InitializeComponent();
        App.Watcher.LogLine += line => DispatcherQueue.TryEnqueue(() => { if (loaded) Append(line, scroll: active); });
    }

    public void SetActive(bool on)
    {
        active = on;
        if (!on) return;
        if (!loaded) { Load(); loaded = true; }
        ScrollToEnd();
    }

    void Load()
    {
        try
        {
            using var fs = new FileStream(Watcher.LogFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var sr = new StreamReader(fs);
            var all = sr.ReadToEnd().Split('\n', StringSplitOptions.RemoveEmptyEntries);
            foreach (var l in all.Skip(Math.Max(0, all.Length - 1000))) Append(l.TrimEnd('\r'), scroll: false);
        }
        catch (FileNotFoundException) { }
    }

    void Append(string line, bool scroll)
    {
        bool atEnd = List.Items.Count == 0 || IsAtEnd();
        string time = line.Length > 19 ? line[11..19] : "", msg = line.Length > 20 ? line[20..] : line;
        string date = line.Length > 10 ? line[..10] : "";
        if (date.Length == 10 && date != DateTime.Now.ToString("yyyy-MM-dd")) time = $"{date[5..]} {time}";
        Lines.Add(new LogEntry { Time = time, Message = msg, Brush = BrushFor(msg) });
        if (Lines.Count > Max) Lines.RemoveAt(0);
        if (scroll && atEnd) ScrollToEnd();
    }

    static Brush BrushFor(string msg)
    {
        string key = msg.StartsWith("kill ") ? "SystemFillColorCautionBrush"
            : msg.StartsWith("error") || msg.StartsWith("adopt-fail") ? "SystemFillColorCriticalBrush"
            : msg.StartsWith("would-kill") ? "AccentTextFillColorPrimaryBrush"
            : msg.StartsWith("adopt") || msg.StartsWith("start") ? "TextFillColorSecondaryBrush" : "TextFillColorPrimaryBrush";
        return (Brush)Application.Current.Resources[key];
    }

    bool IsAtEnd()
    {
        var sv = FindScrollViewer(List);
        return sv is null || sv.VerticalOffset >= sv.ScrollableHeight - 40;
    }
    void ScrollToEnd() { if (Lines.Count > 0) List.ScrollIntoView(Lines[^1]); }
    static ScrollViewer? FindScrollViewer(DependencyObject d)
    {
        if (d is ScrollViewer sv) return sv;
        for (int i = 0; i < VisualTreeHelper.GetChildrenCount(d); i++) if (FindScrollViewer(VisualTreeHelper.GetChild(d, i)) is { } r) return r;
        return null;
    }

    static string Format(IEnumerable<LogEntry> lines) => string.Join("\r\n", lines.Select(l => $"{l.Time}  {l.Message}"));
    List<LogEntry> Selected() => List.SelectedItems.Cast<LogEntry>().OrderBy(Lines.IndexOf).ToList();

    void OnLogContextRequested(UIElement sender, ContextRequestedEventArgs e)
    {
        var src = e.OriginalSource as FrameworkElement;
        var hit = (src as ListViewItem)?.Content as LogEntry ?? src?.DataContext as LogEntry;
        if (hit is not null && !List.SelectedItems.Contains(hit)) { List.SelectedItems.Clear(); List.SelectedItems.Add(hit); }
        var sel = Selected();
        var m = new MenuFlyout();
        m.Items.Add(Menus.Item(sel.Count > 1 ? $"Copy {sel.Count} lines" : "Copy", "", () => Menus.Copy(Format(sel)), sel.Count > 0, "Ctrl+C"));
        if (sel.Count == 1)
        {
            var pids = System.Text.RegularExpressions.Regex.Matches(sel[0].Message, @"pid=(\d+)|#(\d+)").Select(x => x.Groups[1].Success ? x.Groups[1].Value : x.Groups[2].Value).Distinct().ToList();
            if (pids.Count > 0) m.Items.Add(Menus.Item(pids.Count == 1 ? $"Copy PID {pids[0]}" : $"Copy {pids.Count} PIDs", "", () => Menus.Copy(string.Join(" ", pids))));
        }
        m.Items.Add(Menus.Item("Copy all", "", () => Menus.Copy(Format(Lines)), Lines.Count > 0));
        m.Items.Add(Menus.Item("Select all", "", () => List.SelectAll(), Lines.Count > 0, "Ctrl+A"));
        m.Items.Add(new MenuFlyoutSeparator());
        m.Items.Add(Menus.Item("Scroll to newest", "", ScrollToEnd, Lines.Count > 0));
        m.Items.Add(Menus.Item("Open in Notepad", "", () => OnOpenNotepad(this, new RoutedEventArgs())));
        m.Items.Add(Menus.Item("Open folder", "", () => OnOpenFolder(this, new RoutedEventArgs())));
        if (e.TryGetPosition(List, out var pt)) m.ShowAt(List, new Microsoft.UI.Xaml.Controls.Primitives.FlyoutShowOptions { Position = pt });
        else m.ShowAt(List);
        e.Handled = true;
    }

    void OnLogKeyDown(object sender, Microsoft.UI.Xaml.Input.KeyRoutedEventArgs e)
    {
        var ctrl = Microsoft.UI.Input.InputKeyboardSource.GetKeyStateForCurrentThread(Windows.System.VirtualKey.Control).HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);
        if (ctrl && e.Key == Windows.System.VirtualKey.C && List.SelectedItems.Count > 0) { Menus.Copy(Format(Selected())); e.Handled = true; }
    }

    void OnOpenNotepad(object sender, RoutedEventArgs e) => Process.Start(new ProcessStartInfo("notepad.exe", $"\"{Watcher.LogFile}\"") { UseShellExecute = true });
    void OnOpenFolder(object sender, RoutedEventArgs e) => Process.Start(new ProcessStartInfo("explorer.exe", $"\"{Watcher.Root}\"") { UseShellExecute = true });
}
