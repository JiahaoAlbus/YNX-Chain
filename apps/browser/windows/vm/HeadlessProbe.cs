using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;

namespace YNXBrowser.VM;

internal static class HeadlessProbe
{
    // No guest OS disks are attached during the executable TCG probe. When
    // sealed media are inspected, -S remains in effect until QMP quit.
    internal static string[] Arguments(string code, string vars, string? overlay, string? profiles, GuestRelease? release = null)
    {
        Guest.Require((overlay == null) == (profiles == null), "Incomplete probe disk set.");
        bool media = overlay != null;
        string[] original = Qemu.Arguments(code, vars, overlay ?? "unused", profiles ?? "unused", release ?? GuestRelease.Default);
        List<string> result = ["-S", "-qmp", "stdio", "-nic", "none"];
        for (int i = 0; i < original.Length; i++)
        {
            string key = original[i];
            if (key is "-nodefaults" or "-no-user-config" or "-no-reboot") { result.Add(key); continue; }
            string value = original[++i];
            if (key == "-netdev") continue;
            if (key == "-device" && value.StartsWith("virtio-net-pci,")) continue;
            if (!media && ((key == "-drive" && !value.StartsWith("if=pflash,")) ||
                           (key == "-device" && value.StartsWith("virtio-blk-pci,")))) continue;
            if (key == "-chardev") value = "null,id=hoststate";
            if (key == "-display") value = "none";
            if (!media && key == "-m") value = "512";
            result.Add(key);
            result.Add(value);
        }
        Guest.Require(result.Count(v => v == "-S") == 1 && result.Count(v => v == "stdio") == 1 &&
                      result.All(v => !v.Contains("netdev=") && !v.Contains("hostfwd=") && !v.Contains("usernet")),
                      "Unexpected network or monitor option in offline probe.");
        return result.ToArray();
    }

    internal static JsonElement? Reply(string line, int id, bool screen = false)
    {
        Guest.Require(line.Length is > 0 and < 1_048_576, "Invalid QMP message length.");
        using var message = Guest.Object(new MemoryStream(Encoding.UTF8.GetBytes(line)));
        var root = message.RootElement;
        if (id == 0)
        {
            Guest.Require(root.TryGetProperty("QMP", out var greeting) && greeting.ValueKind == JsonValueKind.Object,
                          "Expected a QMP greeting.");
            return greeting.Clone();
        }
        if (root.TryGetProperty("event", out _) && !root.TryGetProperty("id", out _)) return null;
        // A newly initialized GPU may not yet own a scanout. Never
        // reinterpret other failures (including access or file errors).
        if (screen && root.TryGetProperty("error", out var error) && root.GetProperty("id").GetInt32() == id &&
            error.TryGetProperty("class", out var kind) && kind.GetString() == "GenericError" &&
            error.TryGetProperty("desc", out var detail) && detail.GetString() == "no surface")
            return default(JsonElement);
        Guest.Require(!root.TryGetProperty("error", out _) && root.GetProperty("id").GetInt32() == id,
                      "QMP rejected a request or returned an unrelated reply.");
        return root.GetProperty("return").Clone();
    }

    internal static void CheckMedia(JsonElement blocks)
    {
        bool system = false, profile = false;
        int qcow = 0;
        foreach (var drive in blocks.EnumerateArray())
        {
            if (!drive.TryGetProperty("inserted", out var inserted) || inserted.GetProperty("drv").GetString() != "qcow2")
                continue;
            qcow++;
            var image = inserted.GetProperty("image");
            Guest.Require(!inserted.GetProperty("ro").GetBoolean(), "Expected a private writable layer.");
            if (drive.GetProperty("device").GetString() == "profiles")
                profile = !image.TryGetProperty("backing-image", out _);
            else if (drive.GetProperty("device").GetString() == "ynxsystem")
                system = image.TryGetProperty("virtual-size", out var capacity) && capacity.GetInt64() == Guest.SystemSize &&
                         image.TryGetProperty("backing-image", out var backing) &&
                         backing.GetProperty("format").GetString() == "qcow2" &&
                         backing.GetProperty("virtual-size").GetInt64() == Guest.SystemSize;
        }
        Guest.Require(qcow == 2 && system && profile, "Unexpected sealed disk bindings.");
    }

