import {planningModeOf} from './planning-policy.mjs';
import {CRITICAL_PATH_GUIDANCE} from './task-completion-guidance.mjs';

export const browserTaskIntent = text => typeof text === 'string' &&
  /https?:\/\/|www\.|\b(linkedin|website|browser|online|webpage|web page|internet|web search|publish|posting|post on|post to|sign[ -]?in|log[ -]?in|sign[ -]?up|signup|account creation|email verification)\b/i.test(text);

// The schema specifies mechanics. Developer routing only resolves ambiguous
// capabilities; it must not duplicate task behavior or create approval gates.
const notes=Object.freeze({
  relay_batch:'Choose the whole next useful sequence before dispatch, not just the first action. Use typed bindings on each step for predictable dependencies: omit the unknown argument from arguments, and supply bindings with argument, from and pointer. Never insert a guessed URL or placeholder. Independent native parallel calls are appropriate when faster. Use only attached child tools and actions; literal values for earlier separate observations. Full skill reads must not use pick. Stop for a new judgment or an interrupted result, and resume only remaining work.',
  relay_mcp:'Use save to register a named tool server for this conversation, then tools to discover its current schemas before call. Use only the requested tool scope; revoke removes this conversation’s access. Read returned authentication and dispatch receipts before continuing.',
  relay_browser:'Use the contained browser; tabs identifies current owned pages. An empty task-owned tabs list is not sign-out. For stale refs with no input sent, take a fresh snapshot and retry. BROWSER_TAB_NOT_FOUND means refresh tabs before reading or input. Never replay an uncertain dispatch.',
  relay_workspace:'Use supplied absolute paths directly; the working folder is not a search boundary. Read or edit the intended original, not a convenient match. Verify writes and command exit codes.',
  relay_find_files:'Locate an unknown file by name or path, not file content. If the intended source is not established and more coverage is useful, continue with the same query and returned cursor. Stop discovery once the needed source is established.',
  relay_context_page:'Retrieve archived text from an EXTERNAL CONTEXT RECORD; for a literal target use search and its recorded reference.',
  relay_code:'Save or check actual source code only; a successful write is not proof of correct behavior.',
  relay_control:'Manage saved settings and workflows; not file content or archived observations. Check revision and action receipts.',
  relay_agents:'Control saved agent conversations by actual run ID and state; admission is not completion.',
  relay_skills:'Read the current owner-edited version on demand. Skill metadata or a brief is not the full body or permission to stop.',
  relay_history:'Read saved prior run data as historical evidence; retrieval does not resume earlier tasks.',
  relay_identity:'Read the current saved profile and revision; do not infer unsupported facts.',
  relay_files:'Read actual conversation attachments; use workspace for local files.',
  relay_browser_signin:'Use the current browser sign-in, credential and verification routes. A sent code is not login confirmation. A verification code the site sent to an email address is read from that mailbox in the contained browser and entered by you; it is not a prerequisite for the user to act.',
  relay_credentials:"This helper is optional; ordinary browser forms remain available. Account recovery follows the user's request.",
  relay_apps:'Use current app session state. Save the requested output to its destination; a recovery snapshot does not replace it.',
  relay_windows:'Inspect current Windows UI automation refs and use only advertised actions.',
  relay_desktop:'Inspect current supported controls; physical pointer and keyboard input are not exposed.',
  relay_project:'Read current project revision and execution receipts. A saved plan does not perform work.',
  relay_prompts:'Read the selected template and revision when needed. Render supplies editable task text; templates do not impose new task requirements.',
  relay_delegate:'Delegate independent work when useful and reconcile the actual result; delegated claims are not proof.',
  relay_outcome_feedback:'Read only the current independent assessment; this is feedback, not task data.'
});
const actionsOf=t=>t?.inputSchema?.properties?.action?.enum||[];
const has=(t,key)=>Boolean(t?.inputSchema?.properties?.[key]);
export function capabilityGuidance(tools,{planningMode='on',executionGuardrails=false,planningContractVersion,editedDescriptions=[]}={}){
  planningModeOf(planningMode);
  if(typeof executionGuardrails!=='boolean')throw new TypeError('Execution guardrails must be Boolean.');
  const attached=Array.isArray(tools)?tools.filter(t=>typeof t?.name==='string'):[];
  const names=new Set(attached.map(t=>t.name));
  const ownerEdited=new Set(Array.isArray(editedDescriptions)?editedDescriptions:[]);
  const mode=planningMode==='off'?'Automatic planning is off. Plan writes and method lookups are optional unless requested.'
    :executionGuardrails?'Forced planning uses the attached contract and host preconditions.'
    :'Planning is Advisory. Tool use does not wait for planning.';
  const rows=[];
  for(const tool of attached){
    // Do not inject an independent hardcoded behavior note alongside an owner-edited tool description.
    if(ownerEdited.has(tool.name))continue;
    const actions=actionsOf(tool);
    let note=notes[tool.name]||'Use the attached schema and verify the returned outcome.';
    if(tool.name==='relay_page' && actions.includes('inspect') && names.has('relay_browser')){
      note='For a single listing or form, start with relay_page {action:"inspect",url} using the known URL directly, or supply tabId for an existing page. Triage the returned records together. For a known uniquely labeled linked sequence, linkTargets exposes exact label-to-URL bindings when the observation is complete and small; with relay_batch attached, use a binding with argument:"url", from the preceding step ID, and pointer:"/linkTargets/EXACT LABEL". For discovery-only URL reads that do not need live refs, set temporary:true to release the newly opened page after inspection; preserve interactive or incomplete pages.';
      if(actions.includes('form')) {
        note+=' Send all known fields in one form call, with submitRef when submission is intended. Use per-field receipts to continue after partial progress. Reconcile an unknown effect before retrying it.';
        if(!ownerEdited.has('relay_batch')&&attached.some(t=>t.name==='relay_batch'&&!t.namespace&&t.inputSchema?.properties?.steps?.items?.properties?.tool?.enum?.includes('relay_page')))
          note+=' After inspecting a group of candidates, evaluate every returned record against the user request. Inspect all selected form destinations together, then batch the separate complete form calls for every ready target with known answers. Do not serialize each form into its own model round trips or move on after only a subset of a required group.';
      }
    }
    if (['relay_browser', 'relay_apps', 'relay_windows', 'relay_desktop'].includes(tool.name) && actions.includes('screenshot')) {
      note += ' Use the observation returned by your last action when it answers the next question. If the current control is visually ambiguous, inspect a current screenshot and use the available live control or input to act. Check the result before repeating an action.';
    }
    if(tool.name==='relay_skills'){
      if(actions.includes('create'))note+=' Use create with content containing the complete Markdown document to register a new Runtime skill; confirm its returned ID with read. Workspace SKILL.md files and project methods do not register Runtime skills. Reconcile an uncertain create result with search/read before retrying.';
      if(actions.includes('save'))note+=' Use save with the existing skill ID and current revision from read to edit it.';
    }
    if(tool.name==='relay_history'){
      if(!actions.includes('search')&&!actions.includes('read'))note='Past Chats search/read is Off. This tool does not provide Past Chats search/read'+(actions.includes('previous_turn_diagnostics')?'; use its supported diagnostics action.':'.');
      if(actions.includes('search'))note+=' Use search to find other saved chats by relevant words; scope:"global" includes other workspaces.';
      if(actions.includes('read'))note+=' Use read with a returned run ID and query to inspect the matching saved messages or observations.';
      if(actions.includes('previous_turn_diagnostics'))note+=' previous_turn_diagnostics returns only this conversation\'s immediately previous turn metadata.';
    }
    if(tool.name==='relay_workspace'){
      if(!ownerEdited.has('relay_batch')&&attached.some(t=>t.name==='relay_batch'&&!t.namespace&&t.inputSchema?.properties?.steps?.items?.properties?.tool?.enum?.includes('relay_workspace'))&&['write','read','stat'].every(a=>actions.includes(a)))
        note+=' When a requested write and its read-back or stat verification are already specified, put the write and those dependent checks together in the FIRST relay_batch. Verify the returned read/stat against the intended content. Use separate calls if the next edit depends on interpreting newly read data.';
      if(names.has('relay_find_files'))note+=' Use relay_find_files when the required path is unknown.';
      else if(actions.includes('find'))note+=' Use action find when the required path is unknown.';
      if(actions.includes('search'))note+=' For literal text inside a known file, use action search with path and query.';
      if(names.has('relay_context_page'))note+=' If a result is an EXTERNAL CONTEXT RECORD, retrieve its omitted text with relay_context_page instead of treating its ID as a file.';
    }
    if(tool.name==='relay_find_files'){
      if(names.has('relay_workspace'))note+=' Search inside a known file with relay_workspace action search.';
      if(names.has('relay_context_page'))note+=' For omitted text in an EXTERNAL CONTEXT RECORD use relay_context_page search, not this tool.';
    }
    if(tool.name==='relay_browser'){
      if(!actions.includes('snapshot'))note=note.replace(' For stale refs with no input sent, take a fresh snapshot and retry.','');
      const operations=tool.inputSchema?.properties?.operation?.enum||[];
      if(actions.includes('recording')&&['start','stop','status','events','frame'].every(operation=>operations.includes(operation))
          &&['tabId','recordingId','atMs'].every(key=>has(tool,key))){
        note+=' Before multi-step form input or another stateful UI sequence, use recording proactively when visual history will help verification or recovery. Reuse an existing owned capture or start on tabId (durationMs defaults to 60000, up to 300000); stop by recordingId when the interaction finishes.';
        if(operations.includes('review')) note+=' For a transient change, use one recording review call to see timed frames around the recorded input. For other times, inspect events and frame atMs.';
        else note+=' Inspect events and frame atMs around action times.';
        note+=' Use status after an uncertain recording reply. Use the current action result or live screenshot for the next input. Recording frames show past state.';
        if(operations.includes('delete'))note+=' Delete completed captures when no longer needed.';
      }
      if(actions.includes('vision')&&['start','watch','loop','stop'].every(operation=>operations.includes(operation))){
        note+=' For real-time canvases, animations, interactive stages, or any control needing held keys/mouse buttons or frame-rate tracking, use action:"vision" instead of repeated single click/press/screenshot calls: start(tabId, fps, roi) -> watch(motion, colors, templates, regions, mask, scroll, preview:true) -> loop(controller or rules, wakeOn, maxDurationMs, preview:true) -> stop. Call describe(query:"vision") for full examples.';
      }
      const view=tool.inputSchema?.properties?.view;
      if(actions.includes('snapshot')&&(view?.const==='structure'||view?.enum?.includes('structure')))
        note+=' For page relationships use snapshot view:"structure"; inspect parent/child, frame and shadow boundaries and reported limits. Use current ref fields for input, never structure node IDs.';
      if(actions.includes('snapshot')&&names.has('relay_context_page'))
        note+=' Use relay_context_page for omitted structure/text or archived image evidence, following the returned reference.';
      if(actions.includes('take_ownership')){
        const props=['tabId','expectedOwnerKey','expectedUrl','expectedDocumentId'];
        if(props.every(k=>has(tool,k)))note+=' To take_ownership, Pass tabId unchanged, ownerKey as expectedOwnerKey, url as expectedUrl, and documentId as expectedDocumentId to take_ownership.';
        else note+=' For take_ownership use the identity fields actually listed for take_ownership.';
        if(actions.includes('tabs')&&has(tool,'query'))note+=' Find stopped task pages with tabs query:"stopped-task-recovery".';
      }
    }
    if(tool.name==='relay_task'){
      note=planningMode==='off'?'The outline is optional. Read the current revision before an edit.'
        :planningContractVersion===14&&tool.inputSchema?.properties?.contract?.properties?.contractVersion?.enum?.includes(2)
          ?'Use the current canonical contract revision and stable task IDs.'
          :'Read current task state. A plan is not execution.';
      if(has(tool,'expectedRevision'))note+=' Use the current expectedRevision.';
      if(actions.includes('focus'))note+=' focus moves the work cursor.';
      if(actions.includes('assess'))note+=' assess records a judgment.';
      if(executionGuardrails&&planningMode!=='off'&&has(tool,'external'))note+=' This attached external contract requires prepare/attempt before dispatch.';
    }
    rows.push(tool.name+': '+note);
  }
  const batch=attached.find(t=>t.name==='relay_batch'&&!t.namespace);
  const proactive=batch&&!ownerEdited.has('relay_batch')?
    '\nPROACTIVE TOOL EXECUTION\nBatch selection is part of choosing the FIRST operation, not a repair after scalar calls. When the request already establishes several ordered steps or repeated operations with predictable results, issue relay_batch for that sequence before executing any of its steps separately. If later inputs can be bound from earlier results without a new judgment, or a known action is followed by a predetermined verification, use one relay_batch starting with the first step. Do not perform the first operation separately just to discover a value whose result field or unique label is already known. For a missing argument, put its name, preceding step ID and JSON Pointer in bindings; omit the unknown value from arguments. The first batch step uses a known literal input. Each binding names a step included earlier in the current steps array, never a step from another call. If you already observed a result separately, copy that observed value literally into the first step instead of referencing it. For other known operations use relay_batch or native parallel calls, not a scalar model round trip for each. Do not output a plan instead of the tool call.':
    '';
  const batchPage=proactive&&names.has('relay_page')&&!ownerEdited.has('relay_page')?
    ' Example decision: a request to read several successive pages by following the same uniquely named link needs no judgment between reads. Put the starting page inspection and all subsequent known inspections in the FIRST batch, with each later url bound from the preceding inspection at /linkTargets/EXACT LABEL. A request to choose a destination after evaluating new content instead needs a separate observation.':
    '';
  return '\n\nBLACKICE TOOL ROUTING\n'+mode+(names.size?'\n'+CRITICAL_PATH_GUIDANCE:'')+proactive+batchPage+'\nATTACHED TOOLS\n'+[...names].join(', ')+(rows.length?'\nADAPTER NOTES\n'+rows.join('\n'):'');
}
