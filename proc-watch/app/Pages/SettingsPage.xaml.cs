using System.Diagnostics;
using ClaudeTaskManager.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace ClaudeTaskManager.Pages;

/// <summary>Edits config.json; every change is saved and applied right away, like Windows Settings.</summary>
public sealed partial class SettingsPage : Page
{
    bool loading;

    public SettingsPage() { InitializeComponent(); }

    public void Load()
    {
        loading = true;
        var c = Config.Load(Watcher.ConfigFile);
        PauseToggle.IsOn = App.Watcher.Paused;
        DryToggle.IsOn = c.DryRun; NotifyToggle.IsOn = c.Notify;
        GraceBox.Value = c.GraceSec; HungBox.Value = c.HungGitMin; OrphanBox.Value = c.OrphanMin; SweepBox.Value = c.SweepMin;
        NeverBox.Text = string.Join(", ", c.NeverKill); NamesBox.Text = string.Join(", ", c.OrphanNames);
        AboutText.Text = $"Watcher pid {Environment.ProcessId}  ·  settings in {Watcher.ConfigFile}";
        Saved.Text = "";
        loading = false;
    }

    void Save()
    {
        if (loading) return;
        static List<string> Names(string s) => s.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).ToList();
        static int Num(NumberBox b, int fallback) => double.IsNaN(b.Value) ? fallback : (int)b.Value;
        var old = App.Watcher.Cfg;
        App.Watcher.SaveConfig(new Config
        {
            DryRun = DryToggle.IsOn, Notify = NotifyToggle.IsOn,
            GraceSec = Num(GraceBox, old.GraceSec), HungGitMin = Num(HungBox, old.HungGitMin),
            OrphanMin = Num(OrphanBox, old.OrphanMin), SweepMin = Num(SweepBox, old.SweepMin),
            NeverKill = Names(NeverBox.Text), OrphanNames = Names(NamesBox.Text),
        });
        Saved.Text = $"Saved {DateTime.Now:HH:mm:ss}";
    }

    void OnChanged(object sender, RoutedEventArgs e) => Save();
    void OnNumberChanged(NumberBox sender, NumberBoxValueChangedEventArgs args) => Save();
    void OnPauseToggled(object sender, RoutedEventArgs e) { if (!loading) App.Watcher.SetPaused(PauseToggle.IsOn); }
    void OnOpenFolder(object sender, RoutedEventArgs e) => Process.Start(new ProcessStartInfo("explorer.exe", $"\"{Watcher.Root}\"") { UseShellExecute = true });
}
