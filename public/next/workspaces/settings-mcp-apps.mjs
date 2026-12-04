const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isAntigravityRequest = request => request.clientOrigin === 'https://antigravity.google';

export function renderMcpApps(current=null,busy=false,message='',refreshError='') {
 const known=current?.oauth?.healthy!==false&&Array.isArray(current?.oauth?.grants)&&Array.isArray(current?.oauth?.requests);
 const waiting=current===null&&(busy||!refreshError),requests=known?current.oauth.requests:[],grants=known?current.oauth.grants:[];
 const unknown='<p class="next-help" role="status">'+(waiting?'Checking connections…':'Connection status unavailable. Check status to retry.')+'</p>';
 const endpoint=current?.endpoint||current?.setup?.serverUrl||(known?'Not prepared yet. Use the ChatGPT setup guide to prepare the shared endpoint.':waiting?'Checking shared endpoint…':'Shared endpoint status unavailable.');
 const feedback=refreshError?'<p class="next-help" role="alert">'+escape((known?'Could not refresh. Showing last checked connections. ':'')+refreshError)+'</p>':'';
 const button=(action,label,id='')=>'<button type="button" data-mcp-action="'+action+'" data-mcp-id="'+escape(id)+'"'+(busy?' disabled':'')+'>'+label+'</button>';
 return '<section class="next-card"><h2>Connect another MCP app</h2><p class="next-help">Add the shared endpoint in your app, then approve its matching request here.</p><details><summary>Client compatibility and requirements</summary><p class="next-help">Clients need Streamable HTTP, OAuth authorization code with PKCE S256, and resource indicators. They can register dynamically (RFC 7591) or use a client ID metadata document (CIMD) recognized by BLACKICE. Registered callbacks currently require HTTPS.</p><p class="next-help">Clients using only local stdio, HTTP loopback callbacks, or arbitrary CIMD client URLs are not supported by this incoming connection.</p></details><p>Shared MCP endpoint: <code>'+escape(endpoint)+'</code></p>'+button('refresh','Check status')+'<p role="status">'+escape(message)+'</p>'+feedback+'</section>'
 +'<section class="next-card"><h3>Requests from all apps</h3><p class="next-help">Client names are supplied by apps, not verified identities. Check the callback and matching request code. Connecting grants full BLACKICE MCP access: files, browser, commands, and plans.</p>'
 +requests.map(r=>'<article><strong>'+escape(r.clientLabel||'MCP client')+'</strong><p>Callback origin: '+escape(r.clientOrigin)+'<br>Matching request code: <code>'+escape(r.displayCode)+'</code></p>'
    +(isAntigravityRequest(r)?'<p class="next-help">After approval, your browser will show the authorization code to paste into Antigravity.</p>':'')
    +button('approve','Connect with full BLACKICE access',r.id)+button('decline','Decline',r.id)+'</article>').join('')
 +(known?(!requests.length?'<p class="next-help">No pending requests. Start the connection in your app.</p>':''):unknown)+'</section>'
 +'<section class="next-card"><h3>Connected apps</h3>'+grants.map(g=>'<article><strong>'+escape(g.label||'MCP client')+'</strong><p class="next-help">Connection: '+escape(g.id)+'</p>'+button('disconnect','Disconnect this app',g.id)+'</article>').join('')+(known?(!grants.length?'<p class="next-help">No active connections.</p>':''):unknown)+'</section>';
}
export function createMcpAppsSettings({mount,api,notify=()=>{}}) {
 let current=null,active=false,destroyed=false,busy=false,loading=false,message='',refreshError='',timer,epoch=0;
 const render=()=>{if(active&&!destroyed)mount.innerHTML=renderMcpApps(current,busy||loading,message,refreshError);};
 async function refresh() {
  if(!active||destroyed||busy||loading)return;
  const token=epoch;loading=true;render();
  try {const next=await api('/api/chatgpt-connector');if(token===epoch){current=next;refreshError='';}}
  catch(e){if(token===epoch)refreshError=e?.message||'Could not retrieve BLACKICE connector status.';}
  finally {loading=false;if(token===epoch)render();}
 }
 async function act(action,id) {
  if(!active||destroyed||busy||loading)return;
  if(action==='refresh')return refresh();
  if(!['approve','decline','disconnect'].includes(action))return;
  const token=epoch;busy=true;message='';render();
  try {
   const latest=await api('/api/chatgpt-connector');
   if(!active||destroyed||token!==epoch)return;
   // Never act on a record merely because a stale card remains visible.
   const record=(action==='disconnect'?latest.oauth?.grants:latest.oauth?.requests)?.find(x=>x.id===id);
   if(!record)throw Error('This connection or request changed. Refresh and review it again.');
   const suffix=action==='approve'?'approve-access':action==='decline'?'reject-access':'revoke';
   await api('/api/chatgpt-connector/'+suffix,'POST',{id,...(action==='approve'?{scopes:record.scopes||['read']}:{})});
   if(action==='approve'){
    message='Request approved. '+(isAntigravityRequest(record)?'Return to your browser, copy the authorization code, and paste it into Antigravity.':'Return to your browser to finish connecting the app.');
   }else{
    message=action==='decline'?'Request declined.':'This app disconnected. Other connections are unchanged.';
   }
   current=await api('/api/chatgpt-connector');refreshError='';
  }catch(e){message=e.message;notify(message,true);}
  finally{busy=false;render();}
 }
 const click=e=>{const b=e.target.closest('[data-mcp-action]');if(b&&mount.contains(b))void act(b.dataset.mcpAction,b.dataset.mcpId);};
 mount.addEventListener('click',click);
 return {
  enter(){if(active||destroyed)return;active=true;epoch++;render();void refresh();timer=setInterval(()=>{if(document.visibilityState!=='hidden')void refresh();},10000);timer.unref?.();},
  leave(){active=false;epoch++;clearInterval(timer);},
  destroy(){active=false;destroyed=true;epoch++;clearInterval(timer);mount.removeEventListener('click',click);mount.replaceChildren();},
  updateStatus(){}
 };
}
