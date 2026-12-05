import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';

const tabId = '240a8015-107e-4a13-a083-b1e0526a2571';
const origin = 'https://catalog.example.test';
const url = origin + '/library';
const frame = (elements, overrides = {}) => ({frame:'main', url, text:'', elements, ...overrides});
const page = (frames, overrides = {}) => ({browser:'relay', tabId, documentId:tabId + ':7', url, frames, ...overrides});
const anchor = (name, href, overrides = {}) => ({tag:'a', role:'link', ref:'link', name, href, ...overrides});
const input = p => ({success:true, contentItems:[{type:'inputText', text:JSON.stringify(p)}]});
async function setup(t) {
  const dataDir = await mkdtemp(path.join(tmpdir(),'bi-observed-links-'));
  t.after(() => rm(dataDir,{recursive:true,force:true}));
  const store = new TaskExternalContextStore({dataDir, taskId:'sparse'});
  const call = {name:'relay_browser', arguments:{action:'snapshot', tabId}};
  const project = async (p,args={}) => JSON.parse((await store.archiveResult(
    {...call,arguments:{...call.arguments,...args}}, input(p))).contentItems[0].text);
  return {store, project};
}
const filler = Array.from({length:145},(_,i) => ({tag:'button',role:'button',name:'More',
  ref:'button-'+i,pointerObservation:{scope:'frame-local',state:'offscreen'}}));

test('a sparse filtered late anchor retains its literal label, destination and source frame alongside the exact archive', async t => {
  const {project,store} = await setup(t);
  const href = 'https://sources.example.test/work/?id=17';
  const label = '  More people compared measurements — final results  ';
  const cross = frame([...filler,anchor(label,href),anchor('Later wording',href),...filler],
    {frame:'child',url:'https://journals.example.test/review'});
  const p = page([frame([]),cross],{tabs:[{tabId,url}]});
  for (const args of [{},{query:'more'}]) {
    const view = await project(p,args);
    assert(view.reference && view.externalContext);
    assert.equal(view.documentId,p.documentId);
    assert.deepEqual(view.observedLinks,{items:[{frame:'child',sourceOrigin:'https://journals.example.test',label,href}],omitted:0});
    assert.equal(view.discoveryItems,undefined);
    assert(Buffer.byteLength(JSON.stringify(view))<=12000);
    let offset=0, restored='';
    while (offset < view.bytes) {
      const piece=await store.read({reference:view.reference,offset,maxBytes:8192});
      restored+=piece.text;
      offset=piece.nextOffset;
    }
    assert.equal(restored,JSON.stringify(p));
  }
});

test('unsafe, hidden, self, generic and non-anchor destinations do not become sparse choices', async t => {
  const {project} = await setup(t);
  const base = 'https://reader.example.test';
  const rejected = [
    anchor('More', base+'/more'), anchor('Learn more…', base+'/learn'), anchor('Feature notes',url),
    anchor('Private document',base+'/?%61ccess_token=secret'), anchor('Signed offer',base+'/?opaque=AbCd1234'.padEnd(64,'X')),
    anchor('User info','https://name:password@reader.example.test/doc'), anchor('Secret fragment',base+'/#access_token=x'),
    anchor('Credential reset',base+'/reset-password/aZ23bbPX'),
    anchor('Invalid scheme','data:text/html,abc'), anchor('Hidden report',base+'/hidden',{hidden:true}),
    anchor('Disabled article',base+'/disabled',{disabled:true}), anchor('Card pretending to link',base+'/card',{tag:'button'}),
    anchor('API key: not-for-display',base+'/token-label'), anchor('',base+'/untitled'),
  ];
  const p=page([frame([...filler,...rejected,...filler]),frame([anchor('Invisible embedded article',base+'/embedded')],{
    frame:'child',embeddingVisibility:{state:'hidden'}}),frame([anchor('Unknown origin',base+'/unknown')],{frame:'other',url:'about:blank'})]);
  const v=await project(p);
  assert(v.externalContext);
  assert.equal(v.observedLinks,undefined);
  for (const overrides of [{protectedContent:true},{pendingInteraction:{type:'dialog'}},{navigationUnsettled:true}]) {
    assert.equal((await project(page([frame([...filler,anchor('Real title',base+'/doc'),...filler])],overrides))).observedLinks,undefined);
  }
});

test('small responses are unchanged and a full filtered view already keeps its native links',async t=>{
  const {project}=await setup(t);
  const p=page([frame([anchor('Catalog article',origin+'/r')])]);
  assert.deepEqual(await project(p),p);
  const tabs=Array.from({length:200},(_,i)=>({tabId:'other-'+i,url:origin+'/catalog/long-inventory-name/'+i}));
  const filtered=await project({...p,tabs},{query:'catalog'});
  assert.deepEqual(filtered.frames,p.frames);
  assert(filtered.externalContext && !filtered.observedLinks);
});

