using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace YNXBrowser.VM;

[UnmanagedFunctionPointer(CallingConvention.Winapi)]
internal delegate int TaskDialogCallback(nint window, uint notification, nuint wparam, nint lparam, nint data);

// Windows SDK CommCtrl.h packs both TaskDialog structures to one byte.
[StructLayout(LayoutKind.Sequential, Pack = 1)]
internal struct NativeTaskButton { public int Id; public nint Text; }

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode, Pack = 1)]
internal struct NativeTaskConfig
{
    public uint Size;
    public nint Owner, Instance;
    public uint Flags, CommonButtons;
    [MarshalAs(UnmanagedType.LPWStr)] public string? Title;
    public nint MainIcon;
    [MarshalAs(UnmanagedType.LPWStr)] public string? Instruction, Content;
    public uint ButtonCount;
    public nint Buttons;
    public int DefaultButton;
    public uint RadioCount;
    public nint Radios;
    public int DefaultRadio;
    [MarshalAs(UnmanagedType.LPWStr)] public string? Verification, Expanded, ExpandedControl, CollapsedControl;
    public nint FooterIcon;
    [MarshalAs(UnmanagedType.LPWStr)] public string? Footer;
    [MarshalAs(UnmanagedType.FunctionPtr)] public TaskDialogCallback? Callback;
    public nint CallbackData;
    public uint Width;
}

[SupportedOSPlatform("windows10.0.19041")]
internal sealed class NativeSetupDialogs : ISetupDialogs
{
    const string Caption = "YNX Browser VM · Windows QA32";
    const int Continue = 200, Cancel = 2;
    const uint AllowCancel = 0x0008, Timer = 0x0800, Marquee = 0x0400, NoDefaultRadio = 0x4000;
    const uint ClickButton = 0x0400 + 102, ProgressMarquee = 0x0400 + 107, EnableButton = 0x0400 + 111;

