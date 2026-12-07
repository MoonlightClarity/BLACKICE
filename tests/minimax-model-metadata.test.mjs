import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readMiniMaxModelMetadata } from '../lib/minimax-model-metadata.mjs';

// A real child/pipe pair exercises EOF, OS process shutdown and fragmented records.
function appServerFixture() {
  const { createInterface } = require('node:readline');
  const fs = require('node:fs');
  const scenario = process.env.BLACKICE_METADATA_TEST;
  const write = message => process.stdout.write(JSON.stringify(message) + '\n');
  const io = createInterface({input:process.stdin});
  if (process.env.BLACKICE_METADATA_PID) fs.writeFileSync(process.env.BLACKICE_METADATA_PID,String(process.pid));
  if (scenario === 'hang') { setInterval(() => {},1000); return; }
  let initialized = false;
  io.on('line', async line => {
    const m = JSON.parse(line);
    if (m.method === 'initialize') {
      if (m.params.protocolVersion !== 1 || m.params.capabilities.desktopService.transportProtocolVersion !== 2) process.exit(3);
      write({id:m.id,result:{serverInfo:{name:scenario === 'identity' ? 'other' : 'mcode-app-server',version:'0.8.2'},
        protocolVersion:1,capabilities:{desktopService:{transportProtocolVersion:2}}}});
      return;
    }
    if (m.method === 'initialized') { initialized = true; return; }
    const request = m.params?.frame;
    if (m.method !== 'desktopService/transport' || !initialized) process.exit(3);
    if (request.type === 'stream-credit') return;
    if (request.type !== 'request' || request.method !== 'GET' || request.url !== 'http://localhost/minimax-desktop/api/v1/models/list') process.exit(3);
    const id = request.id;
    const accepted = {id:m.id,result:{accepted:true,requestId:id}};
    const frame = value => ({method:'desktopService/transport',params:{frame:{id,...value}}});
    if (scenario === 'raw') { process.stdout.write('broken JSON\n'); return; }
    if (scenario === 'overrun') {process.stdout.write('a'.repeat(8*1024*1024+1)); return;}
    if (scenario !== 'fragmented') write(accepted);
    write(frame({type:'response-start',status:scenario === 'http' ? 401 : 200,seq:0}));
    if (scenario === 'early-close') { process.exitCode=4; io.close(); process.stdin.destroy(); return; }
    if (scenario === 'frame-error') { write(frame({type:'stream-error',message:'fixture detail must stay private',seq:1})); return; }
    if (scenario === 'bad-base64') { write(frame({type:'stream-chunk',payload:{encoding:'base64',data:'***'},seq:1})); return; }
    const first = {provider_id:'minimax',model_id:'M4',enabled:true,thinking_config:{mode:'forced_on'},privateField:'omit'};
    const rows = [first,{provider_id:'minimax',model_id:'M3',enabled:false,thinking_config:{mode:'switchable'}},
      {provider_id:'other',model_id:'Mödel',thinking_config:{mode:'forced_off'}},{provider_id:'other',model_id:'no-policy'}];
    const efforts = ['default','low','medium','high','xhigh','max'];
    if (scenario === 'native-settings') {
      Object.assign(first, {effort_options:efforts, default_effort:'default'});
      rows[1].thinking_config.default_value = 'true';
      rows[2].thinking_config.default_value = false;
      rows.push({provider_id:'minimax',model_id:'M3.1-Flash',thinking_config:{mode:'forced_on'},effort_options:efforts,default_effort:'default'});
    }
    if (scenario === 'wrong-options') first.effort_options = 'low';
    if (scenario === 'unknown-effort') first.effort_options = ['low', 'unsupported'];
    if (scenario === 'duplicate-efforts') first.effort_options = ['high', 'high'];
    if (scenario === 'missing-default-option') Object.assign(first, {effort_options:['low'], default_effort:'high'});
    if (scenario === 'wrong-effort-default') first.default_effort = 4;
    if (scenario === 'wrong-thinking-default') first.thinking_config.default_value = 'enabled';
    if (scenario === 'conflicting-thinking-default') first.thinking_config.default_value = 'false';
    if (scenario === 'duplicate') rows.push(first);
    if (scenario === 'unknown-mode') first.thinking_config.mode='unsupported';
    if (scenario === 'wrong-enabled') first.enabled = 'true';
    const body = Buffer.from(JSON.stringify({models:rows,unrelated:'omit'}));
    const offset = body.indexOf(Buffer.from('ö')) + 1;
    const firstChunk = frame({type:'stream-chunk',seq:scenario === 'reordered' ? 3 : 1,
      payload:{encoding:'base64',data:body.subarray(0,offset).toString('base64')}});
    const output = JSON.stringify(firstChunk)+'\n';
    process.stdout.write(output.slice(0,17));
    await new Promise(resolve => setTimeout(resolve,5));
    process.stdout.write(output.slice(17));
    write(frame({type:'stream-chunk',seq:2,payload:{encoding:'base64',data:body.subarray(offset).toString('base64')}}));
    write(frame({type:'stream-done',seq:3}));
    if (scenario === 'fragmented') write(accepted);
    if (scenario === 'late-exit') process.exitCode=4;
  });
}

