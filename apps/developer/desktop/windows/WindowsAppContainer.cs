using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace YNXDeveloper;

// This supplies a project-specific restricted process identity, not resource
// access. Project files, pipes and loopback need separately verified brokers.
[SupportedOSPlatform("windows")]
internal sealed class WindowsAppContainer : IDisposable
{
    const int AlreadyExists = unchecked((int)0x800700b7);
    const int TokenQuery = 0x0008, TokenIsAppContainer = 29, TokenAppContainerSid = 31;
    const int SecurityCapabilitiesAttribute = 0x00020009, HandleListAttribute = 0x00020002;
    IntPtr sid, attributes, capabilities, handleList; bool initialized;
    internal IntPtr Attributes => initialized ? attributes : throw new ObjectDisposedException(nameof(WindowsAppContainer));
    internal string ProjectId { get; }
    internal bool CreatedProfile { get; }
    internal SecurityIdentifier PackageSid => initialized && sid != IntPtr.Zero
        ? new SecurityIdentifier(sid) : throw new ObjectDisposedException(nameof(WindowsAppContainer));

    internal WindowsAppContainer(string projectId)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        if (!Guid.TryParseExact(projectId, "D", out var project) || project.ToString("D") != projectId) throw new ArgumentException("Original project identity is invalid.");
        ProjectId = projectId;
        var name = "YNX.Developer.Project." + project.ToString("N");
        try
        {
            var result = CreateAppContainerProfile(name, "YNX Developer local project", "Restricted local project runtime", IntPtr.Zero, 0, out sid);
            CreatedProfile = result >= 0;
            if (result == AlreadyExists) result = DeriveAppContainerSidFromAppContainerName(name, out sid);
            if (result < 0 || sid == IntPtr.Zero) Marshal.ThrowExceptionForHR(result < 0 ? result : unchecked((int)0x80004005));
            UIntPtr size = UIntPtr.Zero;
            _ = InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
            if (size == UIntPtr.Zero || size.ToUInt64() > 1024 * 1024) throw new IOException("AppContainer startup attributes are unavailable.");
            attributes = Marshal.AllocHGlobal(checked((int)size.ToUInt64()));
            if (!InitializeProcThreadAttributeList(attributes, 2, 0, ref size)) throw new Win32Exception(Marshal.GetLastWin32Error());
            initialized = true;
            capabilities = Marshal.AllocHGlobal(Marshal.SizeOf<SecurityCapabilities>());
            Marshal.StructureToPtr(new SecurityCapabilities { AppContainerSid = sid, Capabilities = IntPtr.Zero, CapabilityCount = 0, Reserved = 0 }, capabilities, false);
            if (!UpdateProcThreadAttribute(attributes, 0, (IntPtr)SecurityCapabilitiesAttribute, capabilities, (UIntPtr)Marshal.SizeOf<SecurityCapabilities>(), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        catch { Dispose(); throw; }
    }

    internal void BindBrokerHandles(SafeFileHandle[] handles)
        => BindHandles(handles, 6);
    internal void BindWorkerHandles(SafeFileHandle[] handles)
        => BindHandles(handles, 3);
    void BindHandles(SafeFileHandle[] handles, int expected)
    {
        if (!initialized || handleList != IntPtr.Zero) throw new InvalidOperationException("AppContainer handle list is unavailable.");
        if (handles.Length != expected) throw new ArgumentException("Invalid broker handles.");
        var seen = new System.Collections.Generic.HashSet<IntPtr>();
        foreach (var handle in handles) if (handle.IsInvalid || handle.IsClosed || !seen.Add(handle.DangerousGetHandle())) throw new ArgumentException("Invalid broker handles.");
        handleList = Marshal.AllocHGlobal(handles.Length * IntPtr.Size);
        for (var i = 0; i < handles.Length; i++) Marshal.WriteIntPtr(handleList, i * IntPtr.Size, handles[i].DangerousGetHandle());
        if (!UpdateProcThreadAttribute(attributes, 0, (IntPtr)HandleListAttribute, handleList, (UIntPtr)(handles.Length * IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    internal void VerifySuspendedProcess(IntPtr process)
    {
        if (!initialized) throw new ObjectDisposedException(nameof(WindowsAppContainer));
        if (!OpenProcessToken(process, TokenQuery, out var token)) throw new Win32Exception(Marshal.GetLastWin32Error());
        using (token)
        {
            var flag = Marshal.AllocHGlobal(sizeof(int));
            try
            {
                if (!GetTokenInformation(token, TokenIsAppContainer, flag, sizeof(int), out _) || Marshal.ReadInt32(flag) != 1) throw new IOException("Local workbench process is not an AppContainer.");
            }
            finally { Marshal.FreeHGlobal(flag); }
            _ = GetTokenInformation(token, TokenAppContainerSid, IntPtr.Zero, 0, out var size);
            if (size <= IntPtr.Size || size > 65536) throw new IOException("Local workbench AppContainer identity is unavailable.");
            var buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!GetTokenInformation(token, TokenAppContainerSid, buffer, size, out _)) throw new IOException("Local workbench AppContainer identity is unavailable.");
                var actual = Marshal.ReadIntPtr(buffer);
                if (actual == IntPtr.Zero || !EqualSid(sid, actual)) throw new IOException("Local workbench AppContainer identity changed.");
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
    }
    public void Dispose()
    {
        if (initialized) { DeleteProcThreadAttributeList(attributes); initialized = false; }
        if (attributes != IntPtr.Zero) { Marshal.FreeHGlobal(attributes); attributes = IntPtr.Zero; }
        if (capabilities != IntPtr.Zero) { Marshal.FreeHGlobal(capabilities); capabilities = IntPtr.Zero; }
        if (handleList != IntPtr.Zero) { Marshal.FreeHGlobal(handleList); handleList = IntPtr.Zero; }
        if (sid != IntPtr.Zero) { FreeSid(sid); sid = IntPtr.Zero; }
    }
    [StructLayout(LayoutKind.Sequential)] struct SecurityCapabilities { public IntPtr AppContainerSid, Capabilities; public uint CapabilityCount, Reserved; }
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern int CreateAppContainerProfile(string name, string displayName, string description, IntPtr capabilities, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref UIntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, UIntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("advapi32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool OpenProcessToken(IntPtr process, int access, out SafeAccessTokenHandle token);
    [DllImport("advapi32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] static extern bool GetTokenInformation(SafeAccessTokenHandle token, int informationClass, IntPtr information, int length, out int returnLength);
    [DllImport("advapi32.dll")] [return: MarshalAs(UnmanagedType.Bool)] static extern bool EqualSid(IntPtr first, IntPtr second);
}
