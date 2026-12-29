using System.ComponentModel;
using System.Runtime.CompilerServices;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using System.Runtime.InteropServices.WindowsRuntime;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.UI;

namespace ClaudeTaskManager.Pages;

public enum RowKind { Group, Session, Proc, Orphan }

/// <summary>One line of the Processes list: a group header, a session, or a process. Updated in place each refresh.</summary>
public sealed class RowItem : INotifyPropertyChanged
{
    public string Key { get; set; } = "";
    public RowKind Kind { get; set; }
    public int Level { get; set; }
    public int Pid { get; set; }
    public int SessionPid { get; set; }
    public string Name { get; set; } = "";
    public string Cwd { get; set; } = "";
    public string SessionId { get; set; } = "";
    public bool Expandable => Kind == RowKind.Session;

    string text = "", status = "", path = "";
    double cpu, mem;
    bool expanded;
    ImageSource? icon;

    public string Text { get => text; set => Set(ref text, value); }
    public string Status { get => status; set => Set(ref status, value); }
    public bool Expanded { get => expanded; set { if (Set(ref expanded, value)) Raise(nameof(ChevronGlyph)); } }
    public double Cpu { get => cpu; set { if (Set(ref cpu, value)) { Raise(nameof(CpuText)); Raise(nameof(CpuBrush)); } } }
    public double Mem { get => mem; set { if (Set(ref mem, value)) { Raise(nameof(MemText)); Raise(nameof(MemBrush)); } } }
    public ImageSource? Icon { get => icon; private set { if (Set(ref icon, value)) Raise(nameof(GenericIconVisibility)); } }

    public string Path
    {
        get => path;
        set { if (value != path && !string.IsNullOrEmpty(value)) { path = value; _ = LoadIconAsync(value); } }
    }

    public Thickness Indent => new(12 + Level * 24, 0, 0, 0);
    public string ChevronGlyph => expanded ? "" : "";
    public Visibility ChevronVisibility => Expandable ? Visibility.Visible : Visibility.Collapsed;
    public Visibility GenericIconVisibility => icon is null && Kind != RowKind.Group ? Visibility.Visible : Visibility.Collapsed;
    public string PidText => Kind == RowKind.Group ? "" : Pid.ToString();
    public string CpuText => Kind == RowKind.Group ? "" : $"{cpu:0.0}%";
    public string MemText => Kind == RowKind.Group ? "" : mem >= 1024 ? $"{mem / 1024:N1} GB" : $"{mem:N1} MB";
    public Brush? CpuBrush => Kind == RowKind.Group ? null : Heat.Brush(cpu / 25);
    public Brush? MemBrush => Kind == RowKind.Group ? null : Heat.Brush(mem / 2048);

    // Icons cached per executable path, shared by all rows.
    static readonly Dictionary<string, Task<ImageSource?>> iconCache = new(StringComparer.OrdinalIgnoreCase);
    async Task LoadIconAsync(string p)
    {
        if (!iconCache.TryGetValue(p, out var t)) iconCache[p] = t = FetchIcon(p);
        Icon = await t;
    }
    // Shell icon, as Task Manager shows it; the StorageFile thumbnail API returns nothing for many exes.
    // Runs on the UI (STA) thread: SHGetFileInfo fails for some exes on MTA threads. Once per exe path.
    static Task<ImageSource?> FetchIcon(string p)
    {
        var px = Core.Native.ExeIconBgra(p);
        if (px is null) return Task.FromResult<ImageSource?>(null);
        var bmp = new WriteableBitmap(px.Value.Size, px.Value.Size);
        using (var s = bmp.PixelBuffer.AsStream()) s.Write(px.Value.Bgra);
        bmp.Invalidate();
        return Task.FromResult<ImageSource?>(bmp);
    }

    public event PropertyChangedEventHandler? PropertyChanged;
    void Raise(string n) => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(n));
    bool Set<T>(ref T field, T value, [CallerMemberName] string n = "")
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return false;
        field = value; Raise(n); return true;
    }
}

/// <summary>Task Manager heat map: pale yellow to amber to red as a value grows (t in 0..1). Brushes cached per step.</summary>
public static class Heat
{
    public static bool Dark { get; set; }
    static readonly Dictionary<(bool, int), SolidColorBrush> cache = [];
    static readonly byte[][] light = [[255, 244, 196], [255, 210, 140], [250, 160, 140]];
    static readonly byte[][] dark = [[66, 58, 30], [128, 96, 24], [150, 52, 40]];

    public static Brush Brush(double t)
    {
        int step = (int)Math.Round(Math.Clamp(t, 0.0, 1.0) * 40);
        if (cache.TryGetValue((Dark, step), out var b)) return b;
        var c = Dark ? dark : light;
        double u = step / 40.0;
        var (a, z, f) = u < 0.7 ? (c[0], c[1], u / 0.7) : (c[1], c[2], (u - 0.7) / 0.3);
        byte L(int i) => (byte)(a[i] + (z[i] - a[i]) * f);
        return cache[(Dark, step)] = new SolidColorBrush(Color.FromArgb(255, L(0), L(1), L(2)));
    }
}
