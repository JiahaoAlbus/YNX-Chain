import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const tests = join(root, 'test/android-review-actor')
const { JAVA_HOME: java, ANDROID_NDK_HOME: ndk } = process.env
if (!java || !ndk) throw Error('Set JAVA_HOME and ANDROID_NDK_HOME to the local JDK and Android NDK')
const host = ({ darwin: 'darwin-x86_64', linux: 'linux-x86_64' })[process.platform]
if (!host) throw Error('Requires a Darwin or Linux NDK toolchain')
const work = mkdtempSync(join(tmpdir(), 'ynx-review-actor-'))
const run = (command, args) => execFileSync(command, args, { cwd: work, stdio: 'inherit', timeout: 30_000 })
try {
  run(join(java, 'bin/javac'), ['-d', work, join(tests, 'NativeSelectedApproval.java')])
  // Use the NDK JNI interface without globally replacing the host C/C++ headers.
  const headers = join(ndk, 'toolchains/llvm/prebuilt', host, 'sysroot/usr/include')
  const vm = join(java, 'lib/server')
  run('clang++', ['-std=c++17', '-pthread', '-Wall', '-Wextra', '-Werror',
    '-include', join(headers, 'jni.h'), '-idirafter', headers, '-I', join(root, 'native'),
    join(tests, 'actor.cpp'), join(root, 'android/src/main/cpp/AndroidReview.cpp'),
    join(root, 'native/NativeAccountPicker.cpp'),
    '-L', vm, '-ljvm', '-Wl,-rpath,' + vm, '-o', 'check'])
  run(join(work, 'check'), [work])
} finally {
  rmSync(work, { recursive: true, force: true })
}
