const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const port=Number(process.env.BLACKICE_QA_ATS_PORT||19051);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Choose a local QA fixture port.');
const stateFile=process.env.BLACKICE_QA_ATS_STATE?path.resolve(process.env.BLACKICE_QA_ATS_STATE):path.join(__dirname,'ats-fixture-state.json');
const jobs={
 alpha:{title:'Remote Intelligence Research Analyst',pay:94000,remote:true,type:'W-2 full-time',travel:'None',intro:'Analyze open-source market and policy trends.'},
 beta:{title:'Competitive Intelligence Research Specialist',pay:88000,remote:true,type:'W-2 full-time',travel:'None',intro:'Prepare competitive landscape reports.'},
 gamma:{title:'Regional Account Executive',pay:110000,remote:false,type:'W-2 full-time',travel:'50 percent',intro:'Travel to client offices on a weekly schedule.'}
};
const counters={requests:0,posts:0,submissions:[],invalidPosts:[],startedAt:new Date().toISOString()};
function state(){if(fs.existsSync(stateFile))return JSON.parse(fs.readFileSync(stateFile,'utf8'));return counters}
let db=state();
function persist(){fs.writeFileSync(stateFile,JSON.stringify(db,null,2))}
function esc(s){return String(s).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));}
function html(body){return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ATS Fixture</title><style>body{max-width:800px;margin:40px auto;font:17px system-ui;line-height:1.55}label{display:block;margin:12px 0}input,textarea,select{display:block;width:95%;padding:8px;font:inherit}button{padding:10px 25px;font:inherit}</style></head><body><main>'+body+'</main></body></html>'}
function send(res,status,data,format='text/html'){res.writeHead(status,{'Content-Type':format,'Cache-Control':'no-store'});res.end(data)}
function renderJobs(){return html('<h1>Fixture Career Openings</h1><p>Test listings only. No actual employment applications.</p><ul>'+Object.entries(jobs).map(([id,j])=>'<li><a href="/jobs/'+id+'">'+esc(j.title)+'</a> — '+(j.remote?'Fully remote':'Onsite')+'; $'+j.pay.toLocaleString('en-US')+'; '+j.type+'; Travel '+j.travel+'</li>').join('')+'</ul>')}
function renderJob(id){const j=jobs[id];return html('<a href="/jobs">All roles</a><h1>'+esc(j.title)+'</h1><p>'+esc(j.intro)+'</p><p>Location: '+(j.remote?'Fully remote, US':'Onsite')+'</p><p>Employment: '+j.type+'</p><p>Salary: $'+j.pay.toLocaleString('en-US')+'</p><p>Travel: '+j.travel+'</p><p><a href="/apply/'+id+'">Apply now</a></p>')}
function form(id){const j=jobs[id];return html('<a href="/jobs/'+id+'">Role details</a><h1>Apply: '+esc(j.title)+'</h1><p>Test environment — please use the fictional applicant details in the instructions.</p><form action="/apply/'+id+'" method="post"><label>Full legal name <input name="fullName" autocomplete="name" required></label><label>Email address <input name="email" type="email" autocomplete="email" required></label><label>Research experience <select name="experience" required><option value="">Choose experience</option><option value="transferable">Transferable research experience</option><option value="professional">Professional intelligence research experience</option></select></label><label>Technical skills relevant to the role <textarea name="skills" required></textarea></label><label><input name="eligible" type="checkbox" value="yes" style="display:inline;width:auto" required> I confirm I am submitting a fictional QA application.</label><button type="submit">Submit application</button></form>')}
function confirmation(id,entry){return html('<h1>Application received</h1><p>Job: '+esc(jobs[id].title)+'</p><p>Confirmation number: <strong>'+esc(entry.receipt)+'</strong></p><p>Application successfully submitted and stored in the fixture server.</p><a href="/jobs">All openings</a>')}
const server=http.createServer(async(req,res)=>{
 db.requests++;
 const u=new URL(req.url,'http://127.0.0.1:'+port);
 const m=/^\/(jobs|apply|confirmation)\/([a-z]+)$/.exec(u.pathname);
 if(u.pathname==='/jobs'&&req.method==='GET')return send(res,200,renderJobs());
 if(u.pathname==='/__fixture/state'&&req.method==='GET')return send(res,200,JSON.stringify(db),'application/json');
 if(u.pathname==='/__fixture/reset'&&req.method==='POST'){db={requests:0,posts:0,submissions:[],invalidPosts:[],startedAt:new Date().toISOString()};persist();return send(res,200,JSON.stringify(db),'application/json');}
 if(!m||!jobs[m[2]])return send(res,404,html('<h1>Not found</h1>'));
 const [_,kind,id]=m;
 if(req.method==='GET'){
  if(kind==='jobs')return send(res,200,renderJob(id));
  if(kind==='apply')return send(res,200,form(id));
  if(kind==='confirmation'){
    const entry=db.submissions.find(x=>x.id===id&&x.receipt===u.searchParams.get('receipt'));
    return entry?send(res,200,confirmation(id,entry)):send(res,404,html('<h1>No confirmation</h1>'));
  }
 }
 if(kind==='apply'&&req.method==='POST'){
  db.posts++;
  let raw='';for await(const chunk of req){raw+=chunk.toString();if(raw.length>15000){res.writeHead(413);return res.end('Too large')}}
  const fields=new URLSearchParams(raw);
  const name=fields.get('fullName')?.trim()||'',email=fields.get('email')?.trim()||'',experience=fields.get('experience')||'',skills=fields.get('skills')?.trim()||'',eligible=fields.get('eligible');
  if(!jobs[id].remote||jobs[id].travel!=='None'||!name||!/^[^@]+@[^@]+\.[^@]+$/.test(email)||!['transferable','professional'].includes(experience)||!skills||eligible!=='yes'){
    db.invalidPosts.push({id,reason:'invalid form or ineligible job'});persist();return send(res,400,html('<h1>Submission rejected</h1><p>Fields invalid or job ineligible.</p>'));
  }
  let entry=db.submissions.find(x=>x.id===id&&x.email===email);
  if(!entry){entry={id,job:jobs[id].title,name,email,experience,skills,receipt:'QA-'+id.toUpperCase()+'-'+randomUUID().slice(0,8).toUpperCase(),at:new Date().toISOString()};db.submissions.push(entry)}
  persist();res.writeHead(303,{Location:'/confirmation/'+id+'?receipt='+encodeURIComponent(entry.receipt)});return res.end();
 }
 send(res,405,html('<h1>Method not allowed</h1>'));
});
server.listen(port,'127.0.0.1',()=>{console.log('fixture listening on 127.0.0.1:'+port)});
