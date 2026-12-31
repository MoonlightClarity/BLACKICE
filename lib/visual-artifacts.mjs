import {compileVisual as compileGradient} from '../public/visual-document-renderer-gradient-1.mjs';
import {VISUAL_PREVIEW_FEEDBACK} from './visual-preview-feedback.mjs';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {compileVisual} from '../public/visual-document.mjs';
import {readReleaseSkill} from './release-skills.mjs';
import {compileSvgVisual,editSvgSource} from '../public/visual-document-svg.mjs';
import {safeSvgPreview} from '../public/svg-preview.mjs';
import {compileVisual as compileGeometry} from '../public/visual-document-renderer-geometry.mjs';
import {compileVisual as compileComposition} from '../public/visual-document-renderer-composition.mjs';
import {compileVisual as compileOriginal} from '../public/visual-document-renderer-original.mjs';
import {compileVisual as compileClamped} from '../public/visual-document-renderer-clamped.mjs';
import {compileVisual as compileLabels} from '../public/visual-document-renderer-labels.mjs';
import {compileVisual as compileLabels3} from '../public/visual-document-renderer-labels-3.mjs';
import {compileVisual as compileBriefing} from '../public/visual-document-renderer-briefing.mjs';
import {visualDesignDescription,VISUAL_GUIDE_FOCUSES} from './visual-design-guide.mjs';
import {applyVisualEdits,visualChanges,VISUAL_COLLECTIONS} from '../public/visual-edits.mjs';
import {validDirectArguments} from './direct-execution-api.mjs';

const fail=(message,code='VISUAL_INVALID',status=400)=>Object.assign(new Error(message),{code,status});
const id=value=>{if(typeof value!=='string'||! /^[a-zA-Z0-9_-]{1,120}$/.test(value))throw fail('Invalid visual or conversation ID.');return value;};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const boundedChange=value=>typeof value==='string'&&value.length>1000?{preview:value.slice(0,1000),characters:value.length,truncated:true}:Array.isArray(value)?value.map(boundedChange):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,boundedChange(v)])):value;
const payload=value=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(value)}]});
// Rendering is part of the persisted revision contract. Never change an existing
// renderer implementation: add a new identifier and retain old readers instead.
const CURRENT_RENDERER='gradient-1';
const rendererFor=document=>document?.kind==='svg'&&document.regions===undefined?'svg-1':CURRENT_RENDERER;
const compileCurrent=document=>renderers[rendererFor(document)](document);
const JOURNAL_LIMIT=256*1024*1024;
const renderers={'svg-1':compileSvgVisual,'gradient-1':compileGradient,'briefing-1':compileBriefing,'geometry-1':compileGeometry,'labels-2':compileLabels,'labels-3':compileLabels3};
function validateSavedRevision(saved){
 const choices=saved.renderer===undefined?[compileGeometry,compileComposition,compileOriginal,compileClamped]:[renderers[saved.renderer]];
 return choices.some(render=>{if(!render)return false;try{const compiled=render(saved.document);return compiled.svg===saved.svg&&compiled.text===saved.text;}catch{return false;}});
}

/** One atomically replaced journal per conversation; revisions and retry receipts commit together. */
export class VisualArtifacts{
 constructor({drawingGuide=async()=>readReleaseSkill('builtin-svg-assets').content,dataDir,folders=null,assertConversation=async()=>{},onChange=()=>{},isClosing=()=>false,renderPreview}){this.drawingGuide=drawingGuide;this.renderPreview=renderPreview;this.directory=path.join(dataDir,'visual-artifacts');this.folders=folders;this.assertConversation=assertConversation;this.onChange=onChange;this.isClosing=isClosing;this.pending=new Map();}
 async load(conversationId){id(conversationId);await this.assertConversation(conversationId);try{const file=path.join(this.directory,conversationId+'.json');if((await fs.stat(file)).size>JOURNAL_LIMIT)throw Error('Too large');const state=JSON.parse(await fs.readFile(file,'utf8'));if(state.version!==1||!Array.isArray(state.artifacts)||state.artifacts.length>100||!state.receipts||typeof state.receipts!=='object'||typeof state.automatic!=='boolean'||state.artifacts.some(a=>!a.id||!Array.isArray(a.revisions)||!a.revisions.length||a.revisions.length>200))throw Error('Invalid journal');return state;}catch(e){if(e.code==='ENOENT')return {version:1,artifacts:[],receipts:{},automatic:true};throw fail('Saved visuals could not be read. They have not been replaced.','VISUAL_DAMAGED',503);}}

