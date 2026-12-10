using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Diagnostics;
[assembly: AssemblyProduct("BLACKICE")]
[assembly: AssemblyVersion("9.9.9.0")]
[assembly: AssemblyFileVersion("9.9.9.0")]
[assembly: AssemblyInformationalVersion("9.9.9")]
public static class FixtureUpgradeDesktop
{
    public static int Main(string[] args)
    {
        // The upgrade controller uses --quit to stop a previously installed app.
        if (args.Length > 0 && args[0] == "--quit") return 0;
        string profile = Environment.GetEnvironmentVariable("BLACKICE_RECOVERY_FIXTURE_PROFILE");
        if (String.IsNullOrWhiteSpace(profile)) {
            // Task Scheduler does not inherit the launcher's environment.
            string appPath = Process.GetCurrentProcess().MainModule.FileName;
            DirectoryInfo parent = Directory.GetParent(Path.GetDirectoryName(appPath));
            if (parent == null) return 10;
            profile = Path.Combine(parent.FullName, "profile");
        }
        Directory.CreateDirectory(profile);
        TcpListener portProbe = new TcpListener(System.Net.IPAddress.Loopback, 0);
        portProbe.Start();
        int port = ((IPEndPoint)portProbe.LocalEndpoint).Port;
        portProbe.Stop();
        HttpListener server = new HttpListener();
        server.Prefixes.Add("http://127.0.0.1:" + port + "/");
        server.Start();
        string self = Process.GetCurrentProcess().MainModule.FileName;
        int pid = Process.GetCurrentProcess().Id;
        string json = "{\"pid\":" + pid + ",\"executable\":\"" + self.Replace("\\","\\\\") +
            "\",\"url\":\"http://127.0.0.1:" + port + "/\",\"lifecycle\":{\"mode\":\"window\",\"windowVisible\":true}}";
        File.WriteAllText(Path.Combine(profile, "desktop-runtime.json"), json, Encoding.UTF8);
        DateTime deadline = DateTime.UtcNow.AddMinutes(2);
        try {
            while (DateTime.UtcNow < deadline) {
                HttpListenerContext ctx = server.GetContext();
                string path = ctx.Request.Url.AbsolutePath;
                if (path == "/") {
                    ctx.Response.Headers.Add("Set-Cookie", "fixture=ok; HttpOnly; Path=/");
                    byte[] text = Encoding.UTF8.GetBytes("Fixture desktop alive");
                    ctx.Response.StatusCode = 200;
                    ctx.Response.OutputStream.Write(text, 0, text.Length);
                } else if (path == "/api/status" && ctx.Request.Headers["Cookie"] != null &&
                    ctx.Request.Headers["Cookie"].Contains("fixture=ok")) {
                    byte[] text = Encoding.UTF8.GetBytes("{\"version\":\"9.9.9\",\"desktopLifecycle\":{\"mode\":\"window\",\"windowVisible\":true}}");
                    ctx.Response.ContentType = "application/json";
                    ctx.Response.StatusCode = 200;
                    ctx.Response.OutputStream.Write(text, 0, text.Length);
                } else {
                    ctx.Response.StatusCode = 403;
                }
                ctx.Response.Close();
            }
        } finally { server.Close(); }
        return 0;
    }
}