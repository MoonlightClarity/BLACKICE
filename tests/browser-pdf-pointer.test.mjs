import test from 'node:test';
import assert from 'node:assert/strict';
import { CHROMIUM_PDF_VIEWER_URL } from '../desktop/browser-pdf-observation.mjs';
import { pdfViewerPointerOwner } from '../desktop/browser-pdf-pointer.mjs';

const source = 'https://fixture.test/paper';
const viewer = {type:'iframe', url:CHROMIUM_PDF_VIEWER_URL, targetId:'viewer', parentFrameId:'main'};
async function resolve({url=source, viewerUrl=CHROMIUM_PDF_VIEWER_URL, frame={}, viewers=[viewer], hit={}, owner=11}={}) {
  const calls = [], responses = {
    'Page.getFrameTree': {frameTree:{frame:{id:'main',url:source,securityOrigin:'https://fixture.test',mimeType:'application/pdf',...frame}}},
    'Target.getTargets': {targetInfos:viewers},
    'Page.getLayoutMetrics': {cssLayoutViewport:{pageX:10,pageY:40}},
    'DOM.getNodeForLocation': {frameId:'main',backendNodeId:11,...hit},
    'DOM.getFrameOwner': {backendNodeId:owner},
  };
  const result = await pdfViewerPointerOwner(async (method, params) => {
    assert.ok(Object.hasOwn(responses,method));
    calls.push({method,params});
    return responses[method];
  }, {documentUrl:url, viewerUrl, point:{x:200.2,y:27.5}});
  return {result,calls};
}

test('a top-level PDF reference requires the native hit to match its sole direct viewer owner', async () => {
  const {result,calls}=await resolve();
  assert.deepEqual(result,{backendNodeId:11,frameId:'viewer',parentId:'main',viewerUrl:CHROMIUM_PDF_VIEWER_URL});
  assert.deepEqual(calls.find(row=>row.method==='DOM.getNodeForLocation').params,{x:210,y:67});
  assert.deepEqual(calls.find(row=>row.method==='DOM.getFrameOwner').params,{frameId:'viewer'});
  assert.ok((await resolve({url:source+'#page=2',frame:{urlFragment:'#page=2'}})).result);
});

test('changed document, origin, viewer, frame ownership or overlay all decline PDF routing', async () => {
  for (const fixture of [
    {url:'file:///paper.pdf'}, {url:source+'?old'}, {viewerUrl:'https://fixture.test/viewer'},
    {frame:{mimeType:'text/html'}}, {frame:{securityOrigin:'https://other.test'}},
    {viewers:[{...viewer,parentFrameId:'other-root'}]}, {viewers:[{...viewer,url:'about:blank'}]},
    {viewers:[viewer,{...viewer,targetId:'duplicate'}]}, {hit:{frameId:'unrelated'}},
    {hit:{backendNodeId:77}}, {owner:91}, {hit:{backendNodeId:null}},
  ]) assert.equal((await resolve(fixture)).result,null,JSON.stringify(fixture));
});