    internal static async Task VerifyProtocol(StreamReader reader, StreamWriter writer, bool media, CancellationToken token,
                                              DesktopProbe? desktop = null)
    {
        int seq = 0;
        async Task<JsonElement> Read(string? command = null)
        {
            for (int i = 0; i < 64; i++)
            {
                string? line = await reader.ReadLineAsync(token);
                // The QMP specification permits EOF after quit. The caller
                // must still observe the owned process terminate cleanly.
                if (line == null && (command == "quit" ||
                    (command == "system_powerdown" && desktop?.ShutdownSeen == true))) return default;
                if (line == null) throw new InvalidDataException("Unexpected QMP EOF.");
                if (Reply(line, seq, command == "screendump") is { } reply) return reply;
                desktop?.Observe(line);
            }
            throw new InvalidDataException("Unexpected QMP event rate.");
        }
        async Task<JsonElement> Ask(string command, object? parameters = null)
        {
            ++seq;
            string line = parameters == null
                ? JsonSerializer.Serialize(new { execute = command, id = seq })
                : JsonSerializer.Serialize(new { execute = command, arguments = parameters, id = seq });
            await writer.WriteLineAsync(line.AsMemory(), token);
            await writer.FlushAsync(token);
            return await Read(command);
        }
        await Read();
        await Ask("qmp_capabilities");
        Guest.Require((await Ask("query-target")).GetProperty("arch").GetString() == "aarch64", "Unexpected target.");
        Guest.Require((await Ask("query-cpus-fast")).GetArrayLength() == 3, "Unexpected virtual CPU count.");
        var initial = await Ask("query-status");
        Guest.Require(!initial.GetProperty("running").GetBoolean() &&
                      initial.GetProperty("status").GetString() == "prelaunch", "CPU was not stopped before inspection.");
        var blocks = await Ask("query-block");
        if (media)
        {
            CheckMedia(blocks);
            if (desktop != null)
            {
                await desktop.Visit(Ask, reader, token);
                return;
            }
            var final = await Ask("query-status");
            Guest.Require(!final.GetProperty("running").GetBoolean() &&
                          final.GetProperty("status").GetString() == "prelaunch", "The sealed system was resumed.");
        }
        else
        {
            foreach (var block in blocks.EnumerateArray())
                Guest.Require(!block.TryGetProperty("inserted", out var disk) || disk.GetProperty("drv").GetString() == "raw",
                              "Unexpected OS media in the firmware probe.");
            await Ask("cont");
            Guest.Require((await Ask("query-status")).GetProperty("running").GetBoolean(), "No running TCG firmware.");
            await Ask("stop");
            Guest.Require(!(await Ask("query-status")).GetProperty("running").GetBoolean(), "CPU did not stop.");
        }
        await Ask("quit");
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static Process Start(string app, string[] args, SortedDictionary<string, string> env)
    {
        var start = new ProcessStartInfo(app)
        {
            WorkingDirectory = env["TEMP"], UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = new UTF8Encoding(false, true), StandardInputEncoding = new UTF8Encoding(false)
        };
        start.Environment.Clear();
        foreach (var pair in env) start.Environment[pair.Key] = pair.Value;
        foreach (var value in args) start.ArgumentList.Add(value);
        return Process.Start(start) ?? throw new IOException("QEMU probe failed to start.");
    }

    [SupportedOSPlatform("windows10.0.19041")]
    static async Task Inspect(string app, string[] args, SortedDictionary<string, string> env, bool media)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        using var child = Start(app, args, env);
        var errors = child.StandardError.BaseStream.CopyToAsync(Stream.Null);
        try
        {
            // A synchronous redirected Windows pipe may not cancel an
            // in-flight native read. Bound our wait independently as well.
            await VerifyProtocol(child.StandardOutput, child.StandardInput, media, deadline.Token)
                .WaitAsync(deadline.Token);
            await child.WaitForExitAsync(deadline.Token);
            await errors.WaitAsync(deadline.Token);
            Guest.Require(child.ExitCode == 0, "QEMU probe exited with an error.");
        }
        catch (OperationCanceledException)
        {
            throw new TimeoutException("QEMU probe did not finish within 60 seconds.");
        }
        finally
        {
            // Never use this code to stop a running browser. Only this owned,
            // disconnected diagnostic with scratch media is in scope.
            if (!child.HasExited)
            {
                try
                {
                    using var shortWait = new CancellationTokenSource(1000);
                    await child.StandardInput.WriteLineAsync("{\"execute\":\"quit\"}".AsMemory(), shortWait.Token)
                        .WaitAsync(shortWait.Token);
                    await child.StandardInput.FlushAsync(shortWait.Token).WaitAsync(shortWait.Token);
                }
                catch (Exception e) when (e is IOException or InvalidOperationException or OperationCanceledException) { }
                if (!child.WaitForExit(3000) && !child.HasExited)
                {
                    child.Kill();
                    if (!child.WaitForExit(5000)) throw new TimeoutException("Diagnostic exit remains unknown.");
                }
            }
        }
    }

