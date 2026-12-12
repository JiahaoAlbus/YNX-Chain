#!/usr/bin/env python3
"""PUBLIC host-only attachment filename controls; not Android or Source evidence."""
import argparse, hashlib, json, os, subprocess, tempfile
from pathlib import Path

PREFIX = "modules/native-matrix/android/src/main/java/com/ynx/social/matrix/"
SOURCES = [PREFIX + name for name in ("VeilAttachmentUi.kt", "VeilAttachmentUiLifetime.kt", "VeilAuthenticatedAttachmentProvider.kt", "VeilSourceAttachmentContent.kt")]
FIXTURES = ["activity.kt", "database.kt", "net.kt", "os.kt", "provider.kt", "storage.kt", "system.kt"]
EXTRA = ["content.kt", "Crypto.kt", "NameControl.kt", "json.kt"]
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def require(value, detail):
    if not value: raise RuntimeError(detail)
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("source-root", "manifest", "kotlinc", "java", "output-root"):
        parser.add_argument("--"+name, required=True, type=Path)
    a=parser.parse_args();root=a.source_root.resolve(strict=True);manifest=a.manifest.resolve(strict=True);compiler=a.kotlinc.resolve(strict=True);java=a.java.resolve(strict=True);outroot=a.output_root.resolve(strict=True)
    require(root.is_dir() and outroot.is_dir(),"source/output root must be a directory")
    require(manifest.is_file() and compiler.is_file() and java.is_file() and os.access(java,os.X_OK),"required input missing")
    data=json.loads(manifest.read_text());require(Path(data["root"]).resolve(strict=True)==root,"manifest root mismatch")
    paths=SOURCES+["scripts/attachment-ui-control/"+x for x in FIXTURES]+["scripts/attachment-name-control/"+x for x in EXTRA]+["scripts/attachment-name-control/run-controls.py"]
    hashes={};inputs=[]
    for rel in paths:
        rows=[x for x in data["files"] if x["path"]==rel];require(len(rows)==1,"manifest missing or duplicate: "+rel)
        item=root/rel;require(item.is_file() and not item.is_symlink(),"input missing or symlink: "+rel)
        digest=sha(item);require(digest==rows[0]["sha256"] and item.stat().st_size==rows[0]["bytes"],"input mismatch: "+rel);hashes[rel]=digest;inputs.append(item)
    manifest_hash=sha(manifest);compiler_hash=sha(compiler);out=Path(tempfile.mkdtemp(prefix="attachment-ui-control-",dir=outroot));jar=out/"control.jar"
    command=["bash",str(compiler),*[str(root/SOURCES[i]) for i in range(len(SOURCES))],*[str(root/("scripts/attachment-ui-control/"+x)) for x in FIXTURES],*[str(root/("scripts/attachment-name-control/"+x)) for x in EXTRA],"-jvm-target","17","-include-runtime","-d",str(jar)]
    with (out/"compile.log").open("w") as log: build=subprocess.run(command,stdout=log,stderr=subprocess.STDOUT,timeout=120)
    require(build.returncode==0,"compilation failed: "+str(out/"compile.log"))
    with (out/"control.log").open("w") as log: result=subprocess.run([str(java),"-jar",str(jar)],stdout=log,stderr=subprocess.STDOUT,timeout=160)
    require(result.returncode==0,"control failed: "+str(out/"control.log"))
    require("PASS actual choose and descriptor PUBLIC name controls" in (out/"control.log").read_text(),"missing control success")
    require(sha(manifest)==manifest_hash and sha(compiler)==compiler_hash and all(sha(root/k)==v for k,v in hashes.items()),"inputs changed during execution")
    (out/"RESULT.json").write_text(json.dumps({"manifestSha256":manifest_hash,"kotlincSha256":compiler_hash,"java":str(java),"inputs":hashes,"cases":6,"note":"PUBLIC host platform stubs; not Android, physical revocation, Source, or device evidence"},indent=2)+"\n")
    print("PASS 6 PUBLIC host controls; result",out/"RESULT.json",flush=True)
if __name__=="__main__":
    try: main()
    except (OSError,ValueError,KeyError,RuntimeError,subprocess.SubprocessError) as exc:
        print("CONTROL FAILED:",exc,flush=True);raise SystemExit(1)