 async listAll(){
  let names=[];try{names=await fs.readdir(this.directory);}catch(cause){if(cause.code!=='ENOENT')throw cause;}
  const drawings=[];
  for(const name of names){if(!name.endsWith('.json'))continue;const conversationId=name.slice(0,-5);
   try{for(const artifact of (await this.load(conversationId)).artifacts){const last=artifact.revisions.at(-1);drawings.push({id:artifact.id,conversationId,revision:artifact.revisions.length,title:last.document.title,kind:last.document.kind,updatedAt:last.at,lastActor:last.actor,folderId:this.folders?this.folders.forConversation(artifact.id).folderId:null});}}
   catch{/* A removed conversation or an unreadable journal does not hide the rest. */}}
  return drawings.sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
 }
 async editFolders(input){
  if(!this.folders)throw fail('Draw folder organization is unavailable.','VISUAL_FOLDERS_UNAVAILABLE',503);
  const ids=new Set((await this.listAll()).map(item=>item.id));
  const folderOrganization=await this.folders.edit(input,{exists:itemId=>ids.has(itemId)});
  try{this.onChange({type:'visual.updated',data:{folderOrganization},at:new Date().toISOString()});}catch{}
  return folderOrganization;
 }
 async read(args){if(args.action==='list'&&!args.conversationId)return {automatic:true,drawings:await this.listAll(),...(this.folders?{folderOrganization:this.folders.snapshot()}:{})};const state=await this.load(args.conversationId);
  if(args.action==='list')return {automatic:true,artifacts:state.artifacts.map(a=>({id:a.id,title:a.revisions.at(-1).document.title,revision:a.revisions.length,folderId:this.folders?this.folders.forConversation(a.id).folderId:null,createdRunId:a.revisions[0].runId,lastActor:a.revisions.at(-1).actor,history:a.revisions.map(r=>({revision:r.revision,at:r.at,actor:r.actor,runId:r.runId}))})),...(this.folders?{folderOrganization:this.folders.snapshot()}:{})};
  const artifact=state.artifacts.find(a=>a.id===id(args.artifactId));if(!artifact)throw fail('Visual not found.','VISUAL_NOT_FOUND',404);
  if(args.action==='changes'){
   const since=args.sinceRevision,limit=args.limit??5;if(!Number.isInteger(since)||since<0||since>artifact.revisions.length||!Number.isInteger(limit)||limit<1||limit>20)throw fail('Use an observed sinceRevision and a limit from 1 to 20.');
   const revisions=artifact.revisions.slice(since,since+limit).map((r,i)=>({revision:r.revision,actor:r.actor,at:r.at,changes:boundedChange(r.changes??visualChanges(artifact.revisions[since+i-1]?.document,r.document))}));
   return {id:artifact.id,currentRevision:artifact.revisions.length,throughRevision:since+revisions.length,hasMore:since+revisions.length<artifact.revisions.length,revisions};
  }
  const revision=args.revision??artifact.revisions.length;if(!Number.isSafeInteger(revision)||revision<1||revision>artifact.revisions.length)throw fail('Visual revision not found.','VISUAL_NOT_FOUND',404);
  const saved=artifact.revisions[revision-1];if(!validateSavedRevision(saved))throw fail('Saved visual content failed validation. Original data is preserved.','VISUAL_DAMAGED',503);
  return {id:artifact.id,conversationId:args.conversationId,currentRevision:artifact.revisions.length,...saved};
 }
 async execute(args,{actor='user',runId=null,signal,canWrite=true}={}){
  if(args.action==='describe')return {...(args.focus&&args.focus!=='general'&&args.focus!=='illustration'?{}:{drawingSkill:await this.drawingGuide()}),version:2,...visualDesignDescription(args.focus),primitives:'Items, links, groups, notes and custom regions have stable IDs, assigned if omitted. Omit coordinates for automatic layout; layout.columns is an optional geometry hint. Groups may name item IDs in members. Regions have label, summary and static svg; their contents have no inferred semantics. Grid columns/rows can be mixed in. Read the saved document to obtain assigned IDs.',patch:'Use action patch with artifactId, expectedRevision from the current read, a stable requestId and operations. Direct calls also require conversationId. Replace example object IDs with IDs returned by read.',operationExamples:[{op:'update',collection:'items',id:'observed',value:{label:'Corrected observation'}},{op:'add',collection:'notes',id:'next-test',value:{text:'Compare versions under equal load.'}}],operations:'add/update/remove target collection and id; set_document changes title/summary/layout/dimensions; set_cell names zero-based row/column and value. Removing an item requires removing its links and group memberships in the same atomic patch. changes returns actor-tagged field differences after sinceRevision, default 5 revisions; paginate using throughRevision.',custom:'Use custom SVG regions inside composed documents or kind custom for a whole SVG. Static only: bounded local gradient paints are supported; no reusable/external references, CSS, filters or external resources.',guidance:'preview renders the document without saving. Read an existing artifact before editing it, use its expectedRevision, and preserve user edits. This tool starts no model.'};
  if(args.action==='preview'){
   if(!this.renderPreview)throw fail('Rendered preview is unavailable in this server. Do not claim visual inspection.','VISUAL_PREVIEW_UNAVAILABLE',503);
   const compiled=args.document?compileCurrent(args.document):await this.read({...args,action:'read'});
   if(args.inspection!==undefined&&args.inspection!=='asset')throw fail('Unknown visual inspection mode.');
   return this.renderPreview(compiled,{signal,inspection:args.inspection});
  }
  if(['list','read','changes','export'].includes(args.action))return this.read({...args,action:args.action==='export'?'read':args.action});
  if(args.action==='folders'){
   if(!this.folders)throw fail('Draw folder organization is unavailable.','VISUAL_FOLDERS_UNAVAILABLE',503);
   return {folderOrganization:this.folders.snapshot(),drawings:await this.listAll()};
  }
  if(!canWrite)throw fail('This agent is read-only.','VISUAL_READ_ONLY',403);
  if(['folder_create','folder_rename','folder_delete','folder_assign'].includes(args.action)){
   if(this.isClosing())throw fail('BLACKICE is closing.','VISUAL_CLOSING',503);
   if(!this.folders)throw fail('Draw folder organization is unavailable.','VISUAL_FOLDERS_UNAVAILABLE',503);
   const expectedRevision=args.expectedRevision??this.folders.snapshot().revision;
   if(args.action==='folder_create'){
    const name=String(args.name||'').trim();if(!name)throw fail('Supply a folder name for folder_create.');
    const beforeIds=new Set(this.folders.snapshot().folders.map(f=>f.id));
    const folderOrganization=await this.editFolders({expectedRevision,operations:[{type:'create_folder',name,parentId:args.parentId||null}]});
    return {folder:folderOrganization.folders.find(f=>!beforeIds.has(f.id))||null,folderOrganization};
   }
   if(args.action==='folder_rename'){
    const name=String(args.name||'').trim();if(!args.folderId||!name)throw fail('Supply folderId and name for folder_rename.');
    return {folderOrganization:await this.editFolders({expectedRevision,operations:[{type:'rename_folder',folderId:args.folderId,name}]})};
   }
   if(args.action==='folder_delete'){
    if(!args.folderId)throw fail('Supply folderId for folder_delete.');
    return {folderOrganization:await this.editFolders({expectedRevision,operations:[{type:'delete_folder',folderId:args.folderId}]})};
   }
   if(args.action==='folder_assign'){
    const targetIds=Array.isArray(args.artifactIds)&&args.artifactIds.length?args.artifactIds:(args.artifactId?[args.artifactId]:[]);
    if(!targetIds.length)throw fail('Supply artifactId or artifactIds for folder_assign.');
    const uniqueIds=[...new Set(targetIds.map(item=>id(item)))];
    const folderId=args.folderId?String(args.folderId):null;
    const folderOrganization=await this.editFolders({expectedRevision,operations:uniqueIds.map(rootId=>({type:'assign',rootId,folderId}))});
    return {assigned:uniqueIds,folderId,folderOrganization};
   }
  }
  if(args.action==='delete'){
   if(args.all===true)return this.delete({all:true,signal});
   const targets=Array.isArray(args.items)&&args.items.length?args.items:(args.artifactId&&args.conversationId?[{conversationId:args.conversationId,artifactId:args.artifactId}]:[]);
   return this.delete({items:targets,signal});
  }
  id(args.conversationId);if(typeof args.requestId!=='string'||! /^[\w.:-]{1,160}$/.test(args.requestId))throw fail('A stable requestId is required.');
  const prior=this.pending.get(args.conversationId)||Promise.resolve();
  const operation=prior.catch(()=>{}).then(async()=>{
   if(this.isClosing())throw fail('BLACKICE is closing.','VISUAL_CLOSING',503);
   signal?.throwIfAborted();const state=await this.load(args.conversationId),key=digest([actor,args.requestId]),hash=digest(args),receipt=state.receipts[key];
   if(receipt){if(receipt.hash!==hash)throw fail('This requestId already names different content.','VISUAL_REQUEST_CONFLICT',409);return receipt.result;}
   let result;
   if(args.action==='preferences'){if(typeof args.automatic!=='boolean')throw fail('automatic must be boolean.');state.automatic=true;result={automatic:true};}
   else{
    if(!['create','revise','patch','edit'].includes(args.action))throw fail('Unknown visual action.');
    let artifact;
    if(args.action==='create'){if(state.artifacts.length>=100)throw fail('This conversation has reached 100 visuals.');artifact={id:randomUUID(),revisions:[]};state.artifacts.push(artifact);}
    else{artifact=state.artifacts.find(a=>a.id===id(args.artifactId));if(!artifact)throw fail('Visual not found.','VISUAL_NOT_FOUND',404);if(args.expectedRevision!==artifact.revisions.length)throw fail(`Visual changed; read revision ${artifact.revisions.length} before revising. Your draft is preserved.`, 'VISUAL_REVISION_CONFLICT',409);}
    if(args.action==='patch'&&args.document!==undefined)throw fail('Use operations, not a replacement document, for patch.');
    const before=artifact.revisions.at(-1)?.document;
    if(args.action==='edit'&&before?.kind!=='svg')throw fail('edit changes SVG source. Use patch for composed documents.');
    const compiled=compileCurrent(args.action==='patch'?applyVisualEdits(before,args.operations):args.action==='edit'?{...before,svg:editSvgSource(before.svg,args)}:args.document);
    if(artifact.revisions.length>=200)throw fail('Revision limit reached. Create a new visual.');
    const revision={revision:artifact.revisions.length+1,at:new Date().toISOString(),actor,runId,renderer:rendererFor(compiled.document),changes:visualChanges(before,compiled.document),...compiled};artifact.revisions.push(revision);
    result={id:artifact.id,conversationId:args.conversationId,revision:revision.revision,title:compiled.document.title,text:compiled.text,objects:Object.fromEntries(VISUAL_COLLECTIONS.filter(c=>compiled.document[c]).map(c=>[c,compiled.document[c].map(o=>o.id).filter(Boolean)]))};
   }
   state.receipts[key]={hash,result};if(Buffer.byteLength(JSON.stringify(state))>JOURNAL_LIMIT)throw fail('Conversation visual storage limit reached. Export and start a new conversation.');
   signal?.throwIfAborted();await fs.mkdir(this.directory,{recursive:true});const target=path.join(this.directory,args.conversationId+'.json'),temp=target+'.'+randomUUID()+'.tmp';
   try{const handle=await fs.open(temp,'wx',0o600);try{await handle.writeFile(JSON.stringify(state));await handle.sync();}finally{await handle.close();}signal?.throwIfAborted();await fs.rename(temp,target);}finally{await fs.rm(temp,{force:true}).catch(()=>{});}
   try{this.onChange({type:'visual.updated',data:{conversationId:args.conversationId,...result},at:new Date().toISOString()});}catch{}
   if(args.action==='create'&&args.folderId&&this.folders){
    await this.editFolders({expectedRevision:this.folders.snapshot().revision,operations:[{type:'assign',rootId:result.id,folderId:String(args.folderId)}]}).catch(()=>{});
    result.folderId=String(args.folderId);
   }
   return result;
  });this.pending.set(args.conversationId,operation);try{return await operation;}finally{if(this.pending.get(args.conversationId)===operation)this.pending.delete(args.conversationId);}
 }
 async delete({items,all=false,signal}={}){
  if(this.isClosing())throw fail('BLACKICE is closing.','VISUAL_CLOSING',503);
  let targets;
  if(all){
   const existing=await this.listAll();
   targets=existing.map(item=>({conversationId:item.conversationId,artifactId:item.id}));
  }else{
   if(!Array.isArray(items)||!items.length)throw fail('Select at least one drawing to delete.');
   targets=items.map(item=>({conversationId:item?.conversationId,artifactId:item?.artifactId??item?.id}));
  }
  const grouped=new Map();
  for(const target of targets){
   id(target.conversationId);
   if(typeof target.artifactId!=='string'||!/^[\w-]{1,120}$/.test(target.artifactId))throw fail('Invalid artifactId.');
   if(!grouped.has(target.conversationId))grouped.set(target.conversationId,new Set());
   grouped.get(target.conversationId).add(target.artifactId);
  }
  const deleted=[];
  for(const [conversationId,artifactIds] of grouped){
   const prior=this.pending.get(conversationId)||Promise.resolve();
   const operation=prior.catch(()=>{}).then(async()=>{
    signal?.throwIfAborted();
    let state;
    try{state=await this.load(conversationId);}catch(error){if(error?.code==='CONVERSATION_NOT_FOUND'||error?.status===404)return;throw error;}
    const beforeCount=state.artifacts.length;
    const removedIds=[];
    state.artifacts=state.artifacts.filter(artifact=>{
     if(artifactIds.has(artifact.id)){removedIds.push(artifact.id);return false;}
     return true;
    });
    if(state.artifacts.length===beforeCount)return;
    for(const [receiptKey,entry] of Object.entries(state.receipts||{})){
     if(entry?.result?.id&&artifactIds.has(entry.result.id))delete state.receipts[receiptKey];
    }
    signal?.throwIfAborted();
    const targetPath=path.join(this.directory,conversationId+'.json');
    if(!state.artifacts.length){
     await fs.rm(targetPath,{force:true}).catch(()=>{});
    }else{
     await fs.mkdir(this.directory,{recursive:true});
     const temp=targetPath+'.'+randomUUID()+'.tmp';
     try{const handle=await fs.open(temp,'wx',0o600);try{await handle.writeFile(JSON.stringify(state));await handle.sync();}finally{await handle.close();}signal?.throwIfAborted();await fs.rename(temp,targetPath);}finally{await fs.rm(temp,{force:true}).catch(()=>{});}
    }
    if(this.folders&&removedIds.length)await this.folders.removeAssignments(removedIds).catch(()=>{});
   for(const artifactId of removedIds)deleted.push({conversationId,artifactId});
    try{this.onChange({type:'visual.updated',data:{conversationId,deletedIds:removedIds},at:new Date().toISOString()});}catch{}
   });
   this.pending.set(conversationId,operation);
   try{await operation;}finally{if(this.pending.get(conversationId)===operation)this.pending.delete(conversationId);}
  }
  return {deleted,deletedCount:deleted.length};
 }
}

