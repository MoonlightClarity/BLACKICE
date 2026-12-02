import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {normalizeConnection} from '../lib/mcp.mjs';
import {ToolConnectionManager,executeToolConnection} from '../lib/tool-connections.mjs';

const config=url=>({id:'mode-endpoint',transport:'http',url,timeoutMs:3000});
const chat='endpoint-mode-chat';
async function harness(t,options={}){
  const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-mcp-query-'));
  const managers=[];
  const create=async()=>{const manager=await new ToolConnectionManager({dataDir,...options}).init();managers.push(manager);return manager;};
  const manager=await create();
  t.after(async()=>{await Promise.all(managers.map(value=>value.close()));await rm(dataDir,{recursive:true,force:true});});
  return{manager,create,dataDir};
}
const success=result=>{assert.equal(result.success,true,JSON.stringify(result));return result;};

test('empty login mode preserves the endpoint spelling and leaves bare URLs unchanged',()=>{
  for(const url of [
    'https://huggingface.co/mcp','https://huggingface.co/mcp?login','https://huggingface.co/mcp?login=',
    'http://127.0.0.1:32123/mcp?login',
  ]){
    assert.equal(normalizeConnection(config(url)).url,url);
    assert.equal(normalizeConnection({id:'mode-endpoint'},config(url)).url,url);
  }
});

test('credential-bearing, duplicate and unsupported URL queries remain rejected without echoing their values',()=>{
  const marker='private-query-value-67291';
  for(const url of [
    'https://user:'+marker+'@huggingface.co/mcp?login',
    'https://huggingface.co/mcp?login='+marker,
    'https://huggingface.co/mcp?token='+marker,
    'https://huggingface.co/mcp?login&token='+marker,
    'https://huggingface.co/mcp?login&login',
    'https://huggingface.co/mcp?login&',
    'https://huggingface.co/mcp?%6Cogin',
    'https://huggingface.co/mcp?login=%00',
    'https://huggingface.co/mcp?bouquet=files',
    'https://huggingface.co/mcp?login#'+marker,
    'file:///mcp?login',
  ])assert.throws(()=>normalizeConnection(config(url)),error=>{
    assert.equal(error.code,'MCP_ERROR');
    assert.equal(error.message.includes(marker),false);
    return true;
  });
});

test('saved login flag survives reload and reaches every real HTTP request unchanged',async t=>{
  const requests=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks).toString('utf8'),request=raw?JSON.parse(raw):null;
    requests.push({url:req.url,method:req.method,rpc:request?.method});
    if(req.method==='DELETE'||request?.id===undefined){res.writeHead(202);res.end();return;}
    let result;
    if(request.method==='initialize')result={protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'mode-fixture',version:'1'}};
    else if(request.method==='tools/list')result={tools:[{name:'echo',inputSchema:{type:'object'}}]};
    else if(request.method==='tools/call')result={content:[{type:'text',text:request.params.arguments.value}]};
    else{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32601,message:'Method not found'}}));return;}
    res.writeHead(200,{'Content-Type':'application/json','Mcp-Session-Id':'mode-session'});
    res.end(JSON.stringify({jsonrpc:'2.0',id:request.id,result}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/mcp?login';
  const f=await harness(t);
  success(await executeToolConnection({manager:f.manager,conversationId:chat,action:'save',connection:config(url),tools:['echo']}));
  const saved=JSON.parse(await readFile(path.join(f.dataDir,'tool-connections','settings.json'),'utf8'));
  assert.equal(saved.connections[0].url,url);
  const restored=await f.create();
  assert.equal(restored.connectionsForChat(chat)[0].url,url);
  const catalog=await restored.toolsForChat(chat,'mode-endpoint');
  assert.deepEqual(catalog.tools.map(value=>value.name),['echo']);
  const result=await restored.callForChat(chat,'mode-endpoint','echo',{value:'exact mode endpoint'});
  assert.equal(result.content[0].text,'exact mode endpoint');
  await restored.close();
  assert.ok(requests.some(value=>value.rpc==='tools/call'));
  assert.ok(requests.every(value=>value.url==='/mcp?login'),JSON.stringify(requests));
});

