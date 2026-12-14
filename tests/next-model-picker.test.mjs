import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createGroupedModelPicker} from '../public/next/core/model-picker.mjs';
import {connectionDefaultModels} from '../public/connection-models.mjs';
import {chatOptionChoices,validateChatOptions} from '../public/next/chat/options-model.mjs';
import {paintModels} from '../public/next/chat/render.mjs';

const providers=[{id:'zeta',name:'Zeta API'},{id:'alpha',name:'Alpha API'}];
const model=(id,extra={})=>({id,providerId:id.split('::')[0],displayName:id.split('::')[1],available:true,...extra});
const free={freeVariant:true,pricingSource:'provider-reported',pricing:{prompt:'0',completion:'0'}};
const catalog=[
  model('alpha::free-low',{contextWindowTokens:32000,...free,supportsTools:true,inputModalities:['text']}),
  model('alpha::paid-high',{contextWindowTokens:256000,pricing:{prompt:'0.01',completion:'0.02'},supportsTools:true,inputModalities:['text','image']}),
  model('alpha::free-vision',{contextWindowTokens:128000,...free,supportsTools:true,inputModalities:['text','image']}),
  model('alpha::unknown',{contextWindowTokens:null,supportsTools:false}),
  model('zeta::other',{contextWindowTokens:64000,...free,supportsTools:false}),
];
function fixture(t,{models=catalog,selected='default',hidden=[],modelProviders=providers,subscriptionProviders=[],onEnableProvider,onSetupProvider,onOpenAvailability,api}={}){
  const dom=planningDOM(t),select=dom.element('select');select.id='test-model';dom.mount.append(select);
  const choices=[{id:'default',label:'Automatic'},...models.map(item=>({id:item.id,label:item.displayName,disabled:item.available===false}))];
  if(!choices.some(item=>item.id===selected))choices.push({id:selected,label:selected,disabled:true});
  for(const item of choices){const option=dom.element('option');option.setAttribute('value',item.id);option.textContent=item.label;select.append(option);}select.value=selected;
  const changes=[];select.dispatchEvent=event=>{void select.dispatch(event.type,{target:select},true);return true;};select.addEventListener('change',()=>changes.push(select.value));
  let status={providers:modelProviders,subscriptionProviders,models,runtimeSettings:{hiddenModelProviders:hidden}};
  const picker=createGroupedModelPicker({select,api,onSetupProvider,onOpenAvailability,onEnableProvider:onEnableProvider&&(async id=>{
    const fresh=await onEnableProvider(id);
    if(fresh){status={...status,...fresh};for(const choice of choices){const metadata=(status.models||[]).find(model=>model.id===choice.id);if(metadata)choice.disabled=metadata.available===false;}picker.update({models:choices,status,selected:select.value});}
    return fresh;
  })});
  picker.update({models:choices,status,selected});t.after(()=>picker.destroy());
  const panel=()=>dom.document.querySelector('#test-model-picker'),trigger=()=>dom.$('.next-model-picker-trigger');
  return{...dom,select,picker,changes,choices,panel,trigger,
    rows:()=>panel().querySelectorAll('[data-model-value]'),groups:()=>panel().querySelectorAll('details[data-model-provider]'),
    async open(){await trigger().dispatch('click',{},true);},
    async query(value){const input=panel().querySelector('input[type="search"]');input.value=value;await input.dispatch('input',{},true);},
    async expand(id){const group=panel().querySelector(`details[data-model-provider="${id}"]`);assert.ok(group,'Provider group exists: '+id);group.open=true;await group.dispatch('toggle');},
    update(next={}){status={...status,...next};picker.update({models:choices,status,selected:select.value});},
  };
}


test('hidden-provider restore section starts collapsed and preserves deliberate expansion only while open',async t=>{
 const f=fixture(t,{hidden:['alpha'],api:async()=>({hiddenModelProviders:[]})});
 await f.open();
 let hidden=f.panel().querySelector('details.next-model-picker-hidden');
 assert.ok(hidden,'hidden provider controls are discoverable');
 assert.equal(hidden.open,false,'hidden provider section must not be expanded initially');
 assert.equal(hidden.querySelector('[data-provider-action="restore"]').dataset.providerId,'alpha');
 hidden.open=true;
 await hidden.dispatch('toggle',{},true);
 f.update({providers:[...providers,{id:'extra',name:'Extra'}]});
 hidden=f.panel().querySelector('details.next-model-picker-hidden');
 assert.equal(hidden.open,true,'a deliberate expansion should persist through a picker repaint');
 f.picker.close();
 await f.open();
 hidden=f.panel().querySelector('details.next-model-picker-hidden');
 assert.equal(hidden.open,false,'each fresh picker opening resets hidden providers to collapsed');
 assert.deepEqual(f.changes,[],'inspecting hidden providers must not change the selected model');
});

