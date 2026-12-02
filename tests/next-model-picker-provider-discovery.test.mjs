import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createGroupedModelPicker} from '../public/next/core/model-picker.mjs';
import {createSettingsWorkspace} from '../public/next/workspaces/settings.mjs';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
async function until(read){for(let i=0;i<150;i++){if(read())return;await settle();}throw Error('Provider setup did not settle.');}
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const native={id:'native-model',providerId:'codex',displayName:'Native model',available:true};
const saved=(id,preset,baseUrl)=>({id,preset,baseUrl,type:'compatible',name:'Saved '+preset,enabled:true,configured:true,models:[],updatedAt:'2026-12-01T12:00:00Z'});
function pickerFixture(t,{providers=[],hidden=[],onSetupProvider,apiHook}={}){
  const dom=planningDOM(t),select=dom.element('select');select.id='provider-model';dom.mount.append(select);
  const option=dom.element('option');option.value=native.id;option.textContent=native.displayName;select.append(option);select.value=native.id;
  const changes=[],setups=[],calls=[];
  select.dispatchEvent=event=>{void select.dispatch(event.type,{target:select},true);return true;};
  select.addEventListener('change',()=>changes.push(select.value));
  const picker=createGroupedModelPicker({select,onSetupProvider:async id=>{setups.push(id);return onSetupProvider?.(id);},
    api:async(route,method,body)=>{calls.push({route,method,body});return apiHook?apiHook(route,method,body):{hiddenModelProviders:[]};}});
  picker.update({models:[{id:native.id,label:native.displayName}],status:{models:[native],providers,runtimeSettings:{hiddenModelProviders:hidden}},selected:select.value});
  t.after(()=>picker.destroy());
  const panel=()=>dom.document.querySelector('#provider-model-picker'),trigger=()=>dom.$('.next-model-picker-trigger');
  return {...dom,picker,select,changes,setups,calls,panel,trigger,
    async open(){await trigger().dispatch('click',{},true);},
    async query(value){const input=panel().querySelector('input[type="search"]');input.value=value;await input.dispatch('input',{},true);}
  };
}

test('missing API providers are searchable setup actions and never fabricated model choices',async t=>{
  const f=pickerFixture(t);await f.open();
  assert.equal(f.panel().querySelector('.next-model-picker-setup').open,false);
  for(const id of ['mistral','openai','anthropic','gemini','groq','compatible'])assert.ok(f.panel().querySelector('[data-model-setup-provider="preset:'+id+'"]'),id);
  for(const id of ['mistral-vibe','google-account','pollinations_classic'])assert.equal(f.panel().querySelector('[data-model-setup-provider="preset:'+id+'"]'),null,id);
  assert.deepEqual(f.panel().querySelectorAll('[data-model-value]').map(row=>row.dataset.modelValue),[]);
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.changes,[]);
  await f.query('mistral');
  assert.equal(f.panel().querySelector('.next-model-picker-setup').open,true);
  const rows=f.panel().querySelectorAll('[data-model-setup-provider]');
  assert.equal(rows.length,1);assert.match(rows[0].textContent,/Set up Mistral API/);
  await rows[0].dispatch('click',{},true);
  assert.deepEqual(f.setups,['preset:mistral']);assert.equal(f.select.value,native.id);
  assert.deepEqual(f.changes,[]);assert.deepEqual(f.calls,[]);
});

test('a hidden saved connection is restored by its exact identity instead of offering duplicate setup',async t=>{
  const connection=saved('owner_mistral','mistral','https://api.mistral.ai/v1');
  const f=pickerFixture(t,{providers:[connection],hidden:[connection.id]});await f.open();await f.query('mistral');
  assert.equal(f.panel().querySelector('[data-model-setup-provider="preset:mistral"]'),null);
  const hidden=f.panel().querySelector('details.next-model-picker-hidden');assert.ok(hidden);
  hidden.open=true;await hidden.dispatch('toggle',{},true);
  await hidden.querySelector('[data-provider-action="restore"]').dispatch('click',{},true);
  assert.deepEqual(f.calls,[{route:'/api/runtime/settings/model-provider-visibility',method:'POST',body:{providerId:'owner_mistral',hidden:false}}]);
  assert.equal(f.panel().querySelector('.next-model-picker-hidden'),null);
  assert.equal(f.select.value,native.id);assert.deepEqual(f.changes,[]);assert.deepEqual(f.setups,[]);
});

