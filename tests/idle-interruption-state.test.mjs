import test from 'node:test';
import assert from 'node:assert/strict';
import {idleInterruptionState,IdleInterruptions} from '../lib/idle-interruptions.mjs';

const absent=()=>({exists:false});
const dword=value=>({exists:true,kind:'DWord',value});
function rawState(){
 const power=Object.fromEntries(['sleep','unattended','hibernate','display','lid','wake'].map(key=>[key,{ac:0,dc:0,acPolicy:absent(),dcPolicy:absent()}]));
 const policies=Object.fromEntries(['CurrentUser','LocalMachine'].flatMap(hive=>['ScreenSaveActive','ScreenSaverIsSecure','ScreenSaveTimeOut'].map(name=>[hive+name,absent()])));
 return {schemaVersion:1,powerScheme:'381b4222-f694-41f0-9685-ff5bb260df2e',power,lidPresent:false,hibernationEnabled:false,screenSaver:{active:0,policies},dynamicLock:absent(),inactivity:absent(),inactivitySource:{external:false},mdmLock:absent(),mdmInactivity:absent(),presence:{known:true,lock:false,dim:false},presencePolicy:false,restartRequired:false};
}
const state=raw=>idleInterruptionState(raw,0);
const check=(value,key)=>value.checks.find(item=>item.key===key);
const screenPolicy=(raw,value)=>{raw.screenSaver.policies.CurrentUserScreenSaveActive=value;};
const invalidDwords=[
 ['missing',undefined],['null',null],['missing presence',{}],
 ['unknown presence with zero',{exists:null,kind:'DWord',value:0}],
 ['nonboolean presence',{exists:'true',kind:'DWord',value:0}],
 ['missing kind',{exists:true,value:0}],['Binary zero',{exists:true,kind:'Binary',value:[0]}],
 ['QWord zero',{exists:true,kind:'QWord',value:0}],['String zero',{exists:true,kind:'String',value:'0'}],
 ['missing value',{exists:true,kind:'DWord'}],['null value',dword(null)],
 ['string value',dword('0')],['boolean value',dword(false)],['array value',dword([0])],
 ['negative value',dword(-1)],['fraction',dword(0.5)],['overflow',dword(4294967296)],
 ['NaN',dword(NaN)],['Infinity',dword(Infinity)]
];
const invalidScreenPolicies=[
 ...invalidDwords.filter(([name])=>name!=='String zero'),
 ['ExpandString zero',{exists:true,kind:'ExpandString',value:'0'}],
 ...['',' 0','00','0.0','off','-1','1.5','4294967296'].map(value=>['malformed String '+JSON.stringify(value),{exists:true,kind:'String',value}]),
 ['String numeric zero',{exists:true,kind:'String',value:0}],
 ['String array zero',{exists:true,kind:'String',value:[0]}]
];

test('verified absence and supported typed zero policies preserve all six ready checks',()=>{
 for(const policy of [absent(),dword(0),{exists:true,kind:'String',value:'0'}]){
  const raw=rawState();screenPolicy(raw,policy);
  const result=state(raw);
  assert.equal(result.ready,true);assert.equal(result.canEnable,false);assert.equal(result.checks.length,6);
  assert.ok(result.checks.every(item=>item.ok===true));
 }
 const raw=rawState();
 for(const entry of Object.values(raw.power)){entry.acPolicy=dword(0);entry.dcPolicy=dword(0);}
 for(const key of ['dynamicLock','inactivity','mdmLock','mdmInactivity'])raw[key]=dword(0);
 assert.equal(state(raw).ready,true);
});

test('unknown screen policy kinds, values and presence cannot report readiness or justify screen setup',()=>{
 for(const [name,policy] of invalidScreenPolicies)for(const active of [0,1]){
  const raw=rawState();raw.screenSaver.active=active;screenPolicy(raw,policy);
  const result=state(raw),idle=check(result,'idleLock');
  assert.equal(result.ready,false,name+' active '+active);
  assert.equal(idle.ok,false,name);assert.equal(idle.canEnable,false,name);assert.equal(idle.managed,false,name);
  assert.equal(result.canEnable,false,name);
  assert.match(idle.detail,/unverified screen-saver policy/,name);
 }
});

