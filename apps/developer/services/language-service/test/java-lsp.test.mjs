import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { resolveExecutable } from "../../workspace-agent/src/sandbox.mjs";
import { runJavaLanguageRequest } from "../src/java-lsp.mjs";

const jdtls = await resolveExecutable(["jdtls"]);
const eclipseProject = {
  "java-project/.project": "<?xml version=\"1.0\" encoding=\"UTF-8\"?><projectDescription><name>ynx-java</name><buildSpec><buildCommand><name>org.eclipse.jdt.core.javabuilder</name><arguments/></buildCommand></buildSpec><natures><nature>org.eclipse.jdt.core.javanature</nature></natures></projectDescription>\n",
  "java-project/.classpath": "<?xml version=\"1.0\" encoding=\"UTF-8\"?><classpath><classpathentry kind=\"src\" path=\"src\"/><classpathentry kind=\"con\" path=\"org.eclipse.jdt.launching.JRE_CONTAINER\"/><classpathentry kind=\"output\" path=\"/.ynx-build/java-lsp-bin\"/></classpath>\n",
};

for (const scenario of ["empty", "provisional"]) test(`Java diagnostics accept ${scenario} publication`, async () => {
  const source = `let b=Buffer.alloc(0);const send=m=>{const r=JSON.stringify(m);process.stdout.write('Content-Length: '+Buffer.byteLength(r)+'\\r\\n\\r\\n'+r)};process.stdin.on('data',c=>{b=Buffer.concat([b,c]);for(;;){const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return;const n=Number(/Content-Length:\\s*(\\d+)/i.exec(b.subarray(0,i).toString())[1]);if(b.length<i+4+n)return;const m=JSON.parse(b.subarray(i+4,i+4+n));b=b.subarray(i+4+n);if(m.id!==undefined)send({jsonrpc:'2.0',id:m.id,result:m.method==='initialize'?{capabilities:{}}:null});if(m.method==='textDocument/didOpen'){const uri=m.params.textDocument.uri;if(${scenario === "provisional"})send({jsonrpc:'2.0',method:'textDocument/publishDiagnostics',params:{uri,diagnostics:[{code:'16',message:'initializing'}]}});send({jsonrpc:'2.0',method:'textDocument/publishDiagnostics',params:{uri,diagnostics:${scenario === "empty" ? "[]" : "[{code:'100',message:'actual problem'}]"}}});}if(m.method==='exit')process.exit(0);}});`;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(Error("diagnostics did not settle")), 3500); let child;
  try {
    const result = await runJavaLanguageRequest({ files: { "Main.java": "class Main {}" }, activePath: "Main.java", operation: "diagnostics" }, {
      signal: controller.signal, processFactory: async () => {
        child = spawn(process.execPath, ["-e", source], { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
        return { child, visibleRoot: "/fixture", executable: process.execPath, sandbox: { kind: "fixture" } };
      },
    });
    assert.deepEqual(result.result.map(item => item.code), scenario === "empty" ? [] : ["100"]);
    assert.equal(result.workspaceRootUri, "file:///fixture");
    assert.ok(child.exitCode !== null || child.signalCode !== null);
  } finally { clearTimeout(timer); }
});

test("Eclipse JDT LS provides real Java editing intelligence and diagnostics", { skip: !jdtls }, async () => {
  const files = {
    "src/Main.java": "package dev.ynx; final class Main { static int add(int left,int right){return left+right;} public static void main(String[] args){ int value=ad; } }\n",
  };
  const completion = await runJavaLanguageRequest({ files, activePath: "src/Main.java", operation: "completion", position: { line: 0, character: 143 } }),
    items = Array.isArray(completion.result) ? completion.result : completion.result?.items || [];
  assert.equal(completion.language, "java");
  assert.equal(completion.sandbox.network, false);
  assert.ok(items.some((item) => String(item.label).startsWith("add")), JSON.stringify(items.slice(0, 8)));
  const valid = { "src/Main.java": "package dev.ynx; final class Main { static int add(int left,int right){return left+right;} public static void main(String[] args){ int value=add(1,2); } }\n" },
    definition = await runJavaLanguageRequest({ files: valid, activePath: "src/Main.java", operation: "definition", position: { line: 0, character: 143 } });
  assert.ok(Array.isArray(definition.result) ? definition.result.length > 0 : Boolean(definition.result));
  const symbolPosition = { line: 0, character: valid["src/Main.java"].lastIndexOf("add") + 1 },
    references = await runJavaLanguageRequest({ files: valid, activePath: "src/Main.java", operation: "references", position: symbolPosition });
  assert.ok(references.result.length >= 2);
  const rename = await runJavaLanguageRequest({ files: valid, activePath: "src/Main.java", operation: "rename", position: symbolPosition, newName: "sum" });
  assert.ok(Object.values(rename.result.changes || {}).flat().some((edit) => edit.newText.includes("sum")));
  const format = await runJavaLanguageRequest({ files: valid, activePath: "src/Main.java", operation: "format" });
  assert.ok(format.result.some((edit) => edit.newText.includes("\n")));
  const symbols = await runJavaLanguageRequest({ files: valid, activePath: "src/Main.java", operation: "documentSymbols" });
  assert.ok(JSON.stringify(symbols.result).includes('"name":"add(int, int)"'));
  const invalid = { ...eclipseProject, "java-project/src/dev/ynx/Main.java": "package dev.ynx; final class Main { public static void main(String[] args){ int value=missingSymbol; } }\n" },
    diagnostics = await runJavaLanguageRequest({ files: invalid, activePath: "java-project/src/dev/ynx/Main.java", operation: "diagnostics" });
  assert.ok(diagnostics.result.some((item) => String(item.message).includes("missingSymbol")), JSON.stringify(diagnostics.result));
});
