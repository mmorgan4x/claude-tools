using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.UI.Xaml.Controls;
using Windows.ApplicationModel.DataTransfer;

namespace ClaudeTaskManager.Pages;

/// <summary>Context-menu building blocks and the shell actions behind them (Task Manager's row menu).</summary>
static class Menus
{
    public static MenuFlyoutItem Item(string text, string glyph, Action run, bool enabled = true, string? key = null)
    {
        var i = new MenuFlyoutItem { Text = text, Icon = new FontIcon { Glyph = glyph }, IsEnabled = enabled };
        if (key is not null) i.KeyboardAcceleratorTextOverride = key;
        i.Click += (_, _) => run();
        return i;
    }

    public static MenuFlyoutSubItem CopySub(params (string Label, string? Value)[] values)
    {
        var sub = new MenuFlyoutSubItem { Text = "Copy", Icon = new FontIcon { Glyph = "" } };
        foreach (var (label, value) in values)
            if (!string.IsNullOrEmpty(value)) sub.Items.Add(new MenuFlyoutItem { Text = label }.With(i => i.Click += (_, _) => Copy(value)));
        return sub;
    }

    static T With<T>(this T o, Action<T> f) { f(o); return o; }

    public static void Copy(string text)
    {
        var p = new DataPackage(); p.SetText(text);
        Clipboard.SetContent(p);
    }

    public static void Run(string file, string args) => Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = true });
    public static void OpenFolder(string dir) => Run("explorer.exe", $"\"{dir}\"");
    public static void OpenFileLocation(string path) => Run("explorer.exe", $"/select,\"{path}\"");
    public static void Terminal(string dir) => Run("wt.exe", $"-d \"{dir}\"");
    public static void SearchOnline(string exeName) => Run($"https://www.bing.com/search?q={Uri.EscapeDataString(exeName)}", "");

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool SHObjectProperties(nint hwnd, uint type, string name, string? page);
    public static void Properties(string path) => SHObjectProperties(0, 2 /* SHOP_FILEPATH */, path, null);
}