test('supported screen policies distinguish an actionable zero from managed nonzero values',()=>{
 for(const policy of [absent(),dword(0),{exists:true,kind:'String',value:'0'}]){
  const raw=rawState();raw.screenSaver.active=1;screenPolicy(raw,policy);
  const idle=check(state(raw),'idleLock');
  assert.equal(idle.canEnable,true);assert.equal(idle.managed,false);
 }
 for(const policy of [dword(1),dword(4294967295),{exists:true,kind:'String',value:'1'},{exists:true,kind:'String',value:'0600'}]){
  const raw=rawState();raw.screenSaver.active=1;screenPolicy(raw,policy);
  const idle=check(state(raw),'idleLock');
  assert.equal(idle.canEnable,false);assert.equal(idle.managed,true);
 }
});

test('power policy uncertainty stays unverified and cannot alone justify a power setter',()=>{
 for(const [name,policy] of invalidDwords){
  const raw=rawState();raw.power.display.ac=90;raw.power.display.acPolicy=policy;
  const result=state(raw),display=check(result,'display');
  assert.equal(display.ok,false,name);assert.equal(display.canEnable,false,name);assert.equal(display.managed,false,name);
  assert.equal(result.canEnable,false,name);assert.match(display.detail,/could not be verified/,name);
 }
 const raw=rawState();raw.power.display.ac=90;raw.power.display.acPolicy=dword(60);
 const display=check(state(raw),'display');
 assert.equal(display.managed,true);assert.equal(display.canEnable,false);
});

test('raw power values must fit the native unsigned DWORD contract',()=>{
 for(const value of ['0',false,null,-1,0.5,4294967296,NaN,Infinity]){
  const raw=rawState();raw.power.display.ac=value;
  const result=state(raw),display=check(result,'display');
  assert.equal(display.ok,false,String(value));assert.equal(display.canEnable,false,String(value));
  assert.equal(result.canEnable,false,String(value));assert.match(display.detail,/could not be verified/);
 }
 const raw=rawState();raw.power.display.ac=4294967295;
 assert.equal(check(state(raw),'display').canEnable,true);
});

test('hibernation requires both policies verified off before offering setup',()=>{
 for(const [name,policy] of invalidDwords){
  const raw=rawState();raw.hibernationEnabled=true;raw.power.hibernate.acPolicy=policy;
  const result=state(raw),hibernate=check(result,'hibernation');
  assert.equal(hibernate.canEnable,false,name);assert.equal(hibernate.managed,false,name);
  assert.equal(result.canEnable,false,name);assert.match(hibernate.detail,/could not be verified/,name);
 }
 for(const policy of [absent(),dword(0)]){
  const raw=rawState();raw.hibernationEnabled=true;raw.power.hibernate.acPolicy=policy;
  assert.equal(check(state(raw),'hibernation').canEnable,true);
 }
 const raw=rawState();raw.hibernationEnabled=true;raw.power.hibernate.acPolicy=dword(30);
 const hibernate=check(state(raw),'hibernation');
 assert.equal(hibernate.managed,true);assert.equal(hibernate.canEnable,false);
});

test('Dynamic Lock, inactivity and device-management entries require true presence and valid DWORD data',()=>{
 for(const key of ['dynamicLock','inactivity','mdmLock','mdmInactivity'])for(const [name,value] of invalidDwords){
  const raw=rawState();raw[key]=value;
  const result=state(raw),idle=check(result,'idleLock');
  assert.equal(result.ready,false,key+' '+name);assert.equal(idle.ok,false,key+' '+name);
  assert.equal(idle.canEnable,false,key+' '+name);assert.equal(idle.managed,false,key+' '+name);
  assert.equal(result.canEnable,false,key+' '+name);
  assert.match(idle.detail,/unverified/,key+' '+name);
 }
 const raw=rawState();raw.dynamicLock=dword(2);
 assert.equal(check(state(raw),'idleLock').canEnable,false);
 assert.match(check(state(raw),'idleLock').detail,/unverified Dynamic Lock/);
});

