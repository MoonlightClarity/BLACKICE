import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { browserActionDiagnostics } from '../desktop/browser-action-diagnostics.mjs';

const plain = value => JSON.parse(JSON.stringify(value));
function fixture() {
  const doc = { activeElement: null, hasFocus: () => true, querySelectorAll: () => [] };
  const scope = { document: doc, innerWidth: 1280, innerHeight: 900, scrollX: 0, scrollY: 40,
    getComputedStyle: node => ({direction:'ltr',writingMode:'horizontal-tb',flexDirection:'row',...node.style}) };
  doc.defaultView = scope;
  const node = (box, extra = {}) => ({
    ownerDocument: doc, isConnected: true, parentElement: null, style: { overflowX: 'visible', overflowY: 'visible', display: 'block', visibility: 'visible' },
    scrollLeft: 0, scrollTop: 0, scrollWidth: box.width, scrollHeight: box.height, clientWidth: box.width, clientHeight: box.height,
    getBoundingClientRect: () => ({ ...box }), getRootNode: () => doc,
    ...extra,
  });
  const target = node({ x: 20, y: 1100, width: 200, height: 40 });
  const pane = node({ x: 0, y: 0, width: 600, height: 700 },
    { style: { overflowX: 'hidden', overflowY: 'auto' }, scrollTop: 600, scrollHeight: 1300 });
  target.parentElement = pane;
  doc.activeElement = target;
  const collect = vm.runInNewContext('(' + browserActionDiagnostics.toString() + ')', scope);
  return { doc, scope, target, pane, node, collect };
}

test('serialized reveal evidence distinguishes no movement from clipped nested range', () => {
  const f = fixture();
  let mutations = 0;
  for (const n of [f.target, f.pane]) n.scrollIntoView = n.scrollBy = n.focus = () => { mutations++; };
  const before = f.collect('reveal-before', f.target);
  const result = plain(f.collect('reveal-after', f.target, { before, alignment: 'center' }));
  assert.equal(mutations, 0);
  assert.deepEqual(result, { revealDiagnostic: {
    alignment: 'center', viewport: { width: 1280, height: 900 },
    targetBefore: { x: 20, y: 1100, width: 200, height: 40 },
    targetAfter: { x: 20, y: 1100, width: 200, height: 40 },
    pageScrollBefore: { x: 0, y: 40 }, pageScrollAfter: { x: 0, y: 40 },
    scrollContainers: [{ overflowX: 'hidden', overflowY: 'auto', beforeX: 0, beforeY: 600,
      afterX: 0, afterY: 600, maxX: 0, maxY: 600, clippedX: false, clippedY: true }],
  } });
});

test('reveal evidence retains actual geometry and scroll changes with explicit bounded numbers', () => {
  const f = fixture(), before = f.collect('reveal-before', f.target);
  f.target.getBoundingClientRect = () => ({ x: 20.1234, y: 200.5678, width: 200, height: 40 });
  f.scope.scrollY = 140; f.pane.scrollTop = 520;
  const result = plain(f.collect('reveal-after', f.target, { before, alignment: 'nearest' }));
  assert.equal(result.revealDiagnostic.alignment, 'nearest');
  assert.deepEqual(result.revealDiagnostic.targetAfter, { x: 20.12, y: 200.57, width: 200, height: 40 });
  assert.equal(result.revealDiagnostic.pageScrollAfter.y, 140);
  assert.equal(result.revealDiagnostic.scrollContainers[0].beforeY, 600);
  assert.equal(result.revealDiagnostic.scrollContainers[0].afterY, 520);
  assert.equal(result.revealDiagnostic.scrollContainers[0].clippedY, false);
});

test('reveal collection bounds ancestor evidence and never serializes nodes or field content', () => {
  const f = fixture();
  f.target.value = f.target.textContent = 'private-field-sentinel';
  let parent = f.pane;
  for (let i = 0; i < 7; i++) {
    parent.parentElement = f.node({ x: 0, y: 0, width: 800, height: 800 },
      { style: { overflowX: 'auto', overflowY: 'scroll' }, scrollHeight: 900 });
    parent = parent.parentElement;
  }
  const before = f.collect('reveal-before', f.target);
  const result = plain(f.collect('reveal-after', f.target, { before, alignment: 'center' }));
  assert.equal(result.revealDiagnostic.scrollContainers.length, 4);
  assert.doesNotMatch(JSON.stringify(result), /private-field-sentinel|ownerDocument|getBoundingClientRect|parentElement/);
  f.target.getBoundingClientRect = () => ({ x: Infinity, y: 1e20, width: -1, height: NaN });
  const invalid = plain(f.collect('reveal-after', f.target, { before, alignment: 'center' }));
  assert.equal(invalid.revealDiagnostic.targetAfter, undefined);
  assert.ok(invalid.diagnosticFailures.some(item => item.stage === 'reveal-after' && item.category === 'invalid-value'));
});

test('modal evidence reports presence independently of whether the target is outside the viewport', () => {
  const f = fixture(), dialog = f.node({ x: 5, y: 5, width: 100, height: 100 });
  f.doc.querySelectorAll = () => [dialog];
  const result = plain(f.collect('blocker', f.target, { outOfViewport: true, blocker: null }));
  assert.deepEqual(result, { blocker: { outOfViewport: true, modalPresent: true } });
});

