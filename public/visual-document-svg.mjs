import {safeSvgPreview} from './svg-preview.mjs';

// Authored SVG drawings: any static element and size an image can show, with no
// scripts or external resources. Composed documents keep their own renderers.
export function compileSvgVisual(input){
 const fail=message=>{throw Object.assign(new Error(message),{code:'VISUAL_INVALID',status:400});};
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['version','title','summary','kind','svg'].includes(key)))fail('An SVG drawing has version, title, summary, kind "svg" and svg.');
 if(![1,2].includes(input.version)||input.kind!=='svg')fail('Use version 2 and kind "svg".');
 const title=String(input.title??'').trim(),summary=String(input.summary??'').trim();
 if(!title||title.length>200||summary.length>2000)fail('Give the drawing a title of up to 200 characters.');
 if(typeof input.svg!=='string'||!safeSvgPreview(input.svg))fail('SVG is not a static image: it needs a complete <svg xmlns="http://www.w3.org/2000/svg"> root, closed tags, no scripts and no external references.');
 return {document:{version:input.version,title,summary,kind:'svg',svg:input.svg},svg:input.svg,text:title+'\n'+summary};
}

/** Exact text edits on SVG source: each find must name one place; append goes before the closing tag. */
export function editSvgSource(source,{edits=[],append}={}){
 const fail=message=>{throw Object.assign(new Error(message),{code:'VISUAL_EDIT',status:409});};
 let svg=source;
 if(!edits.length&&!append)fail('Send edits, append, or both.');
 for(const [index,edit] of edits.entries()){
  const find=edit?.find,replace=edit?.replace??'';
  if(typeof find!=='string'||!find||typeof replace!=='string')fail(`Edit ${index+1} needs find and replace strings.`);
  const at=svg.indexOf(find);
  if(at<0)fail(`Edit ${index+1}: that text is not in the drawing. Read it and copy the exact text.`);
  if(svg.indexOf(find,at+1)>=0)fail(`Edit ${index+1}: that text occurs more than once. Include more of the surrounding source.`);
  svg=svg.slice(0,at)+replace+svg.slice(at+find.length);
 }
 if(append){const end=svg.lastIndexOf('</svg>');if(end<0)fail('The drawing has no closing </svg> to append before.');svg=svg.slice(0,end)+append+svg.slice(end);}
 return svg;
}
