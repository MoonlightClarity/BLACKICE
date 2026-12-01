import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('workflow manager describes explicit runs and ongoing Goals without changing run controls',async()=>{
 const source=await readFile(new URL('../public/next/workspaces/workflow-execution.mjs',import.meta.url),'utf8');
 assert.match(source,/Build reusable multi-agent workflows and run them when needed\. Use Goals in chat for ongoing work\./);
 assert.match(source,/id="next-workflow-start">Run workflow/);
});
