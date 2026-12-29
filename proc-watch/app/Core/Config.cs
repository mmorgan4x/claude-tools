using System.Text.Json;
using System.Text.Json.Serialization;

namespace ClaudeTaskManager.Core;

/// <summary>~/.claude/proc-watch/config.json. Keys match what the PowerShell watcher used.</summary>
public sealed class Config
{
    [JsonPropertyName("graceSec")] public int GraceSec { get; set; } = 60;     // > session-restore tabclose-check (4 s + pwsh start)
    [JsonPropertyName("sweepMin")] public int SweepMin { get; set; } = 30;
    [JsonPropertyName("orphanMin")] public int OrphanMin { get; set; } = 30;
    [JsonPropertyName("hungGitMin")] public int HungGitMin { get; set; } = 10;  // timed-out git status, claude-code #97752
    [JsonPropertyName("orphanNames")] public List<string> OrphanNames { get; set; } =
        ["git", "node", "bash", "sh", "cmd", "conhost", "python", "python3", "nohup", "pdftoppm", "dotnet"];
    [JsonPropertyName("neverKill")] public List<string> NeverKill { get; set; } =
        ["chrome", "msedge", "Code", "WindowsTerminal", "OpenConsole", "explorer"];
    [JsonPropertyName("dryRun")] public bool DryRun { get; set; }
    [JsonPropertyName("notify")] public bool Notify { get; set; } = true;

    static readonly JsonSerializerOptions Opts = new() { WriteIndented = true };

    public static Config Load(string path)
    {
        try { return JsonSerializer.Deserialize<Config>(File.ReadAllText(path), Opts) ?? new Config(); }
        catch (FileNotFoundException) { var c = new Config(); c.Save(path); return c; }
        catch { return new Config(); }
    }

    public void Save(string path)
    {
        string tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(this, Opts));
        File.Move(tmp, path, true);
    }
}
