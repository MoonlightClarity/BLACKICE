import {renderInstructionAudit} from './instruction-audit.mjs';
const esc=value=>String(value??'');
const nice=(el,tag,value='',className='')=>{
 const node=el.ownerDocument.createElement(tag);node.textContent=esc(value);if(className)node.className=className;el.append(node);return node;
};
const enc=value=>encodeURIComponent(value);

const RUNTIME_SKILL_PAGE_SIZE=200;
const RUNTIME_ROWS_PER_PAGE=50;
const sourceLabel=item=>item.createdBy==='agent'?'Agent-created (local)':(item.ownerCreated||item.createdBy==='user')?'User-created (local)':item.catalog==='installed'?(item.source==='user'?'Owner edit · Installed library':'Installed library'):(item.source==='user'?'Owner edit · Bundled':item.source||'');
function coreDeliveryStatus(layer,source){
 const unknown={state:'unknown',text:'Unknown — current instruction delivery is unverified. Refresh to check the saved source and layer configuration.'};
 if(!layer||typeof source?.content!=='string'||!Number.isSafeInteger(source.revision)||
  typeof source.hash!=='string'||!source.hash||typeof layer.text!=='string'||
  layer.defaultText!==source.content||
  layer.sourceRevision!==undefined&&layer.sourceRevision!==source.revision||
  layer.sourceHash!==undefined&&layer.sourceHash!==source.hash)return unknown;
 if(layer.enabled===false&&layer.mode==='disabled'&&layer.text===''&&typeof layer.inactiveText==='string')
  return{state:'disabled',text:'Disabled — these Instructions are not sent to the model.'+
   (layer.inactiveText===source.content?' The retained text matches the current saved Instructions.':
    ' Enabling this layer would use retained replacement text that differs from the current saved Instructions.')};
 if(layer.enabled===true&&layer.mode==='replacement')
  return{state:'replaced',text:'Replaced — this layer uses an explicit replacement that '+
   (layer.text===source.content?'matches':'differs from')+' the current saved Instructions.'+
   (layer.text.trim()?'':' The replacement is empty; no instruction text is sent.')};
 if(layer.enabled===true&&layer.mode==='default'&&layer.text===source.content)
  return{state:'active',text:source.content.trim()?'Active — this layer uses the current saved Instructions.':
   'Active — the current saved source is empty; no instruction text is sent.'};
 return unknown;
}

export async function readRuntimeSkillPages(api,{source='all',isCurrent=()=>true}={}){
 const entries=[],ids=new Set();let offset=0,first;
 for(;;){
  const params=new URLSearchParams();
  if(source!=='all')params.set('source',source);
  if(offset){params.set('offset',String(offset));params.set('limit',String(RUNTIME_SKILL_PAGE_SIZE));}
  const page=await api('/api/skills'+(params.size?'?'+params.toString():''),'GET');
  if(!isCurrent())return null;
  if(!page||!Array.isArray(page.entries))throw Error('The skill catalog returned an invalid page.');
  if(!first)first=page;
  else if(page.catalogVersion!==first.catalogVersion||page.totalMatches!==first.totalMatches)
   throw Error('The skill catalog changed while loading. Refresh to load its current version.');
  if(page.totalMatches!==undefined&&(!Number.isSafeInteger(page.totalMatches)||page.totalMatches<0))
   throw Error('The skill catalog returned an invalid total.');
  for(const row of page.entries){
   if(!row||typeof row.id!=='string'||ids.has(row.id))
    throw Error('The skill catalog returned overlapping or invalid pages. Refresh to reload it.');
   ids.add(row.id);entries.push(row);
  }
  const next=page.nextOffset??null;
  if(next===null){
   if(page.truncated===true||page.totalMatches!==undefined&&entries.length!==page.totalMatches)
    throw Error('The skill catalog stopped before all matching skills were loaded.');
   return {...first,entries,nextOffset:null,truncated:false};
  }
  if(!Number.isSafeInteger(next)||next<=offset||next!==offset+page.entries.length)
   throw Error('The skill catalog returned an invalid continuation.');
  offset=next;
 }
}

const key=(kind,id)=>kind+':'+id;
const GROUPS=[
 ['system','System instructions'],
 ['planning','Planning & routing'],
 ['execution','Execution & browser'],
 ['tool','Internal tools'],
 ['skill','Skills & methods'],
 ['deleted','Deleted skills']
];
const ROOT=id=>'runtime:'+id;
const SKILL_GROUPS=new Map([
 ['browser','Browser & automation'],
 ['data','Data & spreadsheets'],
 ['documents','Documents'],['textbook','Documents'],
 ['methods','General methods'],['first-principles','General methods'],['reasoning','General methods'],
 ['analysis','General methods'],['assumptions','General methods'],['debugging','General methods'],
 ['verification','General methods'],['delegation','General methods'],['funnel','General methods'],
 ['execution','General methods'],
 ['research','Research & web'],['web','Research & web'],['strategy','Research & web'],
 ['intelligence','Research & web'],['config','Research & web'],
 ['coding','Software & QA'],['accessibility','Software & QA'],['github','Software & QA'],
 ['git','Software & QA'],['nodejs','Software & QA'],['windows','Software & QA'],
 ['scripting','Software & QA'],['html5','Software & QA'],
 ['diagram','Visual communication'],['charts','Visual communication'],['svg','Visual communication'],
 ['writing','Writing & handoffs'],['outreach','Writing & handoffs'],['linkedin','Writing & handoffs']
]);
const SKILL_CATEGORIES=['User-created skills','Agent-created skills',...new Set(SKILL_GROUPS.values()),'Other skills'];
const BUILTIN_CATEGORIES=new Map([
 ['builtin-decomposition','General methods'],
 ['builtin-task-grounding','General methods'],
 ['builtin-structured-analysis','General methods'],
 ['builtin-analysis-workspace','General methods'],
 ['builtin-svg-assets','Visual communication']
]);
const skillCategory=item=>{
 if(item.createdBy==='agent')return'category:Agent-created skills';
 if(item.ownerCreated||item.createdBy==='user')return'category:User-created skills';
 const mapped=BUILTIN_CATEGORIES.get(item.id)||(item.tags||[]).map(tag=>SKILL_GROUPS.get(tag)).find(Boolean);
 return'category:'+(mapped||'Other skills');
};
// The Markdown document remains authoritative. Only an explicit name edit
// changes its title; body-only edits must not rewrite front matter or headings.
function skillWithTitle(body,title){
 const front=/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(body);
 const at=front?.[0].length??(body.startsWith('\uFEFF')?1:0);
 let offset=at,fence;
 for(const line of body.slice(at).match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)||[]){
  const bare=line.replace(/[\r\n]+$/,'');
  const marker=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(bare);
  if(fence){
   if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=undefined;
  }else if(marker)fence=marker[1];
  else if(/^ {0,3}#[ \t]+.+/.test(bare)){
   const prefix=/^ {0,3}#[ \t]+/.exec(bare)[0];
   return body.slice(0,offset)+prefix+title+body.slice(offset+bare.length);
  }
  offset+=line.length;
 }
 const eol=body.includes('\r\n')?'\r\n':'\n';
 return body.slice(0,at)+(at&& !/[\r\n]$/.test(body.slice(0,at))?eol:'')+'# '+title+eol+eol+body.slice(at);
}
function layerGroup(id,role){
 if(id==='core'||id==='identity-tools')return'system';
 if(/planning|capabilit|preparation|goal|worker|assigned|directory|contract|outline/.test(id))return'planning';
 return'execution';
}
const err=error=>String(error?.message||error||'The change was not saved.');
const pause=()=>new Promise(resolve=>setTimeout(resolve,0));

