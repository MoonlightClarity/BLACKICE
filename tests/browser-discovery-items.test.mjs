import test from 'node:test';
import assert from 'node:assert/strict';
import {browserDiscoveryItems} from '../lib/browser-discovery-items.mjs';

const frame = {frame:'main', elements:[]};

test('repeated feed blocks retain observed author and body without attributing embedded links', () => {
  const text = 'Navigation\nFeed post\ncommented\nPrior reader\nFirst writer\n2h\nFollow\nFirst body\n' +
    'Feed post\nSecond writer\n3h\nSecond body';
  const elements = [{tag:'a',name:'Quoted source',href:'https://example.com/source/book',ref:'quote'}];
  const view = browserDiscoveryItems({frames:[{...frame,text,elements,truncated:true}]});
  assert.deepEqual(view.items, [
    {frame:'main',title:'First writer',excerpt:'First body'},
    {frame:'main',title:'Second writer',excerpt:'Second body'},
  ]);
  assert.equal(view.sourceTruncated,true);
  assert.equal(view.nextStart,null);
});

test('link collection keeps exact labels and destinations, with bounded resumable pages', () => {
  const elements = Array.from({length:67}, (_,i) => ({
    tag:'a',role:'link',name:'Observed position '+i,href:'https://example.com/board/positions/'+i,ref:'row-'+i,
  }));
  const page = {frames:[{...frame,elements:[...elements,elements[0],{tag:'a',name:'Home',href:'https://example.com/'}]}]};
  const first = browserDiscoveryItems(page,{limit:100,maxBytes:1000});
  assert(first.items.length>0 && first.items.length<67);
  assert.equal(first.totalItems,67);
  assert.equal(first.omittedItems,67-first.items.length);
  assert(Buffer.byteLength(JSON.stringify(first))<=1000);
  const rest = browserDiscoveryItems(page,{start:first.nextStart,limit:100,maxBytes:60000});
  assert.deepEqual([...first.items,...rest.items].map(item=>item.href),elements.map(el=>el.href));
  assert.equal(rest.items.at(-1).title,'Observed position 66');
  assert.equal(rest.items.at(-1).ref,'row-66');
  assert.equal(rest.nextStart,null);
});

test('slug collections require item structure and navigation never supplies candidate links', () => {
  const elements = ['alpha','beta','gamma'].map(slug=>({tag:'a',name:slug,href:'https://example.com/groups/'+slug,ref:slug}));
  assert.equal(browserDiscoveryItems({frames:[{...frame,elements}]}),null);
  const nodes = [{id:'root',parentId:null,tag:'main'},...elements.flatMap(({ref})=>[
    {id:'row-'+ref,parentId:'root',tag:'li'},
    {id:'link-'+ref,parentId:'row-'+ref,tag:'a',ref},
  ])];
  const page={frames:[{...frame,elements,structure:{nodes}}]};
  assert.deepEqual(browserDiscoveryItems(page).items.map(row=>row.href),elements.map(el=>el.href));
  nodes[0].tag='nav';
  assert.equal(browserDiscoveryItems(page),null);
});

test('groups article headings and body from semantics independent of presentation language', () => {
  const nodes=[], elements=[];
  for (const title of ['Primero','Segundo']) {
    nodes.push({id:title,tag:'article',parentId:null},{id:title+'h',tag:'h2',text:title,parentId:title},
      {id:title+'p',tag:'p',text:'Texto observado '+title,parentId:title},
      {id:title+'a',tag:'a',ref:title,parentId:title});
    elements.push({tag:'a',name:title==='Primero'?title:'Fuente citada',href:'https://example.com/read/'+title,ref:title});
  }
  const result=browserDiscoveryItems({frames:[{...frame,text:'',elements,structure:{nodes}}]});
  assert.equal(result.items[0].href,elements[0].href);
  assert.equal(result.items[1].excerpt,'Texto observado Segundo');
  assert.equal(result.items[1].href,undefined);
  assert.equal(result.items[1].title,'Segundo');
});

test('only a unique exact owner-labelled control is attached to a text-only feed entry', () => {
  const elements=[{role:'button',ref:'menu1',name:'Open control menu for post by Ren'},
    {role:'button',ref:'menu2',name:'Open control menu for post by Ren A'}];
  const text='Feed post\nRen\n1d\nFirst line\nFeed post\nRen A\n1d\nSecond line';
  const rows=browserDiscoveryItems({frames:[{...frame,text,elements}]}).items;
  assert.equal(rows[0].ref,'menu1');
  assert.equal(rows[0].controlLabel,elements[0].name);
  assert.equal(rows[0].href,undefined);
  const repeated=browserDiscoveryItems({frames:[{...frame,text:text+'\nFeed post\nRen\n2h\nNew post',elements}]}).items;
  assert.equal(repeated[0].ref,undefined);
  assert.equal(repeated[2].ref,undefined);
});

test('protects unavailable content and avoids unobserved or ambiguous destinations', () => {
  const elements=[
    {tag:'a',name:'Location',href:'/careers/1'},
    {tag:'a',name:'Private',href:'https://user:password@example.com/careers/2'},
    {tag:'a',name:'X',href:'https://example.com/careers/3'},
    {tag:'a',name:'Y',href:'https://example.com/careers/4',disabled:true},
  ];
  assert.equal(browserDiscoveryItems({frames:[{...frame,elements}]}),null);
  const text='Feed post\nA\n1d\nBody\nFeed post\nB\n1d\nOther';
  for (const key of ['protectedContent','navigationUnsettled','pendingInteraction','externalContext'])
    assert.equal(browserDiscoveryItems({[key]:true,frames:[{...frame,text}]}),null);
  assert.equal(browserDiscoveryItems({frames:[{...frame,text,protectedContent:true}]}),null);
  assert.equal(browserDiscoveryItems({frames:[{...frame,text}]},{maxBytes:5}),null);
});