    [DllImport("comctl32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int TaskDialogIndirect(ref NativeTaskConfig config, out int button, out int radio, out int verification);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern nint SendMessageW(nint window, uint message, nuint wparam, nint lparam);

    sealed class Buttons : IDisposable
    {
        readonly List<nint> text = [];
        public nint Pointer { get; }
        public uint Count { get; }
        public Buttons(IEnumerable<(int Id, string Text)> entries)
        {
            var values = entries.ToArray();
            Count = checked((uint)values.Length);
            if (Count == 0) return;
            int size = Marshal.SizeOf<NativeTaskButton>();
            Pointer = Marshal.AllocHGlobal(checked(size * values.Length));
            try
            {
                for (int i = 0; i < values.Length; i++)
                {
                    nint value = Marshal.StringToHGlobalUni(values[i].Text);
                    text.Add(value);
                    Marshal.StructureToPtr(new NativeTaskButton { Id = values[i].Id, Text = value }, Pointer + i * size, false);
                }
            }
            catch { Dispose(); throw; }
        }
        public void Dispose()
        {
            foreach (var item in text) Marshal.FreeHGlobal(item);
            text.Clear();
            Marshal.FreeHGlobal(Pointer);
        }
    }

    static (int Button, int Radio) Dialog(string title, string content,
        IEnumerable<(int Id, string Text)> buttons, IEnumerable<(int Id, string Text)>? radios = null,
        bool cancellable = true, TaskDialogCallback? callback = null,
        string? details = null, string caption = Caption)
    {
        using var choices = new Buttons(buttons);
        using var options = new Buttons(radios ?? []);
        var config = new NativeTaskConfig {
            Size = checked((uint)Marshal.SizeOf<NativeTaskConfig>()), Title = caption,
            Expanded = details,
            ExpandedControl = details == null ? null : "收起详情",
            CollapsedControl = details == null ? null : "查看详情",
            Instruction = title, Content = content, ButtonCount = choices.Count, Buttons = choices.Pointer,
            DefaultButton = cancellable ? Cancel : Continue, RadioCount = options.Count, Radios = options.Pointer,
            Flags = (cancellable ? AllowCancel : 0) | (options.Count > 0 ? NoDefaultRadio : 0) |
                    (callback != null ? Timer | Marquee : 0), Callback = callback, Width = 390
        };
        int result = TaskDialogIndirect(ref config, out int pressed, out int selected, out _);
        GC.KeepAlive(callback);
        Marshal.ThrowExceptionForHR(result);
        return (pressed, selected);
    }

    public ReleaseRequest? ChooseRelease(IReadOnlyList<SetupChoice> choices, int? catalogPage)
    {
        const int More = 201, CheckOnly = 203, Previous = 204, Next = 205, FromFile = 206;
        int page = catalogPage ?? 0, pages = ReleaseRow.Pages(choices);
        bool showAll = catalogPage.HasValue;
        while (true)
        {
            var rows = ReleaseRow.ForPage(choices, showAll, page);
            List<(int, string)> commands = [(Continue, "继续"), (CheckOnly, "仅核验原包…")];
            if (!showAll) commands.Add((FromFile, "从原包导入…"));
            if (showAll && page > 0) commands.Add((Previous, "上一页"));
            if (showAll && page + 1 < pages) commands.Add((Next, "下一页"));
            if (showAll || rows.Length < choices.Count)
                commands.Add((More, showAll ? "返回常用版本" : "所有版本…"));
            commands.Add((Cancel, "退出"));
            string unavailable = !showAll && choices.Any(item => item.Unavailable)
                ? "\n有版本目录不可用，请在「所有版本…」查看。仍可单独核验原包。" : "";
            var selected = Dialog(showAll ? $"所有版本 · 第 {page + 1} / {pages} 页" : "打开 YNX 浏览器",
                (showAll ? "" : "首次使用可点「从原包导入…」直接选文件，再确认版本。\n") +
                "选中版本后点「继续」导入或打开。仅核验原包不会导入或启动。\n81.40.1.1 可用原 .deb 或 .tar，二选一。81.39.1.1、81.38.1.1、81.37.1.1、81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 也支持两种原包。" + unavailable,
                commands, rows.Select(row => (row.Id, row.Choice.Label)),
                details: "首次导入 " + GuestRelease.Default.Release + " 需要以下原件之一，不要解压。\n" +
                    GuestRelease.Default.Choices + "\n核验和导入无需 QEMU。启动另需已核实的 QEMU 和固件。\n\n" +
                    "各版本共用当前用户的资料盘。切换版本前，请先在虚拟机内正常关机。\n" +
                    "每次启动都会重新核验文件，选择版本不会自动更新或连接隐私网络。",
                caption: showAll ? Caption + $" · 所有版本 ({page + 1}/{pages})" : Caption);
            if (!commands.Any(entry => entry.Item1 == selected.Button)) return null;
            if (selected.Button == More) { showAll = !showAll; page = 0; continue; }
            if (selected.Button == Previous) { page--; continue; }
            if (selected.Button == Next) { page++; continue; }
            if (selected.Button == FromFile)
            {
                string? narrowed = ReleaseRow.Selected(rows, selected.Radio);
                if (selected.Radio != 0 && narrowed == null) return null;
                string? path = Pick("选择原始 Linux 离线包（不要解压）", false, "Linux 安装包或离线包",
                    "*.deb;*.tar", null, "查看版本");
                if (path == null) return null;
                ReleaseRequest request;
                try
                {
                    using var input = Storage.Input(path);
                    request = ReleaseRequest.FromOriginal(input.Name, input.Length, narrowed);
                }
                catch (Exception error) when (SelectionIssue.CanReselect(error))
                {
                    Notice("没有导入文件", SelectionIssue.Describe(error, "所选离线包",
                        "请选择本机固定磁盘上的原文件。") + "\n请核对来源与完整版本号。未启动虚拟机。");
                    continue;
                }
                var shown = choices.Single(item => item.Release == request.Release);
                if (!shown.Installed && !shown.Unavailable) return request;
                // A discovered directory is not proof of a working guest.
                // Drop the file; only the user can choose to open or verify.
                Notice(shown.Release + (shown.Unavailable ? " 的目录不可用" : " 已有本机目录"),
                    "未覆盖文件或启动虚拟机。请保留原资料，在版本列表查看该版本的状态。");
                showAll = true;
                page = choices.Reverse().TakeWhile(item => item != shown).Count() / ReleaseRow.PageSize;
                continue;
            }
            if (selected.Button is not (Continue or CheckOnly)) return null;
            if (ReleaseRow.Selected(rows, selected.Radio) is string version)
                return new ReleaseRequest(version, selected.Button == CheckOnly ? ReleaseAction.VerifyOnly : ReleaseAction.Open);
            Notice("请先选择一个版本", "没有导入文件或启动虚拟机。");
        }
    }

    public ArchiveChoice? ChooseArchive(GuestRelease pin, bool verifyOnly)
    {
        bool Available(string path)
        {
            try { return Storage.Present(path); }
            catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException)
            {
                // An unavailable suggestion must not prevent a manual choice.
                return false;
            }
        }
        string? nearby = (pin.Installer is { } deb ? new[] { deb.Name, pin.Name } : new[] { pin.Name })
            .Select(name => Path.Combine(AppContext.BaseDirectory, name)).FirstOrDefault(Available);
        if (nearby != null)
        {
            const int browse = 201;
            int choice = Dialog("找到与所选版本同名的离线包", nearby +
                (verifyOnly ? "\n\n本次只核验原包，不导入、不启动。" : "\n\n继续后可核对预期摘要并决定是否导入。"),
                [(Continue, "选择此文件"), (browse, "浏览其他位置…"), (Cancel, "取消")]).Button;
            if (choice != browse && choice != Continue) return null;
            if (choice == browse) nearby = null;
        }
        return ArchivePicker.Select(pin, nearby,
            () => Pick((verifyOnly ? "仅核验 " : "选择 ") + pin.Release + " 原始离线包（不要解压）", false,
                pin.Installer != null ? "Linux 安装包或离线包" : "原始离线包",
                pin.Installer != null ? "*.deb;*.tar" : "*.tar",
                pin.Installer != null ? null : pin.Name, verifyOnly ? "选择待核验文件" : "选择原包"),
            path =>
            {
                using var file = Storage.Input(path);
                return (file.Name, file.Length);
            },
            reason =>
            {
                const int versions = 202;
                return Dialog("无法选择 " + pin.Release + " 的离线包", reason +
                    "\n\n该版本支持\n" + pin.Choices + "\n\n本次没有导入或修改任何文件。",
                    [(Continue, "重新选择原包…"), (versions, "返回版本选择"), (Cancel, "取消")]).Button switch
                {
                    versions => ArchiveRecovery.Versions,
                    Continue => ArchiveRecovery.ChooseFile,
                    _ => ArchiveRecovery.Cancel
                };
            });
    }

    public void VerifyArchive(GuestRelease pin, string path)
    {
        Storage.RequireOrdinaryUser();
        string digest = pin.MediaForPath(path).Hash;
        if (Dialog("仅核验 " + pin.Release + " 的原包？",
            "原始文件：\n" + path + "\n\n预期整包 SHA-256：\n" + digest +
            "\n\n只读核验所选文件。不会导入、检查已安装系统或启动虚拟机。",
            [(Continue, "开始只读核验"), (Cancel, "取消")]).Button != Continue) return;
        WaitForWork("正在核验 " + pin.Release + " 的原包",
            "正在读取整包和两份磁盘。不会解压或写入资料，动画不表示完成比例。", () =>
        {
            using var input = Storage.Input(path);
            // Reopen under the same local input policy as import. Check the
            // selected wrapper again before reading its full authenticated data.
            pin.CheckSelection(input.Name, input.Length);
            try { Guest.Require(OfflineMedia.Verify(input, pin) == pin, "原包与所选版本不一致。"); }
            catch (InvalidDataException error)
            {
                throw new InvalidDataException("原包核验未通过。请核对发行号和文件来源。本次未导入或启动。\n" +
                                               error.Message, error);
            }
        });
        Notice("原包核验通过 · " + pin.Release,
            "整包 SHA-256：\n" + digest + "\n\n发行记录、清单、系统盘和空白资料盘与所选版本一致。" +
            "\n本次未导入，未启动虚拟机。要导入或打开，请重新进入启动器并选择「继续」。");
    }

    public bool ConfirmImport(GuestRelease pin, string path) => Dialog("导入 " + pin.Release + "？",
        $"请核对版本 {pin.Release} 和这份 {Path.GetExtension(path)} 原包。文件内容尚未核验。\n" + path +
        "\n\n预期整包 SHA-256：\n" + pin.MediaForPath(path).Hash +
        "\n\n" + StorageBudget.ImportNotice(pin) +
        "\n\n将按长度、摘要和原清单核对，只导入该版本的系统盘、原记录与空模板；不覆盖现有系统或资料。" +
        "\n不执行 Linux 安装程序。其他版本即使已通过核验也会拒绝。完成导入后仍可取消启动。",
        [(Continue, "核验并导入此版本"), (Cancel, "取消")]).Button == Continue;

    public void Import(GuestRelease pin, Action install) =>
        WaitForWork("正在核验并导入 " + pin.Release,
            "首次需要读取并复制原版系统，速度取决于本机磁盘。此动画不代表完成比例。\n\n" +
            "请等待本步骤安全完成。不会覆盖已有资料，也不会在导入后自动启动。", install);

    internal static void WaitForWork(string title, string message, Action work)
    {
        Task? worker = null;
        TaskDialogCallback callback = (window, notification, wparam, _, _) =>
        {
            if (notification == 0 && worker == null) // TDN_CREATED: start once after the native window exists.
            {
                SendMessageW(window, EnableButton, Continue, 0);
                SendMessageW(window, ProgressMarquee, 1, 0);
                worker = Task.Run(work);
            }
            if (notification == 4 && worker?.IsCompleted == true) // TDN_TIMER
            {
                SendMessageW(window, EnableButton, Continue, 1);
                SendMessageW(window, ClickButton, Continue, 0);
            }
            return notification == 2 && worker?.IsCompleted != true ? 1 : 0; // block premature close
        };
        try
        {
            Dialog(title, message, [(Continue, "请等待核验完成")], cancellable: false, callback: callback);
        }
        catch
        {
            // Never abandon a worker with private files open if native UI failed.
            try { worker?.GetAwaiter().GetResult(); } catch { }
            throw;
        }
        Guest.Require(worker != null, "核验窗口未能启动。本次操作没有执行。");
        worker!.GetAwaiter().GetResult();
    }

    public (RuntimeRequest Action, string? SelectedBin) PrepareRuntime(
        GuestRelease pin, bool imported, QemuSupply source)
    {
        const int check = 202, local = 203, suggested = 204;
        var offer = RuntimeInputs.DefaultInstallation(
            () => Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolderOption.DoNotVerify),
            path => Storage.Present(path));
        List<(int, string)> actions = [];
        if (offer.Bin != null) actions.Add((suggested, "使用默认目录"));
        actions.Add((Continue, "选择安装目录…"));
        actions.Add((local, "核验已导入版本"));
        actions.Add((check, "仅核对安装包…"));
        actions.Add((Cancel, "退出"));
        static string Lines(string hex) => string.Join("\n", hex.Chunk(32).Select(part => new string(part)));
        string title = imported ? "已导入 " + pin.Release : "准备打开 " + pin.Release;
        string host = source.Rid == "win-arm64" ? "Windows 11 ARM64（实验性）" : "Windows x64";
        var choice = Dialog(title, "启动需要 " + host + " 版 QEMU 和 ARM64 固件。\n" +
            offer.Notice + "\n\n请先核实安装来源和签名，再选目录。也可手动选择含两份程序的目录。\n" +
            "只有安装包？可只读核对 QEMU " + source.Version + " 的 " + source.Name +
            "。不会下载或安装。核验已导入版本无需 QEMU，退出会保留资料。",
            actions,
            details: "本机导入目录\n" + Path.Combine(Setup.LocalData, "YNXBrowserVM", pin.FolderName) +
                "\n选择目录后先检查来宾文件。程序目录须同时含有 qemu-system-aarch64.exe 和 qemu-img.exe。" +
                "\n发现文件名不代表已批准。启动前仍会核验程序、固件及来宾，并要求明确同意。" +
                "\n\n本机审核清单中的来源\n" + source.Url +
                "\n\nSHA-256\n" + Lines(source.Hash256) + "\n\nSHA-512\n" + Lines(source.Hash512) +
                "\n\n请按 SUPPLY.md 独立核实发布方和签名。MSYS2 包请使用其中的专用核验步骤。");
        return choice.Button switch
        {
            suggested when offer.Bin != null => (RuntimeRequest.SelectInstallation, offer.Bin),
            Continue => (RuntimeRequest.SelectInstallation, null),
            local => (RuntimeRequest.CheckInstalled, null),
            check => (RuntimeRequest.CheckInstaller, null),
            _ => (RuntimeRequest.Exit, null)
        };
    }

