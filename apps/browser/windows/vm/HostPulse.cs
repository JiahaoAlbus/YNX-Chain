using System.ComponentModel;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;

namespace YNXBrowser.VM;

internal readonly record struct PathSample(long BootMs, long AwakeMs, long Revision, bool Online);

internal sealed class HostPulse
{
    internal const int Interval = 400;
    PathSample? previous;
    long sequence, generation = 1;
    bool revoke;

    // Drop a tick when the preceding pulse is still unread. Never queue a
    // series of stale online pulses for a paused process to replay on resume.
    internal byte[]? Next(PathSample current, bool unread)
    {
        if (unread) { revoke = true; return null; }
        if (current.BootMs <= 0 || current.AwakeMs <= 0)
            throw new InvalidDataException("The host clocks are unavailable.");
        bool discontinuity = revoke;
        if (previous is { } old)
        {
            var elapsed = current.BootMs - old.BootMs;
            var awake = current.AwakeMs - old.AwakeMs;
            discontinuity |= elapsed <= 0 || awake < 0 || elapsed >= 2000 ||
                             Math.Abs(elapsed - awake) > 150 || current.Revision != old.Revision ||
                             current.Online != old.Online;
        }
        revoke = false;
        previous = current;
        if (discontinuity) generation = checked(generation + 1);
        sequence = checked(sequence + 1);
        var flag = !discontinuity && current.Online ? 1 : 0;
        return Encoding.ASCII.GetBytes(FormattableString.Invariant(
            $"YNX1 {sequence} {generation} {current.BootMs} {flag}\n"));
    }
}

// SDK netioapi.h MIB_IPFORWARD_ROW2 and MIB_IPFORWARD_TABLE2 on 64-bit
// Windows. Read only route eligibility and the index of an active adapter.
[StructLayout(LayoutKind.Explicit, Size = 104)]
internal struct ForwardRow
{
    [FieldOffset(0)] public ulong Luid;
    [FieldOffset(8)] public uint Index;
    [FieldOffset(12)] public ushort Family;
    [FieldOffset(40)] public byte PrefixLength;
    [FieldOffset(76)] public uint ValidLifetime;
    [FieldOffset(92)] public byte Loopback;
    [FieldOffset(95)] public byte Immortal;

    internal readonly bool Eligible(ISet<(ushort, uint)> up) =>
        Index != 0 && Family is 2 or 23 && PrefixLength == 0 && Loopback == 0 &&
        (Immortal != 0 || ValidLifetime > 0) && up.Contains((Family, Index));
}

[StructLayout(LayoutKind.Sequential)]
internal struct ForwardTable
{
    public uint Count;
    public ForwardRow First;
}

[SupportedOSPlatform("windows10.0.19041")]
internal sealed class WindowsPath : IDisposable
{
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    delegate void Changed(nint context, nint row, int kind);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    delegate uint Power(nint context, uint kind, nint setting);
    [StructLayout(LayoutKind.Sequential)]
    struct PowerSubscription { public nint Callback, Context; }

    [DllImport("iphlpapi.dll")] static extern uint NotifyRouteChange2(ushort family, Changed callback, nint context, byte initial, out nint handle);
    [DllImport("iphlpapi.dll")] static extern uint NotifyIpInterfaceChange(ushort family, Changed callback, nint context, byte initial, out nint handle);
    [DllImport("iphlpapi.dll")] static extern uint NotifyUnicastIpAddressChange(ushort family, Changed callback, nint context, byte initial, out nint handle);
    [DllImport("iphlpapi.dll")] static extern uint CancelMibChangeNotify2(nint handle);
    [DllImport("iphlpapi.dll")] static extern uint GetIpForwardTable2(ushort family, out nint table);
    [DllImport("iphlpapi.dll")] static extern void FreeMibTable(nint table);
    [DllImport("powrprof.dll")] static extern uint PowerRegisterSuspendResumeNotification(uint flags, ref PowerSubscription value, out nint handle);
    [DllImport("powrprof.dll")] static extern uint PowerUnregisterSuspendResumeNotification(nint handle);
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
    [DllImport("kernel32.dll")] static extern bool QueryUnbiasedInterruptTime(out ulong active);

