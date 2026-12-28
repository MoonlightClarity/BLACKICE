import {visualPatch} from '../../visual-edits.mjs';
import {compileVisual,visualSvgUrl,VISUAL_COMPOSITION_EXAMPLE} from '../../visual-document.mjs';
import {safeSvgPreview} from '../../svg-preview.mjs';

export function createVisualWorkspace({mount,timeline=null,api,getConversationId,notify=()=>{}}){
 const doc=mount.ownerDocument,section=doc.createElement('section');section.className='next-visuals next-visuals-inline';section.hidden=true;section.setAttribute('aria-label','Conversation visuals');mount.append(section);
 let owner=null,generation=0,cache=null,dialog=null,disposed=false;const records=new Map();
 const clearInline=()=>{if(timeline?.querySelectorAll)for(const node of [...timeline.querySelectorAll('.next-visuals-turn')])node.remove();};
 const targetRunId=artifact=>{const history=Array.isArray(artifact?.history)?artifact.history:[];for(let i=history.length-1;i>=0;i--)if(history[i]?.runId)return history[i].runId;return artifact?.createdRunId||null;};
 const findTurn=runId=>{if(!runId||!timeline?.querySelectorAll)return null;return [...timeline.querySelectorAll('.next-chat-turn')].find(node=>node.dataset?.runId===runId)||null;};
 const turnHost=turn=>{let host=turn.querySelector?.('.next-visuals-turn');if(!host){host=doc.createElement('section');host.className='next-visuals next-visuals-inline next-visuals-turn';host.setAttribute('aria-label','Turn visuals');turn.append(host);}return host;};
 const el=(tag,text,parent=section)=>{const e=doc.createElement(tag);if(text!==undefined)e.textContent=text;parent.append(e);return e;};
 const button=(text,parent,action)=>{const b=el('button',text,parent);b.type='button';b.onclick=()=>Promise.resolve().then(action).catch(error=>notify(error.message));return b;};
 const endpoint=()=>`/api/conversations/${encodeURIComponent(owner)}/visuals`;
 const download=(value,type,name)=>{const url=URL.createObjectURL(new Blob([value],{type}));const a=el('a','',section);a.href=url;a.download=name;a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 function image(record,parent){const url=visualSvgUrl(record.svg)||safeSvgPreview(record.svg);if(url){const img=el('img',undefined,parent);img.src=url;img.alt=record.document.summary;img.className='visual-sheet';if(record.document.kind==='composed'&&!record.document.regions?.length)img.classList.add('visual-sheet-generated');}else el('p','Preview unavailable. The saved text and source remain available.',parent);}
 async function edit(artifactId,revision){
  const selectedOwner=owner,token=generation,url=endpoint();const record=artifactId?await api(url+`?artifactId=${encodeURIComponent(artifactId)}${revision?`&revision=${revision}`:''}`):{document:structuredClone(VISUAL_COMPOSITION_EXAMPLE)};
  if(disposed||token!==generation||selectedOwner!==owner)return;
  dialog?.remove();dialog=doc.createElement('dialog');dialog.className='visual-editor';mount.append(dialog);const panel=dialog;panel.setAttribute('aria-label',artifactId?'Edit visual: '+record.document.title:'Create visual');
  el('h2',artifactId?`${record.document.title} · revision ${record.revision}`:'New visual',panel);
  button('Close',panel,()=>panel.close());panel.addEventListener('close',()=>{panel.remove();if(dialog===panel)dialog=null;});
  const canvas=el('div',undefined,panel);canvas.className='visual-editor-canvas';
  if(artifactId){image(record,canvas);const alternative=el('details',undefined,canvas);el('summary','Read text alternative',alternative);el('pre',record.text,alternative);
   button('Export SVG',panel,()=>download(record.svg,'image/svg+xml',`${artifactId}-r${record.revision}.svg`));
   button('Export editable document',panel,()=>download(JSON.stringify(record.document,null,2),'application/json',`${artifactId}-r${record.revision}.json`));
   button('Export text',panel,()=>download(record.text,'text/plain',`${artifactId}-r${record.revision}.txt`));
   const history=cache?.artifacts.find(a=>a.id===artifactId)?.history||[];const label=el('label','Revision history ',panel),select=el('select',undefined,label);select.setAttribute('aria-label','Revision history');for(const r of history){const option=el('option',`${r.revision} · ${r.actor} · ${r.at}`,select);option.value=r.revision;option.selected=r.revision===record.revision;}select.onchange=()=>void edit(artifactId,Number(select.value)).catch(e=>notify(e.message));
  }
  if(!artifactId)image(compileVisual(record.document),canvas);
  const draft=structuredClone(record.document),fields=[],contentFields=el('div',undefined,panel);let sourceEdited=false,refreshEndpoints=()=>{};contentFields.className='visual-content-fields';
  function field(labelText,target,key){const label=el('label',labelText,contentFields);label.style.display='block';const input=el('textarea',undefined,label);input.value=target[key]??'';if(target.id)input.dataset.objectId=target.id;input.rows=2;input.style.cssText='display:block;width:100%';input.oninput=()=>{target[key]=input.value;source.value=JSON.stringify(draft,null,2);refreshEndpoints();};fields.push(input);}
  el('h3','Edit content',contentFields);field('Title',draft,'title');field('Text alternative / analytical takeaway',draft,'summary');
  for(const item of draft.items||[]){field(`Statement ${(draft.items||[]).indexOf(item)+1}`,item,'label');if(item.status!==undefined)field(`Assessment ${(draft.items||[]).indexOf(item)+1}`,item,'status');}
  for(const link of draft.links||[])field(`${link.from} → ${link.to}`,link,'label');
  for(const group of draft.groups||[])field('Group',group,'label');
  for(const note of draft.notes||[])field('Note',note,'text');
  if(draft.kind==='custom')field('Static SVG source',draft,'svg');
  if(draft.grid){draft.grid.columns.forEach((_,i)=>field(`Column ${i+1}`,draft.grid.columns,i));draft.grid.rows.forEach((row,r)=>row.forEach((_,c)=>field(`Row ${r+1}, ${draft.grid.columns[c]}`,row,c)));}
  for(const region of draft.regions||[]){field('Region '+region.id,region,'label');field('Region text alternative',region,'summary');field('Region SVG source',region,'svg');}
  if(draft.kind==='composed'){
   button('Add item',panel,()=>{if(sourceEdited)throw Error('Reopen the saved document before using simple controls after source edits.');draft.version=2;const item={id:'item-'+crypto.randomUUID().slice(0,8),label:'New item'};(draft.items??=[]).push(item);field('Statement '+draft.items.length,item,'label');source.value=JSON.stringify(draft,null,2);refreshEndpoints();from.value=item.id;});
   const form=el('div',undefined,panel),fromLabel=el('label','From ',form),from=el('select',undefined,fromLabel),toLabel=el('label','To ',form),to=el('select',undefined,toLabel),linkLabel=el('label','Relationship ',form),relation=el('input',undefined,linkLabel);from.value=draft.items?.[0]?.id||'';to.value=draft.items?.[1]?.id||'';relation.value='could explain';refreshEndpoints=()=>{for(const select of [from,to]){const selected=select.value;select.replaceChildren();for(const item of draft.items||[]){const option=el('option',item.label,select);option.value=item.id;}if(draft.items?.some(i=>i.id===selected))select.value=selected;}};refreshEndpoints();
   button('Add connection',form,()=>{if(sourceEdited)throw Error('Reopen after source edits.');if(!draft.items?.some(i=>i.id===from.value)||!draft.items?.some(i=>i.id===to.value))throw Error('Choose existing item IDs shown beside their labels.');draft.version=2;const link={id:'link-'+crypto.randomUUID().slice(0,8),from:from.value,to:to.value,label:relation.value,uncertain:true};(draft.links??=[]).push(link);field(link.from+' to '+link.to,link,'label');source.value=JSON.stringify(draft,null,2);});
  }
  const advanced=el('details',undefined,panel);el('summary','Structure and source editor (JSON)',advanced);el('p','Add, remove or reposition items, connections, groups, grid cells and notes. Custom SVG uses kind “custom”, svg, title and summary. Editing source disables the simple fields until you reopen.',advanced);
  const source=el('textarea',undefined,advanced);source.setAttribute('aria-label','Editable visual document JSON');source.value=JSON.stringify(draft,null,2);source.rows=18;source.style.cssText='width:100%;font-family:monospace';source.oninput=()=>{sourceEdited=true;fields.forEach(f=>f.disabled=true);};
  if(record.svg&&draft.kind==='composed')button('Fork as custom SVG',panel,()=>{source.value=JSON.stringify({version:1,kind:'custom',title:draft.title,summary:draft.summary,svg:record.svg},null,2);sourceEdited=true;fields.forEach(f=>f.disabled=true);advanced.open=true;status.textContent='Saving will create a separate custom visual. The original composition and its history remain editable.';});
  const status=el('p','',panel);status.setAttribute('role','status');const preview=el('div',undefined,canvas);preview.className='visual-draft-preview';
  button('Preview draft',panel,()=>{try{const result=compileVisual(JSON.parse(source.value));preview.replaceChildren();image(result,preview);const alternative=el('details',undefined,preview);el('summary','Read text alternative',alternative);el('pre',result.text,alternative);canvas.querySelector(':scope > img')?.remove();status.textContent='Draft is valid. Nothing has been saved.';}catch(e){status.textContent=e.message;}});
  let pending=null;const save=button(artifactId?'Save new revision':'Create visual',panel,async()=>{
   if(owner!==selectedOwner)return;save.disabled=true;
   try{const document=JSON.parse(source.value);compileVisual(document);const signature=JSON.stringify(document),operations=artifactId?visualPatch(record.document,document):null,fork=record.document.kind==='composed'&&document.kind==='custom',revising=artifactId&&!fork;if(!pending||pending.signature!==signature)pending={signature,args:{action:revising&&operations?.length?'patch':revising?'revise':'create',requestId:crypto.randomUUID(),...(revising&&operations?.length?{operations}:{document}),...(revising?{artifactId,expectedRevision:record.revision}:{})}};
    const result=await api(url,'POST',pending.args);status.textContent=`Saved revision ${result.revision}.`;await refresh(true);if(owner===selectedOwner)await edit(result.id,result.revision);
   }catch(e){status.textContent=e.message+' Your draft remains here. If another edit was saved, copy your draft before opening the latest revision.';}finally{save.disabled=false;}
  });
  if(artifactId&&record.revision!==record.currentRevision){save.disabled=true;el('p','Historical revision. Open the latest revision to edit; exports retain this exact version.',panel);button('Open latest revision',panel,()=>edit(artifactId));}
  const controls=el('div',undefined,panel);controls.className='visual-editor-controls';for(const child of [...panel.children])if(child!==canvas&&child!==controls&&child.tagName!=='H2'&&child.textContent!=='Close')controls.append(child);
  const toolbar=el('div',undefined,canvas);toolbar.className='visual-zoom';let zoom=1;const scale=()=>{for(const img of canvas.querySelectorAll('img')){img.style.width=zoom===1?'100%':(zoom*100)+'%';img.style.maxWidth=zoom===1?'100%':'none';}};button('Zoom in',toolbar,()=>{zoom=Math.min(3,zoom+.25);scale();});button('Zoom out',toolbar,()=>{zoom=Math.max(1,zoom-.25);scale();});button('Fit',toolbar,()=>{zoom=1;scale();});
  dialog.showModal();
  // Begin at readable native size; Fit is an explicit choice when the figure is wider than the pane.
  const initialImage=canvas.querySelector('img');const readable=()=>{if(!initialImage?.naturalWidth)return;const available=canvas.clientWidth-48;zoom=Math.max(1,Math.min(3,initialImage.naturalWidth/Math.max(200,available)));scale();};
  if(initialImage?.complete)readable();else initialImage?.addEventListener('load',readable,{once:true});
 }
 async function renderArtifacts(value,token,url){
  clearInline();section.replaceChildren();let fallbackCount=0;
  for(const artifact of value.artifacts){
   const key=`${owner}:${artifact.id}:${artifact.revision}`;
   let record=records.get(key);
   if(!record){record=await api(url+`?artifactId=${encodeURIComponent(artifact.id)}&revision=${artifact.revision}`);if(disposed||token!==generation)return;records.set(key,record);}
   const turn=findTurn(targetRunId(artifact)),host=turn?turnHost(turn):section;
   if(!turn)fallbackCount++;
   const card=el('article',undefined,host);card.className='visual-artifact-card';card.setAttribute('aria-label',artifact.title);
   const disclosure=el('details',undefined,card);disclosure.className='visual-artifact-disclosure';
   const summary=el('summary',`${artifact.title||'Drawing'} · rev ${artifact.revision}`,disclosure);summary.className='visual-artifact-summary';
   const body=el('div',undefined,disclosure);body.className='visual-artifact-body';
   image(record,body);button('Inspect figure',body,()=>edit(artifact.id));const details=el('details',undefined,body);el('summary','Text alternative',details);el('pre',record.text,details).style.whiteSpace='pre-wrap';
  }
  section.hidden=fallbackCount===0;
 }
 async function refresh(force=false){
  if(disposed)return;const selected=getConversationId();if(selected!==owner){owner=selected;generation++;cache=null;records.clear();dialog?.close();clearInline();section.replaceChildren();section.hidden=true;}
  if(!owner||owner==='new'){clearInline();section.hidden=true;return;}
  if(cache&&!force){
   if(!cache.artifacts.length){clearInline();section.hidden=true;return;}
   const token=++generation,url=endpoint();try{await renderArtifacts(cache,token,url);}catch(e){if(token===generation)notify(e.message);}return;
  }
  const token=++generation,url=endpoint();try{const value=await api(url);if(disposed||token!==generation)return;cache=value;
   if(!value.artifacts.length){clearInline();section.replaceChildren();section.hidden=true;return;}
   await renderArtifacts(value,token,url);
  }catch(e){if(token===generation)notify(e.message);}
 }
 return {refresh,onEvent(event){if(event.type==='visual.updated'&&event.data?.conversationId===owner)void refresh(true);},cancel(){generation++;owner=null;cache=null;records.clear();dialog?.close();clearInline();section.replaceChildren();section.hidden=true;},destroy(){disposed=true;generation++;records.clear();clearInline();dialog?.remove();section.remove();}};
}