    public void InspectInputs(GuestRelease pin) => Setup.InspectInputs(pin);

    public void CheckInstalled(GuestRelease pin)
    {
        WaitForWork("正在核验本机 " + pin.Release,
            "正在读取已导入的发行记录、系统盘和空白资料盘模板。\n不会读取浏览资料、执行 QEMU 或启动虚拟机。",
            () =>
            {
                try { Setup.CheckInstalled(pin); }
                catch (InvalidDataException error)
                {
                    throw new InvalidDataException("本机系统文件核验未通过。请保留原件，核对版本和文件。未启动虚拟机。\n" +
                                                   error.Message, error);
                }
            });
        Notice("本机系统文件核验通过 · " + pin.Release,
            "发行记录、系统盘和空白资料盘模板与所选版本一致。\n\n" +
            "未检查 QEMU、固件或网络，未启动虚拟机。下次选择打开时会重新核验。");
    }

    public void CheckInstaller(QemuSupply source)
    {
        var path = Pick("选择本机已有的 QEMU 安装包（仅核对）", false,
            "QEMU 安装包", "*.exe", source.Name, "只读核对");
        if (path == null) return;
        WaitForWork("正在核对 QEMU " + source.Version, "正在读取所选本机文件的 SHA-256 和 SHA-512。\n" +
            "不会运行此文件。请等待核对完成。", () =>
        {
            using var input = Storage.Input(path);
            try { source.Check(input); }
            catch (InvalidDataException error)
            {
                throw new InvalidDataException("所选文件与 " + source.Rid + " 的 " + source.Name +
                    " 不匹配。请保留原件并核对安装包来源和架构。没有执行文件或启动虚拟机。", error);
            }
        });
        Notice("两项文件摘要均匹配", "匹配的发行记录：" + source.Name + " · " + source.Rid +
            "\n\n仅核对了所选文件。还需独立核实发布方、签名和安装依赖，按 Windows 审批流程安装。" +
            "\n\n本次未运行安装包或虚拟机。准备好后重新打开启动器，选择已导入版本和已审核的安装目录。");
    }

