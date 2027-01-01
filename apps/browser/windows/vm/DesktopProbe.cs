using System.Diagnostics;
using System.Globalization;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

namespace YNXBrowser.VM;

internal enum GuestScreen { Other, Standard, Seat }

// Only QEMU's own P6 guest scanout is read. No host desktop, UI automation,
// clipboard, guest agent, monitor port, or framebuffer server is involved.
internal static class ScreenSignature
{
    // These are the guest's native GTK colors, not Web content. Do not
    // combine colors across releases or count a blocked route as ready.
    readonly record struct Skin(int Tabs, int Boundary, int Banner, int Paper,
                                int Bookmark, int History, int Downloads, int Settings);

    static int Pixel(byte[] row, int x) =>
        row[3 * x] << 16 | row[3 * x + 1] << 8 | row[3 * x + 2];

    // 81.32+ uses the same four tile backgrounds on Standard and private
    // tabs. Look for the parallel strokes of the local 21 px bookmark
    // glyph inside the first tile. A private tab shows a network glyph.
    static bool BookmarkStroke(byte[] row, int x) =>
        x >= 4 && x + 16 < row.Length / 3 && Pixel(row, x + 12) == 0x002fa7 &&
        Pixel(row, x - 4) == 0xe3ebff && Pixel(row, x + 6) == 0xe3ebff && Pixel(row, x + 16) == 0xe3ebff;

    internal static GuestScreen Read(Stream source, GuestRelease release)
    {
        string Line()
        {
            var line = new StringBuilder();
            for (int i = 0; i < 32; ++i)
            {
                int c = source.ReadByte();
                if (c == '\n') return line.ToString();
                Guest.Require(c >= 32 && c < 127, "Invalid guest display header.");
                line.Append((char)c);
            }
            throw new InvalidDataException("Guest display header too long.");
        }

        Guest.Require(Line() == "P6", "Expected QEMU PPM.");
        var dims = Line().Split(' ');
        Guest.Require(dims.Length == 2 && Line() == "255", "Invalid QEMU PPM format.");
        int width = int.Parse(dims[0], NumberStyles.None, CultureInfo.InvariantCulture);
        int height = int.Parse(dims[1], NumberStyles.None, CultureInfo.InvariantCulture);
        Guest.Require(width is > 0 and <= 4096 && height is > 0 and <= 2304 &&
                      source.Length - source.Position == 3L * width * height, "Invalid guest display dimensions.");
        if (width < 640 || height < 480) return GuestScreen.Other;

        // 81.27 through 81.40 open the chooser first. Never apply its signature to a legacy image.
        bool explicitChoice = release.Version is "81.27" or "81.28" or "81.29" or "81.30" or "81.31" or "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40";
        // Do not accept the other version's screen on a mismatched disk.
        bool compact = release.Version switch
        {
            "81.19" => false, "81.20" or "81.21" or "81.23" or "81.24" or "81.25" or "81.27" or "81.28" or "81.29" or "81.30" or "81.31" or "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40" => true,
            _ => throw new InvalidDataException("No reviewed layout for this guest.")
        };
        bool refreshed = release.Version is "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40";
        var skin = refreshed
            ? new Skin(0xe6edf7, 0xdbe4f0, 0xf1f5fc, 0xf8faff, 0xe3ebff, 0xece7ff, 0xdcf2f0, 0xe7edf5)
            : new Skin(0xe9eef7, 0xe3e9f2, 0xf3f6fe, 0xf9fbff, 0xeaf0ff, 0xf0ebff, 0xe3f4f2, 0xeaf0f5);
        int badge = 0, bookmarkRows = 0;
        int tabs = 0, tools = 0, logo = 0, search = 0, standard = 0, paper = 0, panel = 0;
        int boundary = 0, field = 0, routeBanner = 0;
        int outline = 0, menuInk = 0, list = 0, marker = 0, titleInk = 0;
        Span<int> shortcuts = stackalloc int[4];
        shortcuts.Clear();
        var row = new byte[width * 3];
        for (int y = 0; y < height; ++y)
        {
            source.ReadExactly(row);
            bool bookmark = false;
            bool actionRow = compact && y * 2 > height && y * 10 < height * 9;
            for (int x = 0, pos = 0; x < width; ++x, pos += 3)
            {
                int rgb = row[pos] << 16 | row[pos + 1] << 8 | row[pos + 2];
                if (explicitChoice && Math.Abs(2 * x - width) <= 540 && Math.Abs(2 * y - height) <= 388)
                {
                    if (rgb == 0xdce3ed) outline++;
                    if (rgb == 0x16253d) menuInk++;
                    if (rgb == 0xffffff) list++;
                    if (rgb == 0xfff2db && y > height / 2) marker++;
                    if (rgb == 0x002fa7 && x < width / 2 && y < height / 2 - 115) titleInk++;
                }
                if (compact)
                {
                    if (rgb == skin.Tabs && y < height / 5) tabs++;
                    if (rgb == skin.Boundary && y < height / 4) boundary++;
                    if (rgb == skin.Banner && y < height / 3) routeBanner++;
                    if (rgb == skin.Paper) paper++;
                    if (refreshed && rgb == 0xe3f2ee && y < height / 5 && x * 2 > width) badge++;
                    if (actionRow)
                    {
                        // Four native shortcuts below the central field.
                        int tile = rgb == skin.Bookmark ? 0 : rgb == skin.History ? 1 :
                                   rgb == skin.Downloads ? 2 : rgb == skin.Settings ? 3 : -1;
                        if (tile >= 0 && (tile < 2) == (x * 2 < width)) shortcuts[tile]++;
                        if (refreshed && rgb == 0x002fa7 && x * 2 < width && BookmarkStroke(row, x))
                            bookmark = true;
                    }
                }
                switch (rgb)
                {
                    case 0xedf1f8 when !compact && y < height / 5: tabs++; break;
                    case 0xf6f8fc when !compact && y < height / 4: tools++; break;
                    case 0xffffff:
                        if (!compact) paper++;
                        else if (y < height / 4) tools++;
                        else if (y * 10 > height * 4 && y * 10 < height * 7 &&
                                 x * 5 > width && x * 5 < width * 4) field++;
                        break;
                    case 0xf5f7fb: panel++; break;
                    case 0x002fa7:
                        if (x * 10 > width * 4 && x * 10 < width * 6 && y * 5 > height && y * 2 < height) logo++;
                        if (x * 20 > width * 11 && y * 10 > height * 4 && y * 4 < height * 3) search++;
                        if (x * 20 < width * 9 && y * 20 > height * 9 && y * 10 < height * 7) standard++;
                        break;
                }
            }
            if (bookmark) bookmarkRows++;
        }
        // The badge reflects the local Standard controller only. The
        // diagnostic guest has no NIC and cannot establish a network route.
        bool complete = !compact || ((!refreshed || (badge > 300 && bookmarkRows >= 8)) &&
            boundary >= width / 2 && field > 3000 && routeBanner < width &&
            shortcuts[0] > 300 && shortcuts[1] > 300 && shortcuts[2] > 300 && shortcuts[3] > 300);
        if (complete && tabs >= width * 4 && tools >= width * 3 && paper > width * height / 2 &&
            logo > 120 && search >= 600) return GuestScreen.Standard;
        if (explicitChoice)
            return panel > width * height / 2 && outline > 800 && menuInk > 220 &&
                   list > 44000 && marker > 140 && titleInk > 100 && tabs < width
                   ? GuestScreen.Seat : GuestScreen.Other;
        if (panel > width * height / 2 && logo > 120 && standard >= 300 &&
            tabs < width && tools < width) return GuestScreen.Seat;
        return GuestScreen.Other;
    }
}