test('provider groups are sorted and collapsed initially, with bounded rows added only when opened',async t=>{
  const many=Array.from({length:121},(_,index)=>model('alpha::model-'+String(index).padStart(3,'0')));
  const f=fixture(t,{models:[model('zeta::first'),...many]});await f.open();
  assert.deepEqual(f.groups().map(group=>group.dataset.modelProvider),['alpha','zeta']);
  assert.ok(f.groups().every(group=>group.open===false));assert.deepEqual(f.rows().map(row=>row.dataset.modelValue),['default']);
  await f.expand('alpha');assert.equal(f.rows().filter(row=>row.dataset.modelValue!=='default').length,80);
  await f.panel().querySelector('[data-model-more="alpha"]').dispatch('click',{},true);
  assert.equal(f.rows().filter(row=>row.dataset.modelValue!=='default').length,121);
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
  await f.panel().dispatch('keydown',{key:'Escape',target:f.panel()},true);
  assert.equal(f.panel().hidden,true);assert.equal(f.document.activeElement,f.trigger());
  await f.open();assert.ok(f.groups().every(group=>!group.open),'Reopening starts with collapsed providers.');
});

test('Show more focuses the newly exposed models across intermediate and final pages',async t=>{
  const models=Array.from({length:161},(_,i)=>model('alpha::m'+String(i).padStart(3,'0'),{available:i!==80}));
  const f=fixture(t,{models});await f.open();await f.expand('alpha');
  const more=()=>f.panel().querySelector('[data-model-more="alpha"]');
  await more().dispatch('click',{},true);
  assert.equal(f.document.activeElement.dataset.modelValue,'alpha::m081');
  await more().dispatch('click',{},true);
  assert.equal(f.document.activeElement.dataset.modelValue,'alpha::m160');
  assert.equal(more(),null);assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
});

test('Show more keeps focus on the group if the entire last page is unavailable',async t=>{
  const models=Array.from({length:81},(_,i)=>model('alpha::m'+String(i).padStart(3,'0'),{available:i!==80}));
  const f=fixture(t,{models});await f.open();await f.expand('alpha');
  await f.panel().querySelector('[data-model-more="alpha"]').dispatch('click',{},true);
  assert.equal(f.document.activeElement,f.groups()[0].querySelector('summary'));
});

test('name and provider search retain alphabetical choices without capability filters or limit ordering',async t=>{
  const f=fixture(t);await f.open();await f.query('Alpha');
  assert.deepEqual(f.groups().map(group=>group.dataset.modelProvider),['alpha']);assert.ok(f.groups()[0].open);
  assert.equal(f.panel().querySelector('select'),null);assert.equal(f.panel().querySelector('input[type="checkbox"]'),null);
  assert.deepEqual(f.rows().map(row=>row.dataset.modelValue),['alpha::free-low','alpha::free-vision','alpha::paid-high','alpha::unknown']);
  await f.query('unknown');assert.deepEqual(f.rows().map(row=>row.dataset.modelValue),['alpha::unknown'],'A model without tools or reported limits remains discoverable.');
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
  await f.rows()[0].dispatch('click',{},true);assert.equal(f.select.value,'alpha::unknown');assert.deepEqual(f.changes,['alpha::unknown']);
});

test('hiding a provider retains the active selection and native hidden flags remain separate',async t=>{
  const native={id:'native-hidden',providerId:'codex',displayName:'Native hidden',available:true,hidden:true};
  const f=fixture(t,{models:[...catalog,native],selected:'alpha::free-low'});await f.open();await f.expand('alpha');
  f.update({runtimeSettings:{hiddenModelProviders:['alpha']}});
  assert.equal(f.select.value,'alpha::free-low');assert.deepEqual(f.changes,[]);
  assert.match(f.trigger().textContent,/free-low/);assert.match(f.trigger().textContent,/Alpha API/);assert.doesNotMatch(f.trigger().textContent,/Hidden provider/);
  assert.equal(f.groups().some(group=>group.dataset.modelProvider==='alpha'),false);
  assert.equal(f.groups().some(group=>group.dataset.modelProvider==='codex'),true,'Native catalog hidden flag does not hide its provider.');
  await f.expand('codex');assert.ok(f.rows().some(row=>row.dataset.modelValue==='native-hidden'));
});

test('unavailable or missing selected models stay selected while discovery updates',async t=>{
  const f=fixture(t,{selected:'retired::old'});await f.open();f.update({runtimeSettings:{hiddenModelProviders:['retired']}});
  assert.equal(f.select.value,'retired::old');assert.match(f.trigger().textContent,/retired::old/);assert.deepEqual(f.changes,[]);
  const choices=chatOptionChoices({models:[{id:'offline',available:false}]},{model:'offline'});
  assert.ok(choices.models.some(row=>row.id==='offline'&&row.disabled));assert.equal(choices.selected.model,'offline');
  const missing=chatOptionChoices({models:[]},{model:'saved-but-missing'});
  assert.ok(missing.models.some(row=>row.id==='saved-but-missing'&&row.disabled),'Missing selected model gets a retained unavailable option.');
});

test('identical status paints preserve search input and group focus without dispatching changes',async t=>{
  const f=fixture(t);await f.open();await f.query('Alpha');const input=f.panel().querySelector('input[type="search"]');input.focus();
  const group=f.groups()[0];for(let i=0;i<10;i++)f.update({execution:{activeCount:i}});
  assert.equal(f.panel().querySelector('input[type="search"]'),input);assert.equal(input.value,'Alpha');assert.equal(f.document.activeElement,input);assert.equal(f.groups()[0],group);assert.deepEqual(f.changes,[]);
  f.picker.destroy();assert.equal(f.select.hidden,false);assert.equal(f.document.querySelector('#test-model-picker'),null);
});