    public HostRuntime? ChooseRuntime(string? selectedBin)
    {
        Storage.RequireOrdinaryUser();
        return RuntimePicker.Select(
            () => Pick("选择已核实的 QEMU 安装目录或 bin 目录", true, "", "", null, "使用此 QEMU 目录"),
            path => Setup.CheckedToolDirectory(path, exact: string.Equals(path, selectedBin, StringComparison.OrdinalIgnoreCase)),
            SelectFirmware, ReviewRuntime, RecoverRuntime, selectedBin);
    }

    static RuntimeRecovery RecoverRuntime(Exception error, string? bin)
    {
        const int firmware = 201;
        string reason = SelectionIssue.Describe(error, bin == null ? "所选 QEMU 程序" : "所选 QEMU 程序或固件",
            "请确认本机安装和固件文件可读，未被移动或重定向。");
        List<(int, string)> actions = [];
        if (bin != null) actions.Add((firmware, "重选固件…"));
        actions.Add((Continue, "重选程序目录…"));
        actions.Add((Cancel, "取消"));
        string message = reason + (bin == null ? "" : "\n\n本次程序目录\n" + bin) +
            "\n\n未启动虚拟机。已导入的系统会保留，无需重选离线包。";
        return Dialog("请核对 QEMU 与固件", message, actions).Button switch
        {
            firmware when bin != null => RuntimeRecovery.ChooseFirmware,
            Continue => RuntimeRecovery.ChooseFolder,
            _ => RuntimeRecovery.Cancel
        };
    }