test('preset discovery distinguishes free and keyed connections sharing an endpoint and recognizes custom saved endpoint URLs',async t=>{
  const f=pickerFixture(t,{providers:[
    saved('anonymous_kilo','kilo_free','https://ai-gateway.kilo.ai/api/v1'),
    saved('owner_mistral','compatible','https://api.mistral.ai/v1/'),
  ]});await f.open();
  assert.equal(f.panel().querySelector('[data-model-setup-provider="preset:kilo_free"]'),null);
  assert.ok(f.panel().querySelector('[data-model-setup-provider="preset:kilo"]'));
  assert.equal(f.panel().querySelector('[data-model-setup-provider="preset:mistral"]'),null);
  assert.ok(f.panel().querySelector('[data-model-setup-provider="preset:compatible"]'));
});

test('setup failures remain visible without changing the selected model',async t=>{
  const f=pickerFixture(t,{onSetupProvider:async()=>{throw Error('Connection settings unavailable');}});await f.open();await f.query('mistral');
  await f.panel().querySelector('[data-model-setup-provider="preset:mistral"]').dispatch('click',{},true);
  assert.equal(f.panel().hidden,false);assert.match(f.panel().querySelector('.next-model-picker-summary').textContent,/Connection settings unavailable/);
  assert.equal(f.select.value,native.id);assert.deepEqual(f.changes,[]);
});

test('expanding Hidden providers repositions the growing popup above the composer within the viewport',async t=>{
  const f=pickerFixture(t,{providers:[saved('hidden','mistral','https://api.mistral.ai/v1')],hidden:['hidden']});
  window.innerHeight=816;
  f.trigger().getBoundingClientRect=()=>({left:320,top:738,bottom:772,width:151,height:34});
  f.panel().getBoundingClientRect=()=>({width:520,height:f.panel().querySelector('.next-model-picker-hidden')?.open?580:343});
  await f.open();const before=Number.parseFloat(f.panel().style.top);
  const hidden=f.panel().querySelector('.next-model-picker-hidden');hidden.open=true;await hidden.dispatch('toggle',{},true);
  const after=Number.parseFloat(f.panel().style.top);
  assert.ok(after<before,'opening the hidden section must recompute popup placement');
  assert.ok(after+580<=window.innerHeight-12,'all restore controls remain inside the viewport');
  assert.equal(f.select.value,native.id);assert.deepEqual(f.changes,[]);
});

async function settingsFixture(t,{providers=[],providerRead}={}){
  const dom=planningDOM(t),calls=[],subscribers=new Set(),runtime={defaultEffort:'medium',defaultServiceTier:'default',providerIdleTimeoutMs:300000};
  const info={connected:true,authenticated:true,defaultModelSelection:native.id,models:[native],providers,execution:{activeCount:0}};
  const api=async(route,method='GET',body)=>{
    calls.push({route,method,body});
    if(route==='/api/status')return structuredClone(info);
    if(route==='/api/runtime/settings')return structuredClone(runtime);
    if(route==='/api/config')return {};
    if(route==='/api/providers')return providerRead?providerRead():structuredClone(providers);
    throw Error('Unexpected setup API '+method+' '+route);
  };
  const workspace=createSettingsWorkspace({mount:dom.mount,api,getStatus:()=>info,events:{subscribe:handler=>{subscribers.add(handler);return()=>subscribers.delete(handler);}}});
  t.after(()=>workspace.destroy());workspace.enter();await until(()=>dom.$('#next-runtime-idle').value==='5');
  return {...dom,workspace,calls,info,emit:event=>{for(const handler of [...subscribers])handler(event);}};
}

test('picker setup opens the exact Mistral API draft in Models / Add API without writes or model changes',async t=>{
  const f=await settingsFixture(t);await f.input('#next-runtime-idle','13');
  await f.$('.next-model-picker-trigger').dispatch('click',{},true);
  const panel=f.document.querySelector('.next-model-picker-panel'),search=panel.querySelector('input[type="search"]');
  search.value='mistral';await search.dispatch('input',{},true);
  await panel.querySelector('[data-model-setup-provider="preset:mistral"]').dispatch('click',{},true);
  assert.equal(f.$('#next-settings-section-models').getAttribute('aria-selected'),'true');
  assert.equal(f.$('#next-models-tab-api').getAttribute('aria-selected'),'true');
  assert.equal(f.$('#next-provider-preset').value,'mistral');
  assert.equal(f.$('#next-provider-base-url').value,'https://api.mistral.ai/v1');
  assert.equal(f.$('#next-provider-key').value,'');
  assert.equal(f.$('#next-settings-model').value,native.id);
  assert.equal(f.$('#next-runtime-idle').value,'13');
  assert.ok(f.calls.every(call=>call.method==='GET'));
});

