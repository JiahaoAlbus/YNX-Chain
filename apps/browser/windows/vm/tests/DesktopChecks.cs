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
        string[] options = ["--qemu-dir", "qemu", "--allow-tcg", "--output", "private"];
        string[] roundTrip = ["--guest", GuestRelease.Default.Release, "--check-reopen"];
        var twice = Options.Parse(["desktop", ..roundTrip, ..options]);
        Assert(twice.Mode == Operation.Desktop && twice.GuestVersion == GuestRelease.Default.Release &&
               twice.Bundle == null && twice.Record == null && twice.Template == null &&
               twice.Image == null && !twice.Run && twice.ConfirmedRuntime == null,
               "only the explicit disconnected check selects already installed media");
        Assert(Options.Parse(desktop).GuestVersion == null &&
               Options.Parse(["desktop", "--bundle", "original.deb", ..options]).GuestVersion == null,
               "single desktop and detached media do not request a second boot");
        foreach (string[] invalid in new string[][] {
            ["desktop", ..roundTrip, "--qemu-dir", "qemu", "--output", "private"],
            ["desktop", ..roundTrip, "--qemu-dir", "qemu", "--allow-tcg"],
            ["desktop", ..options, "--guest", GuestRelease.Default.Release],
            ["desktop", ..options, "--check-reopen"],
            ["desktop", ..options, ..roundTrip, "--check-reopen"],
            ["desktop", ..options, ..roundTrip, "--bundle", "original.deb"],
            [..desktop, ..roundTrip], ["desktop", ..options, ..roundTrip, "--profile", "user"],
            ["open", ..roundTrip, "--qemu-dir", "qemu", "--allow-tcg"],
            ["probe", ..roundTrip, ..options]
        })
            Refuse<ArgumentException>(() => Options.Parse(invalid), "no ambiguous or automatic second boot");
        Refuse<InvalidDataException>(() => Options.Parse(["desktop", ..options, "--guest", GuestRelease.Default.Version,
                                                         "--check-reopen"]), "reopening requires a full installed revision");
        var args = Qemu.Arguments("code", "vars", "disk", "profile", GuestRelease.Default);
        Assert(args.Contains("virtio-net-pci,netdev=usernet,addr=0x04,romfile="), "disk-only boot keeps NIC without PXE ROM");
        Assert(args.Contains("sdl,gl=off,window-close=off,grab-mod=rctrl"), "guest left Ctrl+Alt keys stay available");
        var disconnected = HeadlessProbe.Arguments("code", "vars", "disk", "profile", GuestRelease.Default);
        Assert(!disconnected.Any(v => v.Contains("netdev") || v.Contains("virtio-net")) &&
               disconnected.Contains("null,id=hoststate"), "desktop starts without external connections");

        var folder = Path.GetFullPath("本机 用户,1");
        var session = Path.Combine(folder, "Sessions", "123");
        var basePath = Path.Combine(folder, "Checked inputs", "system,1.qcow2");
        var relative = DiskNames.Argument(session, basePath);
        Assert(relative.All(char.IsAscii) && Path.GetFullPath(relative, session) == basePath,
               "Unicode common path, ASCII relative round trip");
        Assert(Qemu.Arguments("fd", "vars", relative, "profiles", GuestRelease.Default).Any(v => v.Contains("system,,1.qcow2")),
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
        foreach (var pin in GuestRelease.All)
        {
            bool compact = pin.Version is "81.20" or "81.21" or "81.23" or "81.24" or "81.25" or "81.27" or "81.28" or "81.29" or "81.30" or "81.31" or "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40";
            bool explicitChoice = pin.Version is "81.27" or "81.28" or "81.29" or "81.30" or "81.31" or "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40";
            bool refreshed = pin.Version is "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40";
            Assert(ScreenSignature.Read(Synthetic(GuestScreen.Other), pin) == GuestScreen.Other, "white background not a browser");
            Assert(ScreenSignature.Read(Synthetic(GuestScreen.Standard, compact, refreshed: refreshed), pin) == GuestScreen.Standard,
                   "version-specific standard layout " + pin.Release);
            Assert(ScreenSignature.Read(Synthetic(GuestScreen.Standard, !compact), pin) == GuestScreen.Other,
                   "layout mismatch " + pin.Release);
            Assert(ScreenSignature.Read(Synthetic(GuestScreen.Seat, variant: explicitChoice ? "chooser" : null), pin)
                   == GuestScreen.Seat, "picker layout classifier");
            Assert(ScreenSignature.Read(Synthetic(GuestScreen.Seat, variant: explicitChoice ? null : "chooser"), pin)
                   == GuestScreen.Other, "older and newer picker layouts cannot substitute for each other");
            if (explicitChoice)
                foreach (string missing in new[] { "marker", "list", "title", "outline", "ink" })
                    Assert(ScreenSignature.Read(Synthetic(GuestScreen.Seat, variant: missing), pin)
                           == GuestScreen.Other, "incomplete selection screen " + missing);
            if (compact)
            {
                Assert(ScreenSignature.Read(Synthetic(GuestScreen.Standard, true, refreshed: !refreshed), pin)
                       == GuestScreen.Other, "compact palette mismatch " + pin.Release);
                foreach (var incomplete in new[] { "field", "actions", "banner", "boundary" })
                    Assert(ScreenSignature.Read(Synthetic(GuestScreen.Standard, true, incomplete, refreshed), pin) == GuestScreen.Other,
                           "incomplete or blocked landing " + incomplete);
            }
            if (refreshed)
                foreach (var mismatch in new[] { "badge", "private", "old-tabs", "old-paper", "old-tile" })
                    Assert(ScreenSignature.Read(Synthetic(GuestScreen.Standard, true, mismatch, true), pin)
                           == GuestScreen.Other, "inconsistent 81.32+ landing " + mismatch);
            Refuse<InvalidDataException>(() => ScreenSignature.Read(Bytes("P6\n640 480\n255\n"), pin), "truncated guest pixels");
            Refuse<InvalidDataException>(() => ScreenSignature.Read(Bytes("P6\n9999 8888\n255\n"), pin), "oversize guest pixels");
        }
    }

    // Offline comparison only. One approved local P6 frame on stdin, no
    // files, desktop interaction or acceptance result.
    static int InspectFrame(string release)
    {
        var pin = GuestRelease.Exact(release) ?? throw new InvalidDataException("An approved release is required.");
        if (!Console.IsInputRedirected) throw new ArgumentException("Supply a P6 frame via stdin.");
        const int limit = 4096 * 2304 * 3 + 96;
        using var input = Console.OpenStandardInput();
        using var frame = new MemoryStream();
        var buffer = new byte[65536];
        int read;
        while ((read = input.Read(buffer)) > 0)
        {
            if (frame.Length + read > limit) throw new InvalidDataException("Oversize frame.");
            frame.Write(buffer, 0, read);
        }
        frame.Position = 0;
        Console.WriteLine(ScreenSignature.Read(frame, pin));
        return 0;
    }

    // Memory-only classifier fixtures. They produce no acceptance file.
    static Stream Synthetic(GuestScreen desired, bool compact = false, string? variant = null, bool refreshed = false)
    {
        const int w = 640, h = 480;
        var header = Encoding.ASCII.GetBytes("P6\n640 480\n255\n");
        var data = new byte[header.Length + w * h * 3];
        header.CopyTo(data, 0);
        for (int y = 0; y < h; ++y)
        for (int x = 0; x < w; ++x)
        {
            int pixel = desired == GuestScreen.Seat ? 0xf5f7fb : !compact ? 0xffffff :
                        refreshed && variant != "old-paper" ? 0xf8faff : 0xf9fbff;
            if (x is > 290 and < 350 && y is > 160 and < 182) pixel = 0x002fa7;
            if (desired == GuestScreen.Standard)
            {
                if (y < 35) pixel = !compact ? 0xedf1f8 : refreshed && variant != "old-tabs" ? 0xe6edf7 : 0xe9eef7;
                else if (y < 72) pixel = compact ? 0xffffff : 0xf6f8fc;
                if (compact)
                {
                    if (refreshed && y is > 4 and < 30 && x is > 558 and < 628)
                        pixel = variant == "badge" ? 0xfff0d8 : 0xe3f2ee;
                    if (y == 72 && variant != "boundary") pixel = refreshed ? 0xdbe4f0 : 0xe3e9f2;
                    if (y is > 72 and < 91 && variant == "banner") pixel = refreshed ? 0xf1f5fc : 0xf3f6fe;
                    if (x is > 110 and < 481 && y is > 240 and < 280 && variant != "field") pixel = 0xffffff;
                    if (y is > 300 and < 334 && variant != "actions")
                    {
                        pixel = x switch {
                            > 146 and < 181 => refreshed ? 0xe3ebff : 0xeaf0ff,
                            > 255 and < 290 => refreshed ? 0xece7ff : 0xf0ebff,
                            > 353 and < 388 => refreshed ? 0xdcf2f0 : 0xe3f4f2,
                            > 455 and < 490 => refreshed && variant != "old-tile" ? 0xe7edf5 : 0xeaf0f5,
                            _ => pixel
                        };
                        // The network glyph only matches three rows of
                        // the parallel strokes in the bookmark glyph.
                        if (refreshed && (x is 157 or 169) && y > 307 && y < (variant == "private" ? 311 : 321))
                            pixel = 0x002fa7;
                    }
                }
                if (x is > 480 and < 540 && y is > 240 and < 280) pixel = 0x002fa7;
            }
            else if (desired == GuestScreen.Seat && variant != null)
            {
                if (y is > 60 and < 82 && x is > 90 and < 130 && variant != "title") pixel = 0x002fa7;
                else if (y is > 104 and < 352 && x is > 85 and < 555)
                {
                    if ((x is 86 or 554 || y is 105 or 351) && variant != "outline") pixel = 0xdce3ed;
                    else if (y is > 118 and < 145 && x is > 100 and < 164 && variant != "ink") pixel = 0x16253d;
                    else if (y > 300 && x is > 150 and < 180 && variant != "marker") pixel = 0xfff2db;
                    else if (variant != "list") pixel = 0xffffff;
                }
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
