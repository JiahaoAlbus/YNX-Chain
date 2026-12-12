import {writeFileSync} from 'node:fs';
import {resolve,isAbsolute} from 'node:path';

const output=process.argv[2];
if(!output||!isAbsolute(output))throw Error('Absolute private overlay path required');
const virtual=resolve('internal/cloud/p04_mobile_cli_multipart_overlay_test.go');
const fixture=resolve('apps/cloud/mobile/tests/multipart-cli-original-http.gotest');
const approvalVirtual=resolve('internal/cloud/p04_mobile_share_approval_overlay_test.go');
const approvalFixture=resolve('apps/cloud/mobile/tests/share-approval-http.gotest');
const sharedVirtual=resolve('internal/cloud/p04_mobile_shared_files_overlay_test.go');
const sharedFixture=resolve('apps/cloud/mobile/tests/shared-files-http.gotest');
const pngVirtual=resolve('internal/cloud/p04_mobile_png_preview_overlay_test.go');
const pngFixture=resolve('apps/cloud/mobile/tests/png-preview-http.gotest');
writeFileSync(output,JSON.stringify({Replace:{[virtual]:fixture,[pngVirtual]:pngFixture,[sharedVirtual]:sharedFixture,[approvalVirtual]:approvalFixture}})+'\n',{flag:'wx',mode:0o600});
