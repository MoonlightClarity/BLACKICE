import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createSkillsCatalog} from '../lib/skills-catalog.mjs';
import {createRetrievalToolHandler} from '../lib/retrieval-tools.mjs';
import {discoverTaskSkills,projectTaskSkillDiscovery} from '../lib/task-skill-discovery.mjs';

const id='library-github-contribution';
const payload=result=>JSON.parse(result.contentItems.find(item=>item.type==='inputText').text);

test('GitHub contribution discovery covers delegated PR work and the authenticated continuation',async()=>{
 const catalog=createSkillsCatalog(),metadata=await catalog.taskMetadata();
 for(const request of [
  'Find an outside GitHub repository, make a useful fix, and submit a pull request.',
  'Publish the prepared GitHub PR now that CLI authentication is available.',
  'Continue the GitHub contribution: inspect the fork, push the branch and create the pull request.',
  'Check GitHub CLI sign-in and resume publishing the existing branch.',
 ]){
  const found=projectTaskSkillDiscovery(discoverTaskSkills(request,metadata));
  assert.ok(found.some(item=>item.id===id),request);
  assert.ok(found.every(item=>!Object.hasOwn(item,'content')),'discovery is metadata, not a false load receipt');
 }
 const unrelated=projectTaskSkillDiscovery(discoverTaskSkills('Plan irrigation for my garden plants.',metadata));
 assert.ok(!unrelated.some(item=>item.id===id));
 await catalog.close();
});

test('GitHub skill read delivers the exact current packaged method through the runtime handler',async()=>{
 const invoke=createRetrievalToolHandler({cwd:process.cwd()});
 const found=payload(await invoke({name:'relay_skills',arguments:{action:'search',query:'github contribution'}}));
 assert.equal(found.entries[0]?.id,id);
 assert.ok(found.entries.every(entry=>!Object.hasOwn(entry,'content')));
 const selected=payload(await invoke({name:'relay_skills',arguments:{action:'read',id}})).entry;
 assert.equal(selected.content,await readFile(new URL('../lib/skill-library/github-contribution.md',import.meta.url),'utf8'));
 assert.equal(selected.provenance.revision,'github-contribution-20261130');
 assert.equal(selected.source,'bundled');
});

test('owner GitHub method edits and deletion retain precedence over the shipped guide',async t=>{
 const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-github-method-'));
 const catalog=createSkillsCatalog({dataDir});
 t.after(async()=>{await catalog.close();await rm(dataDir,{recursive:true,force:true,maxRetries:4,retryDelay:50});});
 const original=await catalog.detail({id});
 const content='# My GitHub Contribution\n\nUse when publishing GitHub pull requests. Preserve my repository-specific draft-only rule.\n';
 const edited=await catalog.save({id,value:{expectedRevision:original.revision,content}});
 const invoke=createRetrievalToolHandler({cwd:process.cwd(),skillsCatalog:catalog});
 const selected=payload(await invoke({name:'relay_skills',arguments:{action:'read',id}})).entry;
 assert.equal(selected.content,content);assert.equal(selected.source,'user');assert.equal(selected.revision,edited.revision);
 await catalog.delete({id,value:{expectedRevision:edited.revision}});
 await assert.rejects(()=>catalog.detail({id}),{status:404});
 const found=projectTaskSkillDiscovery(discoverTaskSkills('Create a GitHub pull request.',await catalog.taskMetadata()));
 assert.ok(!found.some(item=>item.id===id),'deleted owner method is not resurrected by packaged metadata');
});
