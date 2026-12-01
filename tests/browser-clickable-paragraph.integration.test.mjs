import assert from 'node:assert/strict';
import test from 'node:test';
import { browserControlRole } from '../desktop/browser-control-identity.mjs';

test('only text targets with a handler or a local pointer affordance gain a click reference', () => {
  const shown = { cursor:'pointer', pointerEvents:'auto' }, plain = { cursor:'auto' };
  function paragraph(changes = {}) {
    return { tagName:'P', textContent:'Close', getAttribute:() => '', closest:() => null, childElementCount:0,
      ownerDocument:{ defaultView:{ getComputedStyle:el => el.style } }, style:plain, parentElement:{ style:plain }, ...changes };
  }
  assert.equal(browserControlRole(paragraph()), '');
  assert.equal(browserControlRole(paragraph({ onclick:() => {} })), 'clickable');
  assert.equal(browserControlRole(paragraph({ style:shown })), 'clickable');
  assert.equal(browserControlRole(paragraph({ style:shown, parentElement:{style:shown} })), '');
  assert.equal(browserControlRole(paragraph({ style:shown, closest:() => ({tagName:'BUTTON'}) })), '');
  assert.equal(browserControlRole(paragraph({ style:{cursor:'pointer', pointerEvents:'none'} })), '');
  assert.equal(browserControlRole(paragraph({ tagName:'DIV', childElementCount:12, onclick:() => {} })), '');
});
