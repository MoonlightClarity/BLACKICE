const escape = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isAntigravityRequest = request => request.clientOrigin === 'https://antigravity.google';

const accountApps={
 antigravity:{name:'Antigravity',clientId:'https://antigravity.google/oauth/client-metadata.json'},
 minimax:{name:'MiniMax Code',clientId:'https://agent.minimax.io/minimax-code/oauth/mcp-client.json'}
};
const fullScopes='read files:read files:write commands:run browser:read browser:write planning:write';

function accountGuide(app,serverUrl){
 let setup;
 if(app===accountApps.antigravity){
  const config=serverUrl?'<pre><code>'+escape(JSON.stringify({mcpServers:{BLACKICE:{serverUrl}}},null,2))+'</code></pre>':'';
  setup='<li>In Antigravity, open <strong>Customizations → Installed → MCP Servers</strong>. Use <strong>Copy Config File Path</strong> to locate your MCP configuration. Add BLACKICE under <code>mcpServers</code> with the shared endpoint as its <code>serverUrl</code>. Keep your existing entries.'+config+'</li>'
   +'<li>Choose <strong>Authenticate</strong> next to BLACKICE. In the browser, compare the displayed request code with the Antigravity request below. Check the callback origin <code>https://antigravity.google</code>, then choose <strong>Connect with full BLACKICE access</strong>.</li>'
   +'<li>Return to the browser. The Google callback at <code>https://antigravity.google/oauth-callback</code> supplies a separate authorization code. Paste it into Antigravity’s <strong>Enter authorization code</strong> field and choose <strong>Submit</strong>.</li>';
 }else{
  setup='<li>In MiniMax desktop, open <strong>Settings → MCP → Add server → Form</strong>. Name it <strong>BLACKICE</strong>, choose <strong>Streamable HTTP</strong>, enter the shared endpoint, and enable the server.</li>'
   +'<li>Under <strong>Advanced options → OAuth</strong>, leave the client ID, secret, metadata URL and callback host/port blank. Enter these space-separated scopes and choose <strong>Add server</strong> to open the browser.<p><code>'+fullScopes+'</code></p></li>'
   +'<li>Match the browser’s request code with the MiniMax Code request below, then choose <strong>Connect with full BLACKICE access</strong>. Keep MiniMax running. The browser returns authorization to <code>http://127.0.0.1:&lt;port&gt;/oauth/mcp/callback</code> on the computer running MiniMax.</li>';
 }
 const native=app===accountApps.antigravity
  ?'Sign in with the local Antigravity CLI (<code>agy</code>). The BLACKICE provider is experimental.'
  :'Install and sign in to the standalone MiniMax Code CLI (<code>mcode</code>) on this computer. The desktop app’s bundled <code>mcode-tools</code> serves the desktop app; BLACKICE uses the standalone CLI.';
 return '<section class="next-card"><h2>Use BLACKICE tools in '+app.name+'</h2><ol>'+setup
  +'<li>In '+app.name+', ask it to call <code>blackice_direct_status</code> with a fresh nonce such as <code>setup-17</code>. Check that the tool result returns the same nonce and <code>available: true</code>.</li></ol></section>'
  +'<section class="next-card"><h2>Use '+app.name+' models in BLACKICE</h2><ol><li>'+native+'</li>'
  +'<li>Open <strong>Config → Models → Accounts</strong> and choose <strong>Refresh '+app.name+' models</strong>. Start a new BLACKICE chat and select a model from the '+app.name+' group.</li>'
  +(app===accountApps.minimax?'<li>To skip MiniMax approval prompts in ordinary BLACKICE chats, enable <strong>Allow MiniMax Code full permissions</strong> under <strong>Config → Models → Accounts</strong>. Native deletion is a separate MiniMax profile setting that you enable manually. In MiniMax Code, turn on <strong>Settings → General → File deletion → Use native deletion</strong>, then confirm with <strong>Enable native deletion</strong>. New system commands can permanently delete files. MiniMax updates the model’s instructions on its next turn.</li>':'')
  +'<li>Ask the model to find <code>README.md</code> in your working folder and return its path. A completed search verifies a model turn. If the account reports a quota limit, retry after the reset.</li></ol></section>';
}