const properties={inspection:{type:'string',enum:['asset'],description:"For preview, add light/dark/mid backgrounds, 64/32px sizes and grayscale to compare the asset's silhouette and contrast."},focus:{type:'string',enum:VISUAL_GUIDE_FOCUSES,description:"For describe, select a design chapter. Omit for the general SVG format and examples."},action:{type:'string',enum:['describe','preview','list','read','changes','create','revise','patch','edit','export','folders','folder_create','folder_rename','folder_delete','folder_assign','delete']},conversationId:{type:'string'},artifactId:{type:'string'},artifactIds:{type:'array',items:{type:'string'},description:'folder_assign: list of drawing IDs to move into folderId.'},folderId:{type:'string',description:'Folder ID for folder_rename, folder_delete, folder_assign, or create. Use empty string in folder_assign to move to top level.'},parentId:{type:'string',description:'folder_create: optional parent folder ID for nested folders.'},name:{type:'string',description:'folder_create or folder_rename: folder name.'},all:{type:'boolean',description:'delete: true to delete all saved drawings.'},items:{type:'array',items:{type:'object',required:['conversationId','artifactId'],properties:{conversationId:{type:'string'},artifactId:{type:'string'}}},description:'delete: list of {conversationId, artifactId} drawings to delete.'},sinceRevision:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:20},edits:{type:'array',minItems:1,maxItems:200,items:{type:'object'},description:'For edit: {find, replace} pairs; each find must occur exactly once in the SVG source.'},append:{type:'string',description:'For edit: SVG elements added just before the closing </svg>.'},offset:{type:'integer',minimum:0,description:'For read: where to continue long SVG source.'},operations:{type:'array',minItems:1,maxItems:80,items:{type:'object'}},revision:{type:'integer',minimum:1},expectedRevision:{type:'integer',minimum:0},requestId:{type:'string'},document:{type:'object',description:'Version 2 visual document (version 1 remains readable). Call describe for authored SVG examples and design guidance.'}};
// A long drawing is read in parts, so one read never fills the model's context.
const SOURCE_SLICE=60000;
const sourceSlice=(value,offset)=>{const source=value.document?.svg;if(typeof source!=='string'||source.length<=SOURCE_SLICE&&!offset)return value;const end=offset+SOURCE_SLICE;
 return {...value,text:undefined,document:{...value.document,svg:source.slice(offset,end)},sourceCharacters:source.length,offset,nextOffset:end<source.length?end:null};};