test('setup waits for an in-flight saved-provider read and reuses the existing draft without losing credentials',async t=>{
  const gate=deferred(),connection=saved('saved_mistral','mistral','https://api.mistral.ai/v1');
  const f=await settingsFixture(t,{providerRead:()=>gate.promise});
  const opening=f.workspace.openModelProvider('preset:mistral');
  await until(()=>f.calls.some(call=>call.route==='/api/providers'));
  gate.resolve([connection]);await opening;
  assert.equal(f.calls.filter(call=>call.route==='/api/providers').length,1);
  assert.equal(f.$('#next-provider-id').value,'saved_mistral');
  await f.input('#next-provider-name','My in-progress Mistral');await f.input('#next-provider-key','unsaved-fixture-key');
  await f.workspace.openModelProvider('preset:anthropic');await f.workspace.openModelProvider('preset:mistral');
  assert.equal(f.$('#next-provider-name').value,'My in-progress Mistral');
  assert.equal(f.$('#next-provider-key').value,'unsaved-fixture-key');
  assert.ok(f.calls.every(call=>call.method==='GET'));
});

test('failed saved-provider discovery reports the read failure instead of creating a duplicate setup draft',async t=>{
  const f=await settingsFixture(t,{providerRead:async()=>{throw Error('Saved connections could not be read');}});
  await assert.rejects(f.workspace.openModelProvider('preset:mistral'),/Saved connections could not be read/);
  assert.equal(f.$('#next-provider-form').hidden,true);
  assert.ok(f.calls.every(call=>call.method==='GET'));
});

test('Custom API setup creates a new draft while retired native destinations stay absent',async t=>{
  const connection=saved('existing_custom','compatible','https://existing.example/v1');
  const f=await settingsFixture(t,{providers:[connection]});
  assert.equal(await f.workspace.openModelProvider('mistral-vibe'),false);
  assert.equal(f.calls.some(call=>call.route==='/api/providers'),false);
  await f.workspace.openModelProvider('preset:compatible');
  assert.notEqual(f.$('#next-provider-id').value,'existing_custom');
  assert.equal(f.$('#next-provider-preset').value,'compatible');assert.equal(f.$('#next-provider-base-url').value,'');
  assert.ok(f.calls.every(call=>call.method==='GET'));
});

test('newer saved-provider events satisfy setup while an older initial read is superseded',async t=>{
  const gate=deferred(),connection=saved('newer_mistral','mistral','https://api.mistral.ai/v1');
  const f=await settingsFixture(t,{providerRead:()=>gate.promise});
  const opening=f.workspace.openModelProvider('preset:mistral');
  await until(()=>f.calls.some(call=>call.route==='/api/providers'));
  f.emit({type:'provider.updated',data:{providers:[connection]}});
  gate.resolve([]);
  await opening;
  assert.equal(f.$('#next-provider-id').value,'newer_mistral');
  assert.ok(f.calls.every(call=>call.method==='GET'));
});

function setupRouting(modules){
  const source=readFileSync(new URL('../public/next/app.mjs',import.meta.url),'utf8');
  const actual=source.slice(source.indexOf('function openWorkspaceTarget('),source.indexOf('for(const tab of tabs){\n  tab.addEventListener'));
  const element=()=>({children:[],dataset:{},hidden:false,setAttribute(){},append(...items){this.children.push(...items);},querySelector(){return null;},querySelectorAll(){return [];}});
  return new Function('modules','document','stage',`let current=null,revision=0,status=null;const spaces=new Map(),api=()=>{},events={},notify=()=>{},history={replaceState(){}};function updateTabs(){};${actual};return{show,spaces};`)(modules,{createElement:element},element());
}