test('Chat paints retain unavailable and missing native values instead of selecting the default',()=>{
  const ownerDocument={createDocumentFragment(){return{children:[],append(node){this.children.push(node);}};},createElement(){return{value:'',textContent:'',disabled:false};}};
  const select={ownerDocument,options:[],value:'offline',replaceChildren(fragment){this.options=fragment.children;this.value=this.options[0]?.value||'';},setAttribute(){}};
  paintModels({model:select},{models:[{id:'offline',available:false}]},{model:'offline'});assert.equal(select.value,'offline');
  paintModels({model:select},{models:[]},{model:'saved-but-missing'});assert.equal(select.value,'saved-but-missing');
  paintModels({model:select},{models:[{id:'hidden::selected',available:true}],runtimeSettings:{hiddenModelProviders:['hidden']}},{model:'hidden::selected'});assert.equal(select.value,'hidden::selected');
});


test('Chat reasoning preserves a conflicting saved effort across repaint and shows fixed model controls as read-only',()=>{
  const ownerDocument={
    createDocumentFragment(){return {children:[],append(node){this.children.push(node);}};},
    createElement(){return {};},
  };
  const effort={ownerDocument,value:'',options:[],replaceChildren(fragment){this.options=fragment.children;}};
  const status={models:[
    {id:'adjustable',supportedReasoningEfforts:['low','high'],defaultReasoningEffort:'low'},
    {id:'fixed',providerId:'google-account',supportsReasoningSelection:false,fixedEffort:'high'},
    {id:'unknown'},
  ]};
  paintModels({effort},status,{model:'adjustable',effort:'ultra'});
  const unavailable=effort.options.find(option=>option.value==='ultra');
  assert.equal(effort.value,'ultra');
  assert.equal(unavailable.disabled,true);
  assert.match(unavailable.textContent,/unavailable/);
  assert.throws(()=>validateChatOptions(status,{model:'adjustable',effort:effort.value}),/Ultra/);
  paintModels({effort},status,{model:'adjustable',effort:'default'});
  assert.equal(effort.disabled,false);
  assert.equal(effort.value,'low');
  assert.equal(effort.options[0].textContent,'Low');
  assert.equal(effort.options.some(option=>['default','inherit'].includes(option.value)),false);
  assert.equal(validateChatOptions(status,{model:'adjustable',effort:effort.value}).effort,'low');
  paintModels({effort},status,{model:'fixed',effort:'ultra'});
  assert.equal(effort.disabled,true);
  assert.equal(effort.value,'default');
  assert.equal(effort.options.length,1);
  assert.equal(effort.options[0].textContent,'High (fixed)');
  paintModels({effort},status,{model:'unknown',effort:'default'});
  assert.equal(effort.disabled,false);
  assert.equal(effort.value,'medium');
  assert.equal(effort.options.some(option=>['default','inherit'].includes(option.value)),false);
  assert.match(effort.options.find(option=>option.value==='high').textContent,/unverified/);
});

test('picker shows model names and providers without capability, pricing or context details',async t=>{
  const sourced=model('alpha::referenced',{contextWindowTokens:400000,maxOutputTokens:64000,contextWindowSource:'model-reference',contextWindowObservedAt:'2026-10-30T12:00:00Z',contextWindowEvidence:{label:'Official catalog',modelId:'underlying-model',url:'https://models.example/model',endpointSpecific:false},supportsTools:true,inputModalities:['text','image'],...free});
  const f=fixture(t,{models:[sourced],selected:'default'});await f.open();await f.expand('alpha');
  const row=f.panel().querySelector('[data-model-value="alpha::referenced"]');
  assert.equal(row.textContent,'referenced');assert.match(f.groups()[0].querySelector('summary').textContent,/Alpha API/);
  assert.equal(f.panel().querySelector('[data-model-details]'),null);assert.equal(f.panel().querySelector('a'),null);
  assert.doesNotMatch(f.panel().textContent,/context|output|Tools|Vision|Free only|Official catalog|Details|Observed|Limits unknown/i);
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
  await row.dispatch('click',{},true);assert.equal(f.select.value,'alpha::referenced');assert.deepEqual(f.changes,['alpha::referenced']);
  assert.equal(f.trigger().querySelector('.next-model-picker-title').textContent,'referenced');assert.equal(f.trigger().querySelector('.next-model-picker-subtitle').textContent,'Alpha API');
});