function lookup(scenario, {env = {}, ...options} = {}) {
  return readMiniMaxModelMetadata({command:process.execPath,args:['-e','('+appServerFixture.toString()+')()','app-server','--stdio'],
    cwd:tmpdir(),env:{...process.env,BLACKICE_METADATA_TEST:scenario,...env},timeoutMs:3000,closeGraceMs:1000,...options});
}

test('public model metadata preserves exact account identities and policy from framed app-server responses',async () => {
  assert.deepEqual(await lookup('fragmented'),[
    {providerId:'minimax',modelId:'M4',mode:'forced_on',enabled:true},
    {providerId:'minimax',modelId:'M3',mode:'switchable',enabled:false},
    {providerId:'other',modelId:'Mödel',mode:'forced_off'},
    {providerId:'other',modelId:'no-policy'}
  ]);
});

test('ListModels preserves ordered native effort choices and model-specific thinking defaults', async () => {
  const options = ['default','low','medium','high','xhigh','max'];
  assert.deepEqual(await lookup('native-settings'), [
    {providerId:'minimax',modelId:'M4',mode:'forced_on',enabled:true,effortOptions:options,defaultEffort:'default'},
    {providerId:'minimax',modelId:'M3',mode:'switchable',enabled:false,defaultThinking:true},
    {providerId:'other',modelId:'Mödel',mode:'forced_off',defaultThinking:false},
    {providerId:'other',modelId:'no-policy'},
    {providerId:'minimax',modelId:'M3.1-Flash',mode:'forced_on',effortOptions:options,defaultEffort:'default'},
  ]);
});

test('metadata fails closed on wrong identity, invalid frames, unusable catalogs and unclean exit', async t => {
  const cases=[['identity',/identity/],['http',/HTTP 401/],['early-close',/before completing/],['late-exit',/abnormally/],
    ['frame-error',/complete model metadata/],['raw',/invalid JSON/],['bad-base64',/invalid base64/],['reordered',/out-of-order/],
    ['duplicate',/duplicate/],['unknown-mode',/unrecognized/],['wrong-enabled',/invalid model availability/],['overrun',/size limit/],
    ['wrong-options',/effort options/],['unknown-effort',/effort options/],['duplicate-efforts',/effort options/],
    ['missing-default-option',/effort default/],['wrong-effort-default',/effort default/],
    ['wrong-thinking-default',/thinking default/],['conflicting-thinking-default',/inconsistent/]];
  for (const [name,message] of cases) await t.test(name,async () => {
    await assert.rejects(lookup(name),error => error.code === 'MINIMAX_MODEL_METADATA' && message.test(error.message));
  });
});

test('metadata timeout waits for the owned app-server process to stop',async t => {
  const folder=await mkdtemp(path.join(tmpdir(),'minimax-metadata-'));
  t.after(() => rm(folder,{recursive:true,force:true}));
  const file=path.join(folder,'pid');
  await assert.rejects(lookup('hang',{env:{BLACKICE_METADATA_PID:file},timeoutMs:1200,closeGraceMs:50}),/timed out/);
  const pid=Number(await readFile(file,'utf8'));
  assert.equal(Number.isSafeInteger(pid),true);
  assert.throws(() => process.kill(pid,0),{code:'ESRCH'});
});

test('already aborted model metadata discovery starts no process',async () => {
  const signal=AbortSignal.abort(new Error('cancelled by owner'));
  await assert.rejects(readMiniMaxModelMetadata({command:'missing-executable',args:[],signal}),/cancelled by owner/);
});
