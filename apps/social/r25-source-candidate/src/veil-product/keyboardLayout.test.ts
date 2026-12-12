import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { en, productCopy } from './copy';
import { decodeSnapshotReply } from './productBoundary';
const source=readFileSync(new URL('../VeilSocialApp.tsx',import.meta.url),'utf8');
const theme=readFileSync(new URL('./theme.ts',import.meta.url),'utf8');
test('context status is inside bounded Friends/Moments scroll, not fixed over workspace (source control)',()=>{
 assert.doesNotMatch(source,/section !== 'chats' && section !== 'settings'/);
 assert.match(source,/const contactDirectory = <View style=\{styles.directoryContent\}>\s*\{connectionNotice\}/);
 assert.match(source,/<ScrollView key="friends" style=\{styles.pane\} keyboardShouldPersistTaps="handled"[^>]*>\{contactDirectory\}<\/ScrollView>/);
 assert.match(source,/const momentFeed = <ScrollView key="moments" style=\{styles.pane\}[^>]*keyboardShouldPersistTaps="handled">\s*\{connectionNotice\}/);
 assert.match(source,/section === 'friends' \? contactDirectory/);
 assert.match(source,/keyboardDidShow/);assert.match(source,/shown.remove\(\); hidden.remove\(\)/);
 assert.match(source,/!wide && !!ready && !keyboardVisible[^\n]*&& nav\(true\)/);
 assert.match(theme,/composerInput: \{[^\n]*maxHeight: 160/);
});
test('language controls precede long settings body and preserve visible top anchor (source control)',()=>{
 const menu=source.slice(source.indexOf('const settingsMenuContent'),source.indexOf('const settings ='));
 assert.ok(menu.indexOf("['appearance','language']")>=0);
 assert.ok(menu.indexOf("['appearance','language']")<menu.indexOf("['devices','account'"));
 assert.match(source,/languageAnchorPending.current = true; changeLocale\(value\); settingsScroll.current\?\.scrollTo\(\{ y: 0, animated: false \}\)/);
 assert.match(source,/onContentSizeChange=\{\(\) => \{if \(languageAnchorPending.current\) \{settingsScroll.current\?\.scrollTo\(\{y: 0, animated: false\}\)/);
 assert.notEqual(en.unavailable,'UNAVAILABLE');assert.notEqual(productCopy('zh', 'unavailable'),'UNAVAILABLE');
});
test('unavailable authorized projection remains unavailable, not empty authorized model',()=>{
 const context={callId:1,epoch:1,action:'readSnapshot' as const,accountViewRef:null,viewRevision:null};
 const result=decodeSnapshotReply({context,snapshot:{kind:'UNAVAILABLE',gaps:['AUTHORIZED_PRODUCT_PROJECTION_UNAVAILABLE']}},context);
 assert.equal(result.kind,'UNAVAILABLE');
 assert.match(source,/selectedAudience = ready\?\.audiences.find\(item => item.id === audienceId\)/);
 assert.match(source,/!selectedAudience \|\| !momentBody.trim\(\)/);
 assert.match(source,/blocked\('sendMessage'\)/);
});