test('native hidden models remain selectable and unavailable models retain accessible reasons without extra metadata',async t=>{
  const hidden={id:'native-hidden',displayName:'Native hidden',providerId:'codex',hidden:true,available:true,contextWindowTokens:196000,contextWindowSource:'runtime-reported',runtimeDefaultContextWindowTokens:196000,maxContextWindowTokens:1000000};
  const candidate={id:'native-candidate',displayName:'Candidate',providerId:'codex',available:false,source:'runtime-candidate',availabilityReason:'This model is not available for the current connection.'};
  const choices=chatOptionChoices({models:[hidden,candidate],codex:{connected:true,authenticated:true}},{model:'native-hidden'});
  assert.ok(choices.models.some(model=>model.id==='native-hidden'));assert.equal(choices.models.find(model=>model.id==='native-candidate').disabled,true,'Unavailable candidates can be displayed but cannot be selected.');
  const f=fixture(t,{models:[hidden,candidate],selected:'native-hidden'});await f.open();await f.expand('codex');const row=f.panel().querySelector('[data-model-value="native-hidden"]');
  assert.equal(row.textContent,'Native hidden✓');assert.equal(row.querySelector('small'),null);
  assert.equal(row.disabled,false);assert.equal(f.select.value,'native-hidden');assert.deepEqual(f.changes,[]);
  const unavailable=f.panel().querySelector('[data-model-value="native-candidate"]');assert.equal(unavailable.disabled,true);assert.equal(unavailable.textContent,'Candidate');assert.equal(unavailable.getAttribute('aria-description'),candidate.availabilityReason);
  await unavailable.dispatch('click',{},true);assert.equal(f.select.value,'native-hidden');assert.deepEqual(f.changes,[]);
});

test('keyboard navigation and focus survive discovery updates with exact model IDs preserved',async t=>{
  const f=fixture(t,{models:[model('alpha::one'),model('alpha::two')]});await f.open();await f.query('Alpha');
  const summary=f.groups()[0].querySelector('summary'),row=f.panel().querySelector('[data-model-value="alpha::one"]');
  summary.focus();await f.panel().dispatch('keydown',{key:'ArrowDown',target:summary},true);assert.equal(f.document.activeElement,row);
  f.update({models:[model('alpha::one',{contextWindowTokens:128000,supportsTools:false}),model('alpha::two')]});
  const updated=f.panel().querySelector('[data-model-value="alpha::one"]');assert.equal(f.document.activeElement,updated);assert.equal(updated.textContent,'one');
  await f.panel().dispatch('keydown',{key:'ArrowDown',target:updated},true);assert.equal(f.document.activeElement.dataset.modelValue,'alpha::two');
  await updated.dispatch('click',{},true);assert.equal(f.select.value,'alpha::one');assert.deepEqual(f.changes,['alpha::one']);
});

test('disabled credential-ready API models offer one explicit enable action and preserve the selection until it succeeds',async t=>{
  const id='openrouter_free::vendor/exact:free',disabled=model(id,{available:false}),other=model('zeta::other');
  const provider={id:'openrouter_free',name:'OpenRouter',enabled:false,credentialsReady:true,models:[{id:'vendor/exact:free'}]},calls=[];
  let resolve;const pending=new Promise(done=>{resolve=done;});
  const f=fixture(t,{models:[disabled,other],selected:other.id,modelProviders:[provider,...providers],onEnableProvider:async value=>{calls.push(value);return pending;}});
  await f.open();await f.expand(provider.id);
  const row=f.panel().querySelector('[data-model-value="'+id+'"]');
  assert.equal(row.disabled,false);assert.match(row.textContent,/Enable connection/);assert.deepEqual(calls,[]);
  const selecting=row.dispatch('click',{},true);
  assert.deepEqual(calls,[id]);assert.equal(f.select.value,other.id);assert.deepEqual(f.changes,[]);
  await row.dispatch('click',{},true);assert.equal(calls.length,1,'Pending activation is not duplicated.');
  resolve({providers:[{...provider,enabled:true},...providers],models:[{...disabled,available:true},other]});await selecting;
  assert.equal(f.select.value,id);assert.deepEqual(f.changes,[id]);assert.equal(f.panel().hidden,true);
});

test('failed activation retains the exact saved chat model and reports a recoverable error',async t=>{
  const provider={id:'alpha',name:'Alpha API',enabled:false,credentialsReady:true,models:[{id:'candidate'}]},candidate=model('alpha::candidate',{available:false}),other=model('zeta::other');
  const f=fixture(t,{models:[candidate,other],selected:other.id,modelProviders:[provider,...providers.filter(p=>p.id!=='alpha')],onEnableProvider:async()=>{throw Error('Connection changed. Refresh Models settings.');}});
  await f.open();await f.expand('alpha');await f.panel().querySelector('[data-model-value="alpha::candidate"]').dispatch('click',{},true);
  assert.equal(f.select.value,other.id);assert.deepEqual(f.changes,[]);assert.equal(f.panel().hidden,false);
  assert.match(f.panel().querySelector('[role="status"]').textContent,/Connection changed/);
});

test('closing and reopening the picker during activation cannot change a later selection',async t=>{
  const provider={id:'alpha',name:'Alpha API',enabled:false,credentialsReady:true,models:[{id:'candidate'}]},candidate=model('alpha::candidate',{available:false}),other=model('zeta::other');
  let resolve;const pending=new Promise(done=>{resolve=done;});
  const f=fixture(t,{models:[candidate,other],selected:other.id,modelProviders:[provider,...providers.filter(p=>p.id!=='alpha')],onEnableProvider:()=>pending});
  await f.open();await f.expand('alpha');const selecting=f.panel().querySelector('[data-model-value="alpha::candidate"]').dispatch('click',{},true);
  f.picker.close();await f.open();
  resolve({providers:[{...provider,enabled:true},...providers.filter(p=>p.id!=='alpha')],models:[{...candidate,available:true},other]});await selecting;
  assert.equal(f.select.value,other.id);assert.deepEqual(f.changes,[]);
});