test('query spelling participates in destination grants and credential binding',async t=>{
  const f=await harness(t),base='https://huggingface.co/mcp';
  await f.manager.saveForChat(chat,config(base+'?login'),{tools:['echo']});
  await f.manager.grant('another-chat','mode-endpoint',{tools:['echo']});
  const key=JSON.stringify([chat,'mode-endpoint']),first=f.manager.grants.get(key).destination;
  await f.manager.saveForChat(chat,{id:'mode-endpoint',url:base+'?login='});
  assert.notEqual(f.manager.grants.get(key).destination,first);
  assert.equal(f.manager.connectionsForChat(chat)[0].url,base+'?login=');
  assert.deepEqual(f.manager.connectionsForChat('another-chat'),[]);
  const secret='synthetic-mode-header-4381';
  await f.manager.saveForChat(chat,{id:'mode-endpoint',headers:{Authorization:'Bearer '+secret}});
  const prior=f.manager.grants.get(key);
  await assert.rejects(f.manager.saveForChat(chat,{id:'mode-endpoint',url:base}),/credentials again/);
  assert.equal(f.manager.grants.get(key),prior);
  assert.equal(f.manager.connectionsForChat(chat)[0].url,base+'?login=');
  assert.equal(JSON.stringify(f.manager.status()).includes(secret),false);
  assert.equal((await readFile(path.join(f.dataDir,'tool-connections','settings.json'),'utf8')).includes(secret),false);
});

test('a rejected secret query update retains the original saved connection and grant without dispatch',async t=>{
  let requests=0;
  const f=await harness(t,{fetchImpl:async()=>{requests++;throw Error('Unexpected request');}});
  const url='https://huggingface.co/mcp?login';
  success(await executeToolConnection({manager:f.manager,conversationId:chat,action:'save',connection:config(url),tools:['echo']}));
  const key=JSON.stringify([chat,'mode-endpoint']),grant=f.manager.grants.get(key);
  const before=await readFile(path.join(f.dataDir,'tool-connections','settings.json'),'utf8');
  const secret='synthetic-refused-query-9372';
  const result=await executeToolConnection({manager:f.manager,conversationId:chat,action:'save',
    connection:{id:'mode-endpoint',url:url+'&access_token='+secret}});
  assert.equal(result.success,false);assert.equal(result.actionDispatched,false);
  assert.equal(result.operationOutcome,'not-dispatched');
  assert.equal(JSON.stringify(result).includes(secret),false);
  assert.equal(f.manager.grants.get(key),grant);
  assert.equal(f.manager.connectionsForChat(chat)[0].url,url);
  assert.equal(await readFile(path.join(f.dataDir,'tool-connections','settings.json'),'utf8'),before);
  assert.equal(requests,0);
});

test('a login endpoint may still return an explicit unsupported OAuth challenge',async t=>{
  const url='https://huggingface.co/mcp?login',requests=[];
  const f=await harness(t,{fetchImpl:async target=>{
    requests.push(target);
    return new Response('',{status:401,headers:{'WWW-Authenticate':'Bearer resource_metadata="https://huggingface.co/.well-known/oauth-protected-resource"'}});
  }});
  success(await executeToolConnection({manager:f.manager,conversationId:chat,action:'save',connection:config(url),tools:['echo']}));
  const result=await executeToolConnection({manager:f.manager,conversationId:chat,action:'tools',connectionId:'mode-endpoint'});
  assert.equal(result.success,false);assert.equal(result.code,'MCP_AUTH_REQUIRED');
  assert.equal(result.actionDispatched,false);
  assert.equal(result.authChallenge.resourceUrl,url);
  assert.equal(result.authChallenge.interactiveOAuthSupported,false);
  assert.deepEqual(requests,[url]);
});
