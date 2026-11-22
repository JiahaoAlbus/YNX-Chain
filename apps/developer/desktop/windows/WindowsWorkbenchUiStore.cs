using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

[SupportedOSPlatform("windows")]
internal sealed class WindowsWorkbenchUiStore
{
    readonly WindowsLocalProject project;
    readonly WindowsWorkbenchUiJournal journal;
    readonly string path, legacy;
    internal WindowsWorkbenchUiStore(WindowsLocalProject project)
    {
        this.project = project;
        journal = new WindowsWorkbenchUiJournal(project.ProjectId, new Uri(project.Workspace).AbsoluteUri);
        path = Path.Combine(project.Profile, "ynx-windows-workbench-ui-v1.jsonl");
        legacy = Path.Combine(project.Profile, "ynx-workbench-ui-v1.json");
    }
    internal WindowsWorkbenchUiJournal.Result Get(string key) => WithFile(false, (file, fresh) => journal.Get(file, fresh, key));
    internal void Set(string key, JsonElement value, bool remove) => WithFile(true, (file, fresh) => { journal.Set(file, fresh, key, value, remove); return true; });
    internal void Flush() => WithFile(false, (file, fresh) => { journal.Flush(file, fresh); return true; });
    T WithFile<T>(bool write, Func<Stream, bool, T> action)
    {
        using var ancestors = WindowsProjectFiles.LockAncestors(project.Profile);
        _ = WindowsTaskJournal.OpenExisting(project.Profile, project.Workspace, project.ProjectId);
        // A previous UI archive must not be silently replaced by an empty one.
        if (!File.Exists(path) && File.Exists(legacy)) throw new IOException("Previous workbench state needs migration; original data retained.");
        var fresh = false;
        SafeFileHandle? handle = null;
        try
        {
            if (write)
            {
                handle = CreateFileW(path, 0xc0000000, 0, IntPtr.Zero, 1, 0x00200000, IntPtr.Zero);
                if (!handle.IsInvalid) fresh = true;
                else { var error = Marshal.GetLastWin32Error(); handle.Dispose(); handle = null; if (error != 80 && error != 183) throw new Win32Exception(error); }
            }
            if (handle == null)
            {
                handle = CreateFileW(path, write ? 0xc0000000u : 0x80000000u, 0, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
                if (handle.IsInvalid)
                {
                    var error = Marshal.GetLastWin32Error();
                    if (!write && error == 2) { handle.Dispose(); handle = null; using var empty = new MemoryStream(); return action(empty, true); }
                    throw new Win32Exception(error);
                }
            }
            if (!GetFileInformationByHandle(handle, out var info) || info.Links != 1 || (info.Attributes & (0x400 | 0x10)) != 0) throw new IOException("Original UI journal file identity is unsafe.");
            using var stream = new FileStream(handle, write ? FileAccess.ReadWrite : FileAccess.Read, 4096, false); handle = null;
            CheckPrivateFile(stream);
            return action(stream, fresh);
        }
        finally { handle?.Dispose(); }
    }
    internal static void CheckPrivateFile(FileStream stream)
    {
        var user = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null); var security = stream.GetAccessControl();
        if (!user.Equals(security.GetOwner(typeof(SecurityIdentifier)))) throw new IOException("Original private file owner changed.");
        var ownerAllowed = false;
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            if (rule.AccessControlType != AccessControlType.Allow) continue;
            if (!user.Equals(rule.IdentityReference) && !system.Equals(rule.IdentityReference)) throw new IOException("Original private file grants another identity access.");
            if (user.Equals(rule.IdentityReference) && (rule.FileSystemRights & FileSystemRights.FullControl) == FileSystemRights.FullControl) ownerAllowed = true;
        }
        if (!ownerAllowed) throw new IOException("Original private file owner lost access.");
    }
    [StructLayout(LayoutKind.Sequential)] struct FileInformation { public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh, VolumeSerial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
}
