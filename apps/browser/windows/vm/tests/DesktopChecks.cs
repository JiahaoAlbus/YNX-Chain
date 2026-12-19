using System.Text;
using System.Text.Json;
using YNXBrowser.VM;

static partial class Checks
{
    static void DesktopChecks()
    {
        string[] desktop = ["desktop", "--qemu-dir", "qemu", "--firmware-code", "code", "--firmware-vars", "vars",
                            "--allow-tcg", "--output", "private", "--record", "record", "--image", "base",
                            "--template", "empty"];
        Assert(Options.Parse(desktop).Mode == Operation.Desktop, "explicit guest desktop check");
        Refuse<ArgumentException>(() => Options.Parse(desktop[..^6]), "no desktop without sealed disks");
        Refuse<ArgumentException>(() => Options.Parse([..desktop, "--profile", "user"]), "no user profile option");
        var args = Qemu.Arguments("code", "vars", "disk", "profile");
        Assert(args.Contains("virtio-net-pci,netdev=usernet,addr=0x04,romfile="), "disk-only boot keeps NIC without PXE ROM");
        Assert(args.Contains("sdl,gl=off,window-close=off,grab-mod=rctrl"), "guest left Ctrl+Alt keys stay available");
        var disconnected = HeadlessProbe.Arguments("code", "vars", "disk", "profile");
        Assert(!disconnected.Any(v => v.Contains("netdev") || v.Contains("virtio-net")) &&
               disconnected.Contains("null,id=hoststate"), "desktop starts without external connections");

        var folder = Path.GetFullPath("本机 用户,1");
        var session = Path.Combine(folder, "Sessions", "123");
        var basePath = Path.Combine(folder, "Checked inputs", "system,1.qcow2");
        var relative = DiskNames.Argument(session, basePath);
        Assert(relative.All(char.IsAscii) && Path.GetFullPath(relative, session) == basePath,
               "Unicode common path, ASCII relative round trip");
        Assert(Qemu.Arguments("fd", "vars", relative, "profiles").Any(v => v.Contains("system,,1.qcow2")),
               "QEMU key-value comma escaping");
        Assert(DiskNames.Select(session, Path.Combine(folder, "系统盘.qcow2")) == null, "non-ASCII leaf requires verified copy");
        Refuse<InvalidDataException>(() => DiskNames.Argument(session, Path.Combine(folder, "系统盘.qcow2")), "no lossy path");
        Refuse<InvalidDataException>(() => DiskNames.Argument("session", "disk"), "absolute paths only");

        const string noSurface = """{"id":4,"error":{"class":"GenericError","desc":"no surface"}}""";
        Assert(HeadlessProbe.Reply(noSurface, 4, true)?.ValueKind == JsonValueKind.Undefined, "GPU pending only");
        Refuse<InvalidDataException>(() => HeadlessProbe.Reply(noSurface, 4), "only screendump can wait");
        Refuse<InvalidDataException>(() => HeadlessProbe.Reply(noSurface.Replace("no surface", "access denied"), 4, true),
                                     "no retries on permission errors");
        const string shutdown = """{"event":"SHUTDOWN","data":{"guest":true,"reason":"guest-shutdown"}}""";
        Assert(DesktopProbe.GuestShutdown(shutdown), "guest shutdown");
        Assert(!DesktopProbe.GuestShutdown(shutdown.Replace("guest-shutdown", "host-qmp-quit")) &&
               !DesktopProbe.GuestShutdown(shutdown.Replace("true", "false")) &&
               !DesktopProbe.GuestShutdown(shutdown.Replace("SHUTDOWN", "POWERDOWN")), "no host exit as shutdown");
        Assert(ScreenSignature.Read(Synthetic(GuestScreen.Other)) == GuestScreen.Other, "white background not a browser");
        Assert(ScreenSignature.Read(Synthetic(GuestScreen.Standard)) == GuestScreen.Standard, "standard layout classifier");
        Assert(ScreenSignature.Read(Synthetic(GuestScreen.Seat)) == GuestScreen.Seat, "picker layout classifier");
        Refuse<InvalidDataException>(() => ScreenSignature.Read(Bytes("P6\n640 480\n255\n")), "truncated guest pixels");
        Refuse<InvalidDataException>(() => ScreenSignature.Read(Bytes("P6\n9999 8888\n255\n")), "oversize guest pixels");
    }

    // Memory-only classifier fixtures. They produce no acceptance file.
    static Stream Synthetic(GuestScreen desired)
    {
        const int w = 640, h = 480;
        var header = Encoding.ASCII.GetBytes("P6\n640 480\n255\n");
        var data = new byte[header.Length + w * h * 3];
        header.CopyTo(data, 0);
        for (int y = 0; y < h; ++y)
        for (int x = 0; x < w; ++x)
        {
            int pixel = desired == GuestScreen.Seat ? 0xf5f7fb : 0xffffff;
            if (x is > 290 and < 350 && y is > 160 and < 182) pixel = 0x002fa7;
            if (desired == GuestScreen.Standard)
            {
                if (y < 35) pixel = 0xedf1f8;
                else if (y < 72) pixel = 0xf6f8fc;
                if (x is > 480 and < 540 && y is > 240 and < 280) pixel = 0x002fa7;
            }
            else if (desired == GuestScreen.Seat && x is > 170 and < 240 && y is > 240 and < 280)
                pixel = 0x002fa7;
            int pos = header.Length + 3 * (y * w + x);
            data[pos] = (byte)(pixel >> 16);
            data[pos + 1] = (byte)(pixel >> 8);
            data[pos + 2] = (byte)pixel;
        }
        return new MemoryStream(data);
    }
}