test('missing API credentials remain diagnosed without enabling a connection or rewriting the selected model',async t=>{
  const candidate=model('alpha::candidate',{available:false,availabilityReason:'Add API credentials in Settings > Models.'}),provider={id:'alpha',name:'Alpha API',enabled:false,credentialsReady:false,models:[{id:'candidate'}]};
  let calls=0;const f=fixture(t,{models:[candidate],selected:candidate.id,modelProviders:[provider],onEnableProvider:async()=>{calls++;}});
  await f.open();await f.expand('alpha');const row=f.panel().querySelector('[data-model-value="alpha::candidate"]');
  assert.equal(row.disabled,true);assert.match(row.getAttribute('aria-description'),/credentials.*Settings/);
  await row.dispatch('click',{},true);assert.equal(calls,0);assert.equal(f.select.value,candidate.id);assert.deepEqual(f.changes,[]);
});

const vibeProvider=extra=>({id:'mistral-vibe',name:'Mistral Vibe Code',type:'subscription-cli',installed:true,authenticated:false,available:false,models:[],...extra});

test('Antigravity grouped families appear in the grouped picker and expose account refresh when listed',async t=>{
  const hydrogen=model('google-account::gemini-4-hydrogen',
    {providerType:'subscription-cli',displayName:'Gemini 4 Hydrogen',supportedReasoningEfforts:['low','medium','high','xhigh'],defaultReasoningEffort:'high',
      reasoningAliases:['low','medium','high','xhigh'].map(level=>({id:'google-account::gemini-4-hydrogen-'+level,effort:level}))});
  const account={id:'google-account',name:'Google Antigravity',type:'subscription-cli',available:true,models:[{id:'gemini-4-hydrogen',name:'Gemini 4 Hydrogen'}]};
  const f=fixture(t,{models:[hydrogen],selected:hydrogen.id,subscriptionProviders:[account,vibeProvider()],
    api:assert.fail,onSetupProvider:assert.fail});
  await f.open();await f.query('Hydrogen');
  assert.equal(f.rows().some(row=>row.dataset.modelValue==='google-account::gemini-4-hydrogen'),true);
  assert.equal(f.select.value,hydrogen.id);
  await f.query('');
  assert.ok(f.panel().querySelector('[data-provider-id="google-account"]'));
  assert.equal(f.panel().querySelector('[data-model-setup-provider="mistral-vibe"]'),null);
  assert.deepEqual(f.changes,[]);
});

test('a deleted API does not appear as a raw-ID group, default or historical model label', async t => {
  const api='api_66f1dcbb06d7', removed=model(api+'::example'), active=model('alpha::working');
  const f=fixture(t,{models:[removed,active],selected:removed.id,modelProviders:[...providers,{id:api,name:'Venice'}]});
  await f.open();
  assert.match(f.trigger().textContent,/Venice/);
  const status={providers,models:[active],defaultModel:removed.id,defaultModelSelection:removed.id,defaultModelAvailable:false};
  const chat=chatOptionChoices(status,{model:removed.id});
  f.picker.update({models:chat.models,status,selected:chat.selected.model});
  assert.match(f.trigger().textContent,/API connection removed/);
  assert.doesNotMatch(f.trigger().textContent,new RegExp(api));
  assert.equal(f.groups().some(group=>group.dataset.modelProvider===api),false);
  assert.deepEqual(f.changes,[],'Removing a provider must not select another route or change the saved chat.');
  const missing=connectionDefaultModels(status).find(item=>item.value===removed.id);
  assert.equal(missing.disabled,true);
  assert.doesNotMatch(missing.label,new RegExp(api));
  assert.doesNotMatch(chat.defaultInfo.label,new RegExp(api));
  assert.throws(()=>validateChatOptions(status,{model:'default'}),/connection was removed/);
  assert.throws(()=>validateChatOptions(status,{model:removed.id}),/connection was removed/);
  assert.equal(validateChatOptions(status,{model:active.id}).model,active.id);
});

test('picker hides and restores a provider directly without changing its selected model; refresh uses live endpoint',async t=>{
  const calls=[];let hidden=[];
  const api=async(route,method,body)=>{calls.push({route,method,body});if(route.includes('visibility')){hidden=body.hidden?[body.providerId]:[];return {hiddenModelProviders:hidden};}return {catalogAvailable:true};};
  const f=fixture(t,{selected:'alpha::free-low',api});await f.open();
  const action=(id,name)=>f.panel().querySelector('[data-provider-id="'+id+'"][data-provider-action="'+name+'"]');
  // The fixture DOM has limited compound selector support; match controls by dataset.
  const control=(id,name)=>Array.from(f.panel().querySelectorAll('[data-provider-action]')).find(node=>node.dataset.providerId===id&&node.dataset.providerAction===name);
  await control('alpha','refresh').dispatch('click',{},true);
  assert.deepEqual(calls.at(-1),{route:'/api/providers/alpha/models',method:'POST',body:{refresh:true,pruneUnlisted:true,limit:1}});
  await control('alpha','hide').dispatch('click',{},true);
  assert.equal(f.groups().some(g=>g.dataset.modelProvider==='alpha'),false);assert.equal(f.select.value,'alpha::free-low');assert.deepEqual(f.changes,[]);
  await control('alpha','restore').dispatch('click',{},true);
  assert.equal(f.groups().some(g=>g.dataset.modelProvider==='alpha'),true);
  await control('codex','refresh').dispatch('click',{},true);
  assert.equal(calls.at(-1).route,'/api/codex/models?refresh=true');assert.deepEqual(f.changes,[]);
});

