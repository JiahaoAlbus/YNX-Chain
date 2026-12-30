using Microsoft.Win32.SafeHandles;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;

namespace YNXBrowser.VM;

[SupportedOSPlatform("windows10.0.19041")]
internal static class Storage
{
    [StructLayout(LayoutKind.Sequential)]
    struct FileIdentity
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Modified;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Memory
    {
        public uint Length, Load;
        public ulong Physical, Available, PageFile, AvailablePage, Virtual, AvailableVirtual, Reserved;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileIdentity info);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GlobalMemoryStatusEx(ref Memory info);

    internal static void Resources(string local, long initialBytes)
    {
        const long margin = 3L << 30;
        var memory = new Memory { Length = checked((uint)Marshal.SizeOf<Memory>()) };
        if (!GlobalMemoryStatusEx(ref memory)) throw new Win32Exception(Marshal.GetLastWin32Error());
        Guest.Require(memory.Available >= margin, "At least 3 GiB free RAM is required.");
        Guest.Require(new DriveInfo(Path.GetPathRoot(local)!).AvailableFreeSpace >= checked(margin + initialBytes),
                      "Keep at least 3 GiB free beyond the initial profile and firmware copy.");
    }

    internal static string Local(string value, bool directory = false)
    {
        Guest.Require(value.Length >= 3 && char.IsAsciiLetter(value[0]) && value[1] == ':' &&
                      value[2] is '\\' or '/' && !value[2..].Contains(':') &&
                      !value.Any(c => char.IsControl(c) || c == '"') &&
                      !value.Split('\\', '/').Any(x => x is "." or ".." || x.EndsWith(' ') || x.EndsWith('.')),
                      "Use an absolute local path without device names, links or streams.");
        string path = Path.TrimEndingDirectorySeparator(Path.GetFullPath(value));
        Guest.Require(new DriveInfo(Path.GetPathRoot(path)!).DriveType == DriveType.Fixed,
                      "Only local fixed storage is supported in this QA release.");
        string branch = directory ? path : Path.GetDirectoryName(path)!;
        // Check from the volume down. In particular, optional firmware
        // discovery must refuse a junction before probing a child below it.
        var parents = new Stack<string>();
        for (var parent = new DirectoryInfo(branch); parent != null; parent = parent.Parent)
            parents.Push(parent.FullName);
        foreach (string parent in parents)
            Guest.Require((File.GetAttributes(parent) &
                          (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Offline)) ==
                           FileAttributes.Directory, "A parent directory is offline or redirected.");
        if (!directory)
        {
            const FileAttributes blocked = FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Offline | FileAttributes.Device;
            Guest.Require((File.GetAttributes(path) & blocked) == 0, "A local, regular file is required.");
        }
        return path;
    }

    internal static bool Present(string path, bool directory = false)
    {
        try { Local(path, directory); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    static void CheckFile(SafeFileHandle handle)
    {
        if (!GetFileInformationByHandle(handle, out var info)) throw new Win32Exception(Marshal.GetLastWin32Error());
        Guest.Require(info.Links == 1 && ((FileAttributes)info.Attributes &
            (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device | FileAttributes.Offline)) == 0,
            "Hard-linked or redirected files are not accepted.");
    }

    internal static FileStream Input(string path, bool privateFile = false)
    {
        string local = Local(path);
        if (privateFile) CheckAcl(new FileInfo(local));
        var file = new FileStream(local, FileMode.Open, FileAccess.Read, FileShare.Read,
                                  131072, FileOptions.SequentialScan);
        try { CheckFile(file.SafeFileHandle); return file; }
        catch { file.Dispose(); throw; }
    }

    internal static void RequireOrdinaryUser() => _ = CurrentSid();

    static SecurityIdentifier CurrentSid()
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (identity.IsSystem || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
            throw new UnauthorizedAccessException("Run as your ordinary Windows user without elevation.");
        return identity.User ?? throw new UnauthorizedAccessException("No current user SID.");
    }

    static void CheckAcl(FileSystemInfo info)
    {
        var sid = CurrentSid();
        FileSystemSecurity acl = info is DirectoryInfo directory ? directory.GetAccessControl() :
            ((FileInfo)info).GetAccessControl();
        Guest.Require(sid.Equals(acl.GetOwner(typeof(SecurityIdentifier))), "Owner mismatch on private VM storage.");
        bool hasOwner = false;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            if (rule.AccessControlType != AccessControlType.Allow) continue;
            var who = (SecurityIdentifier)rule.IdentityReference;
            if (who.Equals(sid)) hasOwner = true;
            else Guest.Require(who.IsWellKnown(WellKnownSidType.LocalSystemSid) ||
                               who.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid),
                               "Existing VM storage grants access to an unexpected principal.");
        }
        Guest.Require(hasOwner, "Existing VM storage is not a private directory for this user.");
    }