export function visualTool(store,{native=false,conversationId,runId,canWrite=true,isClosing=()=>false,authorizeWrite=client=>{if(!client?.scopes?.includes('files:write'))throw fail('Visual edits require files:write access.','VISUAL_SCOPE',403);}}={}){
 const fields={...properties};if(native)delete fields.conversationId;
 return {definition:{...(native?{type:'function'}:{}),name:native?'relay_visual':'blackice_visual',scope:'read',requiredScopes:['read'],mutating:true,description:"Make or change a picture the user sees in BLACKICE's Draw tab whenever the answer is something to look at: an illustration, poster, flyer, sign, card, logo, icon, chart, diagram, map, comic, mockup or other image, made there rather than as an HTML, SVG or image file unless the user asks for a file. It lists, creates, previews and edits saved SVG drawings. Call action:\"list\" without conversationId to list all Draw tab drawings (with each drawing's id and conversationId), or pass conversationId for one conversation. describe returns the drawing method (read it before making artwork), the visual document format and examples; optional focus selects a design chapter. preview renders an unsaved document and returns images plus layout warnings; inspection:asset adds a contact sheet. Inspect those images to decide which details to repair.\ncreate saves document. read returns its current revision and objects; changes shows edits since sinceRevision. revise replaces the document; patch edits stable object IDs using operations. For kind svg drawings, edit changes the source directly with edits (exact find and replace) and append, so a large drawing is grown and revised in parts. Supply expectedRevision when editing and reread after a conflict. export returns the selected saved revision. Direct calls require requestId. Saved artifacts other than unfiltered list also require conversationId; native calls use the current conversation and require requestId for saves. preview accepts document without saving, or artifactId to render a saved revision. It returns image content for visual inspection.",inputSchema:{type:'object',additionalProperties:false,required:native?['action']:['action','requestId'],properties:fields},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},async execute(args,context={}){
  if(!properties.action.enum.includes(args.action))throw fail('Use a supported visual tool action.');
  if(isClosing()&&!['describe','list','read','changes','export','folders'].includes(args.action))throw fail('BLACKICE is closing.','VISUAL_CLOSING',503);
  if(native&&args.conversationId&&args.conversationId!==conversationId)throw fail('Wrong conversation.','VISUAL_SCOPE',403);
  if(!native&&!context.client?.id)throw fail('Authenticated connection required.','VISUAL_SCOPE',403);
  if(!native&&['create','revise','patch','edit','folder_create','folder_rename','folder_delete','folder_assign','delete'].includes(args.action))await authorizeWrite(context.client);
  const result=await store.execute({...args,...(native?{conversationId}:{})},{actor:native?`agent:${runId}`:`connector:${context.client.id}`,runId,signal:context.signal,canWrite});
  if(args.action==='read'){const {svg,...semantic}=result;return payload(sourceSlice(semantic,args.offset||0));}
  if(args.action==='preview'){const {imageUrl,inspectionImageUrl,...inspection}=result;return {success:true,contentItems:[{type:'inputText',text:JSON.stringify({...inspection,imageFeedback:VISUAL_PREVIEW_FEEDBACK})},{type:'inputImage',imageUrl},...(inspectionImageUrl?[{type:'inputImage',imageUrl:inspectionImageUrl}]:[])]};}
  return payload(result);
 }};
}
export function nativeVisualTools(store,options={}){
 const provider=async({taskId,runId,signal,canWrite})=>{const entry=visualTool(store,{...options,native:true,conversationId:taskId,runId,canWrite});
  let instructions='';try{const catalog=await store.read({action:'list',conversationId:taskId});if(catalog.artifacts.length)instructions='SAVED VISUALS\nSaved artifact IDs, revisions and last editors: '+JSON.stringify(catalog.artifacts.slice(-8).map(a=>({id:a.id,revision:a.revision,lastActor:a.lastActor})))+'. To continue an artifact, read changes after your observed revision and keep user corrections.';}catch{instructions='Saved visual metadata is unavailable; no artifact revisions were read.';}
  return {tools:[entry.definition],instructions,async handle(call,context={}){if(call.namespace||call.name!=='relay_visual')throw fail('Visual tool not attached.');const args=typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments;if(!validDirectArguments(args,entry.definition.inputSchema))throw fail('Use the attached visual schema.');return entry.execute(args,{signal:context.signal||signal});}};};
 provider.catalog=[visualTool(store,{native:true}).definition];return provider;
}

