using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Windows;

namespace YNXBrowser.Setup;

static class Program
{
    const string Caption = "YNX Browser · Windows QA 40";
    [STAThread]
    static int Main()
    {
        string? installed = null;
        bool verified = false;
        try
        {
            string rid = RuntimeInformation.ProcessArchitecture switch
            {
                Architecture.Arm64 => "win-arm64",
                Architecture.X64 => "win-x64",
                _ => throw new PlatformNotSupportedException("Use the Windows ARM64 or x64 edition.")
            };
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("YNXBrowser.QA.Files.json")
                ?? throw new InvalidDataException("Missing embedded file list.");
            var payload = Payload.Read(stream, rid);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string menu = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            if (string.IsNullOrEmpty(local) || string.IsNullOrEmpty(menu))
                throw new DirectoryNotFoundException("Windows could not locate the current user's application folders.");
            string parent = Path.Combine(local, "Programs", "YNXBrowserQA");
            string target = Path.Combine(parent, payload.InstallName);
            string shortcut = Path.Combine(menu, payload.ShortcutName);
            Payload.CheckNewInstallation(target, shortcut);
            if (MessageBox.Show($"Install this unsigned Windows QA build for the current user?\n\n{target}\n\nA Start menu shortcut will be created. "
                + "Includes VM-QA24. Bring one original Linux 81.37.1.1 file (.deb or .tar), QEMU and firmware for VM use. "
                + "No protocol registration, WebView2 download or browser data changes are included.\n\n仅为当前用户安装此测试版并创建开始菜单快捷方式。"
                + "\n独立虚拟机需另备并核验 QEMU 和固件。安装时不会自动下载或启动。"
                + "\n81.37.1.1 可用原 .deb 或 .tar，二选一。已有 Linux 安装包可直接使用。"
                + "\nynx-browser-vm-qa_81.37.1.1-1_all.deb"
                + "\nYNX-Browser-Linux-Offline-81.37.1.1.tar"
                + "\n不要解压。仅导入来宾数据，不执行 Debian 安装脚本。81.36.1.1、81.35.1.1、81.34.1.1、81.33.1.1 仍可二选一，更早版本只接受对应的原 .tar。"
                + "\n保留旧版本和 Windows QA 测试资料。请先退出其他 QA 版本，避免同时使用同一资料目录。",
                Caption, MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes)
                return 2;
            // The user may leave the consent prompt open while the menu changes.
            Payload.CheckNewInstallation(target, shortcut);
            payload.InstallFiles(AppContext.BaseDirectory, parent, target);
            installed = target;
            payload.VerifyInstalled(target);
            verified = true;
            SaveShortcut(target, shortcut);
            MessageBox.Show("Installed for the current user. Start YNX Browser Windows QA 40 from the Start menu.\n\n"
                + target + "\n\n已安装。请从开始菜单启动。", Caption);
            return 0;
        }
        catch (Exception error)
        {
            string state = installed == null ? "Installation was not completed." : !verified ?
                "Installed files failed verification. Do not launch this copy. No shortcut was created.\n" + installed :
                "Files were verified and installed, but Windows could not add the shortcut.\n" + installed;
            MessageBox.Show(state + "\n\n" + error.Message, Caption, MessageBoxButton.OK, MessageBoxImage.Error);
            return 1;
        }
    }

    static void SaveShortcut(string target, string destination)
    {
        // The copy and verification can take time. Never overwrite a new link.
        Payload.RequireVacant(destination);
        var instance = new ShellLink();
        try
        {
            var shortcut = (IShellLinkW)instance;
            shortcut.SetPath(Path.Combine(target, "YNXBrowser.exe"));
            shortcut.SetWorkingDirectory(target);
            shortcut.SetDescription(Caption);
            var temporary = Path.Combine(Path.GetDirectoryName(destination)!, Guid.NewGuid().ToString("N") + ".lnk");
            ((IPersistFile)instance).Save(temporary, true);
            File.Move(temporary, destination, overwrite: false);
        }
        finally { Marshal.FinalReleaseComObject(instance); }
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class ShellLink { }

    // Windows SDK shobjidl_core.h, IShellLinkW in vtable order.
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW
    {
        void GetPath(IntPtr buffer, int size, IntPtr data, uint flags);
        void GetIDList(out IntPtr item);
        void SetIDList(IntPtr item);
        void GetDescription(IntPtr buffer, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
        void GetWorkingDirectory(IntPtr buffer, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetArguments(IntPtr buffer, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out ushort key);
        void SetHotkey(ushort key);
        void GetShowCmd(out int command);
        void SetShowCmd(int command);
        void GetIconLocation(IntPtr buffer, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }
}