internal sealed class DesktopProbe
{
    readonly string scratch;
    readonly GuestRelease guest;
    readonly Stopwatch elapsed = Stopwatch.StartNew();
    bool shutdown, requested;
    string phase = "sealed-prelaunch";
    readonly Dictionary<string, object> observations = new();
    DesktopProbe(string output, GuestRelease release) => (scratch, guest) = (output, release);

    internal static bool GuestShutdown(string line)
    {
        Guest.Require(line.Length is > 0 and < 1_048_576, "Invalid event size.");
        using var message = Guest.Object(new MemoryStream(Encoding.UTF8.GetBytes(line)));
        var root = message.RootElement;
        return root.TryGetProperty("event", out var name) && name.GetString() == "SHUTDOWN" &&
               root.TryGetProperty("data", out var data) && data.GetProperty("guest").GetBoolean() &&
               data.GetProperty("reason").GetString() == "guest-shutdown";
    }

    internal bool ShutdownSeen => shutdown;

    internal void Observe(string line)
    {
        if (GuestShutdown(line)) shutdown = requested;
    }

    internal async Task Visit(Func<string, object?, Task<JsonElement>> ask, StreamReader reader, CancellationToken token)
    {
        async Task Stable(GuestScreen expected, string name, int seconds)
        {
            phase = name;
            if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041)) throw new PlatformNotSupportedException();
            long limit = elapsed.ElapsedMilliseconds + seconds * 1000L;
            int consecutive = 0;
            long first = 0;
            while (elapsed.ElapsedMilliseconds < limit)
            {
                // A new path is used for every QMP request. No stale
                // frame can satisfy the second observation.
                string filename = "GuestView-" + Guid.NewGuid().ToString("N") + ".ppm";
                string file = Path.Combine(scratch, filename);
                Guest.Require(!Path.Exists(file), "Unexpected pre-existing frame.");
                var reply = await ask("screendump", new { filename, format = "ppm" });
                if (reply.ValueKind == JsonValueKind.Undefined)
                {
                    consecutive = 0;
                    await Task.Delay(2500, token);
                    continue;
                }
                using var input = Storage.Input(file, privateFile: true);
                if (ScreenSignature.Read(input, guest) == expected)
                {
                    if (consecutive++ == 0) first = elapsed.ElapsedMilliseconds;
                    if (consecutive == 2)
                    {
                        string hash = Guest.Hash(input);
                        input.Dispose();
                        File.Move(file, Path.Combine(scratch, name + ".ppm"), false);
                        observations[name] = new { firstObservedMs = first, confirmedMs = elapsed.ElapsedMilliseconds,
                                                   guestPpmSHA256 = hash };
                        return;
                    }
                }
                else consecutive = 0;
                input.Dispose();
                File.Delete(file);
                await Task.Delay(consecutive == 0 ? 2500 : 600, token);
            }
            throw new TimeoutException("Expected guest screen not observed during " + name + ".");
        }

        async Task Shortcut(string number)
        {
            // Guest-only, fixed left Ctrl/Alt. No host or general input API.
            var keys = new[] { "ctrl", "alt", number }.Select(k => new { type = "qcode", data = k }).ToArray();
            await ask("send-key", new { keys });
        }

        phase = "boot";
        await ask("cont", null);
        Guest.Require((await ask("query-status", null)).GetProperty("running").GetBoolean(), "TCG guest did not start.");
        bool chooseFirst = guest.Version is "81.27" or "81.28" or "81.29" or "81.30" or "81.31" or "81.32" or "81.33" or "81.34" or "81.35" or "81.36" or "81.37" or "81.38" or "81.39" or "81.40";
        if (chooseFirst)
        {
            await Stable(GuestScreen.Seat, "startup-picker", 600);
            await Shortcut("s");
        }
        await Stable(GuestScreen.Standard, "first-standard", chooseFirst ? 150 : 600);
        await Shortcut("0");
        await Stable(GuestScreen.Seat, "window-picker", 45);
        await Shortcut(chooseFirst ? "s" : "1");
        await Stable(GuestScreen.Standard, "returned-standard", 45);
        phase = "guest-poweroff";
        requested = true;
        await ask("system_powerdown", null);
        while (!shutdown)
        {
            var line = await reader.ReadLineAsync(token);
            if (line == null) break;
            Observe(line);
        }
        Guest.Require(shutdown, "No guest-initiated shutdown event.");
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static async Task<object> Run(string vm, string[] args, SortedDictionary<string, string> env, string scratch, GuestRelease release, string? revision)
    {
        Guest.Require(args.Contains("-S") && args.Contains("null,id=hoststate") &&
                      args.Count(s => s == "-drive") == 4 && args.Count(s => s == "stdio") == 1 &&
                      args.All(s => !s.Contains("netdev") && !s.Contains("virtio-net") && !s.Contains("usernet")) &&
                      args[Array.IndexOf(args, "-nic") + 1] == "none" &&
                      args[Array.IndexOf(args, "-display") + 1] == "none", "Expected a disconnected guest.");
        var test = new DesktopProbe(scratch, release);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(810));
        using var child = HeadlessProbe.Start(vm, args, env);
        var errors = child.StandardError.BaseStream.CopyToAsync(Stream.Null);
        try
        {
            await HeadlessProbe.VerifyProtocol(child.StandardOutput, child.StandardInput, true, deadline.Token, test)
                .WaitAsync(deadline.Token);
            test.phase = "process-exit";
            await child.WaitForExitAsync(deadline.Token);
            await errors.WaitAsync(deadline.Token);
            Guest.Require(test.shutdown && child.ExitCode == 0, "Guest did not shut down cleanly.");
            return new {
                schema = "ynx-vm-guest-desktop-v1", guest = release.Version, guestRelease = revision, imageSHA256 = release.Image, systemBootIndex = 1, systemPciSlot = 7,
                templateSHA256 = release.Template, architecture = System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString(),
                frames = test.observations, shutdownObserved = true, exitCode = 0, durationMs = test.elapsed.ElapsedMilliseconds,
                hostDisplay = false, guestNetwork = false, productionProfile = false, torTested = false, nymTested = false
            };
        }
        catch
        {
            // This is a new disconnected test guest with disposable media.
            // The normal user VM never enters this path. Never mark a forced
            // or unobserved shutdown as acceptance.
            async Task Request(string action)
            {
                try
                {
                    using var grace = new CancellationTokenSource(1500);
                    var line = JsonSerializer.Serialize(new { execute = action });
                    await child.StandardInput.WriteLineAsync(line.AsMemory(), grace.Token).WaitAsync(grace.Token);
                    await child.StandardInput.FlushAsync(grace.Token).WaitAsync(grace.Token);
                }
                catch (Exception e) when (e is IOException or InvalidOperationException or OperationCanceledException) { }
            }

            bool forced = false;
            if (!child.HasExited)
            {
                if (!test.requested) await Request("system_powerdown");
                if (!child.WaitForExit(90000))
                {
                    forced = true;
                    await Request("quit");
                    if (!child.WaitForExit(5000) && !child.HasExited)
                    {
                        child.Kill();
                        _ = child.WaitForExit(5000);
                    }
                }
            }
            Session.Receipt(Path.Combine(scratch, "desktop-failed.json"), new
            {
                guest = release.Version, guestRelease = revision, imageSHA256 = release.Image, phase = test.phase, frames = test.observations, guestShutdown = test.shutdown,
                emergencyStop = forced, exitObserved = child.HasExited, accepted = false
            });
            throw;
        }
    }
}
