const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const directory = process.argv.find(value => value.startsWith('--fixture-data='))?.slice(15);
if (!directory || !path.isAbsolute(directory)) throw Error('An isolated fixture directory is required.');
app.setPath('userData', path.join(directory, 'profile'));
app.commandLine.appendSwitch('site-per-process');
app.on('window-all-closed', () => {});
const report = { fixtureOnly: true, liveUserBrowserAccessed: false, checks: [], ok: false };
let driver, server;
const markup = (frame = false) => `<!doctype html><title>Trusted fill fixture</title><style>body{padding:24px}input,textarea{display:block;margin:10px;width:260px}iframe{width:450px;height:220px}</style>
<input aria-label="${frame ? 'Frame field' : 'Preferred Name'}" id="name" value="Initial text"><input aria-label="Address" id="address"><textarea aria-label="Notes" id="notes">Initial notes</textarea>
<input aria-label="Start Month" id="startmonth" type="month" value="2020-01"><input aria-label="Start Date" id="startdate" type="date"><input aria-label="Delivery Time" id="deliverytime" type="time"><input aria-label="Meeting" id="meeting" type="datetime-local"><input aria-label="Week Of" id="weekof" type="week"><input aria-label="Email" id="email" type="email" required value="old@example.test"><input aria-label="Number" id="number" type="number" value="123"><input aria-label="Read only" id="readonly" readonly value="preserve"><input aria-label="Disabled" id="disabled" disabled value="preserve">
<input aria-label="Navigate on focus" id="navigate" value="preserve"><input aria-label="Redirect on select" id="redirect" value="preserve">
<input aria-label="Retire after focus" id="retire" value="preserve"><button id="commit">Commit fixture</button><div aria-label="Rich text" role="textbox" contenteditable="true" id="rich">Initial rich</div>
${frame ? '' : '<iframe title="Cross-origin fixture" src="http://localhost:PORT/frame"></iframe><iframe title="Empty embedded fixture" hidden src="http://localhost:PORT/empty"></iframe>'}
<script>
window.fixture={fields:{},events:[]};
for(const el of document.querySelectorAll('input,textarea,[contenteditable]')){
 const item=fixture.fields[el.id]={draft:'',committed:'',trustedInputs:0,focused:false,blurs:0};
 el.addEventListener('focus',e=>{item.focused=e.isTrusted;fixture.events.push({id:el.id,type:'focus',trusted:e.isTrusted});});
 el.addEventListener('input',e=>{fixture.events.push({id:el.id,type:'input',trusted:e.isTrusted});if(e.isTrusted&&item.focused&&document.activeElement===el){item.draft=el.isContentEditable?el.textContent:el.value;item.trustedInputs++;}});
 el.addEventListener('blur',e=>{fixture.events.push({id:el.id,type:'blur',trusted:e.isTrusted});if(e.isTrusted&&item.focused&&item.trustedInputs){item.committed=item.draft;item.blurs++;}item.focused=false;});
}
document.getElementById('navigate').addEventListener('focus',()=>location.hash='changed-during-fill');
document.getElementById('retire').addEventListener('focus',event=>{fixture.retiredTarget=event.target;queueMicrotask(()=>{fixture.retirements=(fixture.retirements||0)+1;event.target.remove();});});
const redirect=document.getElementById('redirect'), nativeSelect=redirect.select.bind(redirect);
redirect.select=()=>{nativeSelect();fixture.selectionRedirects=(fixture.selectionRedirects||0)+1;document.getElementById('address').focus();};
document.getElementById('startmonth').addEventListener('change',event=>{fixture.nativeMonthChange={value:event.target.value,trusted:event.isTrusted};});
</script>`;
const check = (name, fn) => { fn(); report.checks.push(name); };
async function main() {
  await app.whenReady();
  const { ElectronBrowserDriver } = await import(pathToFileURL(path.resolve(__dirname, '../../desktop/browser-driver.mjs')));
  server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(req.url === '/empty' ? '<!doctype html><title>Empty embedded fixture</title>' : markup(req.url === '/frame').replaceAll('PORT', String(server.address().port))); });
  await new Promise(resolve => server.listen(0, resolve));
  driver = await new ElectronBrowserDriver({ dataDir: directory, downloadDir: path.join(directory, 'downloads') }).init();
  let snapshot = await driver.perform({ action: 'open', url: `http://127.0.0.1:${server.address().port}/` });
  const tab = driver.tab(snapshot.tabId), wc = tab.window.webContents;
  const assertFormRequirements = value => {
    const controls = value.frames.flatMap(frame => frame.elements);
    assert.equal(controls.find(item => item.name === 'Email')?.required, true);
    assert.equal(controls.find(item => item.name === 'Address')?.required, false);
    assert.equal(controls.find(item => item.name === 'Rich text')?.required, undefined);
  };
  check('native browser snapshot exposes only declared form requirements', () => assertFormRequirements(snapshot));
  let formObservation;
  for (let attempt = 0; attempt < 20; attempt++) {
    formObservation = await driver.perform({ action: 'read', tabId: tab.id });
    if (formObservation.frames.some(frame => frame.url.endsWith('/empty') && frame.observation === 'not-rendered')
      && formObservation.frames.some(frame => frame.url.endsWith('/frame') && frame.elements.some(item => item.name === 'Frame field'))) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  check('native browser distinguishes the empty hidden document from observed embedded controls', () => {
    assert.equal(formObservation.frames.find(frame => frame.url.endsWith('/empty'))?.observation, 'not-rendered');
    const embedded = formObservation.frames.find(frame => frame.url.endsWith('/frame'));
    assert.equal(embedded?.observation, 'content-observed');
    assert.ok(embedded?.elements.some(item => item.name === 'Frame field'));
  });

  check('native browser read preserves declared form requirements', () => assertFormRequirements(formObservation));
  const fresh = async () => snapshot = await driver.perform({ action: 'snapshot', tabId: tab.id });
  const ref = name => { const value = snapshot.frames.flatMap(frame => frame.elements).find(item => item.name === name); assert.ok(value, `Missing synthetic ${name} target`); return value.ref; };
  const fill = async (name, text) => { await fresh(); return driver.perform({ action: 'fill', tabId: tab.id, ref: ref(name), text, expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId }); };
  const commit = async () => { await fresh(); return driver.perform({ action: 'click', tabId: tab.id, ref: ref('Commit fixture'), expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId }); };
  const state = () => wc.executeJavaScript('structuredClone(window.fixture)');
  await wc.executeJavaScript(`(() => {
    const block = document.createElement('section');
    block.id = 'editing-host-fixture';
    block.innerHTML = '<div id="composer" contenteditable="true" aria-label="Post editor"><p data-placeholder="Post editor"><br aria-label="Formatting break"></p><span tabindex="0">Focusable formatting</span><span onclick="this.dataset.clicked=event.isTrusted">Format action</span><a href="#kept">Keep link</a><button>Keep button</button><div contenteditable="false"><span role="textbox" aria-label="Read-only widget">Read only</span><div contenteditable="plaintext-only" aria-label="Island editor">Old</div></div><span id="nested-editor" contenteditable="true" tabindex="0" aria-label="Nested editor">Nested</span></div><div contenteditable aria-label="Separate editor">Separate</div>';
    document.body.prepend(block);
  })()`);
  await fresh();
  const mainControls = snapshot.frames.find(frame => frame.url === wc.getURL()).elements;
  check('Chromium preserves each editing host and separate controls without inherited formatting textboxes', () => {
    assert.deepEqual(mainControls.filter(item => item.name === 'Post editor').map(item => item.tag), ['div']);
    assert.ok(!mainControls.some(item => item.tag === 'br' || item.name === 'Formatting break'));
    for (const name of ['Island editor','Nested editor','Separate editor','Read-only widget'])
      assert.equal(mainControls.find(item => item.name === name)?.role,'textbox',name+'; '+JSON.stringify(mainControls.slice(0,12).map(({name,role,tag})=>({name,role,tag}))));
    assert.equal(mainControls.find(item => item.name === 'Format action')?.role,'clickable');
    assert.equal(mainControls.find(item => item.name === 'Keep link')?.role,'link');
    assert.equal(mainControls.find(item => item.name === 'Keep button')?.role,'button');
    assert.equal(mainControls.find(item => item.name === 'Focusable formatting')?.role,'element');
  });
  await driver.perform({action:'click',tabId:tab.id,ref:ref('Format action'),expectedUrl:snapshot.url,expectedDocumentId:snapshot.documentId});
  assert.equal(await wc.executeJavaScript('document.querySelector("#composer [onclick]").dataset.clicked'), 'true');
  await fresh();
  const staleNested = ref('Nested editor');
  await wc.executeJavaScript("document.getElementById('nested-editor').removeAttribute('contenteditable')");
  await assert.rejects(driver.perform({action:'fill',tabId:tab.id,ref:staleNested,text:'must not write'}),
    reason => reason.code === 'BROWSER_REF_STALE');
  await fresh();
  for (const name of ['Focusable formatting','Read-only widget']) {
    await assert.rejects(driver.perform({action:'fill',tabId:tab.id,ref:ref(name),text:'must not write'}),
      reason => reason.code === 'BROWSER_FIELD_NOT_EDITABLE' && reason.inputDispatched === false);
    await fresh();
  }
  const edited = await fill('Island editor','Independent replacement');
  check('a trusted edit reaches only the requested nested island', () => {
    const items = edited.frames.find(frame => frame.url === wc.getURL()).elements;
    assert.equal(items.find(item => item.name === 'Island editor').value,'Independent replacement');
    assert.equal(items.find(item => item.name === 'Separate editor').value,'Separate');
    assert.equal(items.find(item => item.name === 'Post editor').value.includes('Nested'),true);
  });
  await wc.executeJavaScript("document.getElementById('editing-host-fixture').remove()");
  const baseline = await wc.executeJavaScript(`(()=>{const el=document.getElementById('name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'DOM only false-positive');el.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertText',data:'DOM only false-positive'}));el.dispatchEvent(new Event('change',{bubbles:true}));return{rawMatches:el.value==='DOM only false-positive',applicationMissing:fixture.fields.name.committed==='',trustedInputs:fixture.fields.name.trustedInputs};})()`);
  check('DOM-only native setter plus synthetic events reproduces unchanged application state', () => { assert.equal(baseline.rawMatches, true); assert.equal(baseline.applicationMissing, true); assert.equal(baseline.trustedInputs, 0); });
  await fill('Preferred Name', 'Lumen α東京🚀'); await fill('Address', '123 Synthetic Street'); await commit();
  let current = await state();
  check('trusted focus input and blur commit both required fields', () => { assert.equal(current.fields.name.committed, 'Lumen α東京🚀'); assert.equal(current.fields.address.committed, '123 Synthetic Street'); assert.ok(current.fields.name.trustedInputs > 0 && current.fields.name.blurs > 0); assert.ok(current.fields.address.trustedInputs > 0 && current.fields.address.blurs > 0); });
  await fill('Preferred Name', 'Replacement'); await commit(); current = await state();
  check('fill replaces existing input rather than appending', () => assert.equal(current.fields.name.committed, 'Replacement'));
  await fill('Preferred Name', ''); await commit(); current = await state();
  check('empty fill clears with trusted input and application commit', () => assert.equal(current.fields.name.committed, ''));
  await fill('Notes', 'Line1\n東京🚀'); await commit(); current = await state();
  check('textarea replacement and Unicode newlines commit through trusted input', () => assert.equal(current.fields.notes.committed, 'Line1\n東京🚀'));
  await fill('Email', 'new@example.test'); await fill('Number', '456'); await commit(); current = await state();
  check('email and numeric text inputs replace existing values', () => { assert.equal(current.fields.email.committed, 'new@example.test'); assert.equal(current.fields.number.committed, '456'); });

  await wc.executeJavaScript(`(()=>{
    fixture.normalizationInputs={phone:0,month:0,limited:0,notes:0};
    const add=(tag,id,label,type)=>{
      const el=document.createElement(tag);el.id=id;el.setAttribute('aria-label',label);
      if(type)el.type=type;el.dataset.normalizationFixture='true';document.body.prepend(el);return el;
    };
    const phone=add('input','normalized-phone','Phone formatting','tel');
    phone.oninput=()=>{
      fixture.normalizationInputs.phone++;
      const digits=phone.value.replace(/[^0-9]/g,'');
      if(digits.length===10)phone.value='('+digits.slice(0,3)+') '+digits.slice(3,6)+'-'+digits.slice(6);
    };
    const month=add('input','normalized-month','Numeric month','text');month.setAttribute('role','spinbutton');
    month.oninput=()=>{fixture.normalizationInputs.month++;if(/^[0-9]+$/.test(month.value))month.value=month.value.replace(/^0+(?=[0-9])/,'');};
    const limited=add('input','limited-text','Limited text','text');limited.maxLength=255;limited.oninput=()=>fixture.normalizationInputs.limited++;
    const notes=add('textarea','limited-notes','Limited notes');notes.maxLength=255;notes.oninput=()=>fixture.normalizationInputs.notes++;
    const numeric=add('input','ignored-number-limit','Numeric ignored limit','number');numeric.setAttribute('maxlength','1');
    const empty=add('input','zero-limit','Zero length limit','text');empty.maxLength=0;
  })()`);
  await fresh();
  const limitControls=snapshot.frames.flatMap(frame=>frame.elements);
  check('native snapshot exposes operative maxlength including zero and omits inoperative or missing limits',()=>{
    assert.equal(limitControls.find(item=>item.name==='Limited text').maxLength,255);
    assert.equal(limitControls.find(item=>item.name==='Limited notes').maxLength,255);
    assert.equal(limitControls.find(item=>item.name==='Zero length limit').maxLength,0);
    assert.equal(limitControls.find(item=>item.name==='Numeric ignored limit').maxLength,undefined);
    assert.equal(limitControls.find(item=>item.name==='Preferred Name').maxLength,undefined);
  });
  const telephone=await fill('Phone formatting','2125550123');
  const integer=await fill('Numeric month','01');
  const normalizedState=await wc.executeJavaScript("({phone:document.getElementById('normalized-phone').value,month:document.getElementById('normalized-month').value,inputs:{...fixture.normalizationInputs}})");
  check('trusted phone formatting and text spinbutton normalization retain successful once-dispatched edits',()=>{
    assert.deepEqual(normalizedState,{phone:'(212) 555-0123',month:'1',inputs:{phone:1,month:1,limited:0,notes:0}});
    for(const [result,kind] of [[telephone,'telephone-formatting'],[integer,'spinbutton-integer-formatting']]){
      assert.notEqual(result.success,false);assert.equal(result.receipt.filled,true);
      assert.equal(result.fieldNormalization.kind,kind);
      assert.equal(result.actionDispatched,true);assert.equal(result.inputDispatched,true);
    }
  });
  const limitedResult=await fill('Limited text','x'.repeat(555));
  const notesResult=await fill('Limited notes','y'.repeat(263));
  const limitedState=await wc.executeJavaScript("({limited:document.getElementById('limited-text').value,notes:document.getElementById('limited-notes').value,inputs:{...fixture.normalizationInputs}})");
  check('native maxlength truncation reports its exact cap and keeps failed fill plus original dispatch',()=>{
    assert.equal(limitedState.limited,'x'.repeat(255));assert.equal(limitedState.notes,'y'.repeat(255));
    assert.equal(limitedState.inputs.limited,1);assert.equal(limitedState.inputs.notes,1);
    for(const [result,requestedCharacters] of [[limitedResult,555],[notesResult,263]]){
      assert.equal(result.code,'BROWSER_FIELD_VALUE_DIFFERENT');assert.equal(result.receipt.filled,false);
      assert.equal(result.actionDispatched,true);assert.equal(result.inputDispatched,true);
      assert.deepEqual(result.fieldLengthLimit,{maxLength:255,requestedCharacters,observedCharacters:255});
      assert.match(result.error,/declared 255-character limit/);assert.match(result.fieldEditHint,/do not repeat/);
    }
  });
  await wc.executeJavaScript("document.getElementById('normalized-phone').oninput=e=>{fixture.normalizationInputs.phone++;e.target.value='(212) 555-0124';};true");
  const wrongTelephone=await fill('Phone formatting','2125550123');
  check('a changed telephone digit remains an explicit failed edit without replay',()=>{
    assert.equal(wrongTelephone.code,'BROWSER_FIELD_VALUE_DIFFERENT');
    assert.equal(wrongTelephone.receipt.filled,false);assert.equal(wrongTelephone.inputDispatched,true);
    assert.equal(wrongTelephone.fieldNormalization,undefined);
  });
  const finalNormalizationInputs=await wc.executeJavaScript("({...fixture.normalizationInputs})");
  check('native normalization checks dispatch each requested field edit exactly once',()=>assert.deepEqual(finalNormalizationInputs,{phone:2,month:1,limited:1,notes:1}));
  await wc.executeJavaScript("document.querySelectorAll('[data-normalization-fixture]').forEach(el=>el.remove())");

  const nativeMonth = await fill('Start Month', '2021-09');
  const monthState = await wc.executeJavaScript("({value:document.getElementById('startmonth').value,change:fixture.nativeMonthChange})");
  check('native Chromium month fill dispatches the canonical date with synthetic change', () => {
    assert.equal(nativeMonth.receipt.filled, true);
    assert.equal(nativeMonth.receipt.input, 'browser-native-month');
    assert.equal(monthState.value, '2021-09');
    assert.deepEqual(monthState.change, { value: '2021-09', trusted: false });
  });
  await fill('Start Month', '');
  const clearedMonth = await wc.executeJavaScript("({value:document.getElementById('startmonth').value,change:fixture.nativeMonthChange})");
  check('native Chromium month clearing dispatches a synthetic change', () => {
    assert.equal(clearedMonth.value, ''); assert.deepEqual(clearedMonth.change, { value: '', trusted: false });
  });
  for (const [label, id, value, type] of [['Start Date', 'startdate', '2026-12-15', 'date'], ['Delivery Time', 'deliverytime', '12:00', 'time'], ['Meeting', 'meeting', '2026-12-15T12:00', 'datetime-local'], ['Week Of', 'weekof', '2026-W51', 'week']]) {
    const nativeFill = await fill(label, value);
    const nativeState = await wc.executeJavaScript(`({value:document.getElementById('${id}').value})`);
    check('native Chromium ' + type + ' fill sets the canonical value', () => {
      assert.equal(nativeFill.receipt.filled, true);
      assert.equal(nativeFill.receipt.input, 'browser-native-' + type);
      assert.equal(nativeState.value, value);
    });
  }
  // Typing into a focused segmented date or time field must either set the value or fail honestly, never report success while the field stays empty.
  for (const [label, id, value, type] of [['Start Date', 'startdate', '2027-01-02', 'date'], ['Delivery Time', 'deliverytime', '09:30', 'time'], ['Meeting', 'meeting', '2027-01-02T09:30', 'datetime-local'], ['Week Of', 'weekof', '2027-W02', 'week']]) {
    await fresh(); await wc.executeJavaScript(`document.getElementById('${id}').focus()`); assert.equal(await wc.executeJavaScript('document.activeElement.id'), id);
    const typed = await driver.perform({ action: 'type', tabId: tab.id, text: value, expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId });
    const typedState = await wc.executeJavaScript(`document.getElementById('${id}').value`);
    check('typing a canonical value into a focused native ' + type + ' field sets it', () => {
      assert.equal(typedState, value); assert.equal(typed.receipt.typed, true); assert.equal(typed.receipt.input, 'browser-native-' + type);
    });
    await fresh(); await wc.executeJavaScript(`document.getElementById('${id}').focus()`); assert.equal(await wc.executeJavaScript('document.activeElement.id'), id);
    await assert.rejects(driver.perform({ action: 'type', tabId: tab.id, text: 'not-a-value', expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId }), error => {
      assert.equal(error.code, 'BROWSER_VALIDATION'); assert.equal(error.inputDispatched, false); return true;
    });
    const keptState = await wc.executeJavaScript(`document.getElementById('${id}').value`);
    check('typing an invalid value into a native ' + type + ' field is refused and leaves the value', () => assert.equal(keptState, value));
  }
  await fresh(); await assert.rejects(driver.perform({ action: 'fill', tabId: tab.id, ref: ref('Start Month'), text: '2021-13', expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId }), error => {
    assert.equal(error.code, 'BROWSER_VALIDATION');
    assert.equal(error.inputDispatched, false); return true;
  });
  const unchangedMonth = await wc.executeJavaScript("document.getElementById('startmonth').value");
  check('invalid native month input rejects without changing the field', () => assert.equal(unchangedMonth, ''));
  await fill('Rich text', 'Rich replacement'); await commit(); current = await state();
  check('contenteditable trusted replacement remains supported', () => assert.equal(current.fields.rich.committed, 'Rich replacement'));
  const richClear = await fill('Rich text', ''); assert.notEqual(richClear.success, false); await commit(); current = await state();
  check('contenteditable empty replacement uses trusted deletion', () => assert.equal(current.fields.rich.committed, ''));
  for (const name of ['Read only', 'Disabled']) { await fresh(); const target = ref(name); await assert.rejects(driver.perform({ action: 'fill', tabId: tab.id, ref: target, text: 'must not write', expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId }), /read only|disabled/); }
  const protectedValues = await wc.executeJavaScript(`['readonly','disabled'].map(id=>({value:document.getElementById(id).value,trustedInputs:fixture.fields[id].trustedInputs}))`);
  check('readonly and disabled controls preserve original values', () => assert.deepEqual(protectedValues, [{ value: 'preserve', trustedInputs: 0 }, { value: 'preserve', trustedInputs: 0 }]));
  await fresh(); const stale = { expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId + '-stale' };
  await assert.rejects(driver.perform({ action: 'fill', tabId: tab.id, ref: ref('Address'), text: 'must not write', ...stale }), { code: 'BROWSER_INPUT_DOCUMENT_CHANGED' }); report.checks.push('stale document guard rejects before input');
  await fill('Frame field', 'Frame 東京🚀'); await fill('Address', 'Main remains separate');
  const child = wc.mainFrame.framesInSubtree.find(frame => frame !== wc.mainFrame && frame.url.includes('/frame')); assert.ok(child);
  const childState = await child.executeJavaScript('({field:structuredClone(window.fixture.fields.name),raw:document.getElementById("name").value})');
  check('cross-origin iframe fill reaches its own trusted application state', () => { assert.equal(childState.raw, 'Frame 東京🚀'); assert.equal(childState.field.committed, 'Frame 東京🚀'); assert.ok(childState.field.trustedInputs > 0); });
  report.frameProcesses = { main: wc.mainFrame.processId, child: child.processId, crossProcess: wc.mainFrame.processId !== child.processId };
  await child.executeJavaScript(`(()=>{
    const choice=document.createElement('select'); choice.setAttribute('aria-label','Controlled choice');
    choice.add(new Option('First','a')); choice.add(new Option('Second','b')); document.body.prepend(choice);
    choice.onchange=()=>{fixture.selectionChanges=(fixture.selectionChanges||0)+1; queueMicrotask(()=>{choice.value='a';});};
    const field=document.getElementById('name'); field.oninput=()=>{field.value=field.value.toUpperCase();};
  })()`);
  await fresh();
  const selectRef=ref('Controlled choice');
  const changed=await driver.perform({ action:'select', tabId:tab.id, ref:selectRef, value:'b', expectedUrl:snapshot.url, expectedDocumentId:snapshot.documentId });
  const transformed=await fill('Frame field', 'mixed');
  const retained=await child.executeJavaScript("({selection:document.querySelector('select').value,edits:fixture.selectionChanges,text:document.getElementById('name').value})");
  check('settled exact cross-origin controls report a changed value and the original input dispatch', () => {
    assert.deepEqual(retained,{selection:'a',edits:1,text:'MIXED'});
    for (const result of [changed, transformed]) {
      assert.equal(result.success,false); assert.equal(result.code,'BROWSER_FIELD_VALUE_DIFFERENT');
      assert.equal(result.actionDispatched,true); assert.equal(result.inputDispatched,true);
    }
    assert.equal(changed.frames.flatMap(frame=>frame.elements).find(item=>item.ref===selectRef).value,'a');
    assert.equal(transformed.receipt.filled,false);
  });
  await child.executeJavaScript("document.getElementById('name').oninput=e=>{const replacement=e.target.cloneNode();replacement.value='replacement state';e.target.replaceWith(replacement);}");
  const replaced=await fill('Frame field','edited old control');
  check('replaced field reports an unobserved final value and keeps its dispatch receipt', () => {
    assert.equal(replaced.fieldValueState,'unobserved'); assert.equal(replaced.inputDispatched,true);
    assert.notEqual(replaced.success,false);
    assert.equal(replaced.frames.flatMap(frame=>frame.elements).find(item=>item.name==='Frame field').value,'replacement state');
  });
  const longValue='x'.repeat(350)+'a', longOK=await fill('Frame field',longValue);
  await child.executeJavaScript("document.getElementById('name').oninput=e=>{e.target.value=e.target.value.slice(0,-1)+'b';}");
  const longChanged=await fill('Frame field',longValue);
  check('field verdict compares beyond the published 300-character preview without expanding it', () => {
    assert.notEqual(longOK.success,false); assert.equal(longOK.fieldValueState,undefined);
    assert.equal(longChanged.code,'BROWSER_FIELD_VALUE_DIFFERENT');
    const observed=longChanged.frames.flatMap(frame=>frame.elements).find(item=>item.name==='Frame field');
    assert.equal(observed.value.length,300); assert.ok(!JSON.stringify(longChanged).includes(longValue));
    assert.ok(!JSON.stringify(longChanged).includes('editedField'));
  });
  await fresh(); await assert.rejects(driver.perform({ action: 'fill', tabId: tab.id, ref: ref('Redirect on select'), text: 'must not reach another field', expectedUrl: snapshot.url, expectedDocumentId: snapshot.documentId }), /lost focus|could not be selected/);
  const redirected = await wc.executeJavaScript(`({raw:document.getElementById('redirect').value,address:document.getElementById('address').value,selectionRedirects:fixture.selectionRedirects})`);
  check('selection focus redirection cannot send replacement into another field', () => { assert.equal(redirected.selectionRedirects, 1); assert.equal(redirected.raw, 'preserve'); assert.equal(redirected.address, 'Main remains separate'); });
  await fresh(); await assert.rejects(driver.perform({ action: 'fill', tabId: tab.id, ref: ref('Navigate on focus'), text: 'must not follow navigation' }), error => {
    report.navigationRejection = { code: error.code, actionDispatched: error.actionDispatched ?? null };
    assert.ok(['BROWSER_INPUT_DOCUMENT_CHANGED', 'BROWSER_REF_STALE'].includes(error.code));
    assert.notEqual(error.actionDispatched, false, 'Focus already ran; rejection must not claim the whole action was unsent');
    return true;
  });
  assert.match(wc.getURL(), /#changed-during-fill$/);
  const navigated = await wc.executeJavaScript('document.getElementById("navigate").value');
  check('ref-only fill captures identity and stops if focus navigates the document', () => assert.equal(navigated, 'preserve'));
  await fresh(); await assert.rejects(driver.perform({ action: 'fill', tabId: tab.id, ref: ref('Retire after focus'), text: 'must not reach a retired field' }), error => {
    report.retirementRejection = { code: error.code, actionDispatched: error.actionDispatched ?? null };
    assert.equal(error.code, 'BROWSER_REF_STALE');
    assert.notEqual(error.actionDispatched, false, 'Focus handler already removed the target; whole fill is not proven unsent');
    return true;
  });
  const retired = await wc.executeJavaScript('({count:fixture.retirements,value:fixture.retiredTarget.value,connected:fixture.retiredTarget.isConnected})');
  check('post-focus retirement preserves prior effects without inserting text', () => { assert.equal(retired.count, 1); assert.equal(retired.value, 'preserve'); assert.equal(retired.connected, false); });
  check('contained browser never opens or focuses an OS window', () => { assert.equal(tab.window.isVisible(), false); assert.equal(tab.window.isFocusable(), false); assert.equal(tab.window.isFocused(), false); });
  report.ok = true;
}
const watchdog = setTimeout(() => { report.error = 'Owned fixture exceeded its deadline'; void finish(1); }, 90000);
let finished = false;
async function finish(code) {
  if (finished) return; finished = true; clearTimeout(watchdog);
  try { await driver?.close(); server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve)); }
  catch { report.cleanupError = true; code = 1; }
  report.closedWindows = BrowserWindow.getAllWindows().length === 0;
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  app.exit(code);
}
main().then(() => finish(0), error => { report.error = error.message; report.stack = error.stack; return finish(1); });