    // One foreground VM per launcher process. Static callbacks remain rooted
    // even if unregistering a native notification fails during shutdown.
    static long revision;
    static int sleeping;
    static readonly Changed NetworkChanged = (_, _, _) => Interlocked.Increment(ref revision);
    static readonly Power PowerChanged = (_, kind, _) =>
    {
        if (kind == 4) Volatile.Write(ref sleeping, 1);                // PBT_APMSUSPEND
        else if (kind is 6 or 7 or 18) Volatile.Write(ref sleeping, 0);
        Interlocked.Increment(ref revision);
        return 0;
    };

    nint routes, adapters, addresses, power;
    internal static long Revision => Interlocked.Read(ref revision);

    internal WindowsPath()
    {
        Guest.Require(IntPtr.Size == 8 && Marshal.SizeOf<ForwardRow>() == 104 &&
                      Marshal.OffsetOf<ForwardTable>(nameof(ForwardTable.First)) == 8, "Unsupported Windows route ABI.");
        try
        {
            Check(NotifyRouteChange2(0, NetworkChanged, 0, 0, out routes));
            Check(NotifyIpInterfaceChange(0, NetworkChanged, 0, 0, out adapters));
            Check(NotifyUnicastIpAddressChange(0, NetworkChanged, 0, 0, out addresses));
            var registration = new PowerSubscription { Callback = Marshal.GetFunctionPointerForDelegate(PowerChanged) };
            Check(PowerRegisterSuspendResumeNotification(2, ref registration, out power));
        }
        catch { Dispose(); throw; }
    }

    static void Check(uint code)
    {
        if (code != 0) throw new Win32Exception(unchecked((int)code));
    }

    static bool LocalDefaultRoute()
    {
        var up = new HashSet<(ushort, uint)>();
        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up || nic.NetworkInterfaceType == NetworkInterfaceType.Loopback)
                continue;
            var props = nic.GetIPProperties();
            if (nic.Supports(NetworkInterfaceComponent.IPv4) && props.GetIPv4Properties()?.Index is > 0 and var ipv4)
                up.Add((2, (uint)ipv4));
            if (nic.Supports(NetworkInterfaceComponent.IPv6) && props.GetIPv6Properties()?.Index is > 0 and var ipv6)
                up.Add((23, (uint)ipv6));
        }
        Check(GetIpForwardTable2(0, out var table));
        if (table == 0) return false;
        try
        {
            int count = Marshal.ReadInt32(table);
            if (count < 1 || count > 1_000_000) return false;
            for (int i = 0; i < count; i++)
                if (Marshal.PtrToStructure<ForwardRow>(table + 8 + 104 * i).Eligible(up)) return true;
            return false;
        }
        finally { FreeMibTable(table); }
    }

    internal PathSample Read()
    {
        long prior = Revision;
        bool online = false;
        try { online = Volatile.Read(ref sleeping) == 0 && LocalDefaultRoute(); }
        catch (Exception e) when (e is Win32Exception or InvalidOperationException or NotSupportedException)
        { /* An unavailable observation is offline. */ }
        long boot = checked((long)GetTickCount64());
        if (!QueryUnbiasedInterruptTime(out ulong awake))
            throw new InvalidDataException("The host awake clock is unavailable.");
        long current = Revision;
        return new(boot, checked((long)(awake / 10_000)), current,
                   online && prior == current && Volatile.Read(ref sleeping) == 0);
    }

    public void Dispose()
    {
        if (power != 0) PowerUnregisterSuspendResumeNotification(power);
        if (routes != 0) CancelMibChangeNotify2(routes);
        if (adapters != 0) CancelMibChangeNotify2(adapters);
        if (addresses != 0) CancelMibChangeNotify2(addresses);
        routes = adapters = addresses = power = 0;
    }
}