    internal static string Folder(string parent, string leaf, bool fresh = false)
    {
        string location = Path.Combine(Local(parent, true), leaf);
        var info = new DirectoryInfo(location);
        if (fresh && Path.Exists(location)) throw new IOException("Session already exists.");
        if (!info.Exists)
        {
            var acl = new DirectorySecurity();
            var me = CurrentSid();
            acl.SetAccessRuleProtection(true, false);
            acl.SetOwner(me);
            acl.AddAccessRule(new FileSystemAccessRule(me, FileSystemRights.FullControl,
                InheritanceFlags.ObjectInherit | InheritanceFlags.ContainerInherit,
                PropagationFlags.None, AccessControlType.Allow));
            info.Create(acl);
        }
        string result = Local(location, true);
        CheckAcl(new DirectoryInfo(result));
        return result;
    }

    internal static string Existing(string path)
    {
        Guest.Require(Present(path, true), "No installed guest media. Choose install with the original archive.");
        var local = Local(path, true);
        CheckAcl(new DirectoryInfo(local));
        return local;
    }

    internal static FileStream Lock(string root)
    {
        string path = Path.Combine(root, "Session.lock");
        if (Path.Exists(path)) { Local(path); CheckAcl(new FileInfo(path)); }
        var gate = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        try
        {
            CheckFile(gate.SafeFileHandle);
            CheckAcl(new FileInfo(path));
            Guest.Require(!Present(Path.Combine(root, "Active.json")),
                "An unfinished VM session exists. Preserve the profile and confirm the previous shutdown before recovery.");
            return gate;
        }
        catch { gate.Dispose(); throw; }
    }
}

// A version switch must never substitute a blank disk for an existing
// identity. Keep a small, non-secret schema marker and recognize older
// sessions written before the marker existed. Always hold Session.lock.
internal static class ProfileContract
{
    const string Marker = "Profile-v1.json";
    static readonly byte[] schema = JsonSerializer.SerializeToUtf8Bytes(new {
        profileSchema = 1, serial = Guest.ProfileSerial, templateSHA256 = Guest.Template
    });

    internal static bool FirstUse(bool hasDisk, bool hasMarker, bool hasPriorInputs)
    {
        Guest.Require(hasDisk || !(hasMarker || hasPriorInputs),
                      "An existing profile disk is missing. No empty replacement was created.");
        return !hasDisk;
    }

    internal static void Validate(Stream file)
    {
        Guest.Require(file.Length == schema.Length && Guest.Hash(file) == Guest.Hash(new MemoryStream(schema)),
                      "The profile contract is incomplete or incompatible. Existing files have been preserved.");
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static bool BeforeOpen(string root, string profile)
    {
        string path = Path.Combine(root, Marker);
        bool bound = Storage.Present(path);
        if (bound)
        {
            using var record = Storage.Input(path, true);
            Validate(record);
        }
        bool hasDisk = Storage.Present(profile);
        bool previous = false;
        if (!hasDisk && !bound)
        {
            var sessions = Path.Combine(root, "sessions");
            if (Storage.Present(sessions, true))
            {
                foreach (string dir in Directory.EnumerateDirectories(Storage.Existing(sessions), "run-*"))
                {
                    if (!Storage.Present(Path.Combine(Storage.Existing(dir), "inputs.json"))) continue;
                    previous = true;
                    break;
                }
            }
        }
        return FirstUse(hasDisk, bound, previous);
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static void Remember(string root)
    {
        string path = Path.Combine(root, Marker);
        if (!Storage.Present(path))
        {
            using var input = new MemoryStream(schema);
            Copies.New(input, path, Guest.Hash(input));
        }
        using var record = Storage.Input(path, true);
        Validate(record);
    }
}

internal sealed record Session(string Root, string Scratch, GuestRelease Release, string? Revision = null)
{
    string Marker => Path.Combine(Root, "Active.json");

    // Write immediately before CreateProcessW. An interrupted or unobserved
    // launch keeps the marker, even if the file lock later becomes available.
    internal void Begin() => Receipt(Marker, new {
        session = Path.GetFileName(Scratch), guest = Release.Version, guestRelease = Revision, started = DateTimeOffset.UtcNow
    });

    internal void NotStarted(int error)
    {
        Receipt(Path.Combine(Scratch, "refused.json"), new { nativeError = error });
        File.Move(Marker, Path.Combine(Scratch, "not-started.json"), false);
    }

    internal void Finish(uint exit, Action verifyProfile)
    {
        Receipt(Path.Combine(Scratch, "exit.json"), new { exitCode = exit, observed = DateTimeOffset.UtcNow });
        verifyProfile();
        File.Move(Marker, Path.Combine(Scratch, exit == 0 ? "finished.json" : "failed.json"), false);
    }

    internal static void Receipt(string file, object value)
    {
        using var output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        JsonSerializer.Serialize(output, value);
        output.Flush(true);
    }
}

internal static class Copies
{
    // The caller holds a read-only handle open from hash verification through
    // the copy. Publish by same-directory, no-overwrite rename.
    internal static void New(Stream source, string path, string digest)
    {
        string temporary = path + "." + Guid.NewGuid().ToString("N") + ".partial";
        using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None))
        {
            source.Position = 0;
            source.CopyTo(file);
            file.Flush(true);
            Guest.Require(Guest.Hash(file) == digest, "Copy checksum mismatch. Original inputs were preserved.");
        }
        File.Move(temporary, path, false);
    }
}
