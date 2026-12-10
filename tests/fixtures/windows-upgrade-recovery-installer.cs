using System;
using System.IO;
using System.Diagnostics;
using System.Reflection;
[assembly: AssemblyProduct("BLACKICE Fixture Setup")]
public static class WindowsUpgradeFixtureInstaller
{
    public static int Main(string[] args)
    {
        string root = Environment.GetEnvironmentVariable("BLACKICE_FIXTURE_INSTALL_ROOT");
        string candidate = Environment.GetEnvironmentVariable("BLACKICE_FIXTURE_CANDIDATE_EXE");
        string runtime = Environment.GetEnvironmentVariable("BLACKICE_FIXTURE_RUNTIME_MANIFEST");
        if (String.IsNullOrWhiteSpace(root) || String.IsNullOrWhiteSpace(candidate) ||
            String.IsNullOrWhiteSpace(runtime)) {
            // Scheduled tasks start in a fresh environment: recover fixture
            // inputs from this disposable stage rather than inherited vars.
            string stage = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
            DirectoryInfo parent = Directory.GetParent(stage);
            if (parent == null) return 12;
            root = Path.Combine(parent.FullName, "install");
            candidate = Path.Combine(stage, "BLACKICE.exe");
            runtime = Path.Combine(stage, "manifest.json");
        }
        Directory.CreateDirectory(Path.Combine(root, "resources", "app"));
        Directory.CreateDirectory(Path.Combine(root, "resources", "llama.cpp"));
        File.Copy(candidate, Path.Combine(root, "BLACKICE.exe"), true);
        File.Copy(runtime, Path.Combine(root, "resources", "llama.cpp", "manifest.json"), true);
        File.WriteAllText(Path.Combine(root, "resources", "app", "package.json"), "{\"version\":\"9.9.9\"}");
        File.WriteAllText(Path.Combine(root, "Uninstall BLACKICE.exe"), "fixture only");
        int delaySeconds;
        if (Int32.TryParse(Environment.GetEnvironmentVariable("BLACKICE_FIXTURE_SETUP_DELAY_SECONDS"), out delaySeconds) && delaySeconds >= 1 && delaySeconds <= 45)
            System.Threading.Thread.Sleep(delaySeconds * 1000);
        return 0;
    }
}