/** Skills-style editor for the authoritative model-facing Runtime configuration. */
export function createRuntimeWorkspace({mount,api,notify=()=>{}}){
 mount.innerHTML=`<div class="next-panel next-skills-root next-runtime-root"><div class="next-panel-inner">
  <header class="next-panel-head"><div><h1>Runtime</h1>
   <p class="next-help">Edit active system instructions, planning and routing, internal tools, and skills. No global Developer/System override.</p></div>
   <div class="next-skills-actions"><button id="runtime-add" type="button">Add</button><button id="runtime-install-starters" type="button">Starter user skills</button><button id="runtime-new-category" type="button">New category</button><button id="runtime-archive-toggle" type="button" aria-pressed="false">Skill archive (0)</button><button id="runtime-refresh" type="button">Refresh</button></div>
  </header>
  <details id="runtime-categories" class="next-card"><summary>Manage categories</summary>
   <div class="next-stack">
    <label class="next-label" for="runtime-category-select">Custom category<select id="runtime-category-select" class="next-field" aria-describedby="runtime-category-delete-help"></select></label>
    <div class="next-skills-actions"><button id="runtime-category-delete" type="button">Delete category</button></div>
    <p id="runtime-category-delete-help" class="next-help">Deleting a category moves its items and child categories to its parent. Skills and instructions are kept.</p>
    <form id="runtime-category-form" class="runtime-category-form" hidden>
     <label class="next-label" for="runtime-category-name">New category in <span id="runtime-category-parent"></span>
      <input id="runtime-category-name" class="next-field" maxlength="60" required></label>
     <label class="next-label" for="runtime-category-parent-select">Parent category<select id="runtime-category-parent-select" class="next-field"></select></label>
     <div class="next-skills-actions"><button id="runtime-category-create" type="submit">Create</button>
      <button id="runtime-category-cancel" type="button">Cancel</button></div>
    </form>
   </div>
  </details>
  <p id="runtime-organization-status" class="next-help" role="status" aria-live="polite"></p>
  <label class="next-label">Find an instruction, tool, or skill<input id="runtime-search" class="next-field" type="search" maxlength="256"></label>
  <p id="runtime-status" role="status" aria-live="polite"></p>
  <div class="next-skills-layout"><aside class="next-skills-aside" aria-label="Runtime sources">
   <ul id="runtime-tree" class="next-skills-list"></ul>
   <details id="runtime-removed-categories" hidden><summary>Restore deleted categories</summary><ul id="runtime-removed-list" class="next-skills-list"></ul></details>
  </aside><section class="next-card next-skills-inspector" aria-label="Runtime item">
   <h2 id="runtime-heading">Select a runtime item</h2>
   <p id="runtime-source" class="next-help"></p>
   <p id="runtime-core-delivery" class="next-help" role="status" aria-live="polite" hidden></p>
   <div id="runtime-placement" class="runtime-placement" hidden>
    <label class="next-label" for="runtime-move-target">Category<select id="runtime-move-target" class="next-field"></select></label>
    <button id="runtime-move" type="button">Move</button>
   </div>
   <form id="runtime-editor" class="next-stack" hidden>
    <label class="next-label" for="runtime-title">Name<input id="runtime-title" class="next-field" maxlength="200"></label>
    <label class="next-label" for="runtime-description">Description<textarea id="runtime-description" class="next-field" rows="2" maxlength="1200"></textarea></label>
    <label class="next-label" id="runtime-source-label-row" for="runtime-source-label">Source label<input id="runtime-source-label" class="next-field" maxlength="300"></label>
    <div id="runtime-model-fields" class="runtime-form-columns">
     <label class="next-label" for="runtime-role">Model instruction role<select id="runtime-role" class="next-field"><option value="developer">System / developer</option><option value="prompt">Prompt</option></select></label>
     <label class="next-label" for="runtime-order">List order<input type="number" id="runtime-order" class="next-field" min="-10000" max="10000" step="1"></label>
    </div>
    <label id="runtime-enabled-row" class="runtime-check"><input id="runtime-enabled" type="checkbox"> Enabled for future turns</label>
    <label class="next-label" for="runtime-text">Current model-facing text<textarea id="runtime-text" class="next-field" rows="17" spellcheck="false" maxlength="200000"></textarea></label>
    <label class="next-label" id="runtime-schema-row" for="runtime-schema" hidden>Model-visible input schema (JSON)<span class="next-help">Edit descriptions, titles, examples and defaults. Executable actions, required fields and validation rules come from the tool handler and cannot be changed through text alone.</span><textarea id="runtime-schema" class="next-field" rows="9" spellcheck="false" maxlength="100000"></textarea></label>
    <details id="runtime-original"><summary>View shipped/observed original</summary><pre id="runtime-default"></pre></details>
    <div class="next-skills-actions"><button type="submit" id="runtime-save" class="next-primary">Save changes</button>
     <button type="button" id="runtime-promote" hidden>Promote to user skill</button>
     <button type="button" id="runtime-archive" hidden>Archive</button>
     <button type="button" id="runtime-delete">Delete / disable</button>
     <button type="button" id="runtime-restore">Restore</button><button type="button" id="runtime-discard">Discard draft</button></div>
    <p id="runtime-save-status" role="status"></p>
   </form>
   <section id="runtime-delete-confirm" class="skills-delete-confirm" role="alertdialog" hidden>
    <p id="runtime-delete-message"></p><button type="button" id="runtime-delete-yes">Confirm</button>
    <button type="button" id="runtime-delete-cancel">Cancel</button></section>
   <form id="runtime-new-form" class="next-stack" hidden>
    <label class="next-label" for="runtime-new-kind">Add<select id="runtime-new-kind" class="next-field">
     <option value="skill">Skill or method</option><option value="layer">Instruction</option>
     <option value="tool">Internal tool (configure existing)</option></select></label>
    <p id="runtime-new-help" class="next-help"></p>
    <div id="runtime-new-content" class="next-stack">
     <label class="next-label" for="runtime-new-title">Name<input id="runtime-new-title" class="next-field" maxlength="120" required></label>
     <div id="runtime-new-layer-fields" class="next-stack" hidden>
      <label class="next-label" for="runtime-new-layer-category">Category<select id="runtime-new-layer-category" class="next-field" aria-describedby="runtime-new-category-help">
       <option value="runtime:system">System instructions</option><option value="runtime:planning">Planning &amp; routing</option>
       <option value="runtime:execution" selected>Execution &amp; browser</option></select></label>
      <p id="runtime-new-category-help" class="next-help">The category organizes this list. It does not change when the instruction is delivered.</p>
      <label class="next-label" for="runtime-new-role">Model instruction role<select id="runtime-new-role" class="next-field"><option value="developer">System / developer</option><option value="prompt">Prompt</option></select></label>
      <label class="runtime-check"><input id="runtime-new-enabled" type="checkbox" checked> Enabled for future turns</label>
      <details id="runtime-new-layer-advanced"><summary>More instruction settings</summary><div class="next-stack">
       <label class="next-label" for="runtime-new-description">Description<textarea id="runtime-new-description" class="next-field" rows="2" maxlength="1200"></textarea></label>
       <div class="runtime-form-columns">
        <label class="next-label" for="runtime-new-source-label">Source label<input id="runtime-new-source-label" class="next-field" maxlength="300" value="Owner-added instruction"></label>
        <label class="next-label" for="runtime-new-order">List order<input id="runtime-new-order" type="number" class="next-field" value="0" min="-10000" max="10000" step="1"></label>
       </div>
      </div></details>
     </div>
     <label class="next-label" for="runtime-new-text"><span id="runtime-new-text-label">Markdown instructions</span><textarea id="runtime-new-text" class="next-field" rows="12" maxlength="200000" required spellcheck="false"></textarea></label>
    </div>
    <div id="runtime-new-tool-fields" class="next-stack" hidden>
     <label class="next-label" for="runtime-new-tool">Existing internal tool<select id="runtime-new-tool" class="next-field"></select></label>
    </div>
    <div class="next-skills-actions"><button id="runtime-create" type="submit" class="next-primary">Create skill</button>
     <button id="runtime-new-placement-retry" type="button" hidden>Retry category assignment</button><button id="runtime-new-cancel" type="button">Cancel</button></div>
    <p id="runtime-new-status" role="status" aria-live="polite"></p>
   </form>
  </section></div>
  <details id="runtime-audits"><summary>Historical execution audit (read only)</summary>
   <p class="next-help">Saved execution instruction snapshots are immutable. Changes here affect only future turns.</p>
   <div class="next-row"><input id="runtime-run-id" class="next-field" placeholder="Saved run ID" maxlength="120">
   <button type="button" id="runtime-inspect">Inspect execution</button></div>
   <p id="runtime-audit-status" role="status"></p><div id="runtime-audit-content" class="next-instruction-content"></div>
  </details>
 </div></div>`;
 const $=id=>mount.querySelector('#runtime-'+id);
 let active=false,destroyed=false,loading=false,saving=false,epoch=0,selected=null,pendingSelection=null,items=[],archivedItems=[],archivedCount=0,archiveOpen=false,archiveLoaded=false,revisions={layer:0,tool:0},
  core=null,coreDefault=null,coreDelivery=coreDeliveryStatus(),current=null,editDrafts=new Map(),confirmation=null,
  organization=null,organizationReady=false,organizing=false,categoryParent=null,orgEpoch=0,
  newKind='skill',newDrafts=new Map(),newContext=null,newReturnSelection=null,createdEntry=null,uncertainCreation=null,lastLoadError='';
 const expanded=new Set(GROUPS.filter(([id])=>id!=='deleted').map(([id])=>ROOT(id)));
 const itemPages=new Map();
 const selectedItem=()=>items.find(item=>item.key===selected)||archivedItems.find(item=>item.key===selected);
 const updateArchiveButton=()=>{
  const btn=$('archive-toggle');if(!btn)return;
  btn.textContent=archiveOpen?'Back to active skills':'Skill archive ('+archivedCount+')';
  btn.setAttribute('aria-pressed',String(archiveOpen));
 };
 const changed=()=>{
  if(!current)return false;
  return JSON.stringify(readFields())!==JSON.stringify(current.snapshot);
 };
 function readFields(){
  const item=current?.item;
  return{
   title:$('title').value,description:$('description').value,sourceLabel:$('source-label').value,role:$('role').value,
   order:Number($('order').value||0),enabled:$('enabled').checked,
   text:$('text').value,schema:$('schema').value,
   ...(item?.kind==='skill'?{revision:current.skillRevision}:{})
  };
 }
 const status=(message,save=false)=>{$(save?'save-status':'status').textContent=message;};
 function paintCoreDelivery(){
  const node=$('core-delivery');node.dataset.state=coreDelivery.state;node.textContent=coreDelivery.text;
  node.hidden=selected!==key('layer','core');
 }
 const draft=()=>{if(!current)return;if(changed())editDrafts.set(current.item.key,readFields());
   else editDrafts.delete(current.item.key);};
 function controls(){
  for(const row of mount.querySelectorAll('button,input,textarea,select'))
   if(row.closest('#runtime-editor')||row.closest('#runtime-new-form'))
    row.disabled=saving||loading;
  $('role').disabled=saving||loading||current?.item?.kind!=='layer';
  $('text').disabled=saving||loading||Boolean(current?.item?.deleted);
  $('save').disabled=saving||loading||!current||current.item.deleted||!changed();
  const promotable=Boolean(current?.item?.kind==='skill'&&!current.item.deleted&&current.item.createdBy==='agent');
  $('promote').hidden=!promotable;
  $('promote').disabled=saving||loading||!promotable;
  const archivable=Boolean(current?.item?.kind==='skill'&&!current.item.deleted);
  $('archive').hidden=!archivable;
  $('archive').textContent=current?.item?.archived?'Unarchive':'Archive';
  $('archive').disabled=saving||loading||!archivable;
  $('delete').disabled=saving||loading||!current||current.item.deleted||
   (current.item.kind==='tool'&&!current.item.enabled)||
   (current.item.kind==='layer'&&!current.item.enabled&&!current.item.custom);
  $('restore').disabled=saving||loading||!current||
   (current.item.kind==='skill'?!current.item.deleted:current.item.kind==='layer'?
     current.item.custom?current.item.enabled:current.item.id==='core'?
     (core?.content===coreDefault?.content&&current.item.mode==='default'):
     !current.item.overridden:!current.item.overridden);
  $('delete-yes').disabled=$('delete-cancel').disabled=saving;
  const locked=saving||loading||organizing||!organizationReady,{nodes}=treeModel();
  for(const button of mount.querySelectorAll('[data-add-category],[data-delete-category],[data-restore-category]'))button.disabled=locked;
  $('new-category').disabled=locked;
  $('category-select').disabled=locked||!organization?.folders?.length;
  $('category-delete').disabled=locked||nodes.get($('category-select').value)?.type!=='custom';
  $('category-parent-select').disabled=locked;
  $('category-create').disabled=locked||!categoryParent||!nodes.has(categoryParent);
  $('category-name').disabled=organizing;
  $('category-cancel').disabled=organizing;
  $('move-target').disabled=locked;
  $('move').disabled=locked||!current||current.item.deleted;
  $('refresh').disabled=saving||organizing;
  if($('archive-toggle'))$('archive-toggle').disabled=saving||loading||organizing;
  if($('install-starters'))$('install-starters').disabled=saving||loading||organizing;
  $('add').disabled=saving||loading||organizing;
  const newBusy=saving||loading||organizing,newLocked=newBusy||Boolean(createdEntry||uncertainCreation);
  $('new-kind').disabled=newLocked;
  for(const id of ['new-title','new-text'])$(id).disabled=newLocked||newKind==='tool';
  for(const id of ['new-layer-category','new-description','new-source-label','new-role','new-order','new-enabled'])
   $(id).disabled=newLocked||newKind!=='layer';
  $('new-tool').disabled=newLocked||newKind!=='tool';
  $('create').disabled=newLocked||(newKind==='layer'&&!organizationReady)||(newKind==='tool'&&!$('new-tool').value);
  $('new-placement-retry').disabled=newBusy;
  $('new-cancel').disabled=newBusy;
 }
 function treeModel(){
  const nodes=new Map(),roots=[];
  const add=(id,title,parent,type)=>{
   const node={id,title,parent,type,children:[],items:[]};nodes.set(id,node);
   if(parent===null)roots.push(node);return node;
  };
  if(archiveOpen){
   const root=add(ROOT('archived'),'Archived skills',null,'root');
   expanded.add(ROOT('archived'));
   for(const item of archivedItems)root.items.push(item);
   return {nodes,roots,place:()=>ROOT('archived')};
  }
  for(const [id,title] of GROUPS)add(ROOT(id),title,null,'root');
  const removed=new Set(organization?.removedCategories||[]);
  for(const title of SKILL_CATEGORIES){
   const id='category:'+title;
   if(!removed.has(id))add(id,title,ROOT('skill'),'shipped');
  }
  for(const folder of organization?.folders||[])add(folder.id,folder.name,folder.parentId??ROOT('skill'),'custom');
  for(const node of nodes.values())if(node.parent!==null){
   const parent=nodes.get(node.parent)||nodes.get(ROOT('skill'));
   parent.children.push(node);
  }
  const place=item=>{
   if(item.deleted)return ROOT('deleted');
   if(item.archived)return ROOT('archived');
   const defaultId=item.kind==='skill'?skillCategory(item):ROOT(item.group);
   const explicit=item.kind==='skill'?organization?.assignments?.[item.id]:organization?.runtimeAssignments?.[item.key];
   return nodes.has(explicit)?explicit:nodes.has(defaultId)?defaultId:'category:Other skills';
  };
  for(const item of items)(nodes.get(place(item))||nodes.get(ROOT(item.group)))?.items.push(item);
  return {nodes,roots,place};
 }
 function reveal(item){
  const {nodes,place}=treeModel();
  const parent=nodes.get(place(item));
  if(parent)itemPages.set(parent.id,Math.floor(Math.max(0,parent.items.findIndex(row=>row.key===item.key))/RUNTIME_ROWS_PER_PAGE));
  for(let node=parent;node;node=nodes.get(node.parent))expanded.add(node.id);
 }
 function paint(){
  const query=$('search').value.trim().toLowerCase(),tree=$('tree'),{roots}=treeModel();
  tree.replaceChildren();
  const matches=item=>!query||(item.name+' '+item.id+' '+(item.description||'')).toLowerCase().includes(query);
  const render=(parent,node,ancestorMatched=false)=>{
   const selfMatched=ancestorMatched||Boolean(query&&node.title.toLowerCase().includes(query));
   const documents=node.items.filter(item=>selfMatched||matches(item));
   const visibleCount=branch=>branch.items.filter(item=>selfMatched||matches(item)).length+
     branch.children.reduce((n,child)=>n+visibleCount(child),0);
   const count=branch=>branch.items.length+branch.children.reduce((n,child)=>n+count(child),0);
   const branch=mount.ownerDocument.createElement('li');branch.className='skills-folder-branch runtime-category';
   branch.dataset.runtimeCategory=node.id;
   const header=nice(branch,'div','','runtime-category-header');
   const toggle=nice(header,'button',node.title+' ('+count(node)+')','runtime-category-toggle');
   toggle.type='button';toggle.dataset.toggleCategory=node.id;
   const open=Boolean(query)||expanded.has(node.id);
   toggle.setAttribute('aria-expanded',String(open));
   toggle.addEventListener('click',()=>{if(query)return;expanded.has(node.id)?expanded.delete(node.id):expanded.add(node.id);paint();});
   if(node.id!==ROOT('deleted')){
    const add=nice(header,'button','+','runtime-category-action');add.type='button';add.dataset.addCategory=node.id;
    add.setAttribute('aria-label','Add subcategory to '+node.title);add.title='Add subcategory';
    add.addEventListener('click',()=>beginCategory(node));
    if(node.type==='custom'||node.type==='shipped'&&node.id!=='category:Other skills'){
     const remove=nice(header,'button','−','runtime-category-action');remove.type='button';remove.dataset.deleteCategory=node.id;
     remove.setAttribute('aria-label','Delete category '+node.title+' (keep contents)');remove.title='Delete category; keep contents';
     remove.addEventListener('click',()=>void removeCategory(node));
    }
   }
   const children=nice(branch,'ul','','next-skills-list runtime-category-children');
   children.hidden=!open;
   const page=Math.min(itemPages.get(node.id)||0,Math.max(0,Math.ceil(documents.length/RUNTIME_ROWS_PER_PAGE)-1));
   itemPages.set(node.id,page);
   if(open)for(const child of node.children)render(children,child,selfMatched);
   for(const item of open?documents.slice(page*RUNTIME_ROWS_PER_PAGE,(page+1)*RUNTIME_ROWS_PER_PAGE):[]){
    const li=nice(children,'li','','skills-document-line');
    const button=nice(li,'button',item.name,'skills-document-row');
    button.type='button';button.dataset.runtimeItem=item.key;button.setAttribute('aria-pressed',String(selected===item.key));
    button.addEventListener('click',()=>void select(item.key,true));
    nice(li,'span',item.deleted?'Deleted':item.archived?'Archived':item.enabled===false?'Disabled':item.kind==='skill'?'Skill':item.kind==='tool'?'Tool':'Layer','runtime-kind');
   }
    if(open&&documents.length>RUNTIME_ROWS_PER_PAGE){
     const pager=nice(children,'li','','skills-pagination'),pages=Math.ceil(documents.length/RUNTIME_ROWS_PER_PAGE);
     const previous=nice(pager,'button','Previous');previous.type='button';previous.disabled=page===0;
     previous.dataset.runtimePage=node.id;previous.dataset.pageDirection='previous';previous.setAttribute('aria-label','Previous page in '+node.title);
     nice(pager,'span',(page+1)+' / '+pages);
     const next=nice(pager,'button','Next');next.type='button';next.disabled=page+1>=pages;
     next.dataset.runtimePage=node.id;next.dataset.pageDirection='next';next.setAttribute('aria-label','Next page in '+node.title);
     const turn=direction=>{itemPages.set(node.id,page+direction);paint();
      [...mount.querySelectorAll('[data-runtime-page]')].find(button=>button.dataset.runtimePage===node.id&&!button.disabled)?.focus?.();};
     previous.addEventListener('click',()=>turn(-1));next.addEventListener('click',()=>turn(1));
    }
    if(query&&!selfMatched&&!children.children.length&&!visibleCount(node))return;
   parent.append(branch);
  };
  for(const root of roots)render(tree,root);
  if(!tree.children.length)nice(tree,'li','No matching runtime items.','next-help');
  const removed=$('removed-list');removed.replaceChildren();
  for(const id of organization?.removedCategories||[]){
   const li=nice(removed,'li','','runtime-category-header');nice(li,'span',id.slice(9));
   const restore=nice(li,'button','Restore');restore.type='button';restore.dataset.restoreCategory=id;
   restore.addEventListener('click',()=>void organize({action:'restore_category',category:id},'Category restored.'));
  }
  $('removed-categories').hidden=!removed.children.length;
  refreshCategories();controls();
 }
 function refreshCategories(){
  const {roots,nodes}=treeModel(),parent=$('category-parent-select'),select=$('category-select'),selectedCategory=select.value;
  parent.replaceChildren();select.replaceChildren();
  const placeholder=nice(select,'option',organization?.folders?.length?'Choose a category':'No custom categories');placeholder.value='';
  function option(node,parents=[]){
   if(node.id===ROOT('deleted'))return;
   const names=[...parents,node.title],label=names.join(' / ');
   nice(parent,'option',label).value=node.id;
   if(node.type==='custom')nice(select,'option',label).value=node.id;
   for(const child of node.children)option(child,names);
  }
  for(const root of roots)option(root);
  if(categoryParent&&!nodes.has(categoryParent)){
   const missing=nice(parent,'option','Unavailable category — choose another parent');missing.value=categoryParent;missing.disabled=true;
  }
  parent.value=categoryParent??ROOT('skill');
  if(nodes.has(categoryParent))$('category-parent').textContent=nodes.get(categoryParent).title;
  select.value=nodes.get(selectedCategory)?.type==='custom'?selectedCategory:'';
 }
 function refreshPlacement(){
  const item=current?.item,placement=$('placement'),select=$('move-target');
  placement.hidden=!item||item.deleted;
  select.replaceChildren();
  if(!item||item.deleted)return;
  const {roots,place}=treeModel();
  const auto=nice(select,'option','Automatic category');auto.value='';
  function option(node,parents=[]){
   if(node.id===ROOT('deleted'))return;
   const names=[...parents,node.title],row=nice(select,'option',names.join(' / '));row.value=node.id;
   for(const child of node.children)option(child,names);
  }
  for(const root of roots)option(root);
  select.value=place(item);
 }
 function beginCategory(node){
  if(!organizationReady||organizing||saving||loading)return;
  categoryParent=node.id;$('category-parent').textContent=node.title;
  $('categories').open=true;$('category-form').hidden=false;$('category-name').value='';
  refreshCategories();controls();$('category-name').focus?.();
 }
 async function organize(operation,message){
  if(!organizationReady||organizing||saving||loading)return false;
  organizing=true;controls();const ticket=++orgEpoch;
  $('organization-status').textContent='Saving category organization…';
  try{
   const saved=await api('/api/runtime/organization','POST',{...operation,expectedRevision:organization.revision});
   if(destroyed||ticket!==orgEpoch)return false;
   organization=saved;
   $('organization-status').textContent=message;organizing=false;
   if(active){paint();refreshPlacement();controls();}
   return true;
  }catch(error){
   if(destroyed||ticket!==orgEpoch)return false;
   organizing=false;organizationReady=false;
   $('organization-status').textContent=err(error)+' Refresh before another category change. No instruction or skill content was changed.';
   if(active){paint();controls();}
   return false;
  }
 }
 async function removeCategory(node){
  const operation=node.type==='shipped'?{action:'remove_category',category:node.id}:{action:'remove',id:node.id,relocateContents:true};
  await organize(operation,'Category deleted. Items and child categories were kept.');
 }
 function hideEditors(){
  $('editor').hidden=true;$('new-form').hidden=true;$('delete-confirm').hidden=true;$('placement').hidden=true;
  confirmation=null;current=null;
 }
 const find=item=>item?.kind==='skill'?'/api/skills/'+enc(item.id):'';
 async function select(key,explicit=false){
  if(explicit)newContext=key;
  if(saving||loading){pendingSelection=key;return null;}
  if(current&&changed())draft();
  rememberNewDraft();
  selected=key;
  const item=selectedItem();
  $('new-form').hidden=true;$('delete-confirm').hidden=true;confirmation=null;
  paintCoreDelivery();
  if(item)reveal(item);
  paint();
  if(!item){hideEditors();$('heading').textContent='Select a runtime item';return false;}
  const token=++epoch;
  $('heading').textContent=item.name;
  $('source').textContent=sourceLabel(item);
  $('editor').hidden=false;
  let body=item.detail;
  if(item.kind==='skill'&&!item.deleted){
   loading=true;controls();
   try{body=await api(find(item),'GET');if(destroyed||token!==epoch||!active)return null;item.detail=body;}
   catch(error){if(destroyed||token!==epoch||!active)return null;hideEditors();$('heading').textContent=item.name;$('source').textContent=sourceLabel(item);status(err(error),true);loading=false;controls();
    if(pendingSelection){const next=pendingSelection;pendingSelection=null;return select(next);}
    return false;}
   loading=false;
   if(pendingSelection){const next=pendingSelection;pendingSelection=null;return select(next);}
  }
  const tool=item.kind==='tool',skill=item.kind==='skill',layer=item.kind==='layer';
  $('model-fields').hidden=!layer;$('source-label-row').hidden=!layer;
  $('description').parentElement.hidden=tool||skill;
  $('role').disabled=!layer;
  $('enabled-row').hidden=skill;
  $('schema-row').hidden=!tool;
  $('title').readOnly=tool;
  $('description').readOnly=skill;
  $('text').maxLength=skill?200000:tool?12000:24000;
  $('text').disabled=item.deleted;
  const snapshot={
   title:item.name,description:item.description||'',sourceLabel:item.source||'',role:item.role||'developer',order:item.order??0,
   enabled:item.enabled!==false,text:skill?(body?.content||''):tool?item.description||'':item.text||'',
   schema:tool?JSON.stringify(item.inputSchema??{},null,2):'',...(skill?{revision:body?.revision??item.revision}:{})
  };
  const values=editDrafts.get(key)||snapshot;
  current={item,snapshot,skillRevision:values.revision};
  $('title').value=values.title;$('description').value=values.description;$('source-label').value=values.sourceLabel;
  $('role').value=values.role;$('order').value=String(values.order);$('enabled').checked=values.enabled;
  $('text').value=values.text;$('schema').value=values.schema;refreshPlacement();
  $('default').textContent=skill?body?.content||'':tool?(item.defaultDescription||'')+'\n\n'+JSON.stringify(item.defaultSchema??{},null,2):item.defaultText??'No shipped text; the source is generated for each task.';
  $('source').textContent=sourceLabel(item)+' · '+(skill?'Skill revision '+(body?.revision??'?'):layer?'Layer configuration revision '+revisions.layer:'Tool catalog revision '+revisions.tool);
  $('delete').textContent=skill?'Delete skill':item.kind==='tool'?'Disable tool':'Delete / disable layer';
  $('restore').textContent=skill?'Restore skill':item.kind==='tool'?'Restore tool defaults':item.custom?'Enable custom layer':'Restore shipped layer';
  status(item.schemaWarning|| (item.deleted?'This skill is deleted. Restore it to edit.':
    item.kind==='layer'&&!item.enabled?'This instruction is disabled. Its saved text will be used if enabled.':
    'Editing this item changes the next model turn.'),true);
  controls();return true;
 }
 function groupCatalog(data){
  const rows=[];
  for(const layer of data.layer.layers||[]){
   rows.push({kind:'layer',key:key('layer',layer.id),group:layerGroup(layer.id,layer.role),id:layer.id,
    name:layer.title,title:layer.title,description:layer.description,source:layer.source,origin:layer.origin,role:layer.role,order:layer.order,
    enabled:layer.enabled,mode:layer.mode,custom:layer.custom,overridden:layer.overridden,
    defaultText:layer.defaultText,
    text:layer.enabled?layer.text:layer.inactiveText??layer.text,
    sourceRevision:layer.sourceRevision,sourceHash:layer.sourceHash});
  }
  for(const tool of data.tool.tools||[]){
   rows.push({kind:'tool',key:key('tool',tool.name),group:'tool',id:tool.name,name:tool.name,
    description:tool.description,source:tool.source||'Host tool',enabled:tool.enabled,
    inputSchema:tool.inputSchema,defaultSchema:tool.defaultSchema,
    defaultDescription:tool.defaultDescription,overridden:tool.overridden,
    schemaWarning:tool.schemaWarning});
  }
  for(const [kind,catalog] of [['skill',data.skill],['deleted',data.deleted]]){
   for(const skill of catalog.entries||[]){
    const isDeleted=kind==='deleted';
    const isArchived=!isDeleted&&(skill.delivery==='archived'||skill.loaded==='archived');
    const rowGroup=isDeleted?'deleted':isArchived?'archived':'skill';
    rows.push({kind:'skill',key:key(rowGroup,skill.id),group:rowGroup,id:skill.id,name:skill.title,
     description:skill.description||'',source:skill.source,catalog:skill.catalog,
     createdBy:skill.createdBy,ownerCreated:skill.ownerCreated,enabled:!isDeleted&&!isArchived,archived:isArchived,deleted:isDeleted,
     revision:skill.revision,loaded:skill.loaded,tags:skill.tags||[]});
   }
  }
  return rows;
 }
 // An obsolete read is not a failed read; recovery must not replace a newer view.
 async function load(){
  if(!active||saving||organizing||destroyed)return null;
  const restoreNew=!$('new-form').hidden;rememberNewDraft();lastLoadError='';
  const token=++epoch;loading=true;coreDelivery=coreDeliveryStatus();paintCoreDelivery();
  controls();status('Loading current runtime instructions and tools…');
  try{
   const [layer,tool,skill,deleted,ownerCore,ownerCoreDefault,org]=await Promise.all([
    api('/api/execution-layers','GET'),
    api('/api/tool-descriptions','GET'),
    readRuntimeSkillPages(api,{isCurrent:()=>active&&!destroyed&&token===epoch}),
    readRuntimeSkillPages(api,{source:'deleted',isCurrent:()=>active&&!destroyed&&token===epoch}),
    api('/api/instructions/core','GET'),
    api('/api/instructions/core/versions/0','GET'),
    api('/api/runtime/organization','GET').then(value=>({value}),error=>({error}))
   ]);
   if(!active||destroyed||token!==epoch)return null;
   core=ownerCore;coreDefault=ownerCoreDefault;
   if(org.value){organization=org.value;organizationReady=true;$('organization-status').textContent='';}
   else{organizationReady=false;$('organization-status').textContent='Category organization unavailable: '+err(org.error)+'. Runtime items can still be edited.';}
   const coreRow=layer.layers.find(item=>item.id==='core');
   coreDelivery=coreDeliveryStatus(coreRow,ownerCore);paintCoreDelivery();
   if(coreRow){coreRow.defaultText=ownerCoreDefault.content;
    coreRow.sourceRevision=ownerCore.revision;coreRow.sourceHash=ownerCore.hash;}
   revisions={layer:layer.revision,tool:tool.revision};items=groupCatalog({layer,tool,skill,deleted});
   const queued=pendingSelection,requested=queued||selected;
   const chosen=requested&&items.some(item=>item.key===requested)?requested:items.find(item=>item.id==='core')?.key??items[0]?.key;
   pendingSelection=null;
   status(items.length+' runtime sources loaded. Edits affect future turns.');
   loading=false;paint();
   if(restoreNew&&!queued){showNewDraft(newKind);controls();}
   else if(chosen){
    const displayed=await select(chosen);
    if(displayed!==true){
     if(displayed===null)return null;
     if(active&&!destroyed)lastLoadError=$('save-status').textContent;
     return false;
    }
   }
   else hideEditors();
   return true;
  }catch(error){
   if(destroyed||!active||token!==epoch)return null;
   lastLoadError=err(error);coreDelivery=coreDeliveryStatus();paintCoreDelivery();
   status(lastLoadError);loading=false;controls();return false;
  }
 }
 async function mutate(action){
  if(!current||saving||loading)return;
  const item=current.item,values=readFields(),savedSnapshot=current.snapshot;
  if(item.kind==='layer'&&item.id==='core'){coreDelivery=coreDeliveryStatus();paintCoreDelivery();}
  saving=true;controls();status('Saving '+item.name+'…',true);
  let partialCoreWrite=false;
  try{
   if(item.kind==='layer'){
    const fields=Object.fromEntries(['title','description','sourceLabel','role','order','enabled']
     .filter(field=>values[field]!==savedSnapshot[field]).map(field=>[field,values[field]]));
    if(item.id==='core'){
     if(values.text!==savedSnapshot.text){
      if(!core)throw Error('Current source revision unavailable.');
      // Legacy core layer replacements must not keep shadowing the canonical edit.
      if(item.mode==='replacement')fields.text=values.text;
      core=await api('/api/instructions/core','PUT',{content:values.text,expectedRevision:core.revision,expectedHash:core.hash});
      partialCoreWrite=true;
     }
    }else if(values.text!==savedSnapshot.text)fields.text=values.text;
    if(Object.keys(fields).length)
     await api('/api/execution-layers','PUT',{action:'update',id:item.id,fields,expectedRevision:revisions.layer});
    partialCoreWrite=false;
   }else if(item.kind==='tool'){
    const update={name:item.id,description:values.text,enabled:values.enabled,expectedRevision:revisions.tool};
    // A text-only edit must not pin the old model schema over future built-in changes.
    if(values.schema!==savedSnapshot.schema){
     try{update.inputSchema=JSON.parse(values.schema);}
     catch{throw Error('Input schema is not valid JSON. The draft was preserved.');}
    }
    await api('/api/tool-descriptions','PUT',update);
   }else if(item.kind==='skill'){
    const body=values.title!==savedSnapshot.title?skillWithTitle(values.text,values.title.trim()):values.text;
    await api('/api/skills/'+enc(item.id),'POST',{expectedRevision:values.revision,content:body});
   }
   editDrafts.delete(item.key);current=null;notify('Runtime item saved.');saving=false;
   const refreshed=await load();
   if(refreshed===null)return;
   if(pendingSelection){const target=pendingSelection;pendingSelection=null;await select(target);}
   status(item.name+' saved. '+(item.kind==='layer'&&item.id==='core'?coreDelivery.text:
    refreshed?'Changes are available for future turns.':'Current runtime state is unverified. Refresh to check.'),true);
  }catch(error){status(partialCoreWrite
   ?'Canonical system instructions were saved, but the effective layer update failed. The model may still receive an older instruction override. Reload and reconcile. The current draft was retained. '+err(error)
   :err(error)+' The current draft was retained.',true);saving=false;controls();}
 }
 async function destructive(){
  if(!confirmation||saving)return;
  const item=confirmation.item;
  confirmation=null;$('delete-confirm').hidden=true;saving=true;controls();
  try{
   if(item.kind==='skill'){
    if(item.deleted)await api('/api/skills/'+enc(item.id)+'/restore','POST',{expectedRevision:item.revision});
    else await api('/api/skills/'+enc(item.id),'DELETE',{expectedRevision:item.detail?.revision??item.revision});
   }else if(item.kind==='tool'){
    await api('/api/tool-descriptions','PUT',{name:item.id,action:'disable',expectedRevision:revisions.tool});
   }else await api('/api/execution-layers','PUT',{id:item.id,
    action:item.custom?'delete':'disable',expectedRevision:revisions.layer});
   editDrafts.delete(item.key);current=null;selected=null;saving=false;await load();
   status('Runtime item changed. No historical execution was rewritten.');
  }catch(error){status(err(error)+' Reload before retrying.');saving=false;controls();}
 }
 $('new-category').addEventListener('click',()=>{
  if(!organizationReady||organizing||saving||loading)return;
  if($('category-form').hidden)beginCategory(treeModel().nodes.get(ROOT('skill')));
  else{$('categories').open=true;$('category-name').focus?.();}
 });
 $('category-parent-select').addEventListener('change',()=>{
  const node=treeModel().nodes.get($('category-parent-select').value);
  categoryParent=node&&node.id!==ROOT('deleted')?node.id:null;
  $('category-parent').textContent=categoryParent?node.title:'Unavailable category';controls();
 });
 $('category-select').addEventListener('change',controls);
 $('category-delete').addEventListener('click',async()=>{
  const node=treeModel().nodes.get($('category-select').value);
  if(node?.type==='custom')await removeCategory(node);
 });
 $('category-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const name=$('category-name').value.trim(),parent=categoryParent;
  if(!name||!parent||!treeModel().nodes.has(parent))return;
  const id='folder-'+globalThis.crypto.randomUUID();
  if(await organize({action:'create',id,name,parentId:parent===ROOT('skill')?null:parent},'Category created.')){
   expanded.add(parent);expanded.add(id);categoryParent=null;$('category-form').hidden=true;$('category-select').value=id;paint();
  }
 });
 $('category-cancel').addEventListener('click',()=>{categoryParent=null;$('category-form').hidden=true;controls();});
 $('move').addEventListener('click',async()=>{
  const item=current?.item;if(!item||item.deleted)return;
  const folderId=$('move-target').value||null;
  const operation=item.kind==='skill'?{action:'assign',skillId:item.id,folderId}:{action:'assign_runtime',itemKey:item.key,folderId};
  if(await organize(operation,'Item moved. Runtime behavior is unchanged.')){reveal(item);paint();refreshPlacement();}
 });
 $('search').addEventListener('input',()=>{itemPages.clear();paint();});
 $('refresh').addEventListener('click',()=>void load());
 $('archive-toggle').addEventListener('click',async()=>{
  if(saving||loading||organizing)return;
  archiveOpen=!archiveOpen;
  itemPages.clear();
  updateArchiveButton();
  if(archiveOpen){
   if(!archiveLoaded)await loadArchive();
   else{paint();const chosen=archivedItems[0]?.key;if(chosen)await select(chosen);else hideEditors();}
  }else{
   paint();
   const chosen=items.some(item=>item.key===selected)?selected:items.find(item=>item.id==='core')?.key??items[0]?.key;
   if(chosen)await select(chosen);else hideEditors();
   status(items.length+' runtime sources loaded. Edits affect future turns.');
  }
 });
 $('editor').addEventListener('input',()=>{draft();controls();status('Unsaved changes.',true);});
 $('editor').addEventListener('change',()=>{draft();controls();});
 $('editor').addEventListener('submit',event=>{event.preventDefault();void mutate('save');});
 $('discard').addEventListener('click',()=>{if(current){const target=current.item.key;editDrafts.delete(target);current=null;void select(target);}});
 $('promote').addEventListener('click',async()=>{
  if(!current||saving||loading)return;
  const item=current.item;
  if(item.kind!=='skill'||item.deleted||item.createdBy!=='agent')return;
  const expectedRevision=current.skillRevision??item.detail?.revision??item.revision;
  saving=true;controls();status('Promoting '+item.name+'…',true);
  try{
   await api('/api/skills/'+enc(item.id)+'/promote','POST',{expectedRevision});
   editDrafts.delete(item.key);
   pendingSelection=key('skill',item.id);
   current=null;saving=false;
   await load();
   status('Skill promoted to User-created skills.',true);
  }catch(error){saving=false;controls();status(err(error),true);}
 });
 $('archive').addEventListener('click',async()=>{
  if(!current||saving||loading)return;
  const item=current.item;
  if(item.kind!=='skill'||item.deleted)return;
  const wasArchived=Boolean(item.archived);
  const endpoint=wasArchived?'/unarchive':'/archive';
  const expectedRevision=current.skillRevision??item.detail?.revision??item.revision;
  saving=true;controls();status((wasArchived?'Unarchiving ':'Archiving ')+item.name+'…',true);
  try{
   await api('/api/skills/'+enc(item.id)+endpoint,'POST',{expectedRevision});
   editDrafts.delete(item.key);
   if(wasArchived){archiveOpen=false;pendingSelection=key('skill',item.id);}
   else{pendingSelection=null;}
   archiveLoaded=false;
   current=null;saving=false;
   await load();
   status(wasArchived?'Skill unarchived and returned to active skills.':'Skill moved to the Skill archive.',true);
  }catch(error){saving=false;controls();status(err(error),true);}
 });
 $('delete').addEventListener('click',()=>{
  if(!current)return;
  confirmation={item:current.item};
  $('delete-message').textContent=current.item.kind==='skill'
   ?'Delete "'+current.item.name+'"? Future skill lookups will exclude it; restore remains possible.'
   :'Disable "'+current.item.name+'" for future model turns? This does not delete executable code or historical receipts.';
  $('delete-confirm').hidden=false;$('delete-cancel').focus?.();
 });
 $('delete-cancel').addEventListener('click',()=>{confirmation=null;$('delete-confirm').hidden=true;});
 $('delete-yes').addEventListener('click',()=>void destructive());
 $('restore').addEventListener('click',async()=>{
  if(!current||saving)return;const item=current.item;saving=true;controls();
  try{
   if(item.kind==='skill')await api('/api/skills/'+enc(item.id)+'/restore','POST',{expectedRevision:item.revision});
   else if(item.kind==='layer'){
    if(item.id==='core'&&core&&coreDefault&&core.content!==coreDefault.content)
     core=await api('/api/instructions/core','PUT',{content:coreDefault.content,expectedRevision:core.revision,expectedHash:core.hash});
    if(item.custom||item.overridden)
      await api('/api/execution-layers','PUT',{action:item.custom?'enable':'reset',id:item.id,expectedRevision:revisions.layer});
   }
   else await api('/api/tool-descriptions','PUT',{name:item.id,description:null,expectedRevision:revisions.tool});
   editDrafts.delete(item.key);current=null;saving=false;await load();status('Restored for future turns.');
  }catch(error){saving=false;controls();status(err(error),true);}
 });
 const instructionCategories=new Set(['runtime:system','runtime:planning','runtime:execution']);
 function contextCategory(item){
  if(!item||item.kind!=='layer')return ROOT('execution');
  const {nodes,place}=treeModel();let node=nodes.get(place(item));
  while(node?.parent)node=nodes.get(node.parent);
  return instructionCategories.has(node?.id)?node.id:ROOT(item.group);
 }
 function blankNewDraft(kind){
  const context=items.find(item=>item.key===newContext&&!item.deleted);
  return {title:'',text:'',description:'',sourceLabel:'Owner-added instruction',role:'developer',order:'0',enabled:true,
   category:contextCategory(context),tool:context?.kind==='tool'?context.id:''};
 }
 function rememberNewDraft(){
  if($('new-form').hidden)return;
  newDrafts.set(newKind,{title:$('new-title').value,text:$('new-text').value,
   description:$('new-description').value,sourceLabel:$('new-source-label').value,
   role:$('new-role').value,order:$('new-order').value,enabled:$('new-enabled').checked,
   category:$('new-layer-category').value,tool:$('new-tool').value});
 }
 function showNewDraft(kind){
  if(destroyed||!active)return;
  newKind=kind;const values=newDrafts.get(kind)||blankNewDraft(kind);
  $('new-kind').value=kind;
  for(const field of ['title','text','description','role','order'])$('new-'+field).value=values[field];
  $('new-source-label').value=values.sourceLabel;$('new-enabled').checked=values.enabled;
  $('new-layer-category').value=values.category;
  const choices=$('new-tool');choices.replaceChildren();
  nice(choices,'option','Choose an existing internal tool').value='';
  for(const item of items.filter(item=>item.kind==='tool'))nice(choices,'option',item.name+(item.enabled===false?' (disabled)':'')).value=item.id;
  choices.value=values.tool;
  $('new-content').hidden=kind==='tool';$('new-layer-fields').hidden=kind!=='layer';$('new-tool-fields').hidden=kind!=='tool';
  $('new-text').maxLength=kind==='layer'?24000:200000;
  $('new-text-label').textContent=kind==='skill'?'Markdown instructions':'Instructions';
  $('heading').textContent=createdEntry?'Item created':kind==='skill'?'New skill or method':kind==='layer'?'New instruction':'Configure an internal tool';
  $('source').textContent='';$('core-delivery').hidden=true;
  $('new-help').textContent=kind==='skill'?'Add reusable instructions as Markdown. The name becomes the document heading.':
   kind==='layer'?'Add an instruction for future model turns.'+(!organizationReady&&!createdEntry?' Refresh to load category organization before creating it.':''):
   'Internal tools are provided by BLACKICE. Choose an existing tool to edit its model-facing description, input guidance, or enabled state.';
  $('create').textContent=kind==='tool'?'Configure tool':kind==='layer'?'Create instruction':'Create skill';
  $('new-placement-retry').hidden=!createdEntry;
  $('new-placement-retry').textContent=createdEntry?.placed?'Refresh created item':'Retry category assignment';
  $('new-cancel').textContent=createdEntry?'Close':uncertainCreation?'Close and review list':'Cancel';
  if(uncertainCreation)$('new-status').textContent='Creation could not be confirmed. '+uncertainCreation.error+' The draft was retained. Review the runtime list before creating another item; it may already exist.';
  else if(createdEntry?.error)$('new-status').textContent=createdEntry.title+' was created, but saving its category failed. '+createdEntry.error+' Retry will use the existing item; it will not create a duplicate.';
  $('editor').hidden=true;$('placement').hidden=true;$('new-form').hidden=false;controls();
 }
 async function finishCreation(refreshOrganization=false){
  const entry=createdEntry;if(!entry||saving||loading||organizing)return;
  saving=true;
  if(active&&!destroyed){controls();$('new-status').textContent=entry.placed?'Refreshing the created item…':'Instruction created. Saving its category…';}
  try{
   if(!entry.placed){
    if(refreshOrganization||!organizationReady){
     organization=await api('/api/runtime/organization','GET');organizationReady=true;
    }
    if(organization.runtimeAssignments?.[entry.key]!==entry.category)
     organization=await api('/api/runtime/organization','POST',{action:'assign_runtime',itemKey:entry.key,folderId:entry.category,expectedRevision:organization.revision});
    entry.placed=true;delete entry.error;
   }
   if(destroyed||!active)return;
   selected=entry.key;if(!pendingSelection)newContext=entry.key;current=null;
   $('new-form').hidden=true;saving=false;
   const loaded=await load();
   if(loaded===null||createdEntry!==entry||destroyed||!active)return;
   if(!loaded){
    showNewDraft(entry.kind);
    $('new-status').textContent=entry.title+' was created, but refreshing the list failed. '+lastLoadError+' Refresh the created item; it will not be created again.';
    return;
   }
   newDrafts.delete(entry.kind);createdEntry=null;uncertainCreation=null;
   $('new-status').textContent='';
   status(entry.title+' created'+(entry.kind==='layer'?' and placed in its category.':'.'));
   notify(entry.kind==='layer'?'Instruction created.':'Skill created.');
  }catch(error){
   if(!entry.placed){organizationReady=false;entry.error=err(error);}
   if(active&&!destroyed){
    showNewDraft(entry.kind);
    $('new-status').textContent=entry.title+' was created, but '+(entry.placed?'refreshing the list':'saving its category')+' failed. '+err(error)+' Retry will use the existing item; it will not create a duplicate.';
   }
  }finally{if(createdEntry===entry)saving=false;if(active&&!destroyed)controls();}
 }
 if($('install-starters'))$('install-starters').addEventListener('click',async()=>{
  if(saving||loading||organizing)return;
  saving=true;controls();status('Installing starter user skills…');
  try{
   const result=await api('/api/skills/starters/install','POST',{});
   saving=false;
   const added=Array.isArray(result?.installed)?result.installed.length:0;
   if(added){expanded.add(ROOT('skill'));expanded.add('category:User-created skills');pendingSelection=key('skill',result.installed[0].id);await load();status('Installed '+added+' starter user skill'+(added===1?'':'s')+' into User-created skills.');}
   else{controls();status('All starter user skills are already in your catalog.');}
  }catch(error){saving=false;controls();status(err(error));}
 });
 $('add').addEventListener('click',()=>{
  if(saving||loading||organizing)return;
  draft();rememberNewDraft();
  if($('new-form').hidden)newReturnSelection=selected;
  const context=items.find(item=>item.key===newContext&&!item.deleted);
  const kind=createdEntry?.kind||uncertainCreation?.kind||context?.kind||'skill';
  hideEditors();selected=null;paint();showNewDraft(kind);
  if(!createdEntry&&!uncertainCreation)$('new-status').textContent='';
  (kind==='tool'?$('new-tool'):$('new-title')).focus?.();
 });
 $('new-kind').addEventListener('change',()=>{
  if(saving||loading||organizing||createdEntry||uncertainCreation)return;
  rememberNewDraft();const kind=$('new-kind').value;
  if(!['skill','layer','tool'].includes(kind))return;
  showNewDraft(kind);$('new-status').textContent='';
 });
 $('new-form').addEventListener('input',()=>{rememberNewDraft();controls();});
 $('new-form').addEventListener('change',()=>{rememberNewDraft();controls();});
 $('new-cancel').addEventListener('click',async()=>{
  if(saving||loading||organizing)return;
  const entry=createdEntry,uncertain=uncertainCreation;
  rememberNewDraft();
  $('new-form').hidden=true;
  if(uncertain){
   const loaded=await load();
   if(loaded===null||uncertainCreation!==uncertain||destroyed||!active)return;
   if(!loaded){
    showNewDraft(uncertain.kind);
    $('new-status').textContent='Creation could not be confirmed. '+uncertain.error+' Refreshing the runtime list also failed. '+lastLoadError+' The draft was retained; review the list before creating another item.';
    return;
   }
   newDrafts.delete(uncertain.kind);uncertainCreation=null;controls();
   status('The runtime list was refreshed. Creation of '+uncertain.title+' was not confirmed: '+uncertain.error+' Review the list before creating another item.');
   return;
  }
  if(entry){
   selected=entry.key;const loaded=await load();
   if(loaded===null||createdEntry!==entry||destroyed||!active)return;
   if(!loaded){showNewDraft(entry.kind);$('new-status').textContent=entry.title+' remains created. Refreshing the list failed. '+lastLoadError;return;}
   status(entry.title+' remains created. '+(!entry.placed?'Its category is not confirmed; Add returns to the assignment recovery.':''));
  }else{
   newDrafts.delete(newKind);
   const target=newReturnSelection&&items.some(item=>item.key===newReturnSelection)?newReturnSelection:items[0]?.key;
   if(target)await select(target);else hideEditors();
  }
 });
 $('new-placement-retry').addEventListener('click',()=>void finishCreation(true));
 $('new-form').addEventListener('submit',async event=>{
  event.preventDefault();if(saving||loading||organizing||createdEntry||uncertainCreation)return;
  rememberNewDraft();
  const kind=newKind,values=newDrafts.get(kind);
  if(kind==='tool'){
   const item=items.find(item=>item.kind==='tool'&&item.id===values.tool);
   if(item)await select(item.key,true);
   return;
  }
  const title=values.title.trim(),text=values.text;
  if(!title||!text.trim())return;
  const content=kind==='skill'?skillWithTitle(text,title):text,limit=kind==='skill'?200000:24000;
  if(content.length>limit){$('new-status').textContent='The '+(kind==='skill'?'complete Markdown document, including its heading,':'instruction')+' must be '+limit.toLocaleString()+' characters or fewer. The draft was retained.';return;}
  if(kind==='layer'&&(!organizationReady||!instructionCategories.has(values.category))){
   $('new-status').textContent='Choose an available instruction category. Refresh if category organization is unavailable.';return;
  }
  saving=true;controls();$('new-status').textContent=kind==='layer'?'Creating instruction…':'Creating skill…';
  try{
   let id;
   if(kind==='layer'){
    const response=await api('/api/execution-layers','PUT',{action:'add',title,role:values.role,text,
     description:values.description,sourceLabel:values.sourceLabel.trim(),order:Number(values.order||0),
     enabled:values.enabled,expectedRevision:revisions.layer});
    id=response.affected;if(Number.isSafeInteger(response.revision))revisions.layer=response.revision;
   }else{id=(await api('/api/skills','POST',{content})).id;}
   if(typeof id!=='string'||!id)throw Error('The creation response did not identify the saved item.');
   createdEntry={kind,id,key:key(kind,id),title,category:values.category,placed:kind!=='layer'};
   saving=false;await finishCreation();
  }catch(error){
   saving=false;
   if(!createdEntry&&(!Number.isInteger(error.status)||error.status>=500))uncertainCreation={kind,title,error:err(error)};
   if(destroyed||!active)return;
   showNewDraft(kind);
   $('new-status').textContent=uncertainCreation
    ?'Creation could not be confirmed. '+err(error)+' The draft was retained. Review the runtime list before creating another item; it may already exist.'
    :err(error)+' The draft was retained.';
   controls();
  }
 });
 $('inspect').addEventListener('click',async()=>{
  const id=$('run-id').value.trim();if(!id)return;
  $('audit-status').textContent='Loading immutable saved instructions…';
  try{const payload=await api('/api/runs/'+enc(id)+'/instructions','GET');
   const output=$('audit-content');output.replaceChildren();
   for(const node of payload.nodes||[]){
    const section=nice(output,'section','','runtime-audit-node');
    nice(section,'h3',node.name||node.nodeId||'Execution node');
    const body=nice(section,'div');
    renderInstructionAudit(body,node.audit);
   }
   if(!(payload.nodes||[]).length)nice(output,'p','No captured instructions were available.');
   $('audit-status').textContent='Captured audit for '+id+' (read only).';
  }catch(error){$('audit-status').textContent=err(error);}
 });
 const beforeUnload=event=>{if(saving||organizing||changed()||editDrafts.size||[...newDrafts.values()].some(value=>value.title||value.text)||(!$('category-form').hidden&&$('category-name').value.trim())||(!$('new-form').hidden&&($('new-title').value||$('new-text').value))){event.preventDefault();event.returnValue='';}};
 const hostWindow=window;
 hostWindow.addEventListener('beforeunload',beforeUnload);
 return{
  enter(){
   if(active||destroyed)return;active=true;
   if(createdEntry&&!saving){if(createdEntry.placed)void finishCreation();else showNewDraft(createdEntry.kind);}
   else void load();
  },
  leave(){active=false;epoch++;loading=false;},
  destroy(){this.leave();destroyed=true;hostWindow.removeEventListener('beforeunload',beforeUnload);mount.replaceChildren();},
  openSkillId(id){const target=items.some(item=>item.key===key('deleted',id))?key('deleted',id):archivedItems.some(item=>item.key===key('archived',id))?key('archived',id):key('skill',id);this.selectItem(target.split(':')[0],id);},
  selectItem(kind,id){const target=key(kind,id);newContext=target;if(!active||loading||!items.length){pendingSelection=target;return;}void select(target,true);}
 };
}
