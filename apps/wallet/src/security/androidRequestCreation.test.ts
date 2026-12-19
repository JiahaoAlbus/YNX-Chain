import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const native = new URL("../../android/app/src/withCustody/java/com/ynxweb4/wallet/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, native), "utf8");

test("both native request entries supply the live creation check at the store write boundary", () => {
  const activity = read("ApprovalEnrollmentActivity.kt");
  assert.match(activity, /store\.exportRequest\(selected\.expected\)\s*\{\s*requireRequestDevice\(this, checkNotNull\(store\.issuer\)\)\s*\}/);
  const store = read("EnrollmentStore.kt");
  const start = store.indexOf("fun exportRequest(");
  const body = store.slice(start, store.indexOf("fun inspectHistoricalReply", start));
  assert.match(body, /requireCreationDevice: \(\) -> Unit\): ByteArray = synchronized\(guard\)/);
  const copyReturn = body.indexOf("return@synchronized bytes");
  const noOriginal = body.indexOf("check(!present(request) && !present(reply))");
  const gate = body.indexOf("requireCreationDevice()");
  const nonce = body.indexOf("SecureRandom()");
  const reserve = body.indexOf("reserve(request,");
  assert.ok(copyReturn >= 0 && copyReturn < noOriginal && noOriginal < gate && gate < nonce && nonce < reserve,
    "only a new request rechecks the live device, before nonce generation and exclusive reservation");
});

test("retained original inquiry stays independent of enrollment and exposes only its checked projection", () => {
  const store = read("EnrollmentStore.kt");
  const start = store.indexOf("fun originalInquiry()");
  const body = store.slice(start, store.indexOf("fun exportRequest(", start));
  assert.match(body, /originalRequest\(true\)/);
  assert.match(body, /\.inquiry\(\)/);
  assert.match(body, /check\(originalRequest\(true\)\.contentEquals\(bytes\)\)/);
  assert.doesNotMatch(body, /requireRequestDevice|requireCreationDevice|reserve\(|keyStore\(/);
});

test("unconfigured upgrades observe only fixed owner-held file metadata, without issuer or key access",()=>{
  const store=read("EnrollmentStore.kt");
  const start=store.indexOf("fun recordPresence(");
  const body=store.slice(start,store.indexOf("fun open(ctx:",start));
  assert.match(body,/synchronized\(guard\)/);
  assert.match(body,/enrollmentRecordsPresence/);
  assert.match(body,/Os\.lstat/);
  assert.match(body,/st_uid == ctx\.applicationInfo\.uid/);
  assert.match(body,/S_ISREG/);
  assert.match(body,/st_nlink == 1L/);
  assert.match(body,/e\.errno != OsConstants\.ENOENT/);
  assert.doesNotMatch(body,/keyStore\(|inputStream\(|openInputStream|readAllBytes|reserve\(|Os\.open|Os\.write|\.delete\(/);
  assert.match(read("ApprovalReadiness.kt"),/putString\("enrollmentRecords", EnrollmentStore\.recordPresence\(host\)\)/);
});

test("hardware generation rechecks the actual signed level and live device before each irreversible boundary", () => {
  const activity = read("ApprovalEnrollmentActivity.kt");
  const method = activity.slice(activity.indexOf("private fun prepare(ticket:"));
  const fresh = method.slice(method.indexOf("if (!existing)"), method.indexOf("val original = checkNotNull(store.selection())"));
  assert.match(fresh, /EnrollmentGeneration\(ticket, store\.issuer, foreground, ::now, ::supported\)\s*\{\s*requireRequestDevice\(this, it\)/);
  const first = fresh.indexOf("generation.requireCurrent()");
  const init = fresh.indexOf("generator.initialize(");
  const claim = fresh.indexOf("store.reserveGeneration(ticket, envelope, generation::requireCurrent)");
  const noAlias = fresh.indexOf("check(!ks.containsAlias(ALIAS))", claim);
  const gate = fresh.indexOf("generation.requireCurrent()", noAlias);
  const create = fresh.indexOf("generator.generateKeyPair()");
  assert.ok(first >= 0 && first < init && init < claim && claim < noAlias && noAlias < gate && gate < create);
  assert.ok(fresh.indexOf("generation.requireCurrent()", create) > create);
  assert.equal(method.match(/generateKeyPair\(\)/g)?.length, 1);
  assert.doesNotMatch(method.slice(method.indexOf("val original = checkNotNull(store.selection())")), /requireRequestDevice|reserveGeneration|generateKeyPair/);
  const store = read("EnrollmentStore.kt");
  const reserve = store.slice(store.indexOf("fun reserveGeneration("));
  assert.match(reserve, /requireCurrent\(\)\s*reserve\(challenge, bytes\)/);
  assert.match(reserve, /requireCurrent\(\)\s*reserve\(claim, digest\(ticket.value\)\)/);
  assert.doesNotMatch(reserve, /\.delete|\.rename|\.remove/);
});