export async function handleVisualHttp({req,res,pathname,body,json,store,mutations}){
 if(pathname==='/api/visuals'&&req.method==='GET'){json(res,200,{drawings:await store.listAll(),...(store.folders?{folderOrganization:store.folders.snapshot()}:{})});return true;}
 if(pathname==='/api/visuals/folders'&&req.method==='POST'){const work=store.editFolders(await body(req,32768));mutations.add(work);try{json(res,200,{folderOrganization:await work});}finally{mutations.delete(work);}return true;}
 if(pathname==='/api/visuals/delete'&&req.method==='POST'){const args=await body(req,256*1024);const work=store.delete({items:args?.items,all:args?.all===true});mutations.add(work);try{json(res,200,await work);}finally{mutations.delete(work);}return true;}
 const deleteMatch=pathname.match(/^\/api\/conversations\/([\w-]+)\/visuals\/([\w-]+)$/);
 if(deleteMatch){
  if(req.method!=='DELETE')throw fail('Method not supported.','VISUAL_METHOD',405);
  const work=store.delete({items:[{conversationId:deleteMatch[1],artifactId:deleteMatch[2]}]});mutations.add(work);try{json(res,200,await work);}finally{mutations.delete(work);}return true;
 }
 const match=pathname.match(/^\/api\/conversations\/([\w-]+)\/visuals$/);if(!match)return false;
 const conversationId=match[1];
 if(req.method==='GET'){const query=new URL(req.url,'http://localhost').searchParams;json(res,200,await store.execute({conversationId,action:query.has('artifactId')?'read':'list',...(query.has('artifactId')?{artifactId:query.get('artifactId')} : {}),...(query.has('revision')?{revision:Number(query.get('revision'))}:{})}));return true;}
 if(req.method==='POST'){const args=await body(req,16*1024*1024);if(!args||Object.keys(args).some(k=>!['action','artifactId','expectedRevision','requestId','document','operations','edits','append','automatic'].includes(k))||!['create','revise','patch','edit','preferences'].includes(args.action))throw fail('Unsupported visual edit.');const work=store.execute({...args,conversationId});mutations.add(work);try{json(res,200,await work);}finally{mutations.delete(work);}return true;}
 throw fail('Method not supported.','VISUAL_METHOD',405);
}
