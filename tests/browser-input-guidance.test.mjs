import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import {BROWSER_TOOL,BrowserWorkspace,createBrowserToolHandler,validateBrowserUploadRequest,validateBrowserWheelScroll} from '../lib/browser.mjs';
import {validateBrowserActionArguments} from '../lib/browser-action-contract.mjs';

const validate=new Ajv({strict:false,allErrors:true}).compile(BROWSER_TOOL.inputSchema);
const owner={taskId:'input-guidance-task',runId:'input-guidance-run',nodeId:'agent'};
const url='https://example.test/form',documentId='one:1';
const identity={browser:'relay',tabId:'one',expectedUrl:url,expectedDocumentId:documentId};
const wheel={action:'scroll',...identity,x:120,y:90,deltaX:0,deltaY:180};
const body=result=>JSON.parse(result.contentItems.find(item=>item.type==='inputText').text);

test('native browser guidance names executable scroll, upload and recording fields',()=>{
  assert.match(BROWSER_TOOL.description,/omit view for text/i);
  assert.match(BROWSER_TOOL.description,/scroll\(ref,direction/);
  assert.doesNotMatch(BROWSER_TOOL.description,/ref-scroll/i,'Do not advertise a nonexistent browser action.');
  assert.ok(BROWSER_TOOL.inputSchema.properties.action.enum.includes('scroll'));
  assert.ok(!BROWSER_TOOL.inputSchema.properties.action.enum.includes('ref-scroll'));
  assert.match(BROWSER_TOOL.inputSchema.properties.key.description,/one printable ASCII character/);
  assert.match(BROWSER_TOOL.description,/action:"scroll"[^.]*deltaX[^.]*deltaY/);
  assert.doesNotMatch(BROWSER_TOOL.description, /^coordinate:/m);
  assert.match(BROWSER_TOOL.description, /coordinates with action:"click", "hover" or "scroll"/);
  assert.match(BROWSER_TOOL.description, /expectedDocumentId and current observationReceipt/);
  assert.match(BROWSER_TOOL.description,/paths:\[absolutePath\]/);
  assert.match(BROWSER_TOOL.description,/action:"recording",operation:"start"/);
  assert.match(BROWSER_TOOL.description,/operation:"status"[^.]*recordingId/i);
});

test('native scroll schema separates directional scroll from complete coordinate wheel input',()=>{
  const valid=[
    {action:'scroll',browser:'relay',tabId:'one',direction:'down',amount:120,observationMode:'initial'},
    {action:'scroll',browser:'relay',tabId:'one',ref:'panel',direction:'left',observationReceipt:'obs-current'},
    {...wheel,observationMode:'initial'},
    {...wheel,deltaX:-2.5,deltaY:0,observationReceipt:'obs-current'},
  ];
  for(const args of valid)assert.equal(validate(args),true,JSON.stringify({args,errors:validate.errors}));
  const base={...wheel,observationMode:'initial'};
  const without=key=>Object.fromEntries(Object.entries(base).filter(([name])=>name!==key));
  for(const args of [
    ...['x','y','deltaX','deltaY','expectedUrl','expectedDocumentId'].map(without),
    {...base,x:-1},{...base,y:-1},{...base,deltaX:0,deltaY:0},
    {...base,ref:'panel'},{...base,direction:'down'},{...base,amount:120},
    {...base,action:'wheel'},
  ])assert.equal(validate(args),false,JSON.stringify(args));
  assert.doesNotThrow(()=>validateBrowserWheelScroll(wheel));
});

test('upload diagnostics name the paths array and reject malformed items before dispatch',()=>{
  for(const args of [{},{paths:'PRIVATE_PATH_SENTINEL'},{files:['PRIVATE_PATH_SENTINEL']},
    {paths:[]},{paths:[null]},{paths:[{}]},{paths:['']}]){
    assert.throws(()=>validateBrowserUploadRequest({...args,ref:'file'}),error=>{
      assert.equal(error.code,'BROWSER_VALIDATION');assert.equal(error.actionDispatched,false);
      assert.match(error.message,/paths.*array/i);assert.doesNotMatch(error.message,/PRIVATE_PATH_SENTINEL/);
      return true;
    });
  }
  assert.doesNotThrow(()=>validateBrowserUploadRequest({paths:['C:/resume.pdf'],ref:'file'}));
});

test('recording argument diagnostics explain operation-specific accepted fields without payload',()=>{
  for(const operation of ['start','stop','status','events','frame','delete']){
    const supported=operation==='start'?{tabId:'one'}:operation==='status'?{}:{recordingId:'capture-one'};
    const args={action:'recording',operation,browser:'relay',...supported,text:'PRIVATE_RECORDING_SENTINEL'};
    assert.throws(()=>validateBrowserActionArguments(args),error=>{
      assert.equal(error.code,'BROWSER_VALIDATION');assert.equal(error.inputDispatched,false);
      assert.match(error.message,new RegExp('Recording '+operation+' accepts only'));
      assert.match(error.message,/action, operation, browser/);
      assert.doesNotMatch(error.message,/PRIVATE_RECORDING_SENTINEL/);
      return true;
    });
    assert.doesNotThrow(()=>validateBrowserActionArguments({action:'recording',operation,browser:'relay',...supported}));
  }
  assert.throws(()=>validateBrowserActionArguments({action:'recording',tabId:'one'}),
    /operation.*start.*stop.*status.*events.*frame.*delete/);
});

test('wrong browser action and incomplete wheel fail with a concrete supported spelling without native input',async t=>{
  const calls=[],tab={tabId:'one',url,documentId,contained:true,owner};
  const browser=new BrowserWorkspace({driver:{
    status:()=>({available:true,contained:true,tabs:[tab],activeTab:'one'}),
    perform:async args=>{calls.push(args);return {...tab,frames:[{frame:'main',observation:'content-observed',elements:[]}]};},
  }});
  t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  const wrong=await handler({name:'relay_browser',arguments:{...wheel,action:'wheel'}});
  assert.equal(wrong.success,false);assert.equal(wrong.actionDispatched,false);
  assert.match(body(wrong).error,/action:"scroll".*deltaX.*deltaY/);
  const coordinate=await handler({name:'relay_browser',arguments:{...identity,action:'coordinate',x:10,y:10}});
  assert.equal(coordinate.actionDispatched,false);
  assert.match(body(coordinate).error,/action:"click" or action:"hover" with x and y/);
  const incomplete=await handler({name:'relay_browser',arguments:{...wheel,x:undefined}});
  assert.equal(incomplete.success,false);assert.equal(incomplete.actionDispatched,false);
  assert.match(body(incomplete).error,/x, y, deltaX and deltaY/);
  assert.equal(calls.length,0);
});

test('invalid snapshot views offer executable read-only recovery without native dispatch',async t=>{
  const calls=[],tab={tabId:'one',url,documentId,contained:true,owner};
  const browser=new BrowserWorkspace({driver:{
    status:()=>({available:true,contained:true,tabs:[tab],activeTab:'one'}),
    perform:async args=>{calls.push(args);return {...tab,frames:[{frame:'main',observation:'content-observed',text:'Profile page',elements:[]}]};},
  }});
  t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  // This synthetic invalid value represents the retained failure class; the original values were not saved.
  const invalid={action:'snapshot',browser:'relay',tabId:'one',query:'Profile',view:'UNSUPPORTED_VIEW_SENTINEL'};
  assert.equal(validate(invalid),false);
  const rejected=await handler({name:'relay_browser',arguments:invalid});
  assert.equal(rejected.success,false);assert.equal(rejected.code,'BROWSER_VALIDATION');
  assert.equal(rejected.actionDispatched,false);assert.equal(rejected.inputDispatched,false);
  assert.equal(calls.length,0);
  assert.doesNotMatch(JSON.stringify(rejected),/UNSUPPORTED_VIEW_SENTINEL/);
  const recovery=body(rejected).recovery;
  assert.equal(recovery.replayOriginal,false);
  for(const args of [recovery.nextCall,recovery.structureCall]){
    assert.equal(validate(args),true,JSON.stringify(validate.errors));
    assert.equal(args.tabId,tab.tabId);
    assert.equal(args.query,invalid.query);
    assert.equal(args.action,'snapshot');
    assert.equal((await handler({name:'relay_browser',arguments:args})).success,true);
  }
  assert.equal(calls.length,2);
  assert.equal(calls[0].view,undefined);
  assert.equal(calls[1].view,'structure');

  for(const view of [undefined,'structure','UNSUPPORTED_VIEW_SENTINEL']){
    const before=calls.length;
    const args={action:'snapshot',browser:'relay',tabId:'one',query:'Profile',observationMode:'initial',...(view?{view}:{})};
    const result=await handler({name:'relay_browser',arguments:args});
    assert.equal(result.success,false);
    assert.equal(result.actionDispatched,false);
    assert.equal(result.inputDispatched,false);
    assert.equal(calls.length,before);
    const failure=body(result);
    assert.match(failure.error,/observationMode/);
    assert.match(failure.recovery.hint,/observationMode/);
    assert.doesNotMatch(failure.recovery.hint,/invalid view/);
    const corrected={action:'snapshot',browser:'relay',tabId:'one',query:'Profile'};
    if(view==='structure')corrected.view='structure';
    assert.deepEqual(failure.recovery.nextCall,corrected);
    assert.equal(validate(corrected),true);
    assert.equal((await handler({name:'relay_browser',arguments:corrected})).success,true);
    assert.equal(calls.length,before+1);
  }
});