    public HostRuntime ReviewRuntime(string bin, string code, string variables)
    {
        Storage.RequireOrdinaryUser();
        HostRuntime? review = null;
        WaitForWork("正在核对所选 QEMU 和固件", "正在读取两份程序及 CODE、VARS 的本机文件摘要。" +
            "\n不会执行程序。完成后仍需确认是否启动。",
            () => review = Setup.CheckedRuntime(bin, code, variables));
        return review ?? throw new InvalidDataException("未能核对所选文件。");
    }

    static (string Code, string Variables)? SelectFirmware(string bin)
    {
        var matches = RuntimeInputs.FirmwarePairs(bin, path => Storage.Present(path));
        const int manual = 201;
        const string title = "选择 ARM64 启动固件";
        if (matches.Count == 1)
        {
            var pair = matches[0];
            int choice = Dialog(title, "在所选 QEMU 安装中找到一对 EDK2 文件：\n\n" +
                pair.Code + "\n" + pair.Variables,
                [(Continue, "使用这对固件"), (manual, "手动选择其他两份固件…"), (Cancel, "取消")]).Button;
            if (choice == Continue) return pair;
            if (choice != manual) return null;
        }
        else if (matches.Count > 1)
        {
            const int prev = 202, next = 203;
            int page = 0, last = (matches.Count - 1) / FirmwareRow.PageSize;
            while (true)
            {
                var rows = FirmwareRow.Page(matches, page);
                List<(int, string)> actions = [(Continue, "使用所选配对"), (manual, "手动选择…")];
                if (page > 0) actions.Add((prev, "上一页"));
                if (page < last) actions.Add((next, "下一页"));
                actions.Add((Cancel, "取消"));
                var selected = Dialog(last == 0 ? title : $"{title} · {page + 1}/{last + 1}",
                    "请选择与已核实的安装配套的文件。每项列出相对目录与 VARS，配对使用同目录的 edk2-aarch64-code.fd。",
                    actions, rows.Select(row => (row.Id, row.Label(bin))),
                    details: "程序目录\n" + bin + "\n\n" +
                        string.Join("\n\n", rows.Select(row => row.Code + "\n" + row.Variables)));
                if (selected.Button == prev && page > 0) { page--; continue; }
                if (selected.Button == next && page < last) { page++; continue; }
                if (selected.Button == manual) break;
                if (selected.Button != Continue) return null;
                if (FirmwareRow.Selected(rows, selected.Radio) is { } pair) return (pair.Code, pair.Variables);
                Notice("请先选择一对固件", "未选择任何默认固件。也可手动选择两份已核实的文件。");
            }
        }
        else if (Dialog(title, "所选程序目录中未找到标准 EDK2 配对。\n\n" +
                "可选择同一安装的 EDK2，或按 SUPPLY.md 准备的 AAVMF。请依次选择同目录中各 64 MiB 的 CODE 与 VARS 文件。",
                [(manual, "选择 CODE 和 VARS…"), (Cancel, "取消")]).Button != manual) return null;

        IShellItem? directory = null;
        try
        {
            var code = Pick("选择 ARM64 固件 CODE 文件", false, "固件 CODE",
                "edk2-aarch64-code.fd;AAVMF_CODE.fd", null, "选择 CODE", onSelected: (path, item) =>
                {
                    // Use only the local directory the user just chose. A
                    // shell search, link or library cannot redirect VARS.
                    string local = Storage.Local(path);
                    item.GetParent(out directory);
                    Guest.Require(string.Equals(Path.GetDirectoryName(local), FilePath(directory),
                                  StringComparison.OrdinalIgnoreCase), "请在本机安装目录内直接选择 CODE 文件。");
                });
            if (code == null) return null;
            var variables = Pick("选择与 CODE 同目录配对的 VARS 文件", false, "配对的 VARS",
                RuntimeInputs.VariablesMask(code), null, "选择 VARS", initial: directory);
            return variables == null ? null : (code, variables);
        }
        finally { if (directory != null) Marshal.FinalReleaseComObject(directory); }
    }