    [SupportedOSPlatform("windows10.0.19041")]
    internal static void Execute(string vm, string img, string output, SortedDictionary<string, string> env,
                                 string code, FileStream variables, string varsHash, DiskLease diskLease,
                                 FileStream? image, FileStream? template, GuestRelease? release, string? revision, bool desktop,
                                 bool checkReopen = false)
    {
        if (checkReopen)
            Guest.Require(desktop && release != null && revision == release.Release && image != null && template != null,
                          "The two-boot check requires an exact installed release.");
        string Name(string file) => DiskNames.Argument(output, file);
        if (!desktop)
        {
            Storage.Resources(output, variables.Length);
            string first = Path.Combine(output, "FirmwareProbe.fd");
            Copies.New(variables, first, varsHash);
            Inspect(vm, Arguments(Name(code), Name(first), null, null), env, false).GetAwaiter().GetResult();
            Session.Receipt(Path.Combine(output, "tcg.json"), new
            {
                acceleration = "tcg", target = "aarch64", cpus = 3, firmwareRunningObserved = true,
                guestOperatingSystem = false, network = false, windowsUi = false, qmpQuit = true
            });
            Console.WriteLine("TCG 固件检查通过。未连接网络或启动浏览器。");
        }
        if (image == null || template == null)
        {
            Guest.Require(!desktop, "Desktop mode requires sealed guest media.");
            return;
        }

        if (release == null) throw new InvalidDataException("Missing approved guest identity.");
        var system = diskLease.Resolve(image, release.Image, ".qcow2");
        var blank = diskLease.Resolve(template, release.Template, ".qcow2");
        Storage.Resources(output, checked(variables.Length + template.Length));
        Qemu.VerifyDisk(img, system, true, env);
        Qemu.VerifyDisk(img, blank, false, env);
        string profile = Path.Combine(output, "TestEmpty.qcow2");
        Copies.New(template, profile, release.Template);

        string[] FreshBoot(string folder, SortedDictionary<string, string> environment)
        {
            string NameAt(string file) => DiskNames.Argument(folder, file);
            string vars = Path.Combine(folder, "SealedProbe.fd");
            string overlay = Path.Combine(folder, "TestSystem.qcow2");
            Storage.Resources(folder, variables.Length);
            Copies.New(variables, vars, varsHash);
            Qemu.CreateOverlay(img, system, overlay, environment);
            Storage.Resources(folder, 0);
            return Arguments(NameAt(code), NameAt(vars), NameAt(overlay), NameAt(profile), release);
        }

        if (desktop)
        {
            string Visit(string folder, string? previous)
            {
                var environment = folder == output ? env :
                    Qemu.EnvironmentFor(Path.GetDirectoryName(vm)!, env["SystemRoot"], folder);
                var boot = FreshBoot(folder, environment);
                if (previous != null)
                {
                    using var held = Storage.Input(profile, privateFile: true);
                    Guest.Require(Guest.Hash(held) == previous, "Diagnostic profile changed between boots.");
                }
                var result = DesktopProbe.Run(vm, boot, environment, folder, release, revision).GetAwaiter().GetResult();
                using var file = Storage.Input(profile, privateFile: true);
                Guest.Require(Guest.ValidateHeader(file, false) == Guest.ValidateHeader(template, false),
                              "Unexpected diagnostic disk geometry after guest shutdown.");
                Qemu.VerifyDisk(img, profile, false, environment);
                Session.Receipt(Path.Combine(folder, "desktop.json"), result);
                return checkReopen && previous == null ? Guest.Hash(file) : "";
            }

            if (checkReopen)
            {
                // Each invocation starts a distinct disconnected process. The
                // only writable disk carried forward is this new test copy.
                string first = Storage.Folder(output, "first", fresh: true);
                Console.WriteLine("第 1 次断网启动。将核对画面、正常关机和测试资料盘。");
                string previous = Visit(first, null);
                using var one = Storage.Input(Path.Combine(first, "desktop.json"), true);
                string next = Storage.Folder(output, "reopened", fresh: true);
                Console.WriteLine("第 2 次断网启动。沿用刚核对的测试资料盘，使用全新系统写入层和固件变量。");
                Visit(next, previous);
                using var two = Storage.Input(Path.Combine(next, "desktop.json"), true);
                Session.Receipt(Path.Combine(output, "desktop-reopen.json"), new
                {
                    schema = "ynx-windows-vm-desktop-reopen-v1", guestRelease = revision,
                    imageSHA256 = release.Image, firstSHA256 = Guest.Hash(one), reopenedSHA256 = Guest.Hash(two),
                    bootCount = 2, shutdownCount = 2, diagnosticProfileReused = true,
                    hostDisplay = false, guestNetwork = false, productionProfile = false, torTested = false, nymTested = false
                });
                Console.WriteLine("两次断网开机、普通窗口显示、正常关机和测试资料盘复核完成。未测试 Windows 显示窗口或隐私连接。");
            }
            else
            {
                Visit(output, null);
                Console.WriteLine("断网来宾已显示普通窗口，完成窗口切换和正常关机。未测试隐私连接。");
            }
            return;
        }
        var args = FreshBoot(output, env);
        Inspect(vm, args, env, true).GetAwaiter().GetResult();
        using var check = Storage.Input(profile, privateFile: true);
        Guest.Require(Guest.Hash(check) == release.Template, "Unexpected change to the empty test copy.");
        Session.Receipt(Path.Combine(output, "sealed.json"), new
        {
            guest = release.Version, guestRelease = revision, imageSHA256 = release.Image, templateSHA256 = release.Template,
            applicationDebSHA256 = release.Deb, systemBootIndex = 1, systemPciSlot = 7, diskBindings = true, osBooted = false, network = false,
            realUserProfile = false, torTested = false, nymTested = false
        });
        Console.WriteLine($"{release.Version} 已核盘与设备绑定。来宾 CPU 始终暂停，尚未验收浏览器和隐私连接。");
    }
}
