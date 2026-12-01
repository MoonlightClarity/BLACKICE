import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { browserPageStructure, BROWSER_STRUCTURE_LIMITS } from '../desktop/browser-page-structure.mjs';
import { BrowserWorkspace } from '../lib/browser.mjs';

const text = value => ({ nodeType: 3, textContent: value });
function element(tag, { attributes = {}, children = [], content = '', ...extra } = {}) {
  const value = { nodeType: 1, tagName: tag.toUpperCase(), children, childNodes: [...(content ? [text(content)] : []), ...children],
    getAttribute: name => Object.hasOwn(attributes,name) ? attributes[name] : null,
    getBoundingClientRect: () => assert.fail('Structure must not add layout/geometry reads.'), ...extra };
  for (const child of children) child.parentElement = value;
  return value;
}
function collect(root, { query = '', controls = [], refs = new Map(), limits = {} } = {}) {
  const context = vm.createContext({ root, options: { query, controls, refForElement: node => refs.get(node), limits: { ...BROWSER_STRUCTURE_LIMITS, ...limits } },
    TextEncoder, getComputedStyle: node => ({ display: node.hidden ? 'none' : 'block', visibility: node.invisible ? 'hidden' : 'visible' }) });
  return JSON.parse(JSON.stringify(vm.runInContext('(' + browserPageStructure.toString() + ')(root, options)', context)));
}
function assertBounded(result) {
  assert.ok(result.nodes.length <= result.limits.maxNodes);
  const bytes = result.nodes.reduce((sum,node) => sum + Buffer.byteLength(JSON.stringify(node),'utf8'), 0);
  assert.equal(result.used.bytes,bytes); assert.ok(bytes <= result.limits.maxBytes);
  assert.ok(result.used.scanned <= result.limits.maxScanned);
  const depths = new Map();
  for (const node of result.nodes) {
    assert.ok(node.parentId === null || depths.has(node.parentId), 'Clipping must keep complete ancestor chains.');
    const depth = node.parentId === null ? 0 : depths.get(node.parentId) + 1;
    assert.ok(depth <= result.limits.maxDepth);
    depths.set(node.id,depth);
  }
}
function formFixture() {
  const input = element('input', { attributes: { id: 'email', type: 'text', name: 'email' } });
  const label = element('label', { attributes: { for: 'email' }, content: 'Email address', children: [input] });
  const button = element('button', { content: 'Save profile' });
  const host = element('profile-actions', { shadowRoot: { children: [button] } });
  const form = element('form', { attributes: { id: 'profile' }, children: [label,host] });
  const root = element('html', { children: [element('body', { children: [form] })] });
  const controls = [{ ref: 'current-email', name: 'Email address', role: 'textbox' }, { ref: 'current-save', name: 'Save profile', role: 'button' }];
  const refs = new Map([[input,'current-email'],[button,'current-save'],[form,'old-form-ref']]);
  return { root, form, input, label, button, host, controls, refs };
}
test('structured snapshot preserves native form ancestry, open shadow boundaries and only same-observation refs', () => {
  const f = formFixture(), result = collect(f.root,f); assertBounded(result);
  const form = result.nodes.find(node => node.tag === 'form'), label = result.nodes.find(node => node.tag === 'label');
  const input = result.nodes.find(node => node.ref === 'current-email'), shadow = result.nodes.find(node => node.kind === 'shadow-root');
  const host = result.nodes.find(node => node.tag === 'profile-actions'), button = result.nodes.find(node => node.ref === 'current-save');
  assert.equal(label.parentId, form.id); assert.equal(input.parentId,label.id);
  assert.equal(shadow.parentId,host.id); assert.equal(button.parentId,shadow.id);
  assert.equal(form.ref,undefined,'An older retained DOM handle is not part of this observation.');
  assert.equal(label.attributes.for,'email'); assert.equal(result.truncated,false);
});
test('a filtered structure keeps ancestors of matching shadow controls without unrelated form fields', () => {
  const f = formFixture();
  const result = collect(f.root,{ ...f, query:'Save profile', controls:[f.controls[1]] }); assertBounded(result);
  assert.ok(result.nodes.some(node => node.ref==='current-save'));
  assert.ok(result.nodes.some(node => node.tag==='form'));
  assert.ok(result.nodes.some(node => node.kind==='shadow-root'));
  assert.equal(result.nodes.some(node => node.tag==='input'),false);
  assert.equal(result.nodes.some(node => node.tag==='label'),false);
});
test('structure excludes field values, editable text and payload attributes without modifying flat controls', () => {
  let valueReads=0;
  const password=element('input',{attributes:{type:'password',value:'PASSWORD_SECRET','data-payload':'PAYLOAD_SECRET',onclick:'HANDLER_SECRET',style:'STYLE_SECRET','aria-label':'Password'}});
  // A getter defined on the final element makes any accidental value access observable.
  Object.defineProperty(password,'value',{get(){valueReads++;throw Error('Do not read values');}});
  const editor=element('div',{isContentEditable:true,content:'EDITABLE_SECRET'});
  const textarea=element('textarea',{content:'TEXTAREA_SECRET',attributes:{name:'answer'}});
  const hidden=element('div',{hidden:true,content:'HIDDEN_SECRET'});
  const root=element('html',{children:[password,editor,textarea,hidden,element('script',{content:'SCRIPT_SECRET'})]});
  const controls=[{ref:'password-ref',role:'textbox',name:'Password',value:'PASSWORD_SECRET'}];
  const before=JSON.stringify(controls), observed=collect(root,{controls,refs:new Map([[password,'password-ref']])});
  assertBounded(observed);
  assert.doesNotMatch(JSON.stringify(observed),/PASSWORD_SECRET|PAYLOAD_SECRET|HANDLER_SECRET|STYLE_SECRET|EDITABLE_SECRET|TEXTAREA_SECRET|HIDDEN_SECRET|SCRIPT_SECRET/);
  assert.equal(valueReads,0); assert.equal(JSON.stringify(controls),before);
  assert.equal(observed.nodes.find(node=>node.ref==='password-ref').attributes.type,'password');
});
test('node, depth, scan and UTF-8 byte limits clip whole ancestor chains and report exact applied limits', async t => {
  const f = formFixture(), complete = collect(f.root,f);
  const cases=[
    ['nodes',{maxNodes:2},'nodes'], ['depth',{maxDepth:2},'depth'],
    ['scan',{maxScanned:2},'scan'],
    ['bytes',{maxBytes:Buffer.byteLength(JSON.stringify(complete.nodes[0]),'utf8')},'bytes'],
  ];
  for (const [name,limits,reason] of cases) await t.test(name,()=>{
    const observed=collect(f.root,{...f,limits}); assertBounded(observed);
    assert.equal(observed.truncated,true); assert.ok(observed.reasons.includes(reason));
  });
  const unicode=collect(element('html',{children:[element('p',{content:'漢字🌕'.repeat(200)})]}));
  assertBounded(unicode); assert.equal(unicode.truncated,true);
  assert.ok(unicode.used.bytes>JSON.stringify(unicode.nodes).length,'The limit measures UTF-8 bytes rather than JavaScript string length.');
});
test('ordinary snapshot structure is opt-in and invalid views are rejected before browser dispatch', async t => {
  const calls=[],driver={status:()=>({available:true,contained:true,tabs:[{tabId:'one',url:'https://fixture.example/',documentId:'one:1'}],activeTab:'one'}),
    perform:async args=>{calls.push(args);return{tabId:'one',url:'https://fixture.example/',documentId:'one:1',frames:[]};},close:async()=>{}};
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  await browser.perform({action:'snapshot',tabId:'one',view:'structure'},{source:'user'});
  await browser.perform({action:'snapshot',tabId:'one'},{source:'user'});
  assert.equal(calls[0].view,'structure');assert.equal(Object.hasOwn(calls[1],'view'),false);
  for(const args of [{action:'snapshot',view:'html'},{action:'read',view:'structure'},{action:'click',view:'structure',ref:'observed'}])
    await assert.rejects(browser.perform({...args,tabId:'one'},{source:'user'}),{code:'BROWSER_VALIDATION'});
  assert.equal(calls.length,2);
});