test('a delayed visibility response cannot undo newer settings from another window',async t=>{
  let release;const response=new Promise(resolve=>release=resolve);const api=()=>response;
  const f=fixture(t,{selected:'alpha::free-low',hidden:['alpha','zeta'],api});await f.open();
  const control=Array.from(f.panel().querySelectorAll('[data-provider-action]')).find(node=>node.dataset.providerId==='alpha'&&node.dataset.providerAction==='restore');
  const pending=control.dispatch('click',{},true);
  f.update({runtimeSettings:{hiddenModelProviders:['zeta']}});
  f.update({runtimeSettings:{hiddenModelProviders:[]}});
  release({hiddenModelProviders:['zeta']});await pending;
  assert.deepEqual(f.groups().map(group=>group.dataset.modelProvider),['alpha','zeta']);
  assert.equal(f.select.value,'alpha::free-low');assert.deepEqual(f.changes,[]);
});

test('request health and catalog observation updates leave open picker controls, focus and scroll intact',async t=>{
  const f=fixture(t,{api:async()=>({})});await f.open();await f.expand('alpha');
  const results=f.panel().querySelector('.next-model-picker-results');
  const action=()=>f.panel().querySelectorAll('[data-provider-action]').find(node=>node.dataset.providerId==='alpha'&&node.dataset.providerAction==='hide');
  const focused=action(),group=f.groups()[0],row=f.rows().find(node=>node.dataset.modelValue==='alpha::free-low');
  focused.focus();results.scrollTop=175;
  f.update({providers:providers.map(provider=>({...provider,updatedAt:'2026-12-02T06:00:00Z',lastSuccessAt:'2026-12-02T06:00:01Z',lastFailure:null})),
    models:catalog.map(model=>({...model,contextWindowObservedAt:'2026-12-02T06:00:02Z',modelLimitLookup:{status:'resolved',checkedAt:'2026-12-02T06:00:02Z'}}))});
  assert.equal(action(),focused);assert.equal(focused.isConnected,true);assert.equal(f.groups()[0],group);assert.equal(f.rows().find(node=>node.dataset.modelValue==='alpha::free-low'),row);
  assert.equal(f.document.activeElement,focused);assert.equal(results.scrollTop,175);
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
});

test('necessary picker changes preserve provider action focus and scroll while updating availability',async t=>{
  const f=fixture(t,{api:async()=>({})});await f.open();await f.expand('alpha');
  const results=f.panel().querySelector('.next-model-picker-results');
  const action=()=>f.panel().querySelectorAll('[data-provider-action]').find(node=>node.dataset.providerId==='alpha'&&node.dataset.providerAction==='hide');
  action().focus();results.scrollTop=175;
  f.update({models:catalog.map(model=>model.id==='alpha::free-low'?{...model,available:false,availabilityReason:'Connection needs attention.'}:model)});
  const row=f.rows().find(node=>node.dataset.modelValue==='alpha::free-low');
  assert.equal(row.disabled,true);assert.match(row.getAttribute('aria-description'),/needs attention/);
  assert.equal(f.document.activeElement,action());assert.equal(results.scrollTop,175);
  await f.query('free');assert.equal(results.scrollTop,0,'A new search starts at its first result.');
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
});

test('picker counts concrete same-named connections and explains visible, matching and hidden scope',async t=>{
  const ids=['one','two','three'],sameNames=ids.map(id=>({id,name:'Custom API',type:'compatible',models:[{id:'shared'}]}));
  const f=fixture(t,{modelProviders:sameNames,models:ids.map(id=>model(id+'::shared')),api:async()=>({})});await f.open();
  const summary=()=>f.panel().querySelector('.next-model-picker-summary').textContent;
  assert.equal(f.groups().length,3);assert.equal(summary(),'3 visible models across 3 connections.');
  f.update({runtimeSettings:{hiddenModelProviders:['two']}});
  assert.equal(f.groups().length,2);assert.equal(summary(),'2 visible models across 2 connections. 1 hidden connection. Restore in Hidden providers.');
  await f.query('one');assert.equal(summary(),'1 matching model across 1 connection.');
  await f.query('two');assert.equal(summary(),'No visible models match. 1 hidden connection matches. Restore in Hidden providers.');
  assert.equal(f.panel().querySelectorAll('[data-provider-action="restore"]').length,1);
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
});

test('unchanged asynchronous availability does not detach controls while actual unavailability still updates',async t=>{
  let deliver,checks=0;const pending=new Promise(resolve=>deliver=resolve);
  const f=fixture(t,{api:async()=>({}),onOpenAvailability:()=>++checks===1?pending:Promise.resolve({'alpha::free-low':'Model file is unavailable.'})});
  await f.open();await f.expand('alpha');
  const action=f.panel().querySelectorAll('[data-provider-action]').find(node=>node.dataset.providerId==='alpha'&&node.dataset.providerAction==='hide');
  action.focus();deliver({});await new Promise(setImmediate);
  assert.equal(action.isConnected,true);assert.equal(f.document.activeElement,action);
  f.picker.close();await f.open();await f.expand('alpha');
  const unavailable=f.rows().find(node=>node.dataset.modelValue==='alpha::free-low');
  assert.equal(unavailable.disabled,true);assert.match(unavailable.textContent,/Model file is unavailable/);
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
});

