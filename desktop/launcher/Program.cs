// HSBus 单文件启动器：把 Electron 运行时 + 本应用以 LZMA 归档内嵌，首次运行解压到可写目录，
// 之后直接启动，无需解压文件夹。写入失败会自动换目录（LocalAppData -> exe 同级 -> Temp -> Roaming -> 用户目录）。
// 每次启动都显示品牌化启动画面（大 logo + 「正在启动中」+ 动画），解压/准备进度只写在画面底部的小字里。
// 解压目录名带内嵌包的构建戳（app.7z 的 sha256 前缀）：只按版本号命名的话，重新打包后旧的
// runtime-0.1.0 里 HSBus.exe 还在，就会被直接复用，用户永远跑不到新代码（Key 存在 userData，不受影响）。
// 编译：csc /target:winexe /win32icon:icon.ico /resource:app.7z,app.7z /resource:7za.exe,7za.exe /resource:build.stamp,build.stamp /resource:logo.png,logo.png Program.cs
//      （logo.png 由 pack-single.mjs 从 icon.ico 里切出最大 PNG 帧生成；缺省时启动画面自动退回 exe 图标）
// 调试：--extract-only 只解压后退出；HSBUS_NO_GUI=1 不显示进度窗；HSBUS_HOME 指定解压根目录；
//      --splash-preview 只亮 2.2 秒启动画面；--splash-render=<png> 离线出图（远程会话截不了屏时用这个）。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("HSBus 黄山公交聚合查询")]
[assembly: AssemblyProduct("HSBus")]
[assembly: AssemblyDescription("黄山市公交实时查询聚合（桌面版）")]
[assembly: AssemblyCompany("HSBus (personal project)")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]

internal static class Program
{
    private const string AppVersion = "0.1.0";
    private const string ExeName = "HSBus.exe";
    private const string SevenZipResource = "7za.exe";
    private const string ArchiveResource = "app.7z";
    private const string StampResource = "build.stamp";
    private const string LogoResource = "logo.png";

    private static string _logDir;
    private static string _buildStamp;

    /** 启动画面；null 表示无 GUI（HSBUS_NO_GUI 或图形设备不可用）。工作线程通过 SetStatus 汇报阶段。 */
    private static SplashView _splash;

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        _logDir = ExeDir();
        bool extractOnly = Array.IndexOf(args, "--extract-only") >= 0;

        // 离线出图核对启动画面版式：--splash-render=<png 路径>
        string renderPath = RenderRequest(args);
        if (renderPath != null)
        {
            try
            {
                SplashView.RenderToFile(renderPath, "首次运行，正在准备本地文件 37%");
                return 0;
            }
            catch (Exception error)
            {
                Log(error.ToString());
                return 1;
            }
        }

        // 只为了调启动画面的外观：亮 2.2 秒就退，不碰运行时目录
        if (Array.IndexOf(args, "--splash-preview") >= 0)
        {
            SplashView preview = SplashView.TryCreate();
            if (preview == null)
            {
                return 0;
            }
            preview.SetStatus("首次运行，正在准备本地文件 37%");
            preview.Show();
            int until = Environment.TickCount + 2200;
            while (Environment.TickCount < until)
            {
                Application.DoEvents();
                preview.Invalidate();
                Thread.Sleep(70);
            }
            preview.Close();
            return 0;
        }

        SplashView splash = GuiEnabled ? SplashView.TryCreate() : null;
        if (splash == null)
        {
            // 没有启动画面时按老路径直接跑：同步干活，不建消息循环
            try
            {
                return RunCore(extractOnly);
            }
            catch (Exception error)
            {
                return Fail(error);
            }
        }

        _splash = splash;
        int exitCode = 1;
        bool done = false;
        splash.Show();

        var worker = new Thread(() =>
        {
            try
            {
                exitCode = RunCore(extractOnly);
            }
            catch (Exception error)
            {
                exitCode = Fail(error);
            }
            finally
            {
                done = true;
            }
        });
        worker.IsBackground = true;
        worker.Start();

