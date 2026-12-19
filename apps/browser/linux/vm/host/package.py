"""Local, ad hoc, native QEMU launcher. No Apple capabilities, system extension or Developer ID."""
import argparse, hashlib, json, os, platform, plistlib, re, subprocess
from pathlib import Path
HERE = Path(__file__).resolve().parent
PROFILE_SHA = '8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b'

def digest(p):
    if p.is_symlink() or not p.is_file():
        raise ValueError("Missing regular file")
    sha = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1024*1024),b''):
            sha.update(chunk)
    return sha.hexdigest()

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--image",type=Path,required=True,help="Sealed image build directory")
    ap.add_argument("--deb",type=Path,required=True)
    ap.add_argument("--profiles",type=Path,required=True,help="Clean ext4 data volume, never a live user disk")
    ap.add_argument("--output",type=Path,required=True)
    ap.add_argument("--revision",type=int,default=1)
    ap.add_argument("--archive",action="store_true")
    args=ap.parse_args()
    if (platform.machine(),platform.system())!=('arm64','Darwin') or os.getuid()==0:
        raise RuntimeError("Run as a standard macOS user on Apple Silicon")
    os.umask(0o077)
    match=re.fullmatch(r"ynx-browser-guest_(0\.4\.3)\+linux([1-9][0-9]*)\.([0-9]+)_arm64\.deb",args.deb.name)
    if not match or args.revision<1: ap.error("Guest version required")
    short, major, minor=match.groups()
    version=f"{major}.{minor}"
    build=f"{version}.{args.revision}"
    source=args.image/'image.qcow2'
    receipt=json.loads((args.image/"image.json").read_bytes())
    if (receipt['imageSHA256']!=digest(source) or receipt['debSHA256']!=digest(args.deb) or
        digest(args.profiles)!=PROFILE_SHA or receipt["info"]["format"]!="qcow2" or
        "backing-filename" in receipt["info"]):
        raise RuntimeError("Input identity mismatch")
    args.output.mkdir(exist_ok=False, parents=True)
    app=args.output/"YNX Browser Linux.app"
    contents=app/"Contents"
    binary=contents/"MacOS"/"BrowserVM"
    resources=contents/"Resources"
    resources.mkdir(parents=True)
    binary.parent.mkdir()
    for src,name,pin in ((source,"Browser",receipt["imageSHA256"]), (args.profiles,"EmptyProfiles",PROFILE_SHA)):
        target=resources/(name+'.qcow2')
        # macOS cp -c creates an independent copy-on-write file on APFS and
        # falls back to copying across volumes. Never hard-link an image into
        # the app: changing its permissions must not change a build input.
        if os.path.lexists(target):
            raise FileExistsError(target)
        subprocess.run(["/bin/cp", "-c", "-n", str(src.absolute()), str(target.absolute())], check=True)
        if (digest(target) != pin or target.samefile(src) or target.stat().st_nlink != 1):
            raise RuntimeError("Image copy is not independent or its content changed")
        target.chmod(0o444)
    (contents/"Info.plist").write_bytes(plistlib.dumps({
        "CFBundleIdentifier":"com.ynxweb4.browser.qa.linuxarm64",
        "CFBundleExecutable":binary.name, "CFBundleName":"YNX Browser Linux",
        "CFBundleDisplayName":"YNX Browser · Linux "+version,
        "CFBundleDevelopmentRegion":"zh_CN","CFBundleVersion":build,
        "CFBundleShortVersionString":short, "CFBundlePackageType":"APPL",
        "NSHighResolutionCapable":True, "LSUIElement":True, "LSMinimumSystemVersion":"14.0",
        "NSPrincipalClass":"NSApplication","NSHumanReadableCopyright":"YNX Browser · 本机 Linux 测试版"
    }))
    summary=dict(guest=version,launcher=build,form="macOS arm64 / local QEMU HVF",
                 distribution="local QA only",imageSHA256=receipt['imageSHA256'],
                 applicationDebSHA256=receipt['debSHA256'],templateSHA256=PROFILE_SHA,
                 hostSources={x.name:digest(x) for x in [HERE/'BrowserVM.m',HERE/'HostPulse.m',Path(__file__).resolve()]})
    (resources/'Build.json').write_text(json.dumps(summary,indent=2,sort_keys=True)+'\n')
    subprocess.run(["xcrun","clang","-arch","arm64","-O2","-Wall","-fobjc-arc","-mmacosx-version-min=14.0",
                    "-framework","Cocoa","-framework","Network",
                    '-DYNX_IMAGE_HASH="'+summary["imageSHA256"]+'"','-DYNX_PROFILE_HASH="'+PROFILE_SHA+'"',
                    str(HERE/"BrowserVM.m"),"-o",str(binary)],check=True)
    subprocess.run(["/usr/bin/codesign","--force","--sign","-","--timestamp=none",str(app)],check=True)
    subprocess.run(["/usr/bin/codesign","--verify","--deep","--strict",str(app)],check=True)
    summary["launcherSHA256"]=digest(binary)
    if args.archive:
        archive=args.output/f'YNX-Browser-VM-{build}-Mac-arm64.zip'
        subprocess.run(["/usr/bin/ditto","-c","-k","--keepParent","--norsrc",str(app),str(archive)],check=True)
        summary["archiveSHA256"]=digest(archive)
        (args.output/"SHA256SUMS").write_text(summary["archiveSHA256"]+"  "+archive.name+"\n")
    (args.output/"Build.json").write_text(json.dumps(summary,indent=2,sort_keys=True)+'\n')
    print(json.dumps(summary,sort_keys=True))
if __name__=="__main__":
    main()
