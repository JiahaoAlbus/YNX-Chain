using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace YNXDeveloper;

// A workspace gets one private OS-user profile and one original task journal.
// Existing or interrupted state is never silently initialized or replaced.
[SupportedOSPlatform("windows")]
internal sealed record WindowsLocalProject(string Workspace, string Profile, string Temporary, string ProjectId, bool Fresh)
{
    internal Task<WindowsTaskOwnerConnection.Attached> ConnectOwnerAsync(CancellationToken cancellationToken)
        => Fresh ? WindowsTaskOwnerConnection.StartFreshAsync(Profile, Workspace, ProjectId, cancellationToken)
                 : WindowsTaskOwnerConnection.AttachExistingAsync(Profile, Workspace, ProjectId, cancellationToken);

    internal WindowsSandboxResources PrepareSandbox(WindowsAppContainer container)
        => WindowsSandboxResources.Open(Profile, ProjectId, container);
    internal string PrepareRuntime(LocalWorkbenchPayload payload, WindowsAppContainer container)
        => payload.Extract(PrepareSandbox(container).Runtime);
    internal static bool WouldCreate(string workspace)
    {
        WindowsTaskPathPolicy.RequireCanonical(workspace, true);
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(workspace.ToUpperInvariant()))).ToLowerInvariant();
        var state = Path.Combine(WindowsTaskPathPolicy.LocalProjectsRoot, key);
        return !Directory.Exists(state) && !File.Exists(state);
    }

    internal static WindowsLocalProject Open(string workspace, bool allowCreate = true)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        WindowsTaskPathPolicy.RequireCanonical(workspace, true);
        var user = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        WindowsTaskPathPolicy.RequireCanonical(local, true);
        var root = WindowsTaskPathPolicy.LocalProjectsRoot;
        if (allowCreate) CreatePrivateDirectory(root, user, allowExisting: true); else CheckPrivateDirectory(root, user);
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(workspace.ToUpperInvariant()))).ToLowerInvariant();
        var state = Path.Combine(root, key);
        var fresh = false;
        if (allowCreate) fresh = CreatePrivateDirectory(state, user, allowExisting: true); else CheckPrivateDirectory(state, user);
        var profile = Path.Combine(state, "profile"); var temporary = Path.Combine(state, "tmp");
        if (fresh)
        {
            CreatePrivateDirectory(profile, user, allowExisting: false);
            CreatePrivateDirectory(temporary, user, allowExisting: false);
            var id = Guid.NewGuid().ToString("D");
            var binding = JsonSerializer.SerializeToUtf8Bytes(new { schemaVersion = 1, projectId = id, workspace, profile });
            using var file = new FileStream(Path.Combine(profile, "ynx-local-project.json"), FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough);
            file.Write(binding); file.Flush(true);
            return new WindowsLocalProject(workspace, profile, temporary, id, true);
        }
        // Check all ACLs before reading the binding; the journal then performs
        // handle-based file, link-count, identity and hash-chain validation.
        CheckPrivateDirectory(profile, user); CheckPrivateDirectory(temporary, user);
        var bindingPath = Path.Combine(profile, "ynx-local-project.json"); WindowsTaskPathPolicy.RequireCanonical(bindingPath, false);
        using var input = new FileStream(bindingPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (input.Length > 16384) throw new IOException("Original project binding exceeds its limit.");
        using var document = JsonDocument.Parse(input); var item = document.RootElement;
        var idValue = item.GetProperty("projectId").GetString();
        if (idValue == null || !Guid.TryParseExact(idValue, "D", out var idParsed) || idParsed.ToString("D") != idValue ||
            item.GetProperty("schemaVersion").GetInt32() != 1 ||
            !string.Equals(item.GetProperty("workspace").GetString(), workspace, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(item.GetProperty("profile").GetString(), profile, StringComparison.OrdinalIgnoreCase))
            throw new IOException("Original project binding changed; existing state was retained.");
        _ = WindowsTaskJournal.OpenExisting(profile, workspace, idValue);
        return new WindowsLocalProject(workspace, profile, temporary, idValue, false);
    }

    internal static bool CreatePrivateDirectory(string directory, SecurityIdentifier user, bool allowExisting)
    {
        var security = new DirectorySecurity(); security.SetOwner(user); security.SetAccessRuleProtection(true, false);
        var inheritance = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, inheritance, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl, inheritance, PropagationFlags.None, AccessControlType.Allow));
        var descriptor = security.GetSecurityDescriptorBinaryForm(); var pin = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
        bool created;
        try
        {
            var attributes = new SecurityAttributes { Length = Marshal.SizeOf<SecurityAttributes>(), Descriptor = pin.AddrOfPinnedObject(), Inherit = false };
            created = CreateDirectoryW(directory, ref attributes);
            if (!created) { var error = Marshal.GetLastWin32Error(); if (error != 183 || !allowExisting) throw new Win32Exception(error, "Private local project directory could not be created."); }
        }
        finally { pin.Free(); }
        CheckPrivateDirectory(directory, user); return created;
    }
    internal static void CheckPrivateDirectory(string directory, SecurityIdentifier user, bool requireProtected = true)
    {
        WindowsTaskPathPolicy.RequireCanonical(directory, true);
        var security = new DirectoryInfo(directory).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner);
        if (!user.Equals(security.GetOwner(typeof(SecurityIdentifier))) || requireProtected && !security.AreAccessRulesProtected) throw new IOException("Local project directory is not private to its owner.");
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null); var ownerAllowed = false;
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            if (rule.AccessControlType != AccessControlType.Allow) continue;
            if (!user.Equals(rule.IdentityReference) && !system.Equals(rule.IdentityReference)) throw new IOException("Local project directory grants another identity access.");
            if (user.Equals(rule.IdentityReference) && (rule.FileSystemRights & FileSystemRights.FullControl) == FileSystemRights.FullControl) ownerAllowed = true;
        }
        if (!ownerAllowed) throw new IOException("Local project owner does not retain full access.");
    }
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateDirectoryW(string directory, ref SecurityAttributes attributes);
}
