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
void Check(bool ok) { if (!ok) throw new Exception("unexpected installation result"); }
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
    string priorLink = Path.Combine(menu, "YNX Browser Windows QA 35 (" + architecture + ").lnk");
    File.WriteAllText(priorLink, "unchanged");
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), priorLink));
    Refused(() => Payload.CheckNewInstallation(menu, other));
    Check(File.ReadAllText(priorLink) == "unchanged" && !File.Exists(other));
    string latestLink = Path.Combine(menu, "YNX Browser Windows QA 36 (" + architecture + ").lnk");
    File.WriteAllText(latestLink, "unchanged");
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), latestLink));
    Check(File.ReadAllText(latestLink) == "unchanged");
    string qa37Link = Path.Combine(menu, "YNX Browser Windows QA 37 (" + architecture + ").lnk");
    string qa38Link = Path.Combine(menu, "YNX Browser Windows QA 38 (" + architecture + ").lnk");
    string qa39Link = Path.Combine(menu, "YNX Browser Windows QA 39 (" + architecture + ").lnk");
    string qa40Link = Path.Combine(menu, "YNX Browser Windows QA 40 (" + architecture + ").lnk");
    string qa41Link = Path.Combine(menu, "YNX Browser Windows QA 41 (" + architecture + ").lnk");
    string qa42Link = Path.Combine(menu, "YNX Browser Windows QA 42 (" + architecture + ").lnk");
    string qa43Link = Path.Combine(menu, "YNX Browser Windows QA 43 (" + architecture + ").lnk");
    string qa44Link = Path.Combine(menu, "YNX Browser Windows QA 44 (" + architecture + ").lnk");
    string qa45Link = Path.Combine(menu, "YNX Browser Windows QA 45 (" + architecture + ").lnk");
    string qa46Link = Path.Combine(menu, "YNX Browser Windows QA 46 (" + architecture + ").lnk");
    string qa47Link = Path.Combine(menu, "YNX Browser Windows QA 47 (" + architecture + ").lnk");
    string qa48Link = Path.Combine(menu, "YNX Browser Windows QA 48 (" + architecture + ").lnk");
    File.WriteAllText(qa37Link, "unchanged");
    File.WriteAllText(qa38Link, "unchanged");
    File.WriteAllText(qa39Link, "unchanged");
    File.WriteAllText(qa40Link, "unchanged");
    File.WriteAllText(qa41Link, "unchanged");
    File.WriteAllText(qa42Link, "unchanged");
    File.WriteAllText(qa43Link, "unchanged");
    File.WriteAllText(qa44Link, "unchanged");
    File.WriteAllText(qa45Link, "unchanged");
    File.WriteAllText(qa46Link, "unchanged");
    File.WriteAllText(qa47Link, "unchanged");
    File.WriteAllText(qa48Link, "unchanged");
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa37Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa38Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa39Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa40Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa41Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa42Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa43Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa44Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa45Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa46Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa47Link));
    Refused(() => Payload.CheckNewInstallation(Path.Combine(menu, "new-install"), qa48Link));
    Check(File.ReadAllText(qa37Link) == "unchanged");
    Check(File.ReadAllText(qa38Link) == "unchanged");
    Check(File.ReadAllText(qa39Link) == "unchanged");
    Check(File.ReadAllText(qa40Link) == "unchanged");
    Check(File.ReadAllText(qa41Link) == "unchanged");
    Check(File.ReadAllText(qa42Link) == "unchanged");
    Check(File.ReadAllText(qa43Link) == "unchanged");
    Check(File.ReadAllText(qa44Link) == "unchanged");
    Check(File.ReadAllText(qa45Link) == "unchanged");
    Check(File.ReadAllText(qa46Link) == "unchanged");
    Check(File.ReadAllText(qa47Link) == "unchanged");
    Check(File.ReadAllText(qa48Link) == "unchanged");
    var previous = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa30-" + architecture));
    var last = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa30-" + architecture));
    var prior = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa31-" + architecture));
    var qa32 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa32-" + architecture));
    var qa33 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa33-" + architecture));
    var qa34 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa34-" + architecture));
    var qa35 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa35-" + architecture));
    var qa36 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa36-" + architecture));
    var qa37 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa37-" + architecture));
    var qa38 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa38-" + architecture));
    var qa39 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa39-" + architecture));
    var qa40 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa40-" + architecture));
    var qa41 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa41-" + architecture));
    var qa42 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa42-" + architecture));
    var qa43 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa43-" + architecture));
    var qa44 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa44-" + architecture));
    var qa45 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa45-" + architecture));
    var qa46 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa46-" + architecture));
    var qa47 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa47-" + architecture));
    var qa48 = Directory.CreateDirectory(Path.Combine(parent, "0.4.3-windows-qa48-" + architecture));
    string marker = Path.Combine(previous.FullName, "keep.txt");
    string lastMarker = Path.Combine(last.FullName, "keep.txt");
    string priorMarker = Path.Combine(prior.FullName, "keep.txt");
    string qa32Marker = Path.Combine(qa32.FullName, "keep.txt");
    string qa33Marker = Path.Combine(qa33.FullName, "keep.txt");
    string qa34Marker = Path.Combine(qa34.FullName, "keep.txt");
    string qa35Marker = Path.Combine(qa35.FullName, "keep.txt");
    string qa36Marker = Path.Combine(qa36.FullName, "keep.txt");
    string qa37Marker = Path.Combine(qa37.FullName, "keep.txt");
    string qa38Marker = Path.Combine(qa38.FullName, "keep.txt");
    string qa39Marker = Path.Combine(qa39.FullName, "keep.txt");
    string qa40Marker = Path.Combine(qa40.FullName, "keep.txt");
    string qa41Marker = Path.Combine(qa41.FullName, "keep.txt");
    string qa42Marker = Path.Combine(qa42.FullName, "keep.txt");
    string qa43Marker = Path.Combine(qa43.FullName, "keep.txt");
    string qa44Marker = Path.Combine(qa44.FullName, "keep.txt");
    string qa45Marker = Path.Combine(qa45.FullName, "keep.txt");
    string qa46Marker = Path.Combine(qa46.FullName, "keep.txt");
    string qa47Marker = Path.Combine(qa47.FullName, "keep.txt");
    string qa48Marker = Path.Combine(qa48.FullName, "keep.txt");
    File.WriteAllText(marker, "previous edition");
    File.WriteAllText(lastMarker, "QA30");
    File.WriteAllText(priorMarker, "QA31");
    File.WriteAllText(qa32Marker, "QA32");
    File.WriteAllText(qa33Marker, "QA33");
    File.WriteAllText(qa34Marker, "QA34");
    File.WriteAllText(qa35Marker, "QA35");
    File.WriteAllText(qa36Marker, "QA36");
    File.WriteAllText(qa37Marker, "QA37");
    File.WriteAllText(qa38Marker, "QA38");
    File.WriteAllText(qa39Marker, "QA39");
    File.WriteAllText(qa40Marker, "QA40");
    File.WriteAllText(qa41Marker, "QA41");
    File.WriteAllText(qa42Marker, "QA42");
    File.WriteAllText(qa43Marker, "QA43");
    File.WriteAllText(qa44Marker, "QA44");
    File.WriteAllText(qa45Marker, "QA45");
    File.WriteAllText(qa46Marker, "QA46");
    File.WriteAllText(qa47Marker, "QA47");
    File.WriteAllText(qa48Marker, "QA48");
    string current = Path.Combine(parent, edition.InstallName);
    string cleanMenu = Directory.CreateDirectory(Path.Combine(parent, architecture, "upgrade")).FullName;
    string retained = Path.Combine(cleanMenu, Path.GetFileName(priorLink));
    string retained43 = Path.Combine(cleanMenu, Path.GetFileName(qa43Link));
    string retained44 = Path.Combine(cleanMenu, Path.GetFileName(qa44Link));
    string retained45 = Path.Combine(cleanMenu, Path.GetFileName(qa45Link));
    string retained46 = Path.Combine(cleanMenu, Path.GetFileName(qa46Link));
    string retained47 = Path.Combine(cleanMenu, Path.GetFileName(qa47Link));
    string retained48 = Path.Combine(cleanMenu, Path.GetFileName(qa48Link));
    File.WriteAllText(retained43, "QA43 retained");
    File.WriteAllText(retained44, "QA44 retained");
    File.WriteAllText(retained45, "QA45 retained");
    File.WriteAllText(retained46, "QA46 retained");
    File.WriteAllText(retained47, "QA47 retained");
    File.WriteAllText(retained48, "QA48 retained");
    File.WriteAllText(retained, "prior edition");
    string fresh = Path.Combine(cleanMenu, edition.ShortcutName);
    Payload.CheckNewInstallation(current, fresh);
    edition.InstallFiles(src, parent, current);
    edition.VerifyInstalled(current);
    Refused(() => Payload.CheckNewInstallation(current, fresh));
    Check(File.ReadAllText(retained) == "prior edition" && !File.Exists(fresh));
    Check(File.ReadAllText(retained43) == "QA43 retained");
    Check(File.ReadAllText(retained44) == "QA44 retained");
    Check(File.ReadAllText(retained45) == "QA45 retained");
    Check(File.ReadAllText(retained46) == "QA46 retained");
    Check(File.ReadAllText(retained47) == "QA47 retained");
    Check(File.ReadAllText(retained48) == "QA48 retained");
    Refused(() => edition.InstallFiles(src, parent, current));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa30", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa30", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa31", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa32", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa33", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa34", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa35", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa36", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa37", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa38", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa39", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa40", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa41", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa42", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa43", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa44", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa45", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa46", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa47", Rid = architecture }, architecture));
    Refused(() => Read(raw with { Version = "0.4.3-windows-qa48", Rid = architecture }, architecture));
    Check(File.ReadAllText(marker) == "previous edition" && previous.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(lastMarker) == "QA30" && last.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(priorMarker) == "QA31" && prior.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa32Marker) == "QA32" && qa32.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa33Marker) == "QA33" && qa33.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa34Marker) == "QA34" && qa34.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa35Marker) == "QA35" && qa35.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa36Marker) == "QA36" && qa36.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa37Marker) == "QA37" && qa37.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa38Marker) == "QA38" && qa38.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa39Marker) == "QA39" && qa39.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa40Marker) == "QA40" && qa40.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa41Marker) == "QA41" && qa41.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa42Marker) == "QA42" && qa42.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa43Marker) == "QA43" && qa43.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa44Marker) == "QA44" && qa44.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa45Marker) == "QA45" && qa45.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa46Marker) == "QA46" && qa46.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa47Marker) == "QA47" && qa47.GetFileSystemInfos().Length == 1);
    Check(File.ReadAllText(qa48Marker) == "QA48" && qa48.GetFileSystemInfos().Length == 1);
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