test('provider fallback identity changes update grouping and an active provider-name search',async t=>{
  const f=fixture(t,{models:[model('alpha::one')],modelProviders:[{providerId:'other',name:'Shared connection'}]});await f.open();
  assert.match(f.groups()[0].querySelector('summary').textContent,/alpha/);
  f.update({providers:[{providerId:'alpha',name:'Shared connection'}]});
  assert.match(f.groups()[0].querySelector('summary').textContent,/Shared connection/);
  await f.query('shared connection');assert.equal(f.groups().length,1);
  f.update({providers:[{providerId:'other',name:'Shared connection'}]});
  assert.equal(f.groups().length,0);
  assert.equal(f.select.value,'default');assert.deepEqual(f.changes,[]);
});

test('active native accounts and stored APIs refresh through their own catalog paths',async t=>{
  const calls=[];
  const subscriptionProviders=[{id:'minimax-account',name:'MiniMax Code'},{id:'google-account',name:'Google Antigravity'}];
  const f=fixture(t,{models:[model('google-account::gemini')],modelProviders:providers,subscriptionProviders,
    api:async(...args)=>{calls.push(args);return {models:[]};}});
  await f.open();
  const refresh=id=>f.panel().querySelectorAll('[data-provider-action="refresh"]').find(node=>node.dataset.providerId===id);
  assert.equal(refresh('minimax-account').getAttribute('aria-label'),'Refresh MiniMax Code');
  await refresh('minimax-account').dispatch('click',{},true);
  assert.equal(refresh('google-account').getAttribute('aria-label'),'Refresh Google Antigravity');
  await refresh('google-account').dispatch('click',{},true);
  await refresh('codex').dispatch('click',{},true);
  await refresh('alpha').dispatch('click',{},true);
  assert.deepEqual(calls,[
    ['/api/providers/minimax-account/models','POST',{}],
    ['/api/providers/gemini-account/models','POST',{}],
    ['/api/codex/models?refresh=true','GET',undefined,{deadlineMs:120000}],
    ['/api/providers/alpha/models','POST',{refresh:true,pruneUnlisted:true,limit:1},{deadlineMs:120000}],
  ]);
  f.update({providers:[...providers,{id:'minimax-account',name:'Existing MiniMax API',preset:'compatible'}]});
  assert.equal(refresh('minimax-account').getAttribute('aria-label'),'Refresh Existing MiniMax API');
  await refresh('minimax-account').dispatch('click',{},true);
  assert.deepEqual(calls.at(-1),['/api/providers/minimax-account/models','POST',{refresh:true,pruneUnlisted:true,limit:1},{deadlineMs:120000}]);
  assert.deepEqual(f.changes,[]);
});

test('Chat and Config offer every discovered MiniMax variant under its native account', async t => {
  const ids = ['M4','M3.1-Flash','M3'].flatMap(name => ['', 'thinking'].map(variant => 'minimax-account::m:minimax:MiniMax-' + name + ':v:' + variant));
  const rows = ids.map(id => model(id, {providerType:'subscription-cli', supportsReasoningSelection:false}));
  const account = {id:'minimax-account', name:'MiniMax Code', type:'subscription-cli', available:true};
  const status = {providers:[], subscriptionProviders:[account], models:rows, defaultModel:ids[0], defaultModelSelection:ids[0]};
  const chat = paintModels({}, status, {model:'default'});
  const f = fixture(t, {models:chat.models.filter(row => row.id !== 'default'), modelProviders:[]});
  f.picker.update({models:chat.models, status, selected:chat.selected.model});
  assert.deepEqual(chat.models.slice(1).map(row => row.id), ids);
  assert.equal(chat.defaultInfo.id, ids[0]);
  assert.deepEqual(connectionDefaultModels(status).filter(row => row.value.startsWith('minimax-account::') && !row.disabled).map(row => row.value), ids);
  for (const id of ids) {
    await f.open(); await f.expand(account.id);
    const row = f.rows().find(button => button.dataset.modelValue === id);
    assert.ok(row && !row.disabled, id);
    await row.dispatch('click', {}, true);
    assert.equal(f.select.value, id);
    assert.equal(validateChatOptions(status, {model:f.select.value}).model, id);
  }
});

test('a registered account without a catalog is unavailable while a deleted API is identified as removed', () => {
  const id = 'future-account::opaque:model';
  const status = {providers:[], subscriptionProviders:[], nativeAccountIds:['future-account'], models:[], defaultModel:id, defaultModelSelection:id, defaultModelAvailable:false};
  const choices = chatOptionChoices(status, {model:id});
  assert.equal(choices.defaultInfo.id, id);
  assert.equal(choices.defaultInfo.available, false);
  assert.equal(choices.models.find(row => row.id === id).disabled, true);
  assert.match(connectionDefaultModels(status).find(row => row.value === id).label, /unavailable/i);
  assert.throws(() => validateChatOptions(status, {model:id}), /Choose an available model/);
  assert.throws(() => validateChatOptions(status, {model:'deleted-api::opaque:model'}), /connection was removed/);
});