test('existing repeated items keep precedence and additional literal destinations stay bounded',async t=>{
  const {project}=await setup(t);
  const repeated=Array.from({length:4},(_,i)=>anchor('Record '+i,origin+'/records/'+i,{ref:'record-'+i}));
  const extras=Array.from({length:12},(_,i)=>anchor('Comparative reference '+i,origin+'/related/record-'+i,{ref:'extra-'+i}));
  const p=page([frame([...filler,...repeated,...extras,...filler])]);
  const view=await project(p);
  assert.equal(view.discoveryItems.items.length,4);
  assert.equal(view.observedLinks.items.length,6);
  assert.equal(view.observedLinks.omitted,6);
  assert(view.observedLinks.items.every(item=>item.href.includes('/related/')));
  assert(Buffer.byteLength(JSON.stringify(view))<=12000);
});

test('compressed navigation landings preserve their own observed links and original action evidence',async t=>{
  const {project,store}=await setup(t);
  const href='https://external.example.test/independent-methods';
  const p=page([frame([...filler,anchor('Independent methods report',href),...filler])],{
    observationReceipt:'obs-1728cc07-af65-45bb-b29f-5cfe7fd13c8c',
    warnings:['The original warning is retained.'],
  });
  for (const action of ['open','navigate','back','forward','reload']) {
    const out=await project(p,{action,url:p.url});
    assert(out.observationProjection.partial);
    assert.equal(out.observationReceipt,p.observationReceipt);
    assert.deepEqual(out.warnings,p.warnings);
    assert.deepEqual(out.observedLinks?.items,[{frame:'main',sourceOrigin:origin,label:'Independent methods report',href}]);
    assert.equal((await store.metadata(out.reference)).bytes,Buffer.byteLength(JSON.stringify(p)));
    assert(Buffer.byteLength(JSON.stringify(out))<=12000);
  }
  const effectOnly={effectStatus:'UNKNOWN',message:'Large action receipt. '.repeat(800)};
  assert.deepEqual(await project(effectOnly,{action:'navigate'}),effectOnly);
  assert.equal((await project(p,{action:'click'})).observedLinks,undefined);
});

test('compressed reads and snapshots retain only the observed document title',async t=>{
  const {project}=await setup(t);
  const p=page([frame([...filler,...filler],{title:'Embedded child inventory'})],{title:'Current document — primary inventory'});
  for (const action of ['read','snapshot']) {
    const view=await project(p,{action});
    assert(view.externalContext);
    assert.equal(view.title,p.title);
    assert.equal((await project(page(p.frames),{action})).title,undefined);
    assert.equal((await project({...p,title:'x'.repeat(301)},{action})).title,undefined);
    for (const guard of [{protectedContent:true},{navigationUnsettled:true},{pendingInteraction:{kind:'permission'}}])
      assert.equal((await project({...p,...guard},{action})).title,undefined);
  }
});

test('dense archive retains title without evicting any field or exceeding the byte budget',async t=>{
  const {project}=await setup(t);
  const fields=Array.from({length:160},(_,i)=>({tag:'input',type:'text',name:'Observed field '+i,ref:'field-'+i,value:''}));
  const base=page([frame(fields,{text:'Observed document text. '.repeat(300)})]);
  const before=await project(base);
  const title='Document title '.repeat(20);
  const after=await project({...base,title});
  assert.equal(after.title,title);
  assert.equal(after.formFields.included,before.formFields.included);
  assert.deepEqual(after.formFields.frames,before.formFields.frames);
  assert(before.visibleTextExcerpt.text.startsWith(after.visibleTextExcerpt.text));
  assert(after.visibleTextExcerpt.truncated);
  assert(Buffer.byteLength(JSON.stringify(after))<=12000);
});

test('explicit observed link descriptions use only space left by the same destinations', async t => {
  const {project}=await setup(t);
  const extras=Array.from({length:7},(_,i)=>anchor('Public collection '+i,origin+'/collection-'+i+'-'+ 'a'.repeat(190),{ref:'row-'+i}));
  const baseline=await project(page([frame([...filler,...extras,...filler])]));
  const enhanced=extras.map((el,i)=>({...el,linkDescription:i===0?'Accession records for deposited composers.':
    i===1?'Access token: cannot-expose':i===2?'x'.repeat(201):'Source terms and coverage. '.repeat(7).trim()}));
  const described=await project(page([frame([...filler,...enhanced,...filler])]));
  assert.deepEqual(described.observedLinks.items.map(({description,...link})=>link),baseline.observedLinks.items);
  assert.equal(described.observedLinks.omitted,baseline.observedLinks.omitted);
  assert.equal(described.observedLinks.items[0].description,'Accession records for deposited composers.');
  assert.equal(described.observedLinks.items[1].description,undefined);
  assert.equal(described.observedLinks.items[2].description,undefined);
  assert(Buffer.byteLength(JSON.stringify(described.observedLinks.items))<=2400);
  assert(Buffer.byteLength(JSON.stringify(described))<=12000);
});
