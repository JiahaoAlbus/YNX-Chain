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
(out / "NuGet.Config").write_text("<configuration><packageSources><clear/></packageSources></configuration>")
(out / "Check.csproj").write_text("""<Project Sdk="Microsoft.NET.Sdk">
<PropertyGroup><TargetFramework>net8.0</TargetFramework><OutputType>Exe</OutputType><Nullable>enable</Nullable>
<UseSharedCompilation>false</UseSharedCompilation></PropertyGroup></Project>""")
(out / "Program.cs").write_text(r'''using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using YNXBrowser.Setup;

string src = Directory.CreateDirectory("source").FullName;
string parent = Directory.CreateDirectory("test-programs").FullName;
var names = new[] { "YNXBrowser.exe", "YNXBrowser.dll", "WebView2Loader.dll", "coreclr.dll", "nested/test.dll" };
void Check(bool ok) { if (!ok) throw new Exception("unexpected installation result"); }
void Refused(Action action) {
    try { action(); }
    catch (Exception ex) when (ex is IOException or InvalidDataException) { return; }
    throw new Exception("expected refusal");
}
Directory.CreateDirectory(Path.Combine(src, "nested"));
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
string good = Path.Combine(parent, "clean");
payload.InstallFiles(src, parent, good);
Check(Directory.GetFiles(good, "*", SearchOption.AllDirectories).Length == names.Length);
Check(names.All(n => File.ReadAllText(Path.Combine(good, n)) == n));
File.WriteAllText(Path.Combine(good, "keep.txt"), "existing installation");
Refused(() => payload.InstallFiles(src, parent, good));
Check(File.ReadAllText(Path.Combine(good, "keep.txt")) == "existing installation");
foreach (var bad in new[] { "../escape", "/absolute", "x/../test", "C:/escape", "file:stream", "YNXBROWSER.EXE", @"x\child" })
    Refused(() => Read(raw with { Files = [..list, list[0] with { Path = bad }] }, rid));
Refused(() => Read(raw, "win-x64"));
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
File.WriteAllText(Path.Combine(src, "coreclr.dll"), "CORECLR.DLL"); // same size, wrong hash
Refused(() => payload.InstallFiles(src, parent, fail));
Check(!Directory.Exists(fail));
File.Delete(Path.Combine(src, "WebView2Loader.dll"));
Refused(() => payload.InstallFiles(src, parent, fail));
Check(!Directory.Exists(fail));
Console.WriteLine("PASS: exact copy, unrelated-file exclusion, no overwrite, invalid paths, architecture, hash and missing-file rejection. Windows UI and shortcut not run.");
''')
env = dict(os.environ, DOTNET_CLI_HOME=str(out / "home"), NUGET_PACKAGES=str(out / "packages"),
           DOTNET_GENERATE_ASPNET_CERTIFICATE="false", DOTNET_CLI_TELEMETRY_OPTOUT="1",
           DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE="true", DOTNET_ADD_GLOBAL_TOOLS_TO_PATH="false")
subprocess.run([args.dotnet, "build", "Check.csproj", "--disable-build-servers", "--nologo", "-m:1",
                "-p:UseSharedCompilation=false"], cwd=out, env=env, timeout=90, check=True)
subprocess.run([args.dotnet, str(out / "bin/Debug/net8.0/Check.dll")], cwd=out, env=env, timeout=30, check=True)