test('Chat explains a rejected native variant on the saved selection and default while offering only selectable models', async t => {
  const account='minimax-account', raw='m:minimax:MiniMax-M3:v:', id=account+'::'+raw;
  const reason='MiniMax Code rejected this model’s non-thinking mode. Choose its thinking variant.';
  const rejected={id:raw,name:'MiniMax M3 non-thinking',reason};
  const allowed=['M4:v:','M4:v:thinking','M3:v:thinking','M3.1-Flash:v:thinking']
    .map(value=>model(account+'::m:minimax:MiniMax-'+value,{providerType:'subscription-cli',supportsReasoningSelection:false}));
  const status={providers:[],subscriptionProviders:[{id:account,name:'MiniMax Code',unavailableModels:[rejected]}],
    models:allowed,defaultModel:id,defaultModelAvailable:false};
  const current=paintModels({},status,{model:id},{preset:'model'});
  const saved=current.models.find(row=>row.id===id),automatic=current.models.find(row=>row.id==='default');
  assert.equal(saved.historical,true);assert.equal(saved.disabled,true);assert.equal(saved.availabilityReason,reason);
  assert.equal(automatic.disabled,true);assert.equal(automatic.availabilityReason,reason);
  const f=fixture(t,{models:allowed,modelProviders:[],selected:id});
  f.picker.update({models:current.models,status,selected:id});
  assert.ok(f.trigger().textContent.includes(rejected.name));
  assert.ok(f.trigger().textContent.includes(reason));
  await f.open();await f.expand(account);
  assert.equal(f.rows().some(row=>row.dataset.modelValue===id),false);
  const defaultRow=f.rows().find(row=>row.dataset.modelValue==='default');
  assert.equal(defaultRow.disabled,true);assert.equal(defaultRow.getAttribute('aria-description'),reason);
  assert.deepEqual(f.rows().filter(row=>!row.disabled).map(row=>row.dataset.modelValue).sort(),allowed.map(row=>row.id).sort());
  for(const selected of [id,'default'])assert.throws(()=>validateChatOptions(status,{model:selected}),{message:reason});
  for(const row of allowed)assert.equal(validateChatOptions(status,{model:row.id}).model,row.id);
  const differentProvider={...status,subscriptionProviders:[{id:'other-account',unavailableModels:[rejected]}],nativeAccountIds:[account]};
  assert.throws(()=>validateChatOptions(differentProvider,{model:id}),/Choose an available model/);
  assert.throws(()=>validateChatOptions(status,{model:id+'x'}),/Choose an available model/);
  const api={...status,providers:[{id:account,name:'My API',type:'compatible'}],defaultModelAvailable:true,
    models:[model(id,{providerType:'compatible'})]};
  assert.equal(validateChatOptions(api,{model:id}).model,id);assert.equal(validateChatOptions(api,{model:'default'}).model,'default');
  const apiRows=chatOptionChoices(api,{model:id}).models;
  assert.ok(apiRows.every(row=>!row.disabled&&!row.availabilityReason));
});

test('the rented GPU is an ordinary group, visible while stopped, and never starts or enables from the picker',async t=>{
  const opened=[],enabled=[],local=model('zeta::local'),cloud=model('remote_gpu::qwen',{available:false});
  const provider={id:'remote_gpu',name:'Remote GPU',enabled:false,credentialsReady:true,models:[{id:'qwen'}]};
  const f=fixture(t,{models:[local,cloud],selected:local.id,modelProviders:[provider,...providers],onSetupProvider:async id=>{opened.push(id);},onEnableProvider:async id=>{enabled.push(id);}});
  f.update({remoteGpu:{model:'Qwen4 35B Uncensored',gpu:'A100',running:false}});await f.open();
  const group=f.panel().querySelector('details[data-model-provider="remote_gpu"]');
  assert.equal(group.open,false,'collapsed like every other connection');
  await f.expand('remote_gpu');
  assert.equal(f.panel().querySelector('[data-model-value="remote_gpu::qwen"]'),null,'a stopped runtime offers no stale model to enable');
  const row=f.panel().querySelector('[data-model-setup-provider="remote-gpu"]');
  assert.match(row.textContent,/Qwen4 35B Uncensored.*start or check it/);
  await row.dispatch('click',{},true);
  assert.deepEqual(opened,['remote-gpu']);assert.deepEqual(enabled,[]);assert.deepEqual(f.changes,[]);assert.equal(f.select.value,local.id);
});

test('a running rented GPU model is chosen from its group',async t=>{
  const local=model('zeta::local'),cloud=model('remote_gpu::qwen');
  const f=fixture(t,{models:[local,cloud],selected:local.id,modelProviders:[{id:'remote_gpu',name:'Remote GPU',enabled:true},...providers],onSetupProvider:async()=>{}});
  f.update({remoteGpu:{model:'Qwen4 35B Uncensored',gpu:'A100',running:true}});await f.open();await f.expand('remote_gpu');
  const row=f.panel().querySelector('[data-model-value="remote_gpu::qwen"]');
  assert.ok(row);
  await row.dispatch('click',{},true);
  assert.deepEqual(f.changes,['remote_gpu::qwen']);
});
