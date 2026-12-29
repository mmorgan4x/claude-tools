using System.Runtime.InteropServices;
using ClaudeTaskManager.Pages;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Graphics;

namespace ClaudeTaskManager;

public sealed partial class MainWindow : Window
{
    readonly ProcessesPage procs = new();
    readonly LogPage log = new();
    readonly SettingsPage settings = new();
    readonly nint hwnd;
    bool shownOnce;

    [DllImport("user32.dll")] static extern uint GetDpiForWindow(nint h);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint h);

    public MainWindow()
    {
        InitializeComponent();
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(AppTitleBar);
        AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        string assets = Path.Combine(AppContext.BaseDirectory, "Assets");
        AppWindow.SetIcon(Path.Combine(assets, "app.ico"));
        TitleIcon.ImageSource = new BitmapImage(new Uri(Path.Combine(assets, "app.png")));
        // Closing hides to the tray; Exit lives in the tray menu.
        AppWindow.Closing += (_, e) => { if (!App.Exiting) { e.Cancel = true; AppWindow.Hide(); UpdateActive(); } };
        Nav.SelectedItem = Nav.MenuItems[0];
    }

    public void ShowAndActivate()
    {
        if (!shownOnce)
        {
            shownOnce = true;
            double scale = GetDpiForWindow(hwnd) / 96.0;
            var size = new SizeInt32((int)(1120 * scale), (int)(740 * scale));
            var area = DisplayArea.GetFromWindowId(AppWindow.Id, DisplayAreaFallback.Primary).WorkArea;
            AppWindow.MoveAndResize(new RectInt32(area.X + (area.Width - size.Width) / 2, area.Y + (area.Height - size.Height) / 2, size.Width, size.Height));
        }
        AppWindow.Show();
        if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } p) p.Restore();
        Activate();
        SetForegroundWindow(hwnd);
        UpdateActive();
    }

    public void Navigate(string tag)
    {
        Nav.SelectedItem = tag == "settings" ? Nav.SettingsItem : Nav.MenuItems.OfType<NavigationViewItem>().First(i => (string)i.Tag == tag);
    }

    void OnNavChanged(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        string tag = args.IsSettingsSelected ? "settings" : (args.SelectedItem as NavigationViewItem)?.Tag as string ?? "procs";
        Host.Content = tag switch { "log" => log, "settings" => settings, _ => procs };
        SearchBox.IsEnabled = tag == "procs";
        if (tag == "settings") settings.Load();
        UpdateActive();
    }

    // Only the visible page refreshes, and nothing refreshes while the window is hidden.
    void UpdateActive()
    {
        bool visible = AppWindow.IsVisible;
        procs.SetActive(visible && ReferenceEquals(Host.Content, procs));
        log.SetActive(visible && ReferenceEquals(Host.Content, log));
    }

    void OnPaneToggle(TitleBar sender, object args) => Nav.IsPaneOpen = !Nav.IsPaneOpen;
    void OnSearchChanged(AutoSuggestBox sender, AutoSuggestBoxTextChangedEventArgs args) => procs.Filter = sender.Text;
}