test('known local inactivity is actionable only with verified provenance and device-management state',()=>{
 for(const [external,canEnable,managed] of [[false,true,false],[true,false,true],[null,false,false],[undefined,false,false],['false',false,false],[0,false,false]]){
  const raw=rawState();raw.inactivity=dword(120);raw.inactivitySource={external};
  const idle=check(state(raw),'idleLock');
  assert.equal(idle.canEnable,canEnable,String(external));assert.equal(idle.managed,managed,String(external));
  if(external!==true&&external!==false)assert.match(idle.detail,/unverified.*policy source|policy source.*not be verified/);
 }
 for(const value of [{exists:null,kind:'DWord',value:0},dword(60)]){
  const raw=rawState();raw.inactivity=dword(120);raw.mdmLock=value;
  const idle=check(state(raw),'idleLock');
  assert.equal(idle.canEnable,false);assert.doesNotMatch(idle.detail,/setup can disable/);
 }
 const raw=rawState();raw.dynamicLock=dword(1);
 assert.equal(check(state(raw),'idleLock').canEnable,true);
});

test('presence requires observed Boolean lock and dim values before readiness or setup',()=>{
 for(const presence of [{known:true},{known:true,lock:false},{known:true,lock:false,dim:null},{known:true,lock:'false',dim:false},{known:true,lock:0,dim:false},{known:false,lock:false,dim:false}]){
  const raw=rawState();raw.presence=presence;
  const result=state(raw),idle=check(result,'idleLock');
  assert.equal(result.ready,false);assert.equal(idle.canEnable,false);assert.equal(result.canEnable,false);
  assert.match(idle.detail,/unverified presence sensing/);
 }
 for(const [lock,dim] of [[true,false],[false,true],[true,true]]){
  const raw=rawState();raw.presence={known:true,lock,dim};
  assert.equal(check(state(raw),'idleLock').canEnable,true);
  raw.presencePolicy=null;
  assert.equal(check(state(raw),'idleLock').canEnable,false);
 }
});

test('unknown or managed settings preserve independently safe partial setup',async()=>{
 for(const managed of [false,true]){
  const raw=rawState();raw.power.display.ac=90;
  screenPolicy(raw,{exists:true,kind:'Binary',value:[0]});
  raw.inactivity=dword(120);raw.inactivitySource={external:managed?true:null};
  const result=state(raw);
  assert.equal(result.ready,false);assert.equal(result.canEnable,true);
  assert.equal(check(result,'display').canEnable,true);assert.equal(check(result,'idleLock').canEnable,false);
  assert.equal(check(result,'idleLock').managed,managed);
  let applied=0;
  const manager=new IdleInterruptions({platform:'win32',inspect:async()=>raw,apply:async()=>{applied++;return {failed:true};}});
  await manager.enable();
  assert.equal(applied,1,'independent known display change remains available');
 }
});

test('unknown-only setup is rejected before a native apply can be invoked',async()=>{
 const cases=[
  raw=>{screenPolicy(raw,{exists:true,kind:'Binary',value:[0]});raw.screenSaver.active=1;},
  raw=>{raw.hibernationEnabled=true;raw.power.hibernate.acPolicy={exists:null};},
  raw=>{raw.inactivity=dword(120);raw.inactivitySource={external:null};},
  raw=>{raw.presence={known:true,lock:false};}
 ];
 for(const setup of cases){
  const raw=rawState();setup(raw);let applied=0;
  const manager=new IdleInterruptions({platform:'win32',inspect:async()=>raw,apply:async()=>{applied++;return {};}});
  assert.equal((await manager.snapshot()).canEnable,false);
  await assert.rejects(manager.enable(),{code:'IDLE_INTERRUPTION_UNAVAILABLE'});
  assert.equal(applied,0);
 }
});