test('enrichment exceptions retain known blocker facts and bounded failure categories', () => {
  const f = fixture();
  f.doc.querySelectorAll = () => { throw new Error('secret-dialog-exception'); };
  const blocked = plain(f.collect('blocker', f.target, { outOfViewport: true, blocker: null }));
  assert.deepEqual(blocked.blocker, { outOfViewport: true });
  assert.deepEqual(blocked.diagnosticFailures, [{ stage: 'blocker-inspection', category: 'exception' }]);
  f.target.getBoundingClientRect = () => { throw new Error('secret-geometry-exception'); };
  const before = f.collect('reveal-before', f.target);
  const result = plain(f.collect('reveal-after', f.target, { before, alignment: 'center' }));
  assert.ok(result.diagnosticFailures.some(item => item.stage === 'reveal-before'));
  assert.ok(result.diagnosticFailures.some(item => item.stage === 'reveal-after'));
  assert.ok(result.diagnosticFailures.length <= 4);
  assert.doesNotMatch(JSON.stringify([blocked, result]), /secret-/);
});

test('focus facts distinguish observed false from unavailable document focus', () => {
  const f = fixture();
  f.doc.activeElement = {};
  f.doc.hasFocus = () => false;
  assert.deepEqual(plain(f.collect('focus', f.target)), {
    keyboardFocus: { targetConnected: true, targetFocused: false, documentFocused: false },
  });
  delete f.doc.hasFocus;
  const unavailable = plain(f.collect('focus', f.target));
  assert.equal(unavailable.keyboardFocus.documentFocused, undefined);
  assert.deepEqual(unavailable.diagnosticFailures, [{ stage: 'keyboard-focus', category: 'unavailable' }]);
});

test('directional scroll evidence distinguishes a boundary no-op from observed movement', () => {
  const f = fixture(), before = f.collect('scroll-before', f.pane);
  const stopped = plain(f.collect('scroll-after', f.pane, { before, top: 450, left: 0 }));
  assert.deepEqual(stopped, { scrollDiagnostic: {
    requestedX: 0, requestedY: 450, beforeX: 0, beforeY: 600, afterX: 0, afterY: 600,
    maxX: 0, maxY: 600, noMovement: true, atLimitX: false, atLimitY: true,
  } });
  f.pane.scrollTop = 150;
  const moved = plain(f.collect('scroll-after', f.pane, { before, top: -450, left: 0 }));
  assert.equal(moved.scrollDiagnostic.noMovement, false);
  assert.equal(moved.scrollDiagnostic.afterY, 150);
  assert.equal(moved.scrollDiagnostic.atLimitY, false);
});


test('scroll facts retain measured sub-centipixel movement despite rounded presentation', () => {
  const f = fixture(), before = f.collect('scroll-before', f.pane);
  f.pane.scrollTop = 599.999;
  const result = plain(f.collect('scroll-after', f.pane, { before, top: 1, left: 0 }));
  assert.equal(result.scrollDiagnostic.beforeY, 600);
  assert.equal(result.scrollDiagnostic.afterY, 600);
  assert.equal(result.scrollDiagnostic.noMovement, false);
  assert.equal(result.scrollDiagnostic.atLimitY, false);
});


test('scroll boundary evidence stays unknown for negative or reversed coordinate ranges', () => {
  for (const sample of [
    {left:-50,top:20,style:{},axis:'X',requested:{left:-100,top:0}},
    {left:0,top:20,style:{direction:'rtl'},axis:'X',requested:{left:-100,top:0}},
    {left:0,top:20,style:{flexDirection:'row-reverse'},axis:'X',requested:{left:-100,top:0}},
    {left:0,top:-50,style:{flexDirection:'column-reverse'},axis:'Y',requested:{left:0,top:-100}},
    {left:0,top:0,style:{writingMode:'vertical-rl'},axis:'Y',requested:{left:0,top:-100}},
  ]) {
    const f=fixture();Object.assign(f.pane,{scrollLeft:sample.left,scrollTop:sample.top,scrollWidth:1000});
    Object.assign(f.pane.style,sample.style);
    const before=f.collect('scroll-before',f.pane);
    const result=plain(f.collect('scroll-after',f.pane,{before,...sample.requested}));
    assert.equal(result.scrollDiagnostic['atLimit'+sample.axis],undefined,JSON.stringify(sample));
    assert.equal(result.scrollDiagnostic.noMovement,true);
    assert.ok(result.diagnosticFailures.some(x=>x.stage==='scroll-position'&&x.category==='unavailable'));
  }
});

test('bounded modal inspection cannot report absence when an uninspected dialog remains', () => {
  const f=fixture();
  const hidden=Array.from({length:16},()=>f.node({x:0,y:0,width:20,height:20},{style:{display:'none',visibility:'visible'}}));
  const visible=f.node({x:0,y:0,width:20,height:20});
  f.doc.querySelectorAll=()=>[...hidden,visible];
  let inspections=0;const style=f.scope.getComputedStyle;
  f.scope.getComputedStyle=node=>{inspections++;return style(node);};
  const unknown=plain(f.collect('blocker',f.target,{outOfViewport:true,blocker:null}));
  assert.equal(unknown.blocker.modalPresent,undefined);
  assert.deepEqual(unknown.diagnosticFailures,[{stage:'blocker-inspection',category:'unavailable'}]);
  assert.equal(inspections,16);
  f.doc.querySelectorAll=()=>[visible,...hidden];inspections=0;
  const present=plain(f.collect('blocker',f.target,{outOfViewport:true,blocker:null}));
  assert.equal(present.blocker.modalPresent,true);
  assert.equal(present.diagnosticFailures,undefined);
  assert.equal(inspections,16);
});