export function renderMcpApps(current=null,busy=false,message='',refreshError='',app=null) {
 const known=current?.oauth?.healthy!==false&&Array.isArray(current?.oauth?.grants)&&Array.isArray(current?.oauth?.requests);
 const matches=record=>!app||record.clientId===app.clientId;
 const waiting=current===null&&(busy||!refreshError),requests=known?current.oauth.requests.filter(matches):[],grants=known?current.oauth.grants.filter(matches):[];
 const unknown='<p class="next-help" role="status">'+(waiting?'Checking connections…':'Connection status unavailable. Check status to retry.')+'</p>';
 const serverUrl=current?.endpoint||current?.setup?.serverUrl;
 const endpoint=serverUrl||(known?'Not prepared yet. Use the ChatGPT setup guide to prepare the shared endpoint.':waiting?'Checking shared endpoint…':'Shared endpoint status unavailable.');
 const feedback=refreshError?'<p class="next-help" role="alert">'+escape((known?'Could not refresh. Showing last checked connections. ':'')+refreshError)+'</p>':'';
 const button=(action,label,id='')=>'<button type="button" data-mcp-action="'+action+'" data-mcp-id="'+escape(id)+'"'+(busy?' disabled':'')+'>'+label+'</button>';
 const generic='<h2>Connect another MCP app</h2><p class="next-help">Add the shared endpoint in your app, then approve its matching request here.</p><details><summary>Client compatibility and requirements</summary><p class="next-help">Clients need Streamable HTTP, OAuth authorization code with PKCE S256, and resource indicators. They can register dynamically (RFC 7591) or use a client ID metadata document (CIMD) recognized by BLACKICE. Registered callbacks currently require HTTPS.</p><p class="next-help">MiniMax Code has a dedicated loopback callback for its recognized client ID. Other HTTP loopback callbacks, arbitrary CIMD client URLs, and stdio-only clients are unsupported here.</p></details>';
 return '<section class="next-card">'+(app?'<h2>'+app.name+' setup</h2>':generic)+'<p>Shared MCP endpoint: <code>'+escape(endpoint)+'</code></p>'+button('refresh','Check status')+'<p role="status">'+escape(message)+'</p>'+feedback+'</section>'
 +(app?accountGuide(app,serverUrl):'')
 +'<section class="next-card"><h3>'+(app?app.name+' requests':'Requests from all apps')+'</h3><p class="next-help">Client names are supplied by apps, not verified identities. Check the callback and matching request code. Connecting grants full BLACKICE MCP access: files, browser, commands, and plans.</p>'
 +(app?'<details><summary>Client identity and access</summary><p>Client ID: <code>'+escape(app.clientId)+'</code></p><p>Full MCP scopes: <code>'+fullScopes+'</code></p></details>':'')
 +requests.map(r=>'<article><strong>'+escape(r.clientLabel||'MCP client')+'</strong><p>Callback origin: '+escape(r.clientOrigin)+'<br>Matching request code: <code>'+escape(r.displayCode)+'</code></p>'
    +(isAntigravityRequest(r)?'<p class="next-help">After approval, your browser will show the authorization code to paste into Antigravity.</p>':'')
    +button('approve','Connect with full BLACKICE access',r.id)+button('decline','Decline',r.id)+'</article>').join('')
 +(known?(!requests.length?'<p class="next-help">No pending requests. Start the connection in your app.</p>':''):unknown)+'</section>'
 +'<section class="next-card"><h3>'+(app?app.name+' connections':'Connected apps')+'</h3>'+grants.map(g=>'<article><strong>'+escape(g.label||'MCP client')+'</strong><p class="next-help">Connection: '+escape(g.id)+'</p>'+button('disconnect','Disconnect this app',g.id)+'</article>').join('')+(known?(!grants.length?'<p class="next-help">No active connections.</p>':''):unknown)+'</section>';
}
export function createMcpAppsSettings({mount,api,notify=()=>{}},guide) {
 const app=Object.hasOwn(accountApps,guide)?accountApps[guide]:null;
 let current=null,active=false,destroyed=false,busy=false,loading=false,message='',refreshError='',timer,epoch=0;
 const render=()=>{if(active&&!destroyed)mount.innerHTML=renderMcpApps(current,busy||loading,message,refreshError,app);};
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
   if(!record||(app&&record.clientId!==app.clientId))throw Error('This connection or request changed. Refresh and review it again.');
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
