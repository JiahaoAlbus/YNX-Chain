// Read-only forensic summary of an interrupted original preflight. This
// never replaces REVIEW-INDEX.json and never creates a new operation.
import {review} from './review.mjs';
if(import.meta.main)review(process.argv[2],process.argv.slice(3),{interrupted:true})
.then(text=>process.stdout.write(text)).catch(e=>{
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'REVIEW_REJECTED',admitted:false}));
  process.exitCode=1;
});
