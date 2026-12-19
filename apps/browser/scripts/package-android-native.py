#!/usr/bin/env python3
"""Offline Java/WebView APK build: original public Testnet signing or explicitly unsigned debug QA; no installation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
import zipfile

ANDROID = '{http://schemas.android.com/apk/res/android}'
BASE_PACKAGE = 'com.ynxweb4.browser'
PUBLIC_CERT = 'bf4981ad3f7d0fb2f087ba76f179280475727c08a80abbd58adcf3fe7180150b'


def stage_manifest(source, destination, debug_qa, qa_application_id=None):
    root = ET.fromstring(Path(source).read_bytes())
    if qa_application_id is not None and (not debug_qa or not re.fullmatch(r'com\.ynxweb4\.browser\.qa(?:\.[a-z][a-z0-9_]*)+', qa_application_id)):
        raise ValueError('QA application ID requires --debug-qa and an isolated com.ynxweb4.browser.qa.* name')
    root.set('package', qa_application_id or BASE_PACKAGE + ('.qa' if debug_qa else ''))
    app = root.find('application')
    if app is None:
        raise ValueError('Android application missing')
    app.set(ANDROID + 'debuggable', 'true' if debug_qa else 'false')
    if debug_qa:
        app.set(ANDROID + 'label', 'YNX Browser QA')
    for element in app:
        name = element.get(ANDROID + 'name', '')
        if name.startswith('.'):
            element.set(ANDROID + 'name', BASE_PACKAGE + name)
        for key, value in list(element.attrib.items()):
            if value == '${walletCallbackEnabled}':
                element.set(key, 'false' if debug_qa else 'true')
        if debug_qa:
            # Independent QA must not compete for the product Wallet callback.
            for intent in list(element.findall('intent-filter')):
                if any(data.get(ANDROID + 'scheme') == 'ynxbrowser' for data in intent.findall('data')):
                    element.remove(intent)
    data = ET.tostring(root, encoding='utf-8', xml_declaration=True)
    if b'${' in data:
        raise ValueError('Unresolved Android manifest variable')
    Path(destination).write_bytes(data)
    return {'applicationId': root.get('package'), 'debugQA': debug_qa,
            'productWalletCallbackRegistered': not debug_qa, 'sourceProfileOrKeysCopied': False}


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sdk', type=Path, required=True)
    parser.add_argument('--java-home', type=Path)
    parser.add_argument('--build-root', type=Path, required=True)
    parser.add_argument('--output-dir', type=Path, required=True)
    parser.add_argument('--debug-qa', action='store_true')
    parser.add_argument('--qa-application-id')
    parser.add_argument('--unsigned-qa', action='store_true', help='Debug QA only; never opens a keystore or signs')
    args = parser.parse_args()
    if args.unsigned_qa and not args.debug_qa:
        raise ValueError('--unsigned-qa requires --debug-qa; production identity is never unsigned here')
    browser = Path(__file__).resolve().parents[1]
    project = browser / 'android'
    work = args.build_root.absolute()
    if work.exists() or work.is_symlink() or not args.build_root.is_absolute():
        raise ValueError('Use a fresh absolute build directory; preserve existing failures/artifacts')
    work.mkdir(parents=True, mode=0o700)
    output = args.output_dir.absolute()
    output.mkdir(parents=True, exist_ok=True)
    apk = output / ('YNX-Browser-Unsigned-QA-Android.apk' if args.unsigned_qa else 'YNX-Browser-Debug-QA-Android.apk' if args.debug_qa else 'YNX-Browser-Testnet-Preview-Android.apk')
    if apk.exists():
        raise ValueError('Refusing to replace an existing APK')
    sdk = args.sdk.resolve(strict=True)
    tools, platform = sdk / 'build-tools/36.0.0', sdk / 'platforms/android-36/android.jar'
    java_home = args.java_home or (Path(os.environ['JAVA_HOME']) if os.environ.get('JAVA_HOME') else None)
    if java_home is None:
        if sys.platform == 'darwin':
            raise ValueError('Set JAVA_HOME or --java-home; no desktop Java launcher')
        javac = shutil.which('javac')
        if javac is None:
            raise ValueError('Installed JDK required')
        java_home = Path(javac).resolve().parents[1]
    java_home = java_home.resolve(strict=True)
    java, javac, jar = [java_home / 'bin' / name for name in ('java', 'javac', 'jar')]
    required = [platform, java, javac, jar, tools / 'aapt2', tools / 'zipalign', tools / 'lib/d8.jar']
    if not args.unsigned_qa:
        required.append(tools / 'lib/apksigner.jar')
    if not all(p.is_file() for p in required):
        raise ValueError('Android36 tools/platform and complete JDK must already be installed')
    keystore = None if args.unsigned_qa else project / 'testnet-signing/YNX_BROWSER_PUBLIC_TEST_ONLY.keystore'
    if keystore is not None and (not keystore.is_file() or keystore.is_symlink()):
        raise ValueError('Reviewed public Testnet key missing; never generate or replace an identity')
    gradle = (project / 'app/build.gradle').read_text()
    version_code = re.search(r'^\s*versionCode\s+(\d+)', gradle, re.M).group(1)
    version_name = re.search(r'^\s*versionName\s+"([^"]+)"', gradle, re.M).group(1) + ('-debug' if args.debug_qa else '')
    def source_inputs():
        files = [p for p in (project / 'app/src/main').rglob('*') if p.is_file()]
        files += [project / 'app/build.gradle', Path(__file__).resolve(), browser / 'scripts/build-android.sh']
        if keystore is not None:
            files.append(keystore)
        return {str(p.relative_to(browser)): digest(p) for p in sorted(files)}
    pins = source_inputs()
    manifest = work / 'AndroidManifest.xml'
    staging = stage_manifest(project / 'app/src/main/AndroidManifest.xml', manifest, args.debug_qa, args.qa_application_id)
    for folder in ('generated', 'classes', 'dex', 'tmp'):
        (work / folder).mkdir()
    receipt = {'schema': 'P05_ANDROID_OFFLINE_NATIVE_BUILD_V1', 'state': 'BUILDING',
               'sourceInputsSHA256': pins, 'manifest': staging, 'versionCode': int(version_code),
               'versionName': version_name, 'minSdk': 28, 'targetSdk': 36,
               'SDK': str(sdk), 'JDK': str(java_home), 'buildDirectory': str(work),
               'toolInputsSHA256': {str(p): digest(p) for p in required},
               'signingClass': 'UNSIGNED_QA; no key opened or signing performed' if args.unsigned_qa else 'PUBLIC_TEST_ONLY; not production/Play/publisher identity',
               'unsignedQA': args.unsigned_qa,
               'installed': False, 'launched': False, 'privacyRoutes': 'Unavailable', 'commands': []}
    receipt_path = output / (apk.stem + '.build.json')
    def save():
        receipt_path.write_text(json.dumps(receipt, indent=2) + '\n')
    def run(name, command):
        receipt['stage'] = name
        receipt['commands'].append([str(part) for part in command])
        save()
        result = subprocess.run([str(part) for part in command], text=True, capture_output=True, timeout=120)
        (work / (name + '.stdout')).write_text(result.stdout)
        (work / (name + '.stderr')).write_text(result.stderr)
        receipt[name + 'Exit'] = result.returncode
        save()
        result.check_returncode()
        return result.stdout
    try:
        run('resources', [tools / 'aapt2', 'compile', '--dir', project / 'app/src/main/res', '-o', work / 'resources.zip'])
        run('link', [tools / 'aapt2', 'link', '-o', work / 'base.apk', '-I', platform, '--manifest', manifest,
                     '--java', work / 'generated', '--custom-package', BASE_PACKAGE, '--min-sdk-version', '28',
                     '--target-sdk-version', '36', '--version-code', version_code, '--version-name', version_name, work / 'resources.zip'])
        files = sorted((project / 'app/src/main/java').rglob('*.java')) + sorted((work / 'generated').rglob('*.java'))
        run('javac', [javac, '-J-Xmx512m', '-encoding', 'UTF-8', '-source', '11', '-target', '11', '-cp', platform, '-d', work / 'classes'] + files)
        run('jar', [jar, '-J-Xmx256m', 'cf', work / 'classes.jar', '-C', work / 'classes', '.'])
        run('dex', [java, '-Xmx512m', '-Djava.io.tmpdir=' + str(work / 'tmp'), '-cp', tools / 'lib/d8.jar',
                    'com.android.tools.r8.D8', '--lib', platform, '--min-api', '28', '--output', work / 'dex', work / 'classes.jar'])
        shutil.copyfile(work / 'base.apk', work / 'with-dex.apk')
        with zipfile.ZipFile(work / 'with-dex.apk', 'a', zipfile.ZIP_DEFLATED) as archive:
            for dex in sorted((work / 'dex').glob('*.dex')):
                archive.write(dex, dex.name)
        run('align', [tools / 'zipalign', '-f', '4', work / 'with-dex.apk', work / 'aligned.apk'])
        if args.unsigned_qa:
            shutil.copyfile(work / 'aligned.apk', apk)
            with zipfile.ZipFile(apk) as unsigned:
                if any(name.upper().startswith('META-INF/') and name.upper().endswith(('.RSA', '.DSA', '.EC', '.SF')) for name in unsigned.namelist()):
                    raise ValueError('Unexpected signing material in unsigned QA output')
        else:
            run('sign', [java, '-Xmx256m', '-Djava.io.tmpdir=' + str(work / 'tmp'), '-jar', tools / 'lib/apksigner.jar',
                         'sign', '--ks', keystore, '--ks-key-alias', 'ynxbrowserpreview', '--ks-pass', 'pass:android',
                         '--key-pass', 'pass:android', '--out', apk, work / 'aligned.apk'])
            verification = run('verify', [java, '-Xmx256m', '-jar', tools / 'lib/apksigner.jar', 'verify', '--verbose', '--print-certs', apk])
            cert = re.search(r'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)', verification)
            if cert is None or cert.group(1).lower() != PUBLIC_CERT:
                raise ValueError('APK certificate differs from fixed public Testnet identity')
        badging = run('badging', [tools / 'aapt2', 'dump', 'badging', apk])
        if not re.search(r"^package: name='" + re.escape(staging['applicationId']) + r"'", badging, re.M):
            raise ValueError('Actual APK package differs from staged identity')
        if source_inputs() != pins:
            raise ValueError('Input drift during build; preserve artifact as unqualified')
        receipt.update(state='PACKAGE_VERIFIED_UNSIGNED_NOT_INSTALLED' if args.unsigned_qa else 'PACKAGE_VERIFIED_NOT_INSTALLED', APK=str(apk), APKBytes=apk.stat().st_size,
                       APKSHA256=digest(apk), certificateSHA256=None if args.unsigned_qa else PUBLIC_CERT, sourceInputsUnchanged=True, finishedAt=time.time())
        (output / (apk.name + '.sha256')).write_text(receipt['APKSHA256'] + '  ' + apk.name + '\n')
        save()
        print(json.dumps({'APK': str(apk), 'SHA256': receipt['APKSHA256'], 'receipt': str(receipt_path)}))
    except Exception as error:
        receipt.update(state='FAILED', firstFailure=type(error).__name__ + ': ' + str(error))
        save()
        raise


if __name__ == '__main__':
    main()
