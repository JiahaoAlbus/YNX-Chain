#!/usr/bin/env python3
"""Compile actual extracted Kotlin methods with PUBLIC host boundaries, not a Source/device test."""
import argparse, pathlib, subprocess, tempfile, hashlib, json
p=argparse.ArgumentParser()
for name in ('source-root','manifest','json-jar','kotlinc','java','output-root'):p.add_argument('--'+name,required=True,type=pathlib.Path)
a=p.parse_args();root=a.source_root.resolve(strict=True);out=pathlib.Path(tempfile.mkdtemp(prefix='reply-read-',dir=a.output_root.resolve(strict=True)))
source=root/'modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilNativeMessageBusiness.kt'
manifest=a.manifest.resolve(strict=True);data=json.loads(manifest.read_text());assert pathlib.Path(data['root']).resolve()==root
h=lambda x:hashlib.sha256(x.read_bytes()).hexdigest()
for path in [source,pathlib.Path(__file__).resolve()]:
 rel=str(path.relative_to(root));rows=[x for x in data['files'] if x['path']==rel];assert len(rows)==1 and h(path)==rows[0]['sha256'] and path.stat().st_size==rows[0]['bytes']
source_hash=h(source);manifest_hash=h(manifest);json_hash=h(a.json_jar);text=source.read_text()
def part(begin,end):return text[text.index(begin):text.index(end,text.index(begin))]
method=part('    private fun draftResult(', '    override fun saveProtectedDraft(').replace('    override fun loadProtectedDraft(', '    fun loadProtectedDraft(')
reply=part('    private fun replyTarget(', '    override fun selectAttachment(')
pre='''import org.json.JSONObject
class Identity(val accountViewRef:String="public-account")
class Route(val id:String="room-a")
enum class RecordAccess {READ,WRITE}
class Records(var saved:JSONObject,var target:JSONObject?=null,var problem:Throwable?=null) {fun operation(id:String):JSONObject? {problem?.let{throw it};return target}}
class Store(val records:Records) {var writes=0; fun <T> transaction(access:RecordAccess, body:(Records)->T):T {check(access==RecordAccess.READ);return body(records)}}
object VeilAttachmentPickerOriginals {fun unresolved(r:Records,a:String,c:String)=emptyList<String>();fun indexPresent(r:Records,a:String)=true}
class Control(val records:Records) {val store=Store(records);var currentFailure:Throwable?=null;fun identity()=Identity();fun routes()=listOf(Route());fun ref(s:String){};fun state(r:Records,w:Identity)=r.saved;fun drafts(s:JSONObject)=s.getJSONObject("drafts");fun record(r:Records,id:String,w:Identity)=checkNotNull(r.target);fun current(){currentFailure?.let{throw it}}
'''
post='''
}
fun main(){val row=JSONObject().put("revision",1).put("body","PUBLIC retained").put("replyToMessageId","reply-a");val state=JSONObject().put("revision",1).put("active","room-a").put("drafts",JSONObject().put("room-a",row));val r=Records(state);val c=Control(r);val cmd=mapOf<String,Any?>("type" to "loadDraft","viewRevision" to "1","conversationId" to "room-a");val ctx=mapOf<String,Any?>("accountViewRef" to "public-account","viewRevision" to "1");val original=state.toString();fun target(status:String)=JSONObject().put("type","message").put("logicalId","reply-a").put("conversationId","room-a").put("status",status)
for(t in listOf<JSONObject?>(null,target("UNKNOWN"))){r.target=t;val value=c.loadProtectedDraft(cmd,ctx);check(value["code"]=="REVIEW_REQUIRED" && value["field"]=="replyToMessageId");check(state.toString()==original && c.store.writes==0)}
r.target=target("CLOSED");val good=c.loadProtectedDraft(cmd,ctx);check(good["body"]=="PUBLIC retained" && good["replyToMessageId"]=="reply-a")
val first=IllegalStateException("PUBLIC read first");r.problem=first;check(runCatching{c.loadProtectedDraft(cmd,ctx)}.exceptionOrNull()===first);r.problem=null
val current=IllegalStateException("PUBLIC current first");c.currentFailure=current;check(runCatching{c.loadProtectedDraft(cmd,ctx)}.exceptionOrNull()===current);check(state.toString()==original && c.store.writes==0)
println("PASS 5 actual extracted READ-method controls; PUBLIC stubs, no Source authorization")}
'''
kt=out/'ReplyReadControl.kt';kt.write_text(pre+method+reply+post);jar=out/'control.jar'
with (out/'compile.log').open('w') as f:r=subprocess.run(['bash',str(a.kotlinc),str(kt),'-classpath',str(a.json_jar),'-jvm-target','17','-include-runtime','-d',str(jar)],stdout=f,stderr=subprocess.STDOUT)
if r.returncode:raise SystemExit('compile failed: '+str(out/'compile.log'))
with (out/'control.log').open('w') as f:r=subprocess.run([str(a.java),'-cp',str(jar)+':'+str(a.json_jar),'ReplyReadControlKt'],stdout=f,stderr=subprocess.STDOUT)
if r.returncode:raise SystemExit('control failed: '+str(out/'control.log'))
assert h(source)==source_hash and h(manifest)==manifest_hash and h(a.json_jar)==json_hash
(out/'RESULT.json').write_text(json.dumps({'manifestSha256':manifest_hash,'sourceSha256':source_hash,'extractedSha256':h(kt),'jsonJarSha256':json_hash,'note':'Actual method slices and PUBLIC stubs; not full native module, Source or device validation'},indent=2)+'\n');print((out/'control.log').read_text().strip());print('result',out/'RESULT.json')