        // 自己泵消息：DoEvents 足以驱动重画和跨线程回调，不必再起一个 Application.Run
        while (!done)
        {
            Application.DoEvents();
            splash.Invalidate();
            Thread.Sleep(70);
        }
        for (int i = 0; i < 6 && !splash.IsDisposed; i++)
        {
            Application.DoEvents();
            Thread.Sleep(30);
        }
        _splash = null;
        splash.Close();
        return exitCode;
    }

    /** 界面进程：等它出主窗口再收启动画面，收不到就按上限等一会儿后放手（不能让画面卡死） */
    private static void WaitForWindow(Process child)
    {
        if (child == null)
        {
            return;
        }
        for (int waited = 0; waited < 9000; waited += 150)
        {
            try
            {
                child.Refresh();
                if (child.HasExited || child.MainWindowHandle != IntPtr.Zero)
                {
                    return;
                }
            }
            catch
            {
                return;
            }
            Thread.Sleep(150);
        }
    }

    private static Process StartApp(string exePath)
    {
        var startInfo = new ProcessStartInfo(exePath)
        {
            WorkingDirectory = Path.GetDirectoryName(exePath),
            // 改成 false 才能改环境变量：某些调用方（CI、脚本、被 Electron 派生的 shell）会带
            // ELECTRON_RUN_AS_NODE=1，继承下去会让 Electron 退化成纯 Node，应用一闪就没了。
            UseShellExecute = false,
        };
        startInfo.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
        return Process.Start(startInfo);
    }

    private static int RunCore(bool extractOnly)
    {
        string exePath = EnsureRuntime();
        if (extractOnly)
        {
            return exePath != null ? 0 : 1;
        }
        if (exePath == null)
        {
            return 1;
        }
        SetStatus("正在打开界面…");
        Process child = StartApp(exePath);
        WaitForWindow(child);
        return 0;
    }

    private static int Fail(Exception error)
    {
        Log(error.ToString());
        ShowError("HSBus 启动失败：" + error.Message);
        return 1;
    }

    private static string RenderRequest(string[] args)
    {
        const string prefix = "--splash-render=";
        foreach (string arg in args)
        {
            if (arg.StartsWith(prefix, StringComparison.Ordinal))
            {
                return arg.Substring(prefix.Length);
            }
        }
        return null;
    }

    /** 工作线程 → 启动画面的细节行；没有画面就是纯命令行流程 */
    private static void SetStatus(string text)
    {
        SplashView splash = _splash;
        if (splash == null)
        {
            return;
        }
        try
        {
            splash.SetStatus(text);
        }
        catch
        {
            // 窗口已关，进度丢掉即可
        }
    }

    /// <summary>依次尝试可写目录，返回解压后的 HSBus.exe 路径；全部失败返回 null。</summary>
    private static string EnsureRuntime()
    {
        var failures = new List<string>();
        foreach (string root in CandidateRoots())
        {
            string runtime = Path.Combine(root, RuntimeDirName());
            string exePath = Path.Combine(runtime, ExeName);
            try
            {
                if (File.Exists(exePath))
                {
                    _logDir = root;
                    Log("runtime ok: " + runtime);
                    PruneOldRuntimes(root, runtime);
                    return exePath;
                }
                using (var mutex = new Mutex(false, "HSBus-Launcher-" + AppVersion))
                {
                    if (!mutex.WaitOne(TimeSpan.FromMinutes(5)))
                    {
                        throw new TimeoutException("等待另一个 HSBus 进程超时");
                    }
                    try
                    {
                        if (!File.Exists(exePath))
                        {
                            PrepareRoot(root, runtime);
                            _logDir = root;
                            ExtractRuntime(runtime);
                        }
                    }
                    finally
                    {
                        mutex.ReleaseMutex();
                    }
                }
                if (!File.Exists(exePath))
                {
                    throw new IOException("解压后未找到 " + ExeName);
                }
                Log("runtime ready: " + runtime);
                PruneOldRuntimes(root, runtime);
                return exePath;
            }
            catch (Exception error)
            {
                string message = root + " -> " + error.Message;
                failures.Add(message);
                Log("root failed: " + message);
            }
        }
        ShowError(
            "HSBus 启动失败：没有可写的运行时目录。\n\n" +
            "已尝试：\n" + string.Join("\n", failures.ToArray()) +
            "\n\n如果是杀毒软件/安全软件拦截，请允许本程序写入上述目录，或设置环境变量 HSBUS_HOME 指向一个可写目录。\n" +
            "日志：" + LogPath());
        return null;
    }

    private static IEnumerable<string> CandidateRoots()
    {
        string home = Environment.GetEnvironmentVariable("HSBUS_HOME");
        if (!string.IsNullOrEmpty(home))
        {
            yield return home;
            yield break;
        }
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!string.IsNullOrEmpty(local))
        {
            yield return Path.Combine(local, "HSBus");
        }
        string exeDir = ExeDir();
        if (!string.IsNullOrEmpty(exeDir))
        {
            yield return Path.Combine(exeDir, "HSBus-data");
        }
        string temp = Path.GetTempPath();
        if (!string.IsNullOrEmpty(temp))
        {
            yield return Path.Combine(temp, "HSBus");
        }
        string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (!string.IsNullOrEmpty(roaming))
        {
            yield return Path.Combine(roaming, "HSBus");
        }
        string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (!string.IsNullOrEmpty(profile))
        {
            yield return Path.Combine(profile, "HSBus");
        }
    }

    /// <summary>内嵌包的构建戳（app.7z 的 sha256 前缀）。手工编译没带 build.stamp 资源时退回 dev，仍然会得到独立目录。</summary>
    private static string BuildStamp
    {
        get
        {
            if (_buildStamp == null)
            {
                _buildStamp = ReadBuildStamp();
            }
            return _buildStamp;
        }
    }

    private static string ReadBuildStamp()
    {
        string text = "";
        try
        {
            using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream(StampResource))
            {
                if (source != null)
                {
                    using (var reader = new StreamReader(source))
                    {
                        text = reader.ReadToEnd().Trim();
                    }
                }
            }
        }
        catch (Exception error)
        {
            Log("build stamp read failed: " + error.Message);
        }
        var kept = new StringBuilder(text.Length);
        foreach (char ch in text.ToLowerInvariant())
        {
            if ((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'z') || ch == '-' || ch == '_')
            {
                kept.Append(ch);
            }
        }
        string stamp = kept.ToString();
        if (stamp.Length > 24)
        {
            stamp = stamp.Substring(0, 24);
        }
        return stamp.Length == 0 ? "dev" : stamp;
    }

    private static string RuntimeDirName()
    {
        return "runtime-" + AppVersion + "-" + BuildStamp;
    }

    /// <summary>
    /// 清掉同根目录下的旧运行时：先把整个目录改名，改名失败说明里面的文件正被运行中的实例占用，直接跳过。
    /// 不做「边删边碰」的递归删除，否则会打断用户当前正在跑的那个应用。
    /// </summary>
    private static void PruneOldRuntimes(string root, string keep)
    {
        try
        {
            foreach (string path in Directory.GetDirectories(root, "runtime-*"))
            {
                if (string.Equals(path, keep, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
                if (path.EndsWith(".pending-delete", StringComparison.Ordinal))
                {
                    TryDeleteDirectory(path);
                    continue;
                }
                try
                {
                    Directory.Move(path, path + ".pending-delete");
                }
                catch
                {
                    Log("keep old runtime (in use): " + path);
                    continue;
                }
                Log("pruning old runtime: " + path);
                TryDeleteDirectory(path + ".pending-delete");
            }
        }
        catch (Exception error)
        {
            Log("prune failed: " + error.Message);
        }
    }

    private static void PrepareRoot(string root, string runtime)
    {
        Directory.CreateDirectory(root);
        Directory.CreateDirectory(runtime);
        string probe = Path.Combine(runtime, ".write-test");
        File.WriteAllText(probe, "ok");
        File.Delete(probe);
    }

    private static void ExtractRuntime(string runtime)
    {
        string setup = Path.Combine(runtime, ".setup");
        Directory.CreateDirectory(setup);
        // 进度只写进启动画面的细节行：主标题始终是「正在启动中」，不让用户先看到一屏术语
        Action<long, long> progress = (done, total) => SetStatus(
            total > 0 ? "首次运行，正在准备本地文件 " + Math.Min(100, done * 100 / total) + "%" : "首次运行，正在准备本地文件…");
        try
        {
            RunExtraction(runtime, setup, progress);
        }
        finally
        {
            TryDeleteDirectory(setup);
        }
    }

    private static void RunExtraction(string runtime, string setup, Action<long, long> progress)
    {
        string archive = Path.Combine(setup, "app.7z");
        string sevenZip = Path.Combine(setup, SevenZipResource);
        ExtractResource(ArchiveResource, archive, progress);
        ExtractResource(SevenZipResource, sevenZip, null);

        var info = new ProcessStartInfo(sevenZip)
        {
            Arguments = "x \"" + archive + "\" -o\"" + runtime + "\" -y -bd",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        using (Process process = Process.Start(info))
        {
            process.StandardOutput.ReadToEnd();
            string errorText = process.StandardError.ReadToEnd();
            process.WaitForExit();
            if (process.ExitCode != 0)
            {
                throw new InvalidOperationException("7za 解压失败（" + process.ExitCode + "）：" + errorText);
            }
        }
    }

    private static void ExtractResource(string name, string target, Action<long, long> progress)
    {
        using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        {
            if (source == null)
            {
                throw new InvalidOperationException("内嵌资源缺失：" + name);
            }
            long total = source.Length;
            using (var file = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20))
            {
                var buffer = new byte[1 << 20];
                long done = 0;
                int read;
                while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
                {
                    file.Write(buffer, 0, read);
                    done += read;
                    if (progress != null)
                    {
                        progress(done, total);
                    }
                }
            }
        }
    }

    private static bool GuiEnabled
    {
        get { return string.IsNullOrEmpty(Environment.GetEnvironmentVariable("HSBUS_NO_GUI")); }
    }

    private static string ExeDir()
    {
        try
        {
            string location = Assembly.GetExecutingAssembly().Location;
            return string.IsNullOrEmpty(location) ? null : Path.GetDirectoryName(location);
        }
        catch
        {
            return null;
        }
    }

    private static string LogPath()
    {
        string dir = _logDir;
        if (string.IsNullOrEmpty(dir))
        {
            dir = Path.GetTempPath();
        }
        return Path.Combine(dir, "launcher.log");
    }

    private static void Log(string text)
    {
        try
        {
            string path = LogPath();
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + text + Environment.NewLine);
        }
        catch
        {
            // 忽略日志失败
        }
    }

    private static void ShowError(string message)
    {
        Log(message);
        try
        {
            MessageBox.Show(message + "\n\n日志：" + LogPath(), "HSBus", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        catch
        {
            // 无交互环境时忽略
        }
    }

    private static void TryDeleteDirectory(string path)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, true);
            }
        }
        catch
        {
            // 忽略：残留不影响启动
        }
    }

    /// <summary>
    /// 启动画面：大 logo + 应用名 + 「正在启动中」（带动画），下面一行小字才是真实阶段（首次运行的准备进度）。
    /// 无边框圆角卡片，配色跟应用浅色主题一致；动画由主线程泵消息时重绘驱动，不起 Timer。
    /// </summary>
    private sealed class SplashView : Form
    {
        private const int CardWidth = 520;
        private const int CardHeight = 366;

        private static readonly Color Brand = Color.FromArgb(31, 111, 235);
        private static readonly Color Ink = Color.FromArgb(15, 23, 42);
        private static readonly Color InkSoft = Color.FromArgb(100, 116, 139);
        private static readonly Color InkFaint = Color.FromArgb(148, 163, 184);
        private static readonly Color Edge = Color.FromArgb(225, 232, 240);

        private static Font _fontTitle;
        private static Font _fontSub;
        private static Font _fontState;
        private static Font _fontDetail;
        private static Image _logo;
        private static MemoryStream _logoStream;

        private string _detail = "正在打开界面…";

        public static SplashView TryCreate()
        {
            try
            {
                return new SplashView();
            }
            catch
            {
                // 没有图形设备（服务会话、远程脚本）时按无 GUI 继续跑
                return null;
            }
        }

        private SplashView()
        {
            Text = "HSBus";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(CardWidth, CardHeight);
            MaximizeBox = false;
            MinimizeBox = false;
            ControlBox = false;
            ShowInTaskbar = true;
            BackColor = Color.White;
            DoubleBuffered = true;
            KeyPreview = true;

            _fontTitle = MakeFont("Microsoft YaHei UI", 30f, FontStyle.Bold);
            _fontSub = MakeFont("Microsoft YaHei UI", 13f, FontStyle.Regular);
            _fontState = MakeFont("Microsoft YaHei UI", 19f, FontStyle.Bold);
            _fontDetail = MakeFont("Microsoft YaHei UI", 12f, FontStyle.Regular);
            _logo = LoadLogo();

            using (GraphicsPath path = RoundedRect(new Rectangle(0, 0, CardWidth, CardHeight), 20))
            {
                Region = new Region(path);
            }
        }

        public void SetStatus(string text)
        {
            if (IsDisposed || string.IsNullOrEmpty(text))
            {
                return;
            }
            if (InvokeRequired)
            {
                try
                {
                    BeginInvoke((Action)(() => SetStatus(text)));
                }
                catch
                {
                    // 窗口正在关闭
                }
                return;
            }
            _detail = text;
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            PaintCard(e.Graphics, Environment.TickCount, _detail);
        }

        /// <summary>
        /// 画一张卡片。单独抽出来是为了能用 --splash-render 离线出图核对版式：
        /// 远程/无人值守会话里 CopyFromScreen 拿不到桌面，截屏验证不可靠。
        /// </summary>
        private static void PaintCard(Graphics g, int tick, string detail)
        {
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;

            using (var band = new LinearGradientBrush(
                new Rectangle(0, 0, CardWidth, 150), Color.FromArgb(231, 240, 253), Color.White, LinearGradientMode.Vertical))
            {
                g.FillRectangle(band, 0, 0, CardWidth, 150);
            }
            g.FillRectangle(Brushes.White, 0, 150, CardWidth, CardHeight - 150);
            using (var pen = new Pen(Edge))
            {
                g.DrawRectangle(pen, 0, 0, CardWidth - 1, CardHeight - 1);
            }

            int logoSize = 132;
            int logoLeft = (CardWidth - logoSize) / 2;
            int logoTop = 40;
            // logo 外圈一条转动的弧：启动过程不能像死机
            int ringPad = 10;
            var ring = new Rectangle(logoLeft - ringPad, logoTop - ringPad, logoSize + ringPad * 2, logoSize + ringPad * 2);
            using (var track = new Pen(Color.FromArgb(236, 242, 250), 4f))
            {
                g.DrawArc(track, ring, 0, 360);
            }
            using (var sweep = new Pen(Brand, 4f))
            {
                sweep.StartCap = System.Drawing.Drawing2D.LineCap.Round;
                sweep.EndCap = System.Drawing.Drawing2D.LineCap.Round;
                g.DrawArc(sweep, ring, (tick / 5) % 360, 110);
            }
            if (_logo != null)
            {
                g.DrawImage(_logo, logoLeft, logoTop, logoSize, logoSize);
            }
            else
            {
                using (var badge = new SolidBrush(Brand))
                {
                    g.FillEllipse(badge, logoLeft, logoTop, logoSize, logoSize);
                }
                DrawCentered(g, "HS", MakeFont("Microsoft YaHei UI", 40f, FontStyle.Bold), Color.White, logoTop + 30);
            }

            DrawCentered(g, "黄山公交聚合查询", _fontTitle, Ink, 200);
            DrawCentered(g, "HSBus · 桌面版", _fontSub, InkSoft, 246);

            int dots = 1 + (tick / 300) % 3;
            DrawCentered(g, "正在启动中" + new string('.', dots), _fontState, Brand, 286);

            // 走光条：拿不到可靠百分比时比假进度诚实，也比静止进度条好懂
            var trackRect = new Rectangle(96, 322, CardWidth - 192, 6);
            using (var bg = new SolidBrush(Color.FromArgb(238, 243, 250)))
            {
                g.FillRectangle(bg, trackRect);
            }
            int phase = (tick / 12) % (trackRect.Width + 140);
            var glow = new Rectangle(trackRect.Left - 140 + phase, trackRect.Top, 140, trackRect.Height);
            Region saved = g.Clip;
            g.SetClip(trackRect);
            using (var shine = new LinearGradientBrush(glow, Color.FromArgb(40, Brand), Brand, LinearGradientMode.Horizontal))
            {
                g.FillRectangle(shine, glow);
            }
            g.Clip = saved;

            DrawCentered(g, detail, _fontDetail, InkFaint, 338);
        }

        /** 离线出一张启动画面 PNG，用来核对版式（不弹窗、不碰运行时目录） */
        public static void RenderToFile(string path, string detail)
        {
            _fontTitle = MakeFont("Microsoft YaHei UI", 30f, FontStyle.Bold);
            _fontSub = MakeFont("Microsoft YaHei UI", 13f, FontStyle.Regular);
            _fontState = MakeFont("Microsoft YaHei UI", 19f, FontStyle.Bold);
            _fontDetail = MakeFont("Microsoft YaHei UI", 12f, FontStyle.Regular);
            _logo = LoadLogo();
            using (var bmp = new Bitmap(CardWidth, CardHeight))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    PaintCard(g, 0, detail);
                }
                bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
            }
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            // 启动过程不让用户手动关掉窗口，否则可能只剩半截解压目录
            if (e.KeyCode == Keys.Escape)
            {
                e.SuppressKeyPress = true;
            }
            base.OnKeyDown(e);
        }

        private static void DrawCentered(Graphics g, string text, Font font, Color color, int y)
        {
            using (var brush = new SolidBrush(color))
            {
                using (var format = new StringFormat
                {
                    Alignment = StringAlignment.Center,
                    LineAlignment = StringAlignment.Near,
                    Trimming = StringTrimming.EllipsisCharacter,
                    FormatFlags = StringFormatFlags.NoWrap,
                })
                {
                    g.DrawString(text, font, brush, new RectangleF(0, y, CardWidth, font.Height + 10), format);
                }
            }
        }

        private static Font MakeFont(string family, float size, FontStyle style)
        {
            try
            {
                return new Font(new FontFamily(family), size, style);
            }
            catch
            {
                return new Font(FontFamily.GenericSansSerif, size, style);
            }
        }

        private static Image LoadLogo()
        {
            try
            {
                using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream(LogoResource))
                {
                    if (source == null)
                    {
                        return null;
                    }
                    // GDI+ 延迟解码，流必须活得比 Image 久，所以这里故意不释放它
                    _logoStream = new MemoryStream();
                    byte[] buffer = new byte[1 << 16];
                    int read;
                    while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        _logoStream.Write(buffer, 0, read);
                    }
                    _logoStream.Position = 0;
                    return Image.FromStream(_logoStream);
                }
            }
            catch
            {
                // 内嵌 logo 缺失就退回 exe 自己的图标
            }
            try
            {
                using (Icon icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
                {
                    return icon == null ? null : icon.ToBitmap();
                }
            }
            catch
            {
                return null;
            }
        }

        private static GraphicsPath RoundedRect(Rectangle bounds, int radius)
        {
            var path = new GraphicsPath();
            int diameter = radius * 2;
            path.AddArc(bounds.X, bounds.Y, diameter, diameter, 180, 90);
            path.AddArc(bounds.Right - diameter, bounds.Y, diameter, diameter, 270, 90);
            path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }
    }
}