    public bool ConfirmStart(GuestRelease pin, HostRuntime runtime) => Dialog("打开 " + pin.Release + "？",
        "本机 QEMU 目录：\n" + runtime.Bin + "\n固件 CODE：\n" + runtime.Code + "\n固件 VARS：\n" +
        runtime.Variables + "\n\n这是 ARM64 TCG 软件模拟，可能明显较慢，不会自动降级到其他执行方式。" +
        "\n请先独立核实来源。可展开详情比对文件摘要，启动前会复核本次选择。" +
        "\n\n启动后请保留启动器控制台。在来宾按 Ctrl+Alt+0 选择关闭虚拟机，等待资料盘检查完成。" +
        "\n来宾内的 Tor/Nym 仍须独立连接并通过验证，本机提示不代表隐私连接成功。",
        [(Continue, "我同意慢速 TCG，打开此版本"), (Cancel, "取消")],
        details: "本次文件的 SHA-256，仅供比对，不代表发布方认证。\n" +
            "qemu-system-aarch64.exe\n" + runtime.Review.SystemTool +
            "\nqemu-img.exe\n" + runtime.Review.DiskTool +
            "\nCODE\n" + runtime.Review.Code + "\nVARS\n" + runtime.Review.Variables).Button == Continue;

    internal static void Notice(string title, string message) =>
        Dialog(title, message, [(Cancel, "确定")]);