test('Chat setup navigation propagates the saved-provider read failure back to the picker',async t=>{
  const error=Error('Saved connections temporarily unavailable'),calls=[];
  const app=setupRouting({settings:async()=>()=>({enter(){},updateStatus(){},openModelProvider:async id=>{calls.push(id);throw error;}})});
  const f=pickerFixture(t,{onSetupProvider:id=>app.show('settings',{modelProviderId:id})});await f.open();await f.query('mistral');
  await f.panel().querySelector('[data-model-setup-provider="preset:mistral"]').dispatch('click',{},true);
  assert.deepEqual(calls,['preset:mistral']);
  assert.equal(f.panel().hidden,false);
  assert.match(f.panel().querySelector('.next-model-picker-summary').textContent,/Saved connections temporarily unavailable/);
  assert.equal(f.select.value,native.id);assert.deepEqual(f.changes,[]);
  const space=app.spaces.get('settings');
  assert.ok(space.instance,'a provider read failure must not discard the Settings workspace');
  assert.equal(space.mount.children.length,0,'a provider read failure must not repaint the whole workspace as a load failure');
  await assert.rejects(app.show('settings',{modelProviderId:'preset:mistral'}),candidate=>candidate===error);
});

test('provider setup waiting on lazy Settings respects the latest navigation and propagates its result',async()=>{
  const gate=deferred(),opened=[],app=setupRouting({settings:()=>gate.promise});
  const first=app.show('settings',{modelProviderId:'preset:mistral'});
  const second=app.show('settings',{modelProviderId:'preset:anthropic'});
  gate.resolve(()=>({enter(){},updateStatus(){},openModelProvider:async id=>{opened.push(id);return true;}}));
  assert.equal(await first,false);assert.equal(await second,true);
  assert.deepEqual(opened,['preset:anthropic']);
});

test('leaving a lazily loading provider setup does not open a stale draft',async()=>{
  const gate=deferred(),opened=[],app=setupRouting({settings:()=>gate.promise,chat:async()=>()=>({enter(){},updateStatus(){}})});
  const pending=app.show('settings',{modelProviderId:'preset:mistral'});
  await app.show('chat');await app.spaces.get('chat').loading;
  gate.resolve(()=>({enter(){},updateStatus(){},openModelProvider:id=>opened.push(id)}));
  assert.equal(await pending,false);assert.deepEqual(opened,[]);
});

test('workspace module failure rejects the setup request instead of reporting a successful opening',async()=>{
  const failure=Error('Settings module unavailable'),app=setupRouting({settings:async()=>{throw failure;}});
  await assert.rejects(app.show('settings',{modelProviderId:'preset:mistral'}),error=>error===failure);
  assert.equal(app.spaces.get('settings').instance,null);
});

test('cancelled provider setup retains the picker and selected model',async t=>{
  const f=pickerFixture(t,{onSetupProvider:async()=>false});await f.open();await f.query('mistral');
  await f.panel().querySelector('[data-model-setup-provider="preset:mistral"]').dispatch('click',{},true);
  assert.equal(f.panel().hidden,false);assert.equal(f.select.value,native.id);assert.deepEqual(f.changes,[]);
});

test('provider search hides unrelated Restore rows and reveals matching hidden connections by name or ID',async t=>{
  const groq={...saved('groq_saved_id','groq','https://api.groq.com/openai/v1'),name:'Groq Personal'};
  const kilo=saved('kilo_saved_id','kilo','https://api.kilo.ai/api/gateway');
  const f=pickerFixture(t,{providers:[groq,kilo],hidden:[groq.id,kilo.id]});await f.open();
  const initial=f.panel().querySelector('.next-model-picker-hidden');initial.open=true;await initial.dispatch('toggle',{},true);
  assert.equal(f.panel().querySelectorAll('[data-provider-action="restore"]').length,2);
  await f.query('mistral');
  assert.equal(f.panel().querySelector('.next-model-picker-hidden'),null);
  assert.ok(f.panel().querySelector('[data-model-setup-provider="preset:mistral"]'));
  await f.query('groq personal');
  assert.equal(f.panel().querySelector('.next-model-picker-hidden').open,true);
  assert.deepEqual(f.panel().querySelectorAll('[data-provider-action="restore"]').map(row=>row.dataset.providerId),[groq.id]);
  assert.equal(f.panel().querySelector('[data-model-setup-provider="preset:groq"]'),null);
  await f.query('kilo_saved_id');
  assert.deepEqual(f.panel().querySelectorAll('[data-provider-action="restore"]').map(row=>row.dataset.providerId),[kilo.id]);
  await f.query('');
  assert.deepEqual(f.panel().querySelectorAll('[data-provider-action="restore"]').map(row=>row.dataset.providerId),[groq.id,kilo.id]);
  assert.equal(f.select.value,native.id);assert.deepEqual(f.calls,[]);assert.deepEqual(f.changes,[]);
});
