import test from 'node:test';
import assert from 'node:assert/strict';
import {createVisualWorkspace} from '../public/next/chat/visuals.mjs';
test('empty visuals reserve no chat scroll space during pending, failed, or switched loads',async()=>{
 const section={setAttribute(){},replaceChildren(){},remove(){}};
 const mount={ownerDocument:{createElement:()=>section},append(){}};
 let owner='first',resolve,reject;
 const api=()=>new Promise((yes,no)=>{resolve=yes;reject=no;});
 const view=createVisualWorkspace({mount,api,getConversationId:()=>owner});
 assert.equal(section.hidden,true);
 let pending=view.refresh();assert.equal(section.hidden,true);reject(Error('offline'));await pending;assert.equal(section.hidden,true);
 pending=view.refresh();resolve({artifacts:[]});await pending;assert.equal(section.hidden,true);
 // Same-owner refresh retains existing content while loading or failing.
 section.hidden=false;pending=view.refresh(true);assert.equal(section.hidden,false);reject(Error('offline'));await pending;assert.equal(section.hidden,false);
 // A previously populated conversation must not leave an empty visible shell.
 section.hidden=false;owner='second';pending=view.refresh();assert.equal(section.hidden,true);reject(Error('offline'));await pending;assert.equal(section.hidden,true);
 pending=view.refresh();resolve({artifacts:[]});await pending;assert.equal(section.hidden,true);view.destroy();
});

test('visuals mount inline inside their originating chat turn instead of below all messages',async()=>{
 function node(tag){
  const item={
   tagName:tag.toUpperCase(),className:'',dataset:{},attributes:{},children:[],hidden:false,style:{},
   setAttribute(k,v){this.attributes[k]=String(v);},
   append(...kids){for(const kid of kids){kid.parentElement=this;this.children.push(kid);}},
   replaceChildren(...kids){this.children=[];this.append(...kids);},
   remove(){if(this.parentElement){const i=this.parentElement.children.indexOf(this);if(i>=0)this.parentElement.children.splice(i,1);this.parentElement=null;}},
   querySelector(sel){return this.querySelectorAll(sel)[0]||null;},
   querySelectorAll(sel){
    const cls=sel.startsWith('.')?sel.slice(1):null;
    const out=[];
    const walk=cur=>{for(const child of cur.children){if(cls&&String(child.className).split(/\s+/).includes(cls))out.push(child);walk(child);}};
    walk(this);return out;
   },
  };
  return item;
 }
 const doc={createElement:tag=>node(tag)};
 const mount=node('div');mount.ownerDocument=doc;
 const timeline=node('div');timeline.ownerDocument=doc;
 const turn1=node('section');turn1.className='next-chat-turn';turn1.dataset.runId='run-1';
 const turn2=node('section');turn2.className='next-chat-turn';turn2.dataset.runId='run-2';
 timeline.append(turn1,turn2);
 const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
 const api=async url=>{
  if(!url.includes('artifactId='))return {artifacts:[{id:'art-1',title:'First Sketch',revision:1,createdRunId:'run-1',history:[{revision:1,runId:'run-1'}]}]};
  return {id:'art-1',revision:1,currentRevision:1,svg,text:'First Sketch',document:{kind:'svg',title:'First Sketch',summary:'A circle'}};
 };
 const view=createVisualWorkspace({mount,timeline,api,getConversationId:()=>'conv-1'});
 await view.refresh();
 const bottomSection=mount.children[0];
 assert.equal(bottomSection.hidden,true,'bottom fallback section stays hidden when all visuals mount inline');
 assert.equal(bottomSection.children.length,0);
 assert.equal(turn1.querySelectorAll('.visual-artifact-card').length,1,'visual mounts inside turn-1');
 const disclosure=turn1.querySelector('.visual-artifact-disclosure');
 assert.ok(disclosure,'visual card wraps SVG preview in a disclosure element');
 assert.equal(disclosure.tagName,'DETAILS');
 assert.notEqual(disclosure.open,true,'visual SVG disclosure starts collapsed by default');
 assert.equal(disclosure.attributes.open,undefined,'collapsed disclosure omits open attribute');
 assert.equal(turn2.querySelectorAll('.visual-artifact-card').length,0,'visual does not appear below turn-2');

 turn1.replaceChildren();
 await view.refresh();
 assert.equal(turn1.querySelectorAll('.visual-artifact-card').length,1,'visual re-attaches inline after timeline repaint');
 assert.equal(bottomSection.hidden,true);
 view.destroy();
});
