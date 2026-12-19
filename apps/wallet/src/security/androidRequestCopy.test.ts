import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const read=(name:string)=>readFileSync(new URL(
  "../../android/app/src/withCustody/java/com/ynxweb4/wallet/"+name+".kt", import.meta.url),"utf8");
const activity=read("ApprovalEnrollmentActivity"),store=read("EnrollmentStore");
const forbidden=/keyStore\(|retainReply\(|exportRequest\(|reserve\(|\.write\(|openOutputStream|takePersistableUriPermission|generateKeyPair\(/;

test("request copy belongs to a retained inquiry, never the first-launch or challenge route",()=>{
  assert.match(activity,/val canInquire = !requestOnly && .*store\.hasRequestRecord\(\)/);
  assert.match(activity,/store\.originalInquiry\(\)[^]*choose\(CHECK_REQUEST, request = original\)/);
  assert.match(activity,/check\(!requestOnly \|\| code == SAVE_REQUEST\)/);
  assert.match(activity,/if \(requestOnly && code != SAVE_REQUEST\) \{ show\(conflict\); return \}/);
  const body=activity.slice(activity.indexOf("if (code == CHECK_REQUEST ||"),activity.indexOf("val target = data?.data?.takeIf"));
  assert.match(body,/original == null[^]*result != RESULT_OK[^]*target\.scheme != "content"/);
  assert.match(body,/button\(action,[^]*store\.checkRequestCopy\(target, original, signal\) \{ active && epoch == start \}/);
  assert.match(body,/copyCheck === signal && !signal\.isCanceled && active && epoch == start && hasWindowFocus\(\)/);
  assert.match(body,/if \(matches && current\)/);
  assert.doesNotMatch(body,forbidden);
  assert.match(activity,/override fun onPause\(\)[^]*epoch\+\+\s*copyCheck\?\.cancel\(\)/);
});

test("check stays on the same release, app-owned request and Android internal-storage document",()=>{
  const source=store.slice(store.indexOf("private fun requestIdentity"),store.indexOf("fun exportRequest("));
  assert.match(source,/requirePackage\(ctx\)[^]*android\.os\.Process\.myUid\(\)[^]*installation\(ctx\) == Installation\(version, signer\)/);
  assert.match(source,/st_nlink == 1L[^]*EnrollmentRequest\.MAX_REQUEST/);
  assert.match(source,/OsConstants\.O_NOFOLLOW[^]*checkRequest\(bytes, version, signer, original = true\)/);
  assert.match(source,/expected\.same\(Os\.fstat\(fd\)\) && expected\.same\(requestIdentity\(\)\)/);
  const comparison=store.slice(store.indexOf("fun checkRequestCopy("),store.indexOf("fun reserveGeneration("));
  assert.match(comparison,/expected\.original\.compareCopy[^]*readForComparison\(expected\.file\)/);
  assert.match(comparison,/requirePrimaryDocument\(id\)[^]*DocumentsContract\.buildDocumentUri\(authority, id\)/);
  assert.match(comparison,/com\.android\.externalstorage"[^]*ApplicationInfo\.FLAG_SYSTEM/);
  assert.match(comparison,/openFileDescriptor\(uri, "r", cancel\)/);
  assert.match(comparison,/before\.same\(Os\.fstat\(fd\)\)[^]*open\(\)\.use \{ second/);
  assert.doesNotMatch(source+comparison,forbidden);
});