    internal static SessionAction Again(CompletedLaunch? completed, string message)
    {
        const int same = 201;
        List<(int, string)> actions = [];
        string? details = null;
        if (completed != null)
        {
            actions.Add((same, "再开 " + completed.Release.Release + "…"));
            message += "\n\n再开同版可沿用本次选择的 QEMU 和固件。重新核对并经你确认后才会启动。";
            var runtime = completed.Runtime;
            details = "上次选择的程序目录\n" + runtime.Bin + "\n\n固件 CODE\n" + runtime.Code +
                "\n\n固件 VARS\n" + runtime.Variables + "\n\n要更换版本、程序或固件，请返回版本选择。";
        }
        else message += "\n\n已导入文件和浏览资料会保留。再次启动前仍需选择版本并确认。";
        actions.Add((Continue, "返回版本选择"));
        actions.Add((Cancel, "退出"));
        int pressed = Dialog(completed == null ? "本次操作未完成" : "虚拟机会话已结束",
                             message, actions, details: details).Button;
        return pressed switch
        {
            same when completed != null => SessionAction.ReviewSame,
            Continue => SessionAction.Versions,
            _ => SessionAction.Exit
        };
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Filter
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string Name;
        [MarshalAs(UnmanagedType.LPWStr)] public string Pattern;
    }
    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog
    {
        [PreserveSig] int Show(nint owner);
        void SetFileTypes(uint count, [MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] Filter[] filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(nint events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }
    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler(nint context, ref Guid handler, ref Guid iid, out nint result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint kind, out nint text);
    }

    static string FilePath(IShellItem item)
    {
        item.GetDisplayName(0x80058000, out nint path); // SIGDN_FILESYSPATH
        try { return Marshal.PtrToStringUni(path) ?? throw new InvalidDataException("No local selection."); }
        finally { Marshal.FreeCoTaskMem(path); }
    }

    static string? Pick(string title, bool folder, string filterName, string pattern, string? suggested, string confirmLabel,
                        IShellItem? initial = null, Action<string, IShellItem>? onSelected = null)
    {
        object? created = null;
        IShellItem? item = null;
        try
        {
            created = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7"), true)!);
            var dialog = (IFileDialog)created!;
            // Filesystem-only, existing paths, no cwd change, no link resolution or recent-file entry.
            uint flags = 0x40 | 0x800 | 0x8 | 0x100000 | 0x02000000 | (folder ? 0x20u : 0x1000u);
            dialog.SetOptions(flags);
            if (initial != null) dialog.SetFolder(initial);
            dialog.SetTitle(title);
            dialog.SetOkButtonLabel(confirmLabel);
            if (!folder)
            {
                dialog.SetFileTypes(1, [new Filter { Name = filterName, Pattern = pattern }]);
                if (suggested != null) dialog.SetFileName(suggested);
            }
            int result = dialog.Show(0);
            if (result == unchecked((int)0x800704c7)) return null;
            Marshal.ThrowExceptionForHR(result);
            dialog.GetResult(out item);
            string path = FilePath(item);
            onSelected?.Invoke(path, item);
            return path;
        }
        finally
        {
            if (item != null) Marshal.FinalReleaseComObject(item);
            if (created != null) Marshal.FinalReleaseComObject(created);
        }
    }
}
