import { createHash } from 'node:crypto';

// Applies only to the exact producer-reviewed node-pty source. No generated
// binary is trusted until a Windows producer builds and binds it separately.
export const CONPTY_SOURCE_SHA256 = 'd502cce570552c7a1bea373c7672975eeb330c3025dd151cf9c180ca2a1becc2';
export const CONPTY_BINDING_SHA256 = '60087f9bc86f372a5ad49d15d7854140c29fac959aaa1fb2c8ffd0dc021595dd';
export function transformConptyBuildConfig(source) {
  if (createHash('sha256').update(source).digest('hex') !== CONPTY_BINDING_SHA256) throw Error('The retained ConPTY build configuration changed.');
  const anchor = "            '-lshlwapi'"; if (source.split(anchor).length !== 2) throw Error('The retained ConPTY build contract changed.');
  return source.replace(anchor, "            '-lshlwapi',\n            '-ladvapi32'");
}
const helper = String.raw`
// YNX: no target instructions run until the owned worker and its suspended
// child have the same AppContainer identity and neither is inside a Job.
static bool ynx_same_isolated_token(HANDLE child) {
  BOOL parentJob = FALSE, childJob = FALSE;
  if (!IsProcessInJob(GetCurrentProcess(), nullptr, &parentJob) ||
      !IsProcessInJob(child, nullptr, &childJob) || parentJob || childJob) return false;
  HANDLE parentToken = nullptr, childToken = nullptr;
  bool valid = false;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &parentToken)) return false;
  if (OpenProcessToken(child, TOKEN_QUERY, &childToken)) {
    DWORD parentContainer = 0, childContainer = 0, length = 0;
    if (GetTokenInformation(parentToken, TokenIsAppContainer, &parentContainer, sizeof(parentContainer), &length) &&
        GetTokenInformation(childToken, TokenIsAppContainer, &childContainer, sizeof(childContainer), &length) &&
        parentContainer == 1 && childContainer == 1) {
      DWORD parentSize = 0, childSize = 0;
      GetTokenInformation(parentToken, TokenAppContainerSid, nullptr, 0, &parentSize);
      GetTokenInformation(childToken, TokenAppContainerSid, nullptr, 0, &childSize);
      if (parentSize > sizeof(TOKEN_APPCONTAINER_INFORMATION) && parentSize <= 65536 &&
          childSize > sizeof(TOKEN_APPCONTAINER_INFORMATION) && childSize <= 65536) {
        try {
          std::vector<BYTE> parentBytes(parentSize), childBytes(childSize);
          if (GetTokenInformation(parentToken, TokenAppContainerSid, parentBytes.data(), parentSize, &length) &&
              GetTokenInformation(childToken, TokenAppContainerSid, childBytes.data(), childSize, &length)) {
            auto parentInfo = reinterpret_cast<TOKEN_APPCONTAINER_INFORMATION*>(parentBytes.data());
            auto childInfo = reinterpret_cast<TOKEN_APPCONTAINER_INFORMATION*>(childBytes.data());
            valid = parentInfo->TokenAppContainer && childInfo->TokenAppContainer &&
                    EqualSid(parentInfo->TokenAppContainer, childInfo->TokenAppContainer);
          }
        } catch (...) { valid = false; }
      }
    }
    CloseHandle(childToken);
  }
  CloseHandle(parentToken);
  return valid;
}

`;
const guard = String.raw`
  if (!ynx_same_isolated_token(piClient.hProcess)) {
    TerminateProcess(piClient.hProcess, ERROR_ACCESS_DENIED);
    WaitForSingleObject(piClient.hProcess, 5000);
    CloseHandle(piClient.hThread);
    CloseHandle(piClient.hProcess);
    SetLastError(ERROR_ACCESS_DENIED);
    throw errorWithCode(info, "Original target isolation was not proven");
  }
  DWORD previousSuspendCount = ResumeThread(piClient.hThread);
  if (previousSuspendCount != 1) {
    DWORD resumeError = previousSuspendCount == static_cast<DWORD>(-1) ? GetLastError() : ERROR_INVALID_STATE;
    TerminateProcess(piClient.hProcess, ERROR_ACCESS_DENIED);
    WaitForSingleObject(piClient.hProcess, 5000);
    CloseHandle(piClient.hThread);
    CloseHandle(piClient.hProcess);
    SetLastError(resumeError);
    throw errorWithCode(info, "Original target could not resume");
  }

`;
export function transformConptyIsolation(source) {
  if (createHash('sha256').update(source).digest('hex') !== CONPTY_SOURCE_SHA256) throw Error('The retained ConPTY native source changed.');
  const anchor = 'static Napi::Value PtyConnect(const Napi::CallbackInfo& info) {';
  const platform = '#define _WIN32_WINNT 0x600';
  const flags = 'EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT, // dwCreationFlags';
  const marker = '  if (!fSuccess) {\n    throw errorWithCode(info, "Cannot create process");\n  }\n\n  HANDLE hLibrary = LoadConptyDll(info, useConptyDll);';
  for (const item of [anchor, platform, flags, marker]) if (source.split(item).length !== 2) throw Error('The retained ConPTY native contract changed.');
  return source.replace(platform, '#define _WIN32_WINNT 0x0A00').replace(anchor, helper + anchor).replace(flags, 'EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED, // dwCreationFlags').replace(marker, marker.replace('  HANDLE hLibrary', guard + '  HANDLE hLibrary'));
}
