using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class AnonLive2DLauncher
{
    private const string ReleaseId = "anon-live2d-four-regions-2026-07-22";
    private const string StageUrl = "http://127.0.0.1:4178/";
    private const string HealthUrl = "http://127.0.0.1:4178/api/health";
    private const string WindowTitle = "\u7231\u97F3 Live2D";

    [STAThread]
    private static void Main()
    {
        bool ownsMutex;
        using (Mutex mutex = new Mutex(true, "Local\\AnonLive2DFourRegionLauncher", out ownsMutex))
        {
            try
            {
                if (!ownsMutex)
                {
                    if (WaitForHealth(80, 250))
                    {
                        OpenBrowser();
                        return;
                    }
                    throw new InvalidOperationException("\u53E6\u4E00\u4E2A\u542F\u52A8\u5668\u6B63\u5728\u5DE5\u4F5C\uFF0C\u4F46\u540E\u7AEF\u672A\u5728\u9884\u671F\u65F6\u95F4\u5185\u5C31\u7EEA\u3002");
                }

                string baseDirectory = AppDomain.CurrentDomain.BaseDirectory;
                string payloadDirectory = Path.Combine(baseDirectory, "\u8FD0\u884C\u6587\u4EF6");
                if (!Directory.Exists(payloadDirectory))
                    throw new DirectoryNotFoundException("\u627E\u4E0D\u5230\u4E0E EXE \u540C\u76EE\u5F55\u7684\u201C\u8FD0\u884C\u6587\u4EF6\u201D\uFF0C\u8BF7\u4E0D\u8981\u5355\u72EC\u79FB\u52A8 EXE\u3002");

                string installDirectory = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "\u7231\u97F3Live2D"
                );
                Directory.CreateDirectory(installDirectory);
                CopyDirectory(payloadDirectory, installDirectory);
                File.WriteAllText(
                    Path.Combine(installDirectory, "install-state.txt"),
                    "releaseId=" + ReleaseId + Environment.NewLine
                    + "installedAt=" + DateTimeOffset.Now.ToString("O") + Environment.NewLine
                    + "source=" + baseDirectory + Environment.NewLine,
                    Encoding.UTF8
                );

                if (IsHealthy())
                {
                    OpenBrowser();
                    return;
                }

                StopKnownBackend(installDirectory);
                string nodePath = FindNode(installDirectory);
                if (nodePath == null)
                    throw new FileNotFoundException(
                        "\u672A\u627E\u5230 node.exe\u3002\u8BF7\u5148\u5B89\u88C5 Node.js 20+\uFF0C\u6216\u8BBE\u7F6E ANON_LIVE2D_NODE \u73AF\u5883\u53D8\u91CF\u3002"
                    );

                string serverScript = Path.Combine(installDirectory, "scripts", "preview-server.mjs");
                if (!File.Exists(serverScript))
                    throw new FileNotFoundException("\u540E\u7AEF\u542F\u52A8\u811A\u672C\u7F3A\u5931\u3002", serverScript);

                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = nodePath;
                startInfo.Arguments = Quote(serverScript);
                startInfo.WorkingDirectory = installDirectory;
                startInfo.UseShellExecute = false;
                startInfo.CreateNoWindow = true;
                startInfo.WindowStyle = ProcessWindowStyle.Hidden;
                startInfo.EnvironmentVariables["ANON_STAGE_PORT"] = "4178";

                Process backend = Process.Start(startInfo);
                if (backend == null)
                    throw new InvalidOperationException("\u65E0\u6CD5\u521B\u5EFA Live2D \u540E\u7AEF\u8FDB\u7A0B\u3002");
                File.WriteAllText(Path.Combine(installDirectory, "backend.pid"), backend.Id.ToString(), Encoding.ASCII);

                if (!WaitForHealth(80, 250))
                {
                    bool exited = backend.HasExited;
                    string detail = exited ? "\u540E\u7AEF\u5DF2\u9000\u51FA\uFF0C\u9000\u51FA\u7801 " + backend.ExitCode : "\u7AEF\u53E3 4178 \u672A\u5728 20 \u79D2\u5185\u5C31\u7EEA";
                    throw new InvalidOperationException("\u542F\u52A8 Live2D \u540E\u7AEF\u5931\u8D25\uFF1A" + detail);
                }

                OpenBrowser();
            }
            catch (Exception error)
            {
                MessageBox.Show(
                    error.Message + Environment.NewLine + Environment.NewLine
                    + "\u53EF\u5728 %LOCALAPPDATA%\\\u7231\u97F3Live2D \u68C0\u67E5\u5B89\u88C5\u6587\u4EF6\u3002",
                    WindowTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
            finally
            {
                if (ownsMutex) mutex.ReleaseMutex();
            }
        }
    }

    private static void CopyDirectory(string source, string destination)
    {
        Directory.CreateDirectory(destination);
        foreach (string file in Directory.GetFiles(source))
            File.Copy(file, Path.Combine(destination, Path.GetFileName(file)), true);
        foreach (string directory in Directory.GetDirectories(source))
            CopyDirectory(directory, Path.Combine(destination, Path.GetFileName(directory)));
    }

    private static string FindNode(string installDirectory)
    {
        string[] candidates = new string[]
        {
            Path.Combine(installDirectory, "node.exe"),
            Environment.GetEnvironmentVariable("ANON_LIVE2D_NODE")
        };
        foreach (string candidate in candidates)
            if (!String.IsNullOrWhiteSpace(candidate) && File.Exists(candidate)) return candidate;

        string path = Environment.GetEnvironmentVariable("PATH") ?? String.Empty;
        foreach (string directory in path.Split(Path.PathSeparator))
        {
            if (String.IsNullOrWhiteSpace(directory)) continue;
            string candidate = Path.Combine(directory.Trim(), "node.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static void StopKnownBackend(string installDirectory)
    {
        string pidPath = Path.Combine(installDirectory, "backend.pid");
        if (!File.Exists(pidPath)) return;
        int pid;
        if (!Int32.TryParse(File.ReadAllText(pidPath).Trim(), out pid)) return;
        try
        {
            Process process = Process.GetProcessById(pid);
            if (String.Equals(process.ProcessName, "node", StringComparison.OrdinalIgnoreCase))
            {
                process.Kill();
                process.WaitForExit(3000);
            }
        }
        catch
        {
            // \u65E7 PID \u5DF2\u4E0D\u5B58\u5728\u6216\u4E0D\u53EF\u8BBF\u95EE\uFF0C\u7EE7\u7EED\u6B63\u5E38\u542F\u52A8\u3002
        }
    }

    private static bool WaitForHealth(int attempts, int delayMs)
    {
        for (int index = 0; index < attempts; index++)
        {
            if (IsHealthy()) return true;
            Thread.Sleep(delayMs);
        }
        return false;
    }

    private static bool IsHealthy()
    {
        try
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(HealthUrl);
            request.Timeout = 800;
            request.ReadWriteTimeout = 800;
            request.Proxy = null;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (StreamReader reader = new StreamReader(response.GetResponseStream()))
            {
                string body = reader.ReadToEnd();
                return response.StatusCode == HttpStatusCode.OK
                    && body.Contains(ReleaseId)
                    && body.Contains("\"models\":4");
            }
        }
        catch
        {
            return false;
        }
    }

    private static void OpenBrowser()
    {
        ProcessStartInfo browser = new ProcessStartInfo();
        browser.FileName = StageUrl;
        browser.UseShellExecute = true;
        Process.Start(browser);
    }

    private static string Quote(string value)
    {
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }
}
