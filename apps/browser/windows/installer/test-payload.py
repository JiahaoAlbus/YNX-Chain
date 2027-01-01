"""Run the setup file-copy logic with an isolated .NET 8 console host, no Windows GUI."""
from pathlib import Path
import argparse
import os
import shutil
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--dotnet", default="dotnet")
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(mode=0o700)
shutil.copyfile(Path(__file__).with_name("Payload.cs"), out / "Payload.cs")
(out / "NuGet.Config").write_text("<configuration><packageSources><clear/></packageSources></configuration>", encoding="utf-8")
(out / "Check.csproj").write_text("""<Project Sdk="Microsoft.NET.Sdk">
<PropertyGroup><TargetFramework>net8.0</TargetFramework><OutputType>Exe</OutputType><Nullable>enable</Nullable>
<UseSharedCompilation>false</UseSharedCompilation></PropertyGroup></Project>""", encoding="utf-8")
(out / "Program.cs").write_text(r'''using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using YNXBrowser.Setup;

// Exercise the same preflight before creating the disposable fixture.
foreach (var (host, expected) in new[] { (Architecture.X64, "win-x64"), (Architecture.Arm64, "win-arm64") })
{
    if (Payload.NativeRid(host, host) != expected) throw new Exception("native installer RID mismatch");
    foreach (Architecture process in new[] { Architecture.X64, Architecture.Arm64, Architecture.Arm, Architecture.X86 })
    {
        if (host == process) continue;
        try { Payload.NativeRid(host, process); }
        catch (PlatformNotSupportedException error) when (
            error.Message.Contains($"YNX-Browser-{Payload.ExpectedVersion}-{expected}.zip") &&
            error.Message.Contains("Install-YNXBrowserQA.exe") &&
            error.Message.Contains("SHA-256") && error.Message.Contains("新文件夹")) { continue; }
        throw new Exception("mismatched installer accepted or wrong next step");
    }
}
foreach (Architecture unsupported in new[] { Architecture.X86, Architecture.Arm })
{
    try { Payload.NativeRid(unsupported, unsupported); }
    catch (PlatformNotSupportedException error) when (!error.Message.Contains(".zip")) { continue; }
    throw new Exception("unsupported host was offered an installer");
}

string src = Directory.CreateDirectory("source").FullName;
string parent = Directory.CreateDirectory("test-programs").FullName;
var vmNames = new[] { "YNXBrowser.VM.exe", "YNXBrowser.VM.dll", "YNXBrowser.VM.deps.json", "YNXBrowser.VM.runtimeconfig.json",
    "createdump.exe", "hostfxr.dll", "hostpolicy.dll", "coreclr.dll", "LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT",
    "README.md", "SUPPLY.md", "supply.json" };
var route = vmNames.Concat(Enumerable.Range(1, 191 - vmNames.Length).Select(n => $"TestRuntime{n}.dll"));
var names = new[] { "YNXBrowser.exe", "YNXBrowser.dll", "WebView2Loader.dll", "coreclr.dll", "nested/test.dll" }
    .Concat(route.Select(n => "RouteVM/" + n)).ToArray();
void Check(bool ok, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) { if (!ok) throw new Exception($"unexpected installation result at line {line}"); }
void Refused(Action action) {
    try { action(); }
    catch (Exception ex) when (ex is IOException or InvalidDataException) { return; }
    throw new Exception("expected refusal");
}
Directory.CreateDirectory(Path.Combine(src, "nested"));
Directory.CreateDirectory(Path.Combine(src, "RouteVM"));
File.WriteAllText(Path.Combine(src, "extra-do-not-copy.txt"), "not in manifest");
var list = names.Select(name =>
{
    var input = Path.Combine(src, name);
    File.WriteAllText(input, name);
    var bytes = File.ReadAllBytes(input);
    return new Entry(name, bytes.Length, Convert.ToHexString(SHA256.HashData(bytes)));
}).ToArray();
string rid = "win-arm64";
var raw = new Payload(Payload.ExpectedVersion, rid, list);
Payload Read(Payload p, string architecture) =>
    Payload.Read(new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(p)), architecture);
var payload = Read(raw, rid);
// Exercise the real installer names and atomic no-overwrite copy in this
// disposable fixture only. No installed application or Windows menu is used.
foreach (string architecture in new[] { "win-arm64", "win-x64" })
{
    var edition = Read(raw with { Rid = architecture }, architecture);
    Check(edition.InstallName == "0.4.3-windows-qa49-" + architecture);
    Check(edition.ShortcutName == "YNX Browser Windows QA 49 (" + architecture + ").lnk");
    // An entry with the wrong filesystem kind still occupies its name.
    // Reject it before the full payload is copied or a shortcut is saved.
    string menu = Directory.CreateDirectory(Path.Combine(parent, architecture, "menu")).FullName;
    string proposed = Path.Combine(parent, architecture, edition.InstallName);
    string shortcut = Path.Combine(menu, edition.ShortcutName);
    Payload.CheckNewInstallation(proposed, shortcut);
    Directory.CreateDirectory(shortcut);
    Refused(() => Payload.CheckNewInstallation(proposed, shortcut));
    Check(!Directory.Exists(proposed) && !File.Exists(proposed) && Directory.Exists(shortcut));
    string other = Path.Combine(menu, "free.lnk");
    File.WriteAllText(proposed, "occupied");
    Refused(() => Payload.CheckNewInstallation(proposed, other));
    Check(File.ReadAllText(proposed) == "occupied" && !File.Exists(other));
    // Previous releases belong to the browser, not the separately versioned VM launcher.
    // Generate every directory once, so a launcher bump cannot alias two old releases.
    const int firstBrowserBuild = 29;
    int currentBuild = int.Parse(Payload.ExpectedVersion.Split("-qa", StringSplitOptions.None).Last(),
        System.Globalization.CultureInfo.InvariantCulture);
    Check(currentBuild > firstBrowserBuild && currentBuild < 10000);
    var history = Enumerable.Range(firstBrowserBuild, currentBuild - firstBrowserBuild).ToArray();
    string PreviousVersion(int build) => $"0.4.3-windows-qa{build}";
    string PreviousLink(int build) => $"YNX Browser Windows QA {build} ({architecture}).lnk";
    string PriorDirectory(int build) => Path.Combine(parent, PreviousVersion(build) + "-" + architecture);
    string current = Path.Combine(parent, edition.InstallName);
    string cleanMenu = Directory.CreateDirectory(Path.Combine(parent, architecture, "upgrade")).FullName;
    string fresh = Path.Combine(cleanMenu, edition.ShortcutName);
    Refused(() => Payload.CheckNewInstallation(menu, other));
    Check(!File.Exists(other));
    foreach (int build in history)
    {
        string path = PriorDirectory(build);
        string occupied = Path.Combine(menu, PreviousLink(build));
        string retained = Path.Combine(cleanMenu, PreviousLink(build));
        Check(!Directory.Exists(path) && !File.Exists(occupied) && !File.Exists(retained));
        Directory.CreateDirectory(path);
        File.WriteAllText(Path.Combine(path, "keep.txt"), $"QA{build}");
        File.WriteAllText(occupied, "unchanged");
        File.WriteAllText(retained, $"QA{build} retained");
        Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), occupied));
        Check(File.ReadAllText(occupied) == "unchanged" && !File.Exists(other));
    }
    Payload.CheckNewInstallation(current, fresh);
    edition.InstallFiles(src, parent, current);
    edition.VerifyInstalled(current);
    Refused(() => Payload.CheckNewInstallation(current, fresh));
    Check(!File.Exists(fresh));
    Refused(() => edition.InstallFiles(src, parent, current));
    foreach (int build in history)
    {
        Refused(() => Read(raw with { Version = PreviousVersion(build), Rid = architecture }, architecture));
        string path = PriorDirectory(build);
        Check(File.ReadAllText(Path.Combine(path, "keep.txt")) == $"QA{build}");
        Check(Directory.GetFileSystemEntries(path).Length == 1);
        Check(File.ReadAllText(Path.Combine(menu, PreviousLink(build))) == "unchanged");
        Check(File.ReadAllText(Path.Combine(cleanMenu, PreviousLink(build))) == $"QA{build} retained");
    }
}
string good = Path.Combine(parent, "clean");
payload.InstallFiles(src, parent, good);
payload.VerifyInstalled(good);
Check(Directory.GetFiles(good, "*", SearchOption.AllDirectories).Length == names.Length);
Check(names.All(n => File.ReadAllText(Path.Combine(good, n)) == n));
File.WriteAllText(Path.Combine(good, "keep.txt"), "existing installation");
Refused(() => payload.InstallFiles(src, parent, good));
Check(File.ReadAllText(Path.Combine(good, "keep.txt")) == "existing installation");
foreach (var bad in new[] { "../escape", "/absolute", "x/../test", "C:/escape", "file:stream", "YNXBROWSER.EXE", @"x\child", "LPT1.dll" })
    Refused(() => Read(raw with { Files = [..list, list[0] with { Path = bad }] }, rid));
Refused(() => Read(raw with { Files = list[..^1] }, rid));
foreach (var bad in new[] { "RouteVM/nested/runtime.dll", "routevm/runtime.dll", "RouteVM/CON.dll",
                            "RouteVM/CORECLR.dll", "RouteVM/qemu.exe", "RouteVM/guest.tar",
                            "RouteVM/ynx-browser-vm-qa_81.33.1.1-1_all.deb",
                            "RouteVM/ynx-browser-vm-qa_81.34.1.1-1_all.deb",
                            "RouteVM/ynx-browser-vm-qa_81.35.1.1-1_all.deb",
                            "RouteVM/ynx-browser-vm-qa_81.36.1.1-1_all.deb",
                            "RouteVM/ynx-browser-vm-qa_81.37.1.1-1_all.deb",
                            "RouteVM/ynx-browser-vm-qa_81.38.1.1-1_all.deb",
                            "RouteVM/ynx-browser-vm-qa_81.39.1.1-1_all.deb",
                            "RouteVM/ynx-browser-vm-qa_81.40.1.1-1_all.deb" })
    Refused(() => Read(raw with { Files = [..list[..^1], list[^1] with { Path = bad }] }, rid));
Refused(() => Read(raw with { Files = list.Select(f => f.Path == "RouteVM/YNXBrowser.VM.exe"
    ? f with { Path = "RouteVM/different.dll" } : f).ToArray() }, rid));
Refused(() => Read(raw, "win-x64"));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa24" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa23" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa22" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa21" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa20" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa8" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa11" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa12" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa13" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa14" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa15" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa16" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa17" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa18" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa19" }, rid));
Refused(() => Read(raw with { Version = "0.4.3-windows-qa10" }, rid)); // retain the QA10 refusal
string fail = Path.Combine(parent, "fail");
string launch = "RouteVM/YNXBrowser.VM.exe";
var extra = Path.Combine(src, "RouteVM/extra.dll");
File.WriteAllText(extra, "unlisted");
Refused(() => payload.InstallFiles(src, parent, fail));
Check(!Directory.Exists(fail));
File.Delete(extra);
File.WriteAllText(Path.Combine(src, launch), launch.ToUpperInvariant());
Refused(() => payload.InstallFiles(src, parent, fail));
Check(!Directory.Exists(fail));
File.WriteAllText(Path.Combine(src, launch), launch);
File.WriteAllText(Path.Combine(good, launch), launch.ToUpperInvariant());
Refused(() => payload.VerifyInstalled(good));
File.WriteAllText(Path.Combine(good, launch), launch);
Directory.CreateDirectory(Path.Combine(good, "RouteVM/extra"));
Refused(() => payload.VerifyInstalled(good));
Directory.Delete(Path.Combine(good, "RouteVM/extra"));
File.Delete(Path.Combine(good, "RouteVM/supply.json"));
Refused(() => payload.VerifyInstalled(good));
File.WriteAllText(Path.Combine(src, "coreclr.dll"), "CORECLR.DLL"); // same size, wrong hash
Refused(() => payload.InstallFiles(src, parent, fail));
Check(!Directory.Exists(fail));
File.Delete(Path.Combine(src, "WebView2Loader.dll"));
Refused(() => payload.InstallFiles(src, parent, fail));
Check(!Directory.Exists(fail));
Console.WriteLine("PASS: edition collision checks, exact copy and installed readback, RouteVM closure, unrelated-file exclusion, no overwrite, invalid paths, architecture, hash and missing-file rejection. Windows UI and shortcut not run.");
''', encoding="utf-8")
env = dict(os.environ, DOTNET_CLI_HOME=str(out / "home"), NUGET_PACKAGES=str(out / "packages"),
           DOTNET_GENERATE_ASPNET_CERTIFICATE="false", DOTNET_CLI_TELEMETRY_OPTOUT="1",
           DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE="true", DOTNET_ADD_GLOBAL_TOOLS_TO_PATH="false")
subprocess.run([args.dotnet, "build", "Check.csproj", "--disable-build-servers", "--nologo", "-m:1",
                "-p:UseSharedCompilation=false"], cwd=out, env=env, timeout=90, check=True)
subprocess.run([args.dotnet, str(out / "bin/Debug/net8.0/Check.dll")], cwd=out, env=env, timeout=30, check=True)
