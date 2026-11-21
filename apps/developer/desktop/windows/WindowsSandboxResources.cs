using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;

namespace YNXDeveloper;

// Separate data intended for the restricted runtime from the original journal
// and project. The host continues to broker workspace files and task control.
[SupportedOSPlatform("windows")]
internal sealed record WindowsSandboxResources(string Runtime, string State)
{
    const int ReadExecute = 0x1200a9, Modify = 0x1301bf;
    internal static WindowsSandboxResources Open(string profile, string projectId, WindowsAppContainer container)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        if (container.ProjectId != projectId) throw new IOException("Sandbox belongs to another project.");
        WindowsTaskPathPolicy.RequireCanonical(profile, true);
        _ = WindowsTaskPathPolicy.ProfileRoot(profile);
        var user = WindowsIdentity.GetCurrent().User ?? throw new IOException("OS user identity unavailable.");
        var package = container.PackageSid;
        var root = Path.Combine(profile, "workbench-sandbox");
        CreateOrCheck(root, user, package, ReadExecute, false);
        var runtime = Path.Combine(root, "runtime"); var state = Path.Combine(root, "state");
        CreateOrCheck(runtime, user, package, ReadExecute, false);
        CreateOrCheck(state, user, package, Modify, true);
        return new WindowsSandboxResources(runtime, state);
    }

    static void CreateOrCheck(string path, SecurityIdentifier user, SecurityIdentifier package, int rights, bool lowIntegrity)
    {
        // A protected DACL contains only the owner, SYSTEM, and this package.
        // Only state needs a low mandatory label: the runtime remains read-only
        // to the restricted identity. Never rewrite an existing directory ACL.
        var sddl = $"O:{user.Value}D:P(A;OICI;FA;;;{user.Value})(A;OICI;FA;;;SY)(A;OICI;0x{rights:x};;;{package.Value})" +
            (lowIntegrity ? "S:(ML;OICI;NW;;;LW)" : "");
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out var descriptor, out _)) throw new Win32Exception(Marshal.GetLastWin32Error());
        try
        {
            var attributes = new SecurityAttributes { Length = Marshal.SizeOf<SecurityAttributes>(), Descriptor = descriptor };
            if (!CreateDirectoryW(path, ref attributes))
            {
                var error = Marshal.GetLastWin32Error();
                if (error != 183) throw new Win32Exception(error, "Sandbox directory could not be created.");
            }
        }
        finally { LocalFree(descriptor); }
        WindowsTaskPathPolicy.RequireCanonical(path, true);
        var security = new DirectoryInfo(path).GetAccessControl(AccessControlSections.Owner | AccessControlSections.Access);
        if (!security.AreAccessRulesProtected || !user.Equals(security.GetOwner(typeof(SecurityIdentifier)))) throw new IOException("Sandbox directory owner or inheritance changed.");
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var userSeen = false; var systemSeen = false; var packageSeen = false;
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            if (rule.IsInherited || rule.AccessControlType != AccessControlType.Allow || rule.InheritanceFlags != (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit) || rule.PropagationFlags != PropagationFlags.None) throw new IOException("Unexpected sandbox access rule.");
            var mask = (int)rule.FileSystemRights;
            if (user.Equals(rule.IdentityReference) && mask == (int)FileSystemRights.FullControl && !userSeen) userSeen = true;
            else if (system.Equals(rule.IdentityReference) && mask == (int)FileSystemRights.FullControl && !systemSeen) systemSeen = true;
            else if (package.Equals(rule.IdentityReference) && mask == rights && !packageSeen) packageSeen = true;
            else throw new IOException("Sandbox directory grants unexpected access.");
        }
        if (!userSeen || !systemSeen || !packageSeen) throw new IOException("Sandbox directory access is incomplete.");
        if (lowIntegrity) CheckLowLabel(path);
    }

    static void CheckLowLabel(string path)
    {
        // LABEL_SECURITY_INFORMATION retrieves the mandatory label without
        // requesting audit-log access. Reject absent or unexpected labels.
        var result = GetNamedSecurityInfoW(path, 1, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out var descriptor);
        if (result != 0) throw new Win32Exception((int)result);
        try
        {
            if (!GetSecurityDescriptorSacl(descriptor, out var present, out var acl, out _) || !present || acl == IntPtr.Zero ||
                (ushort)Marshal.ReadInt16(acl, 4) != 1 || !GetAce(acl, 0, out var ace) || ace == IntPtr.Zero ||
                Marshal.ReadByte(ace) != 0x11 || Marshal.ReadByte(ace, 1) != 0x03 ||
                (ushort)Marshal.ReadInt16(ace, 2) < 20 || Marshal.ReadInt32(ace, 4) != 1 ||
                new SecurityIdentifier(IntPtr.Add(ace, 8)).Value != "S-1-16-4096") throw new IOException("Sandbox integrity label changed.");
        }
        finally { LocalFree(descriptor); }
    }

    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl, uint revision, out IntPtr descriptor, out uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool CreateDirectoryW(string path, ref SecurityAttributes attributes);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern uint GetNamedSecurityInfoW(string path, uint type, uint information, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetSecurityDescriptorSacl(IntPtr descriptor, [MarshalAs(UnmanagedType.Bool)] out bool present, out IntPtr acl, [MarshalAs(UnmanagedType.Bool)] out bool defaulted);
    [DllImport("advapi32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetAce(IntPtr acl, uint index, out IntPtr ace);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
}
