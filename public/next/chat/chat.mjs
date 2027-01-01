import {createActionDirectory} from './action-directory.mjs';
import {createTurnReceiptsInspector} from './turn-receipts-inspector.mjs';
import {createActivityInspector} from './activity-inspector.mjs';
import {createVisualWorkspace} from './visuals.mjs';
import {createChatAnalysisWorkspace} from './chat-analysis.mjs';
import { createChatFrame, paintIndex, paintIntroduction, paintHistory, paintModels, captureChatScroll, restoreChatScroll } from './render.mjs';
import { createConversationFolderUI, placeNewConversation } from './folders.mjs';
import { createGroupedModelPicker } from '../core/model-picker.mjs';
import { enableProviderForModel } from '../../provider-availability.mjs';
import { summaries, filterSummaries, conversationRuns, rootId, lastRunId, running, planningProgressForRun, CHAT_INDEX_BATCH, CHAT_MESSAGE_BATCH, messageLimitsAfterRefresh, conversationBucket, conversationActionState, conversationManagementTarget, resolveConversationSelection, resolveConversationPurgeSelection, selectionActionSupport, selectionOlderThanDays, mergeChatRunUpdate, applyChatSkillLoadEvent, mergeChatSkillLoadReceipts, applyChatPlanningModuleEvent, mergeChatPlanningModuleReceipts, chatHeaderStatus,chatLengthTag, projectConversationGoal, displayChatRequest, messagesOfRun } from './model.mjs';
import { submitChat, replyState } from './send.mjs';
import {createGoalControls,parseGoalCommand} from './goals.mjs';
import { createConversationReader } from './reader-client.mjs';
import {chatTurnMode,ordinaryChatRun} from '../../chat-turn-defaults.mjs';
import {latestDiagnosticAlarms} from './tool-failure.mjs';
import { initAttachmentsUI } from '../../attachments-ui.mjs';
import { escapeHTML, stableId } from '../core/dom.mjs';
import { normalizeChatOptions, validateChatOptions, savedChatExecutionMode } from './options-model.mjs';
import { createChatEffortSelection, chatEffortRequest, createChatServiceTierSelection, chatServiceTierRequest } from './effort-selection.mjs';
import { modelContextSelection } from './model-context-options.mjs';
import { createConversationModelSelection, concreteChatModel } from './model.mjs';
import { createArtifactViewer } from './artifacts.mjs';
import { createPromptTemplates } from './prompt-templates.mjs';
import { planningActivityForEvent, mergePlanningActivity, chatProgressPreview } from './planning-timeline.mjs';
import { createContextControls, conversationContext, contextStatistics, compactionStatistics } from '../core/context-controls.mjs';
import { GATEWAY_PRESETS, PROVIDER_TOOL_SUGGESTIONS, defaultAllowedProviderToolsFor, applyGatewayPreset, allGatewayPresets, matchGatewayPresetId, populateGatewayPresetSelect, describeProviderTool } from '../workspaces/prompt-gateway-ui.mjs';

export function createChatWorkspace({ mount, api, events, getStatus, notify = () => {}, onNavigate }) {
  const view = createChatFrame(mount);
  view.shell.querySelector('#next-chat-reload-ui')?.addEventListener('click',()=>view.shell.ownerDocument.defaultView.location.reload());
  const modelPicker=createGroupedModelPicker({select:view.model,label:'Model',api,notify,onOpenAvailability:async catalog=>{
    if(!catalog.some(item=>item.id?.startsWith('local_llamacpp::')))return {};
    const result=await api('/api/local-models/missing-files');
    return Object.fromEntries((result.models||[]).map(id=>['local_llamacpp::'+id,'Model file is missing.']));
  },onRemoveModel:async ({providerId,model})=>{
    const result=await api('/api/local-models/remove','POST',{providerId,model});
    if(!state.destroyed&&state.active)refreshChoices(result.status);
  },onBeforeSelect:async choice=>{
    const status=getStatus?.()||{},model=choice.modelId||choice.id,selected=model==='default'?status.defaultModel:model;
    if(typeof selected!=='string')return;
    const delimiter=selected.indexOf('::');if(delimiter<1)return;
    const providerId=selected.slice(0,delimiter),localModel=selected.slice(delimiter+2);
    if((status.providers||[]).find(item=>item.id===providerId)?.preset!=='llamacpp')return;
    await api('/api/local-models/activate','POST',{providerId,model:localModel});
  },onSetupProvider:typeof onNavigate==='function'?id=>onNavigate('settings',{modelProviderId:id}):undefined,onEnableProvider:async id=>{
    const owner=root(),fresh=await enableProviderForModel(api,runtimeStatus,id);
    if(state.destroyed||!state.active||root()!==owner)return null;
    refreshChoices(fresh);return fresh;
  }});
  const reader = createConversationReader({api});
  const artifacts = createArtifactViewer({mount,api,notify});
  view.shell.dataset.reader=reader.usingWorker?'worker':'fallback';
  const storage={getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)};
  const modelSelections=createConversationModelSelection({storage});
  const effortSelections=createChatEffortSelection(storage);
  const tierSelections=createChatServiceTierSelection(storage);
  const state = { active:false, selected:null, list:[], runs:[], bucket:'active', count:12,
    loading:false, loadError:false, pending:false, broken:false, connected:false, markdown:null, generation:0,
    refreshing:false, inputOwner:'new', drafts:new Map(), stream:[], liveTimer:null, listTimer:null,
    dataController:null, unsubscribe:null, lastLoadedAt:0,
    indexLimit:CHAT_INDEX_BATCH, indexQuery:'',messageLimits:new Map(),
    attachmentIds:new Map(), attachmentsPending:false,managing:false,archiveSelection:null,bulkSelection:null,selecting:false,selection:new Map(),visible:[],listRead:0,destroyed:false,inputRevision:0,
    options:{...normalizeChatOptions((()=>{try{return JSON.parse(localStorage.getItem('blackice.next.chatOptions')||'{}');}catch{return{};}})() ),model:'default'} };
  // Batch lifecycle writes serialize on the server. Reading and searching the sidebar can continue.
  const managementLocksReads=()=>state.managing&&!state.bulkSelection;
  let indexedList,itemsByRoot;
  function catalogByRoot(){
    if(indexedList!==state.list){
      itemsByRoot=new Map(state.list.map(item=>[rootId(item),item]));
      indexedList=state.list;
    }
    return itemsByRoot;
  }
  const folderUI=createConversationFolderUI({view,api,notify,
    getItems:()=>state.list,getBucket:()=>state.bucket,getSelectedRoot:()=>root(),
    isBusy:()=>state.managing||state.pending,isActive:()=>state.active&&!state.destroyed,
    onChanged:()=>indexPaint(),onRefresh:()=>{if(state.active)void loadList();},onError:()=>{}});
  let goalControls=null;
  let newFolderId=(()=>{try{return localStorage.getItem('blackice.next.newChatFolder')||null;}catch{return null;}})();
  let newPlanningExecutionMode=state.options.planningExecutionMode;
  const executionNotice=mount.ownerDocument.createElement('section');
  executionNotice.setAttribute('id','next-chat-execution-notice');
  executionNotice.className='next-chat-cycle-notice';executionNotice.hidden=true;
  const executionExplanation=mount.ownerDocument.createElement('span');
  executionExplanation.textContent='This new draft was saved as Plan-only, which is retired. Automatic can run tools when you send. Saved requests are unchanged.';
  const enableAutomatic=mount.ownerDocument.createElement('button');
  enableAutomatic.setAttribute('id','next-chat-enable-automatic');enableAutomatic.setAttribute('type','button');
  enableAutomatic.textContent='Enable Automatic for new draft';
  executionNotice.append(executionExplanation,enableAutomatic);
  view.form.parentElement.insertBefore(executionNotice,view.form);
  const restoreExecution=(conversationId,runs=[])=>{
    state.options.planningExecutionMode=savedChatExecutionMode(runs.at(-1),conversationId==='new'?newPlanningExecutionMode:'automatic');
  };
  let runtimeStatus=getStatus?.()||{};
  const root = () => rootId(state.selected) || 'new';
  const managementLocksDraft=()=>state.managing&&(!state.bulkSelection||state.bulkSelection.has(root()));
  const debugTraceDrafts=new Map();
  const selectedDebugTrace=(owner=root(),runs=state.runs)=>debugTraceDrafts.has(owner)?debugTraceDrafts.get(owner):runs.at(-1)?.debugTrace===true;
  const actionOutline=createActionDirectory({frame:view.shell,api,getRuns:()=>state.runs});
  const selectedMode=(key,drafts)=>{
    const latest=state.runs.at(-1);
    return chatTurnMode(key,{draft:drafts.get(root()),saved:latest?.[key],defaults:runtimeStatus.runtimeSettings?.chatDefaults,
      existing:Boolean(state.selected),ordinary:latest?.ordinaryChat??ordinaryChatRun(latest)});
  };
  const turnReceiptsInspector=createTurnReceiptsInspector({frame:view.shell,api,getRuns:()=>state.runs,showLauncher:false,onBack:()=>activityInspector.open()});
  const activityInspector=createActivityInspector({frame:view.shell,api,events,getRunId:()=>state.runs.at(-1)?.id||null,onTurnReceipts:()=>turnReceiptsInspector.open()});
  const pastChatsDrafts=new Map(),analysisDrafts=new Map(),elicitationDrafts=new Map();
  const selectedAnalysis=()=>analysisDrafts.get(root())||(state.runs.at(-1)?.analysis===true?'on':'off');
  const normalizeElicitation=v=>v==='crude'?'crude':(v==='rae'||v===true?'rae':'off');
  const selectedElicitation=()=>elicitationDrafts.get(root())||normalizeElicitation(state.runs.at(-1)?.elicitation);
  const selectedPastChats=()=>selectedMode('pastChats',pastChatsDrafts);
  const visualMount=mount.ownerDocument.createElement('div');view.scroll.append(visualMount);
  const visuals=createVisualWorkspace({mount:visualMount,timeline:view.timeline,api,getConversationId:root,notify:message=>notify(message)});
  const chatAnalysis=createChatAnalysisWorkspace({mount:visualMount,api,getConversationId:root,onOpenAnalysis:id=>onNavigate?.('analysis',{analysisWorkspaceId:id}),notify:message=>notify(message)});
  const selectedBucket=()=>state.selected?.state||state.bucket;
  const contextMount=mount.ownerDocument.createElement('section');
  view.form.parentElement.insertBefore(contextMount,view.form);
  const contextControls=createContextControls({mount:contextMount,id:'next-chat-context',automaticCompaction:true,meterOnly:true,calculatedOnly:true,api,
    draftStorage:{read:()=>{const saved=localStorage.getItem('blackice.next.contextDrafts');return saved&&saved.length<=64000?JSON.parse(saved):{};},
      write:value=>localStorage.setItem('blackice.next.contextDrafts',JSON.stringify(value))},
    onClose:()=>view.input.focus({preventScroll:true}),
    onOperationChange:()=>{if(!state.destroyed)updateHead();},
    onComplete:(target,result)=>{
      const run=state.runs.find(item=>item.id===target.runId),node=run?.nodes?.[target.nodeId];
      if(node){
        if(result.context)node.contextStatus=contextStatistics(result.context);
        if(result.compacted)node.lastCompaction=compactionStatistics({...result,at:new Date().toISOString()});
      }
      if(state.active&&state.selected&&state.runs.at(-1)?.id===target.runId)void open(state.selected,{refresh:true});
    }});
  contextControls.select('new',runtimeStatus.runtimeSettings?.defaultContext);
  function syncContext({select=false,reconcile=false}={}){
    const saved=conversationContext(state.runs,runtimeStatus.runtimeSettings?.defaultContext);
    if(select)contextControls.select(root(),saved.context);
    else if(reconcile)contextControls.reconcile(saved.context);
    contextControls.update({status:runtimeStatus,model:state.options.model,contextStatus:saved.contextStatus,
      lastCompaction:saved.lastCompaction,contextOrigin:saved.contextOrigin,target:saved.target,reason:saved.reason,
      busy:state.pending||state.managing,loading:state.loading,readonly:selectedBucket()!=='active'});
  }
  // A saved native variant can carry a reasoning choice even when the picker shows its family.
  const currentEffort=()=>effortSelections.read(root(),state.runs,runtimeStatus,modelSelections.read(root(),state.runs).model);
  const currentServiceTier=()=>tierSelections.read(root(),state.runs,runtimeStatus,state.options.model);
  let gatewaySyncedKey = '';
  let gatewayBusy = false;
  const activeGatewayProviderId = () => {
    const chosen = state.options.model && state.options.model !== 'default'
      ? state.options.model
      : (runtimeStatus?.defaultModelSelection || 'default');
    if (typeof chosen === 'string' && chosen.includes('::')) return chosen.split('::')[0];
    return 'codex';
  };
  const parseChatProviderTools = () => [...new Set((view.gatewayProviderTools?.value || '').split(/\r?\n|,/).map(s => s.trim()).filter(Boolean))];
  let chatToolChipButtons = [];
  let lastChatToolChipKey = '';
  const syncChatToolChips = () => {
    const active = new Set(parseChatProviderTools().map(s => s.toLowerCase()));
    for (const { toolName, btn } of chatToolChipButtons) {
      btn.className = active.has(toolName.toLowerCase()) ? 'next-primary' : '';
    }
  };
  const renderChatToolChips = providerId => {
    if (!view.gatewayToolChips) return;
    const observed = Array.isArray(runtimeStatus?.promptGatewayObservedTools?.[providerId])
      ? runtimeStatus.promptGatewayObservedTools[providerId]
      : [];
    const key = providerId + ':' + observed.map(t => `${t.name}:${t.detected ? 1 : 0}`).join('|');
    if (key === lastChatToolChipKey) { syncChatToolChips(); return; }
    lastChatToolChipKey = key;
    view.gatewayToolChips.innerHTML = '';
    chatToolChipButtons = [];
    const items = [
      ...observed.map(t => ({
        toolName: t.name,
        label: t.detected ? `● ${t.name}` : t.name,
        def: describeProviderTool(t.name, t.description || '', providerId),
        title: `${t.detected ? 'Auto-detected on this route — ' : ''}${describeProviderTool(t.name, t.description || '', providerId)}`,
      })),
      { toolName: '*', label: '* (all provider schemas)', def: describeProviderTool('*', '', providerId), title: describeProviderTool('*', '', providerId) },
    ];
    if (!observed.length) {
      const hint = document.createElement('span');
      hint.className = 'next-help';
      hint.textContent = 'Auto-detects provider tools on first request for this route · ';
      view.gatewayToolChips.append(hint);
    }
    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.label;
      btn.title = item.title;
      btn.style.fontSize = '11px';
      btn.style.padding = '2px 7px';
      const showDef = () => { if (view.gatewayToolDef) view.gatewayToolDef.textContent = item.def; };
      btn.addEventListener('mouseenter', showDef);
      btn.addEventListener('focus', showDef);
      btn.addEventListener('click', () => {
        showDef();
        if (!view.gatewayProviderTools) return;
        const list = parseChatProviderTools();
        const idx = list.findIndex(x => x.toLowerCase() === item.toolName.toLowerCase());
        if (idx >= 0) list.splice(idx, 1);
        else list.push(item.toolName);
        view.gatewayProviderTools.value = list.join(', ');
        syncChatToolChips();
        void saveChatGatewayConfig(false);
      });
      view.gatewayToolChips.append(btn);
      chatToolChipButtons.push({ toolName: item.toolName, btn });
    }
    syncChatToolChips();
  };
  view.gatewayProviderTools?.addEventListener('input', syncChatToolChips);
  const getChatCustomPresets = () => Array.isArray(runtimeStatus?.runtimeSettings?.promptGatewayCustomPresets)
    ? runtimeStatus.runtimeSettings.promptGatewayCustomPresets
    : [];
  const syncChatPresetSelect = cfg => {
    if (!view.gatewayPreset) return;
    const custom = getChatCustomPresets();
    const matchedId = matchGatewayPresetId(cfg, custom);
    populateGatewayPresetSelect(view.gatewayPreset, custom, matchedId);
    if (view.gatewayDeletePreset) {
      view.gatewayDeletePreset.hidden = !custom.some(p => p.id === matchedId);
    }
  };
  if (view.gatewayPreset) {
    populateGatewayPresetSelect(view.gatewayPreset, [], '');
  }
  const readChatGatewayInputs = () => {
    const config = {};
    const num = (el, k) => { if (el && el.value.trim() !== '') config[k] = Number(el.value); };
    num(view.gatewayTemp, 'temperature');
    num(view.gatewayTopP, 'topP');
    num(view.gatewayTopK, 'topK');
    num(view.gatewayMinP, 'minP');
    num(view.gatewayFreqPen, 'frequencyPenalty');
    num(view.gatewayPresPen, 'presencePenalty');
    num(view.gatewayRepPen, 'repetitionPenalty');
    num(view.gatewaySeed, 'seed');
    num(view.gatewayMaxOut, 'maxOutputTokens');
    if (view.gatewayRespMime?.value) config.responseMimeType = view.gatewayRespMime.value;
    num(view.gatewayThinkingBudget, 'thinkingBudget');
    const stops = (view.gatewayStop?.value || '').split(/\r?\n|,/).map(s => s.trim()).filter(Boolean);
    if (stops.length) config.stopSequences = stops;
    if (view.gatewayPrefill?.value?.length) config.assistantPrefill = view.gatewayPrefill.value;
    if (view.gatewayCacheKey?.value?.trim()) config.promptCacheKey = view.gatewayCacheKey.value.trim();
    const providerTools = parseChatProviderTools();
    const defaultTools = defaultAllowedProviderToolsFor(activeGatewayProviderId());
    const sameAsDefault = providerTools.length === defaultTools.length
      && providerTools.every((t, i) => t.toLowerCase() === defaultTools[i].toLowerCase());
    if (!sameAsDefault) config.allowedProviderTools = providerTools;
    if (!view.gatewayIncludeThoughts.checked) config.includeThoughts = false;
    if (!view.gatewayCapturePayload.checked) config.capturePayload = false;
    if (view.gatewaySaveWireTranscript?.checked) config.saveWireTranscript = true;
    if (view.gatewaySanitizeParams?.checked) config.sanitizeParams = true;
    return config;
  };
  const applyChatGatewayInputs = cfg => {
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    const numStr = v => (v !== undefined && v !== null ? String(v) : '');
    view.gatewayTemp.value = numStr(c.temperature);
    view.gatewayTopP.value = numStr(c.topP);
    if (view.gatewayTopK) view.gatewayTopK.value = numStr(c.topK);
    if (view.gatewayMinP) view.gatewayMinP.value = numStr(c.minP);
    if (view.gatewayFreqPen) view.gatewayFreqPen.value = numStr(c.frequencyPenalty);
    if (view.gatewayPresPen) view.gatewayPresPen.value = numStr(c.presencePenalty);
    if (view.gatewayRepPen) view.gatewayRepPen.value = numStr(c.repetitionPenalty);
    if (view.gatewaySeed) view.gatewaySeed.value = numStr(c.seed);
    view.gatewayMaxOut.value = numStr(c.maxOutputTokens);
    if (view.gatewayRespMime) view.gatewayRespMime.value = c.responseMimeType || '';
    if (view.gatewayThinkingBudget) view.gatewayThinkingBudget.value = numStr(c.thinkingBudget);
    if (view.gatewayStop) view.gatewayStop.value = Array.isArray(c.stopSequences) ? c.stopSequences.join(', ') : '';
    if (view.gatewayPrefill) view.gatewayPrefill.value = c.assistantPrefill || '';
    if (view.gatewayCacheKey) view.gatewayCacheKey.value = c.promptCacheKey || '';
    if (view.gatewayProviderTools) {
      const effectiveTools = Array.isArray(c.allowedProviderTools)
        ? c.allowedProviderTools
        : defaultAllowedProviderToolsFor(activeGatewayProviderId());
      view.gatewayProviderTools.value = effectiveTools.join(', ');
    }
    syncChatToolChips();
    view.gatewayIncludeThoughts.checked = c.includeThoughts !== false;
    view.gatewayCapturePayload.checked = c.capturePayload !== false;
    if (view.gatewaySaveWireTranscript) view.gatewaySaveWireTranscript.checked = c.saveWireTranscript === true;
    if (view.gatewaySanitizeParams) view.gatewaySanitizeParams.checked = c.sanitizeParams === true;
  };
  view.gatewayPreset?.addEventListener('change', () => {
    const preset = allGatewayPresets(getChatCustomPresets()).find(p => p.id === view.gatewayPreset.value);
    if (!preset) return;
    const merged = applyGatewayPreset(readChatGatewayInputs(), preset);
    applyChatGatewayInputs(merged);
    syncChatPresetSelect(merged);
    void saveChatGatewayConfig(false, `Applied & saved "${preset.label}" across all chats for this provider.`, merged);
  });
  const commitChatCustomPreset = async () => {
    const label = view.gatewayPresetName?.value?.trim() || '';
    if (!label) { view.gatewayPresetName?.focus(); return; }
    const cfg = readChatGatewayInputs();
    if (!Object.keys(cfg).length) {
      view.gatewayStatus.textContent = 'Set at least one wire parameter before saving a custom preset.';
      return;
    }
    if (gatewayBusy) return;
    gatewayBusy = true;
    view.gatewayStatus.textContent = `Saving preset "${label}"…`;
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/presets', 'POST', { label, cfg });
      if (saved && typeof saved === 'object') {
        runtimeStatus = { ...runtimeStatus, runtimeSettings: saved };
      }
      if (view.gatewayPresetName) { view.gatewayPresetName.value = ''; view.gatewayPresetName.hidden = true; }
      if (view.gatewaySavePreset) view.gatewaySavePreset.textContent = 'Save preset';
      gatewaySyncedKey = '';
      view.gatewayStatus.textContent = `Saved custom preset "${label}" — available in Chat & Config.`;
    } catch (error) {
      view.gatewayStatus.textContent = error?.message || 'Could not save custom preset.';
    } finally {
      gatewayBusy = false;
      syncGatewayControls();
    }
  };
  view.gatewaySavePreset?.addEventListener('click', () => {
    if (gatewayBusy) return;
    if (view.gatewayPresetName?.hidden) {
      view.gatewayPresetName.hidden = false;
      view.gatewaySavePreset.textContent = 'Confirm save';
      view.gatewayPresetName.focus();
    } else {
      void commitChatCustomPreset();
    }
  });
  view.gatewayPresetName?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); void commitChatCustomPreset(); }
    if (e.key === 'Escape') { view.gatewayPresetName.hidden = true; view.gatewayPresetName.value = ''; if (view.gatewaySavePreset) view.gatewaySavePreset.textContent = 'Save preset'; }
  });
  view.gatewayDeletePreset?.addEventListener('click', async () => {
    const id = view.gatewayPreset?.value;
    if (!id || gatewayBusy) return;
    gatewayBusy = true;
    view.gatewayStatus.textContent = 'Deleting custom preset…';
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/presets/' + encodeURIComponent(id), 'DELETE');
      if (saved && typeof saved === 'object') {
        runtimeStatus = { ...runtimeStatus, runtimeSettings: saved };
      }
      gatewaySyncedKey = '';
      view.gatewayStatus.textContent = 'Deleted custom preset.';
    } catch (error) {
      view.gatewayStatus.textContent = error?.message || 'Could not delete custom preset.';
    } finally {
      gatewayBusy = false;
      syncGatewayControls();
    }
  });
  view.gatewayIncludeThoughts?.addEventListener('change', () => void saveChatGatewayConfig(false));
  view.gatewayCapturePayload?.addEventListener('change', () => void saveChatGatewayConfig(false));
  view.gatewaySaveWireTranscript?.addEventListener('change', () => void saveChatGatewayConfig(false));
  view.gatewaySanitizeParams?.addEventListener('change', () => void saveChatGatewayConfig(false));
  const syncGatewayControls = () => {
    if (!view.gatewayControls) return;
    const providerId = activeGatewayProviderId();
    const enabledList = runtimeStatus?.runtimeSettings?.promptGatewayProviders;
    const enabled = Array.isArray(enabledList) && enabledList.includes(providerId);
    view.gatewayControls.hidden = !enabled;
    if (!enabled) {
      if (view.gatewayDialog?.open) view.gatewayDialog.close();
      return;
    }
    const defCfg = runtimeStatus?.runtimeSettings?.promptGatewayDefaultConfig || {};
    const routeCfg = runtimeStatus?.runtimeSettings?.promptGatewayConfig?.[providerId] || {};
    const hasDef = Object.keys(defCfg).length > 0;
    const hasRoute = Object.keys(routeCfg).length > 0;
    const cfg = { ...defCfg, ...routeCfg };
    if (view.gatewayScopeHint) {
      view.gatewayScopeHint.textContent = hasRoute
        ? `Custom for ${providerId}${hasDef ? ' (overrides Global Default)' : ''}`
        : hasDef
          ? `Using Global Default across all routes`
          : `Provider defaults · click Save as default to reuse everywhere`;
    }
    const bits = [];
    if (cfg.temperature !== undefined) bits.push('temp=' + cfg.temperature);
    if (cfg.topP !== undefined) bits.push('topP=' + cfg.topP);
    if (cfg.topK !== undefined) bits.push('topK=' + cfg.topK);
    if (cfg.minP !== undefined) bits.push('minP=' + cfg.minP);
    if (cfg.frequencyPenalty !== undefined) bits.push('freq=' + cfg.frequencyPenalty);
    if (cfg.presencePenalty !== undefined) bits.push('pres=' + cfg.presencePenalty);
    if (cfg.repetitionPenalty !== undefined) bits.push('rep=' + cfg.repetitionPenalty);
    if (cfg.seed !== undefined) bits.push('seed=' + cfg.seed);
    if (cfg.maxOutputTokens !== undefined) bits.push('maxOut=' + cfg.maxOutputTokens);
    if (cfg.responseMimeType) bits.push('fmt=' + (cfg.responseMimeType === 'application/json' ? 'json' : 'text'));
    if (cfg.stopSequences?.length) bits.push('stops=' + cfg.stopSequences.length);
    if (cfg.assistantPrefill) bits.push('prefill=on');
    if (cfg.thinkingBudget !== undefined) bits.push('budget=' + cfg.thinkingBudget);
    if (cfg.promptCacheKey) bits.push('cache=' + cfg.promptCacheKey);
    if (cfg.allowedProviderTools?.length) bits.push('tools=' + (cfg.allowedProviderTools.includes('*') ? 'all' : cfg.allowedProviderTools.length));
    if (cfg.includeThoughts === false) bits.push('thoughts=off');
    if (cfg.capturePayload === false) bits.push('trace=off');
    if (cfg.saveWireTranscript === true) bits.push('jsonl=on');
    if (cfg.sanitizeParams === true) bits.push('sanitize=on');
    const summaryText = bits.length ? ('Gateway wire · ' + bits.join(', ')) : 'Gateway wire';
    view.gatewaySummary.textContent = 'Gateway wire';
    view.gatewayControls.dataset.active = bits.length ? 'true' : 'false';
    view.gatewayControls.title = summaryText + ' — click to open Gateway wire settings';
    const key = providerId + ':' + JSON.stringify(cfg);
    if (key !== gatewaySyncedKey) {
      gatewaySyncedKey = key;
      applyChatGatewayInputs(cfg);
    }
    syncChatPresetSelect(cfg);
    renderChatToolChips(providerId);
    view.gatewaySave.disabled = gatewayBusy;
    if (view.gatewaySaveDefault) view.gatewaySaveDefault.disabled = gatewayBusy;
    view.gatewayReset.disabled = gatewayBusy;
  };
  const saveChatGatewayConfig = async (reset = false, customMsg = '', explicitConfig = null) => {
    const providerId = activeGatewayProviderId();
    if (!providerId || gatewayBusy) return;
    const config = reset ? null : (explicitConfig ?? readChatGatewayInputs());
    gatewayBusy = true;
    view.gatewayStatus.textContent = reset ? 'Resetting…' : 'Saving…';
    view.gatewaySave.disabled = true;
    if (view.gatewaySaveDefault) view.gatewaySaveDefault.disabled = true;
    view.gatewayReset.disabled = true;
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/config', 'POST', { providerId, config });
      if (saved && typeof saved === 'object') {
        runtimeStatus = { ...runtimeStatus, runtimeSettings: saved };
      }
      gatewaySyncedKey = '';
      view.gatewayStatus.textContent = customMsg || (reset ? 'Cleared provider override (inherits Global Default if set).' : 'Saved for this provider across all chats.');
    } catch (error) {
      view.gatewayStatus.textContent = error?.message || 'Could not save.';
    } finally {
      gatewayBusy = false;
      syncGatewayControls();
    }
  };
  const saveChatGatewayDefault = async () => {
    if (gatewayBusy) return;
    gatewayBusy = true;
    view.gatewayStatus.textContent = 'Saving global default…';
    syncGatewayControls();
    try {
      const config = readChatGatewayInputs();
      const saved = await api('/api/runtime/settings/prompt-gateway/default-config', 'POST', { config });
      if (saved && typeof saved === 'object') {
        runtimeStatus = { ...runtimeStatus, runtimeSettings: saved };
      }
      gatewaySyncedKey = '';
      view.gatewayStatus.textContent = 'Saved as Global Default for all enabled routes & future chats.';
    } catch (error) {
      view.gatewayStatus.textContent = error?.message || 'Could not save global default.';
    } finally {
      gatewayBusy = false;
      syncGatewayControls();
    }
  };
  view.gatewaySave?.addEventListener('click', () => void saveChatGatewayConfig(false));
  view.gatewaySaveDefault?.addEventListener('click', () => void saveChatGatewayDefault());
  view.gatewayReset?.addEventListener('click', () => void saveChatGatewayConfig(true));
  const closeGatewayDialog = () => {
    if (!view.gatewayDialog) return;
    if (typeof view.gatewayDialog.close === 'function' && view.gatewayDialog.open) view.gatewayDialog.close();
    else view.gatewayDialog.removeAttribute('open');
  };
  view.gatewayControls?.addEventListener('click', () => {
    if (!view.gatewayDialog) return;
    syncGatewayControls();
    if (view.gatewayStatus) view.gatewayStatus.textContent = '';
    if (typeof view.gatewayDialog.showModal === 'function') {
      if (!view.gatewayDialog.open) view.gatewayDialog.showModal();
    } else {
      view.gatewayDialog.setAttribute('open', '');
    }
  });
  view.gatewayClose?.addEventListener('click', closeGatewayDialog);
  view.gatewayCloseTop?.addEventListener('click', closeGatewayDialog);
  view.gatewayDialog?.addEventListener('click', event => {
    if (event.target === view.gatewayDialog) closeGatewayDialog();
  });

  let modelChoices;
  const refreshChoices=(status=getStatus?.()||runtimeStatus)=>{
    runtimeStatus=status;
    state.options.model=modelSelections.read(root(),state.runs).model;
    const effortChoice=currentEffort();
    const tierChoice=currentServiceTier();
    state.options.effort=effortChoice.effort;
    state.options.serviceTier=tierChoice.serviceTier;
    if(!state.selected&&!contextControls.dirty)contextControls.reconcile(runtimeStatus.runtimeSettings?.defaultContext);
    const restoreLabel=root()==='new'?'Use application preference':'Use saved chat setting';
    const choices=modelChoices=paintModels(view,status,state.options,contextControls.value,effortChoice.draft&&restoreLabel,tierChoice.draft&&restoreLabel);
    modelPicker.update({models:choices.models,status,selected:choices.modelValue});
    // Picker variants are UI identities; provider requests keep the canonical model.
    state.options=normalizeChatOptions({model:choices.selected.model,effort:view.effort.value,
      serviceTier:view.tier.value,planningExecutionMode:view.executionMode.value});
    syncContext();
    syncGatewayControls();
  };
  const persistOptions=()=>{try{const general=normalizeChatOptions(state.options);localStorage.setItem('blackice.next.chatOptions',JSON.stringify({...general,effort:undefined,serviceTier:undefined,model:'default',planningExecutionMode:newPlanningExecutionMode}));}catch{}};
  try{const saved=JSON.parse(localStorage.getItem('blackice.next.drafts')||'{}');
    for(const [key,value] of Object.entries(saved))if(typeof value==='string'&&value.length<=10000)state.drafts.set(key,value);
  }catch{}
  view.input.value=state.drafts.get('new')||'';
  let draftTimer=null;
  const saveDraft=()=>{state.drafts.set(state.inputOwner,view.input.value);
    try{localStorage.setItem('blackice.next.drafts',JSON.stringify(Object.fromEntries([...state.drafts].slice(-50))));}catch{}};
  const scheduleDraft=()=>{clearTimeout(draftTimer);draftTimer=setTimeout(saveDraft,250);};
  const choose = key => {
    if (state.inputOwner === key) return;
    saveDraft();
    state.inputOwner=key;
    view.input.value=state.drafts.get(key)??'';
    resize();
    attachmentsUI?.reset({cancelPending:false});
  };
  const resize = () => { view.input.style.height='auto';view.input.style.height=Math.min(180,Math.max(58,view.input.scrollHeight))+'px'; };
  const showError = error => { state.broken=true;view.hint.classList.add('next-chat-error');view.hint.textContent=String(error?.message||error||'An operation failed.'); };
  const hint = text => { state.broken=false;view.hint.classList.remove('next-chat-error');view.hint.textContent=text; };
  function consumeInput(owner,revision){
    if(state.inputOwner!==owner||state.inputRevision!==revision)return;
    view.input.value='';state.inputRevision++;resize();saveDraft();
  }
  let browserLaunching = false;
  const updateHead = () => {
    if(view.model.disabled!==state.pending){view.model.disabled=state.pending;refreshChoices(runtimeStatus);}
    syncContext();
    activityInspector.refresh(state.selected?state.runs.at(-1)?.id:null);
    const item=state.selected,bucket=selectedBucket(),latest=state.runs.at(-1),busy=state.pending||state.managing||contextControls.isCompacting()||goalControls?.isBusy();
    turnReceiptsInspector.refresh(state.selected?state.runs.at(-1)?.id:null);
    const hasActionHistory=state.runs.some(run=>run.directoryActions==='on'||run.planningModuleReceipts?.length>0);
    actionOutline.refresh(state.selected&&hasActionHistory?state.runs.at(-1)?.id:null);
    view.pastChats.value=selectedPastChats();
    view.pastChats.disabled=Boolean(busy||state.loading||bucket!=='active'||state.runs.some(running));
    view.analysis.value=selectedAnalysis();
    view.analysis.disabled=view.pastChats.disabled;
    view.elicitation.value=selectedElicitation();
    view.elicitation.disabled=view.pastChats.disabled;
    view.debugTrace.value=selectedDebugTrace()?'on':'off';
    view.debugTrace.disabled=view.pastChats.disabled;
    goalControls?.update({conversationId:root(),running:state.runs.some(run=>run.status==='running'&&run.settled!==true),readonly:bucket!=='active',busy:state.pending||state.managing||state.loading});
    executionNotice.hidden=Boolean(item)||root()!=='new'||bucket!=='active'||state.options.planningExecutionMode!=='plan_only';
    enableAutomatic.disabled=busy||state.loading||state.attachmentsPending;
    view.title.textContent=item?.rootTitle||item?.title||(newFolderId?'New chat in '+(folderUI.folderNames().get(newFolderId)||'removed folder'):'New conversation · Unfiled');
    const lengthTag=item?chatLengthTag(state.runs):'';
    view.length.textContent=lengthTag;view.length.hidden=!lengthTag;
    view.browser.hidden = !item || bucket !== 'active' || typeof globalThis.window?.relayDesktop?.browserConversation !== 'function';
    view.browser.disabled = browserLaunching;
    view.goalCard.setAttribute('aria-label','Persistent Goal Mode');
    view.closeChat.hidden=!item;view.closeChat.disabled=busy;view.closeChat.title='Close this view without deleting history or stopping work';
    const planningProgress=planningProgressForRun(latest);
    view.subtitle.textContent=(item&&bucket!=='active'?(bucket==='deleted'?'In Trash':bucket==='archived'?'Archived':'History state unavailable')+' · ':'')+chatHeaderStatus(latest,goalControls?.getGoal()||item?.goal);
    const cycle=latest?.responseCycle;
    const cycleLabel=planningProgress?.label;
    view.cycleNotice.hidden=bucket!=='active'||!planningProgress?.showNotice;
    view.cycleStatus.textContent=cycleLabel?cycleLabel+(cycle.title?' · '+cycle.title:''):'';
    // Opening the saved graph is read-only and remains available during work.
    view.openPlan.disabled=!cycle?.requestId;
    view.archive.hidden=!item;
    view.archive.textContent=bucket==='active'?'Archive':'Restore';
    view.archive.disabled=busy||!conversationBucket(bucket);
    view.rename.hidden=!item||bucket==='deleted';
    view.rename.disabled=busy;
    view.trash.textContent='Move to Trash';
    view.trash.hidden=!item||bucket==='deleted';view.trash.disabled=busy||state.runs.some(running)||running(item)||!conversationBucket(bucket);
    view.trash.title=state.runs.some(running)||running(item)?'Stop this chat before moving it to Trash.':'';
    view.exports.hidden=!item;
    if(item)for(const [link,format]of [[view.exportMarkdown,'markdown'],[view.exportJson,'json']])link.href='/api/conversations/'+encodeURIComponent(lastRunId(item))+'/export?format='+format;
    view.stop.hidden=!state.runs.some(running);
    view.stop.disabled=busy;
    if(view.cwdButton){
      const activeCwd=(()=>{try{return localStorage.getItem('blackice.next.cwd')||runtimeStatus?.cwd||'';}catch{return runtimeStatus?.cwd||'';}})();
      const shortCwd=activeCwd?activeCwd.split(/[\\/]/).filter(Boolean).at(-1)||activeCwd:'Set folder';
      view.cwdButton.textContent='Folder: '+shortCwd;
      view.cwdButton.title=activeCwd?'Working folder: '+activeCwd+' (click to change)':'Choose working folder';
      view.cwdButton.disabled=busy;
    }
    const next=replyState(state.runs);
    view.send.textContent=state.loading?'Loading…':next.active?'Direct':running(next.run)&&!next.canSend?'Waiting…':'Send';
    view.send.disabled=busy||state.loading||Boolean(item&&!state.runs.length)||state.attachmentsPending||bucket!=='active'||!next.canSend;
    view.input.disabled=bucket!=='active'||managementLocksDraft();
    view.input.placeholder=bucket==='active'?'Message BLACKICE…':'Restore this conversation to reply';
    drawManagement();
  };
  goalControls=createGoalControls({view,api,notify,onError:showError,onChange:updateHead,
    onGoalChange:(goal,owner)=>{
      const compact=projectConversationGoal(goal);
      const prevStatus=state.selected?.goal?.status;
      const prevRunId=state.selected?.goal?.currentRunId;
      state.list=state.list.map(item=>rootId(item)===owner?{...item,goal:compact}:item);
      if(state.selected&&root()===owner)state.selected={...state.selected,goal:compact};
      indexPaint();updateHead();
      if(state.selected&&root()===owner&&state.runs.length&&(prevStatus!==compact?.status||prevRunId!==compact?.currentRunId))render({preserve:true});
    },
    getContext:()=>{
      const explicitModel=modelSelections.read(root(),state.runs).explicit;
      const {serviceTier,...options}=state.options;
      const requestedTier=chatServiceTierRequest(currentServiceTier(),serviceTier);
      return {conversationId:root(),runId:state.runs.at(-1)?.id,draft:view.input.value,
        calibration:{firstTask:state.runs.find(item=>!item.parentRunId&&typeof item.input==='string')?.input||state.selected?.originalTask||state.selected?.title||'',turns:state.runs.length},
        executionOptions:{...options,...(requestedTier===undefined?{}:{serviceTier:requestedTier}),model:explicitModel?state.options.model:undefined,
          effort:chatEffortRequest(currentEffort(),runtimeStatus,state.options.model),
          ...(!state.runs.some(running)?{context:contextControls.read()}:{})}};
    },
    onStart:async(goal,options)=>{const result=await send({goal,taskOverride:goal.objective,consumeDraft:options.consumeDraft});if(!result)throw Error(view.hint.textContent||'Could not start the goal.');return result;},
    onResult:async(result,owner)=>{
      if(state.destroyed||!state.active||root()!==owner||state.pending||!state.selected)return;
      const item=result?.run?.id?{...state.selected,runId:result.run.id,latestRunId:result.run.id}:state.selected;
      await open(item,{refresh:true});
    }});
  let attachmentsUI;
  try {
    const saved=JSON.parse(localStorage.getItem('blackice.next.attachments')||'{}');
    for(const [key,value] of Object.entries(saved))if(Array.isArray(value)&&value.length<=10&&value.every(id=>typeof id==='string'&&/^file_[A-Za-z0-9_-]+$/.test(id)))state.attachmentIds.set(key,value);
  }catch{}
  const persistAttachments=()=>{try{localStorage.setItem('blackice.next.attachments',JSON.stringify(Object.fromEntries([...state.attachmentIds].slice(-50))));}catch{}};
  attachmentsUI=initAttachmentsUI({mount:view.attachments,api,getDraftKey:root,
    getIds:key=>state.attachmentIds.get(key)||[],
    setIds:async(ids,key)=>{if(ids.length)state.attachmentIds.set(key,ids);else state.attachmentIds.delete(key);persistAttachments();attachmentsUI?.refreshEditability();},
    onPendingChange:pending=>{state.attachmentsPending=pending;updateHead();if(pending)hint('Uploading files…');},
    canEdit:()=>!state.pending&&!state.managing&&selectedBucket()==='active',
    pickFiles:globalThis.window?.relayDesktop?.pickFiles?()=>window.relayDesktop.pickFiles():undefined,
    escape:escapeHTML,icon:()=>'',toast:notify});
  const promptTemplates=createPromptTemplates({mount:view.form,api,notify,onInsert:prompt=>{
    view.input.value=prompt;state.inputRevision++;resize();saveDraft();updateHead();view.input.focus({preventScroll:true});
  }});
  function indexPaint() {
    const query=view.search.value;
    if(query!==state.indexQuery){state.indexQuery=query;state.indexLimit=CHAT_INDEX_BATCH;}
    state.visible=paintIndex(view,filterSummaries(folderUI.filtered(state.list),query),root(),item=>{view.shell.dataset.showList='false';view.mobileList.setAttribute('aria-expanded','false');void open(item);},{
      limit:state.indexLimit,
      onMore:()=>{state.indexLimit+=CHAT_INDEX_BATCH;indexPaint();},
      selecting:state.selecting,selection:state.selection,busy:state.managing||state.pending,readingDisabled:managementLocksReads()||state.pending,
      folders:folderUI.folders,folderNames:folderUI.folderNames(),groupFolders:true,onFolderDelete:id=>folderUI.removeFolder(id),onFolderMove:(kind,id)=>folderUI.beginMove(kind,id),onFolderRename:id=>folderUI.beginRename(id),onFolderNew:id=>startNew(id),onFolderCreate:id=>folderUI.createFolder(id),onFolderArchive:id=>folderUI.folderAction(id,'archive'),onFolderRestore:id=>folderUI.folderAction(id,'restore'),folderState:state.bucket,folderDraft:folderUI.draft,expandFolders:Boolean(query),showEmptyFolders:!query&&folderUI.selected==='all',onFolderToggle:visible=>{state.visible=visible;drawManagement();},
      onToggle:(item,checked)=>{if(state.managing)return;if(checked){const target=managementTarget(rootId(item));state.selection.set(target.id,{runId:target.runId,state:target.state});}else state.selection.delete(rootId(item));managementMessage('');drawManagement();},
      onAction:(item,action)=>action==='move_folder'?folderUI.onRowAction(item,action):action==='rename'?startRename(item):void requestManagement(action,selectionFor(item)),
    });
    drawManagement();
  }
  // A burst of catalog events needs one current read and one newest follow-up,
  // not overlapping fetch/parse/sort/render work for the entire saved catalog.
  let listFlight=null,listController=null,listBucket=null,listRequested=false,listInitialize=null,listWaiters=[];
  function loadList({ initialize=false }={}) {
    if(!state.active||managementLocksReads()||state.destroyed)return Promise.resolve(false);
    state.listRead++;listRequested=true;
    if(initialize)listInitialize={bucket:state.bucket,generation:state.generation};
    const completion=new Promise(resolve=>listWaiters.push(resolve));
    if(listFlight){if(listBucket!==state.bucket)listController?.abort();}
    else void runListRead();
    return completion;
  }
  async function runListRead(){
    if(listFlight||!listRequested||!state.active||managementLocksReads()||state.destroyed)return;
    listRequested=false;
    const token=state.listRead,bucket=state.bucket,initial=listInitialize;
    listInitialize=null;listBucket=bucket;
    const controller=new AbortController();listController=controller;
    let loaded=false;
    listFlight=Promise.resolve().then(()=>api('/api/conversations?state='+encodeURIComponent(bucket),'GET',undefined,{signal:controller.signal}));
    try{
      const answer=await listFlight;
      if(!state.active||token!==state.listRead||bucket!==state.bucket||managementLocksReads()||controller.signal.aborted){
        if(initial&&listRequested&&!listInitialize&&initial.bucket===state.bucket&&initial.generation===state.generation)listInitialize=initial;
        return;
      }
      state.list=summaries(answer.conversations).map(item=>({...item,state:conversationBucket(item.state)||bucket}));
      folderUI.onListLoaded(state.list,answer.folderOrganization);indexPaint();
      const current=state.list.find(item=>rootId(item)===root());
      if(current){state.selected={...state.selected,...current};updateHead();}
      loaded=true;
      if(initial&&initial.bucket===state.bucket&&initial.generation===state.generation&&!state.selected){
        let remembered='';
        try{remembered=localStorage.getItem('blackice.next.selected')||localStorage.getItem('relay.mission.returnRun')||'';}catch{}
        const chosen=state.list.find(item=>rootId(item)===remembered||lastRunId(item)===remembered);
        if(chosen)await open(chosen);
      }
    }catch(error){
      if(state.active&&token===state.listRead&&!controller.signal.aborted){showError(error);notify('Could not load conversations: '+error.message,true);}
    }finally{
      listFlight=null;
      if(listController===controller)listController=null;
      if(listRequested&&state.active&&!managementLocksReads()&&!state.destroyed)void runListRead();
      else{
        listRequested=false;listInitialize=null;
        const waiters=listWaiters;listWaiters=[];for(const resolve of waiters)resolve(loaded);
      }
    }
  }
  function managementTarget(id){
    const listed=catalogByRoot().get(id),selected=root()===id?state.selected:null;
    return conversationManagementTarget(listed||selected,state.bucket,selected?state.runs:[]);
  }
  function selectionFor(item){const target=managementTarget(rootId(item));return target?new Map([[target.id,{runId:target.runId,state:target.state}]]):new Map();}
  function catalogSelection(exceptId){
    const selection=new Map();
    for(const [id,item] of catalogByRoot()){
      if(id!==exceptId)selection.set(id,{runId:lastRunId(item),state:item.state});
    }
    return selection;
  }
  function managementMessage(text,error=false){view.managementStatus.hidden=!text;view.managementStatus.textContent=text;view.managementStatus.dataset.error=String(error);}
  function drawManagement(){
    const busy=state.managing||state.pending,count=state.selection.size;
    view.select.hidden=state.selecting;view.select.disabled=busy||!state.list.length;
    view.select.setAttribute('aria-expanded',String(state.selecting));view.bulk.hidden=!state.selecting;view.bulk.setAttribute('aria-busy',String(state.managing));
    view.archiveAll.hidden=state.selecting||state.bucket!=='active';view.archiveAll.disabled=busy||!state.list.length;
    view.emptyTrash.hidden=state.selecting||state.bucket!=='deleted';view.emptyTrash.disabled=busy||!state.list.length;
    view.selectAll.disabled=busy||!state.list.length;
    view.selectExceptCurrent.disabled=busy||!state.selected||!catalogByRoot().has(root());
    const archiveOrTrash=state.bucket==='archived'||state.bucket==='deleted';
    view.selectOlder7.hidden=!archiveOrTrash;view.selectOlder7.disabled=busy||!state.list.length;
    view.selectOlder30.hidden=!archiveOrTrash;view.selectOlder30.disabled=busy||!state.list.length;
    view.bulkCount.textContent=state.archiveSelection?'Archiving '+state.archiveSelection.size+'…':state.bulkSelection?'Updating '+state.bulkSelection.size+'…':state.managing?'Updating '+count+' selected…':count+' selected';
    const all=state.visible.length>0&&state.visible.every(item=>state.selection.has(rootId(item)));
    view.bulkAll.textContent=all?'Clear visible':'Select visible';view.bulkAll.disabled=busy||!state.visible.length;view.bulkCancel.disabled=busy;
    const support=state.selecting&&!busy&&count?selectionActionSupport(state.selection,managementTarget,state.bucket):{archive:'',restore:'',delete:'',purge:''};
    for(const [button,action]of [[view.bulkArchive,'archive'],[view.bulkRestore,'restore'],[view.bulkDelete,'delete'],[view.bulkPurge,'purge']]){
      button.hidden=action==='archive'?state.bucket!=='active':action==='restore'?state.bucket==='active':action==='delete'?state.bucket==='deleted':!archiveOrTrash;
      const problem=support[action]||'';
      button.disabled=busy||!count||Boolean(problem);button.title=problem;
    }
    view.bucket.disabled=managementLocksReads()||state.pending;view.search.disabled=managementLocksReads();view.newButton.disabled=busy;
  }
  async function requestManagement(action,selection,{confirmed=false,all=false,emptyTrash=false}={}){
    if(state.destroyed||!state.active||state.pending||state.managing)return;
    let targets;
    try{
      targets=action==='purge'
        ?resolveConversationPurgeSelection(selection,managementTarget)
        :resolveConversationSelection(selection,managementTarget,action);
    }catch(error){managementMessage(error.message,true);return;}
    if((action==='archive'||action==='delete'||action==='purge')&&!confirmed){
      const archiving=action==='archive',purging=action==='purge',target=targets.length===1?'"'+targets[0].title+'"':targets.length+' selected chats';
      trashSelection={action,selection:new Map(selection),all,emptyTrash};
      view.trashTitle.textContent=emptyTrash?'Empty Trash?':purging?'Permanently delete chats?':all?'Archive all active chats?':archiving?'Archive chats?':'Move to Trash?';
      view.trashMessage.textContent=emptyTrash
        ?'Permanently delete all '+targets.length+' '+(targets.length===1?'chat':'chats')+' in Trash from disk?'
        :purging?'Permanently delete '+target+' from disk?'
        :all?'Archive all '+targets.length+' active '+(targets.length===1?'chat':'chats')+' across all folders, including chats outside your search? Running chats will continue.'
        :archiving?'Archive '+target+'?'
        :'Move '+target+' to Trash?';
      if(view.trashNote){
        view.trashNote.textContent=purging
          ?'This cannot be undone. Saved conversation transcripts, goals, and turn files on disk will be removed.'
          :'You can restore the chats, but their Receipts will be permanently removed. Saved messages and files are preserved.';
      }
      view.trashConfirm.textContent=emptyTrash?'Empty Trash':purging?'Delete permanently':archiving?'Archive':'Move to Trash';
      view.trashDialog.showModal();return;
    }
    const batchMode=action==='archive'||action==='purge'||targets.length>1;
    state.managing=true;
    state.archiveSelection=action==='archive'?selection:null;
    state.bulkSelection=batchMode?selection:null;
    ++state.listRead;clearTimeout(state.listTimer);
    managementMessage(action==='archive'?'Archiving '+targets.length+' '+(targets.length===1?'chat':'chats')+'…':action==='purge'?'Permanently deleting '+targets.length+' '+(targets.length===1?'chat':'chats')+'…':targets.length>1?'Updating '+targets.length+' chats…':'Updating conversations…');
    indexPaint();updateHead();attachmentsUI.refreshEditability();
    let completed=0;const failures=[],cleanupWarnings=[];
    try{
      if(action==='archive'){
        // Receipt cleanup on disk can outlast the ordinary 30-second API deadline.
        const response=await api('/api/conversations/bulk-archive','POST',{
          targets:targets.map(({id,runId})=>({id,runId})),
        },{deadlineMs:30*60*1000});
        if(state.destroyed)return;
        if(!Array.isArray(response?.archivedIds)||!Array.isArray(response.skipped))throw Error('Incomplete archive response.');
        const archived=new Set(response.archivedIds),skipped=new Set(response.skipped.map(item=>item.id));
        if(archived.size+skipped.size!==targets.length||targets.some(({id})=>archived.has(id)===skipped.has(id)))throw Error('Incomplete archive response.');
        if(state.bucket==='active')state.list=state.list.filter(item=>!archived.has(rootId(item)));
        if(state.selected&&archived.has(root()))state.selected={...state.selected,state:'archived'};
        for(const id of archived)state.selection.delete(id);
        completed=archived.size;
        for(const item of response.skipped)failures.push(item.message||'Chat changed.');
        if(response.receiptCleanupError)cleanupWarnings.push('Receipts cleanup was incomplete. '+response.receiptCleanupError);
        const cleanup=response.tabCleanup;
        if(cleanup?.error||cleanup?.failedTabs?.length||cleanup?.remainingTabIds?.length)cleanupWarnings.push('Some conversation browser tabs could not be closed.');
      }else if(action==='purge'){
        const payload=emptyTrash?{emptyTrash:true}:{targets:targets.map(({id,runId})=>({id,runId}))};
        const response=await api('/api/conversations/bulk-purge','POST',payload,{deadlineMs:30*60*1000});
        if(state.destroyed)return;
        if(!Array.isArray(response?.purgedIds)||!Array.isArray(response.skipped))throw Error('Incomplete permanent delete response.');
        const purged=new Set(response.purgedIds);
        state.list=state.list.filter(item=>!purged.has(rootId(item)));
        for(const id of purged)state.selection.delete(id);
        if(state.selected&&purged.has(root())){
          state.selected=null;state.runs=[];state.count=12;state.messageLimits.clear();
          choose('new');paintIntroduction(view);
        }
        completed=purged.size;
        for(const item of response.skipped)failures.push(item.message||'Chat could not be permanently deleted.');
        if(response.fileCleanupError)cleanupWarnings.push(response.fileCleanupError);
      }else if(targets.length>1){
        const response=await api('/api/conversations/bulk-state','POST',{
          action,
          targets:targets.map(({id,runId})=>({id,runId})),
        },{deadlineMs:30*60*1000});
        if(state.destroyed)return;
        if(!Array.isArray(response?.updatedIds)||!Array.isArray(response.skipped))throw Error('Incomplete batch update response.');
        const updated=new Set(response.updatedIds),destination=conversationActionState(action);
        state.list=state.list.filter(item=>!updated.has(rootId(item)));
        if(state.selected&&updated.has(root()))state.selected={...state.selected,state:destination};
        for(const id of updated)state.selection.delete(id);
        completed=updated.size;
        for(const item of response.skipped)failures.push(item.message||'Chat changed.');
        if(response.receiptCleanupError)cleanupWarnings.push('Receipts cleanup was incomplete. '+response.receiptCleanupError);
        const cleanup=response.tabCleanup;
        if(cleanup?.error||cleanup?.failedTabs?.length||cleanup?.remainingTabIds?.length)cleanupWarnings.push('Some conversation browser tabs could not be closed.');
      }else for(const original of targets){
        if(state.destroyed)break;
        try{
          const [current]=resolveConversationSelection(new Map([[original.id,original]]),managementTarget,action);
          const updated=await api('/api/conversations/'+encodeURIComponent(current.runId)+'/'+action,'POST',{});
          if(updated?.tabCleanup?.error||updated?.tabCleanup?.failedTabs?.length||updated?.tabCleanup?.remainingTabIds?.length)
            cleanupWarnings.push('Some browser tabs for “'+current.title+'” could not be closed.');
          if(state.destroyed)break;
          const destination=conversationActionState(action);
          state.list=state.list.filter(item=>rootId(item)!==current.id);
          if(state.selected&&root()===current.id)state.selected={...state.selected,state:destination};
          if(destination===state.bucket)state.list=summaries([...state.list,{...original,state:destination}]);
          state.selection.delete(current.id);completed++;
        }catch(error){failures.push(String(error?.message||'Request failed.'));}
      }
      if(state.destroyed)return;
      const description=action==='archive'?'archived':action==='restore'?'restored':action==='purge'?'permanently deleted':'moved to Trash';
      const result=(completed?completed+' '+(completed===1?'chat':'chats')+' '+description+'. ':'')+(failures.length?failures.length+' could not be changed. '+failures[0]:'')+(cleanupWarnings.length?' '+cleanupWarnings.join(' '):'');
      managementMessage(result,failures.length>0||cleanupWarnings.length>0);
      if(completed)notify(completed+' '+(completed===1?'chat':'chats')+' '+description+'.'+(cleanupWarnings.length?' '+cleanupWarnings.join(' '):''),cleanupWarnings.length>0);
      if(!state.selection.size)state.selecting=false;
    }catch(error){
      if(!state.destroyed){
        managementMessage((action==='purge'?'Delete':'Update')+' result could not be confirmed. '+error.message,true);
        if(state.active&&state.selected&&selection.has(root()))void open(state.selected,{refresh:true});
      }
    }finally{
      state.archiveSelection=null;state.bulkSelection=null;state.managing=false;
      if(!state.destroyed){indexPaint();updateHead();attachmentsUI.refreshEditability();if(state.active)void loadList();}
    }
  }
  let trashSelection=null,renameTarget=null;
  const closeTrash=()=>{trashSelection=null;if(view.trashDialog.open)view.trashDialog.close();};
  function startRename(item){
    if(state.pending||state.managing||state.destroyed)return;
    const target=managementTarget(rootId(item));if(!target||target.state==='deleted')return;
    renameTarget=target;view.renameInput.value=target.title;view.renameError.hidden=true;view.renameDialog.showModal();view.renameInput.focus();view.renameInput.select();
  }
  view.renameForm.addEventListener('submit',async event=>{
    event.preventDefault();if(!renameTarget||state.managing||state.pending)return;
    const target=renameTarget,current=managementTarget(target.id),title=view.renameInput.value.trim();
    if(!current||current.runId!==target.runId||current.state!==target.state){view.renameError.textContent='This chat changed. Close this dialog and try again.';view.renameError.hidden=false;return;}
    if(!title||title.length>120){view.renameError.textContent='Use a title of 1 to 120 characters.';view.renameError.hidden=false;return;}
    state.managing=true;++state.listRead;view.renameSave.disabled=true;view.renameCancel.disabled=true;view.renameInput.readOnly=true;drawManagement();updateHead();
    try{
      await api('/api/conversations/'+encodeURIComponent(target.runId)+'/rename','POST',{title});
      if(state.destroyed)return;
      state.list=state.list.map(item=>rootId(item)===target.id?{...item,title,rootTitle:title}:item);
      if(root()===target.id)state.selected={...state.selected,title,rootTitle:title};
      renameTarget=null;view.renameDialog.close();notify('Conversation renamed.');
    }catch(error){if(!state.destroyed){view.renameError.textContent=error.message;view.renameError.hidden=false;}}
    finally{state.managing=false;if(!state.destroyed){view.renameSave.disabled=false;view.renameCancel.disabled=false;view.renameInput.readOnly=false;indexPaint();updateHead();}}
  });
  view.renameCancel.addEventListener('click',()=>{renameTarget=null;view.renameDialog.close();});
  view.renameDialog.addEventListener('cancel',event=>{if(state.managing)event.preventDefault();else renameTarget=null;});
  view.trashCancel.addEventListener('click',closeTrash);
  view.trashDialog.addEventListener('cancel',()=>{trashSelection=null;});
  view.trashConfirm.addEventListener('click',()=>{const pending=trashSelection;closeTrash();if(pending)void requestManagement(pending.action,pending.selection,{confirmed:true,all:pending.all,emptyTrash:pending.emptyTrash});});
  view.select.addEventListener('click',()=>{if(state.pending||state.managing)return;state.selecting=true;state.selection.clear();managementMessage('');indexPaint();});
  view.bulkCancel.addEventListener('click',()=>{if(state.managing)return;state.selecting=false;state.selection.clear();managementMessage('');indexPaint();view.select.focus();});
  view.archiveAll.addEventListener('click',()=>{
    if(!state.selecting&&!state.managing&&!state.pending&&state.bucket==='active')void requestManagement('archive',catalogSelection(),{all:true});
  });
  view.emptyTrash.addEventListener('click',()=>{
    if(!state.selecting&&!state.managing&&!state.pending&&state.bucket==='deleted')void requestManagement('purge',catalogSelection(),{emptyTrash:true});
  });
  for(const [button,days] of [[view.selectOlder7,7],[view.selectOlder30,30]]){
    button.addEventListener('click',()=>{
      if(!state.selecting||state.managing||state.pending||state.bucket==='active')return;
      state.selection=selectionOlderThanDays(state.list,days);
      managementMessage(state.selection.size?'':'No chats older than '+days+' days found in this view.');
      indexPaint();
    });
  }
  for(const [button,exceptCurrent] of [[view.selectAll,false],[view.selectExceptCurrent,true]]){
    button.addEventListener('click',()=>{
      if(!state.selecting||state.managing||state.pending||exceptCurrent&&(!state.selected||!catalogByRoot().has(root())))return;
      state.selection=catalogSelection(exceptCurrent?root():undefined);
      managementMessage('');indexPaint();
    });
  }
  view.bulkAll.addEventListener('click',()=>{
    if(state.managing||state.pending)return;
    const all=state.visible.length&&state.visible.every(item=>state.selection.has(rootId(item)));
    for(const item of state.visible){const target=managementTarget(rootId(item));if(!target)continue;if(all)state.selection.delete(target.id);else state.selection.set(target.id,{runId:target.runId,state:target.state});}
    managementMessage('');indexPaint();
  });
  for(const [button,action]of [[view.bulkArchive,'archive'],[view.bulkRestore,'restore'],[view.bulkDelete,'delete'],[view.bulkPurge,'purge']])button.addEventListener('click',()=>void requestManagement(action,new Map(state.selection)));
  async function loadMarkdown() {
    if (state.markdown) return;
    try {
      const { renderMarkdown }=await import('../../editor-model.mjs');
      if (!state.active) return;
      state.markdown=renderMarkdown;
      if(state.runs.length) render({preserve:true});
    }catch { /* Plain, safely escaped messages remain readable. */ }
  }
  function render({preserve=false}={}) {
    const position=preserve?captureChatScroll(view):{atBottom:true};
    paintHistory(view,state.runs,{count:state.count,markdown:state.markdown,goal:state.selected?.goal||null,
      onOlder:()=>{state.count=Math.min(state.runs.length,state.count+12);render({preserve:true});},
      onMoreMessages:id=>{
        const run=state.runs.find(item=>item.id===id);
        if(!run)return;
        const next=(state.messageLimits.get(id)||CHAT_MESSAGE_BATCH)+CHAT_MESSAGE_BATCH;
        state.messageLimits.set(id,next);
        render({preserve:true});
      },
      messageLimits:state.messageLimits,
      getAttachment:id=>attachmentsUI.getMetadata(id),
      onReusePrompt:promptText=>{view.input.value=promptText;state.inputRevision++;resize();saveDraft();updateHead();view.input.focus();},
      onStop:(kind,id)=>{void runAction(kind,id);},
      onArtifact:ref=>{void artifacts.open(ref).catch(showError);} });
    void visuals.refresh();void chatAnalysis.refresh();
    restoreChatScroll(view,position,{follow:!preserve});
    updateHead();
  }
  async function open(item,{refresh=false}={}) {
    if (!state.active||managementLocksReads()||(state.pending&&!refresh)) return;
    const id=rootId(item);
    state.generation++;
    state.dataController?.abort();
    const controller=new AbortController();state.dataController=controller;state.loading=true;state.loadError=false;
    state.selected=item;
    if(!refresh){clearTimeout(state.liveTimer);state.liveTimer=null;state.stream.length=0;
      state.runs=[];state.count=12;state.messageLimits.clear();visuals.cancel();chatAnalysis.cancel();choose(id);restoreExecution(id);
      contextControls.select(id,runtimeStatus.runtimeSettings?.defaultContext);
      attachmentsUI.refreshEditability();paintIntroduction(view,'Loading saved conversation…');}
    refreshChoices();updateHead();indexPaint();
    let family;
    try { family=await reader.load(lastRunId(item),{signal:controller.signal}); }
    catch(error){if(controller.signal.aborted||error.name==='AbortError')return;
      if(state.active&&state.dataController===controller){
        state.loading=false;state.loadError=true;updateHead();
        showError(error);
        view.timeline.replaceChildren();
        const panel=document.createElement('div');panel.className='next-chat-intro';
        const heading=document.createElement('h2');heading.textContent='Conversation history unavailable';
        const note=document.createElement('p');note.textContent=error.message+' Your saved work and ongoing agents are unaffected.';
        const retry=document.createElement('button');retry.type='button';retry.textContent='Try again';
        retry.addEventListener('click',()=>void open(item));
        panel.append(heading,note,retry);view.timeline.append(panel);
      }
      return;}
    if(!state.active||state.dataController!==controller||controller.signal.aborted) return;
    state.loading=false;state.loadError=false;
    state.selected={...state.selected,goal:projectConversationGoal(family.goal),...(family.state&&state.selected.state===item.state?{state:family.state}:{}),...(family.title?{title:family.title,rootTitle:family.title}:{})};
    const runs=conversationRuns(family);
    // The snapshot can have been requested just before a live receipt arrived.
    if(refresh){
      const alarmById=new Map(state.runs.map(run=>[run.id,run.diagnosticAlarms]));
      const planningById=new Map(state.runs.map(run=>[run.id,run.planningModuleReceipts]));
      const liveById=new Map(state.runs.map(run=>[run.id,run.skillLoadReceipts]));
      for(const run of runs){
        run.diagnosticAlarms=latestDiagnosticAlarms(alarmById.get(run.id),run.diagnosticAlarms);
        const live=liveById.get(run.id);
        if(live?.length)run.skillLoadReceipts=mergeChatSkillLoadReceipts(live,run.skillLoadReceipts);
        const livePlanning=planningById.get(run.id);
        if(livePlanning?.length)run.planningModuleReceipts=mergeChatPlanningModuleReceipts(run,livePlanning,run.planningModuleReceipts);
      }
    }
    state.messageLimits=messageLimitsAfterRefresh(state.runs,runs,state.messageLimits);
    state.runs=runs;state.lastLoadedAt=Date.now();
    if(refresh)void goalControls.refresh();
    restoreExecution(id,runs);syncContext({select:!refresh,reconcile:refresh});refreshChoices();
    render({preserve:refresh});
    // Resolve names for stored attachment IDs without blocking the transcript.
    if(runs.some(run=>Array.isArray(run.attachmentIds)&&run.attachmentIds.length)) {
      void attachmentsUI.refresh().then(()=>{
        if(state.active&&!state.destroyed&&state.dataController===controller&&!controller.signal.aborted)
          render({preserve:true});
      }).catch(()=>{});
    }
    hint(runs.length?'Enter to send · Shift+Enter for a new line':'No saved response is available to continue. Try opening this conversation again.');
    try { localStorage.setItem('blackice.next.selected',id); } catch {}
    if(!state.markdown) void loadMarkdown();
  }
  function showNew({focus=true}={}) {
    if(managementLocksReads())return;
    state.generation++;state.dataController?.abort();state.loading=false;state.loadError=false;
    clearTimeout(state.liveTimer);state.liveTimer=null;state.stream.length=0;
    state.selected=null;state.runs=[];state.count=12;state.messageLimits.clear();visuals.cancel();chatAnalysis.cancel();
    contextControls.select('new',runtimeStatus.runtimeSettings?.defaultContext);
    choose('new');restoreExecution('new');refreshChoices();attachmentsUI.refreshEditability();
    paintIntroduction(view);indexPaint();updateHead();
    if(focus)view.input.focus({preventScroll:true});
    try {localStorage.removeItem('blackice.next.selected');}catch{}
    hint('Enter to send · Shift+Enter for a new line');
  }
  async function runAction(kind,id) {
    if(state.pending||state.managing||contextControls.isCompacting()||!state.active)return;
    state.pending=true;updateHead();hint(kind==='retry'?'Starting retry…':'Requesting Stop…');
    try {
      const suffix=kind==='retry'?'retry':'cancel';
      const saved=state.runs.find(run=>run.id===id);
      if(kind==='retry'&&!saved)throw Error('The saved response is unavailable. Reopen it before retrying.');
      const payload=kind==='retry'?{context:{...conversationContext([saved]).context,autoCompact:true}}:{};
      await api('/api/runs/'+encodeURIComponent(id)+'/'+suffix,'POST',payload);
      notify(kind==='retry'?'Retry started.':'Stop requested.');
      await open(state.selected,{refresh:true});
    }catch(error){showError(error);}finally{state.pending=false;updateHead();}
  }
  async function send({goal,taskOverride,consumeDraft=true}={}) {
    if(state.pending||state.managing||contextControls.isCompacting()||state.attachmentsPending||selectedBucket()!=='active')return;
    if(state.selected&&(state.loading||!state.runs.length)){
      if(state.loading)hint('This conversation is still loading. Your draft is unchanged.');
      else showError('The saved conversation is unavailable. Retry opening it before sending; your draft is unchanged.');
      return;
    }
    const rawTask=String(taskOverride??view.input.value).trim();if(!rawTask)return;
    const task=rawTask;
    if(!goal){
      let command;
      try{command=parseGoalCommand(task);}catch(error){showError(error);return;}
      if(command){
        const owner=state.inputOwner,revision=state.inputRevision;
        try{const result=await goalControls.command(command);if(result)consumeInput(owner,revision);return result;}
        catch(error){showError(error);notify(error.message,true);return;}
      }
    }
    const next=replyState(state.runs);
    if(running(next.run)&&!next.canSend){hint('Waiting for the agent to open or finish. Your draft is saved here.');return;}
    const submittedOwner=state.inputOwner,submittedRevision=state.inputRevision,submittedContextOwner=root();
    state.pending=true;updateHead();hint('Sending your message…');
    const previous=state.selected,current=state.runs,submittedFolder=newFolderId;
    const submittedEffort=currentEffort(),submittedTier=currentServiceTier();
    try {
      let status=getStatus?.();
      if(!status?.cwd)status=await api('/api/status');
      const submittedModel=modelSelections.read(submittedContextOwner,current),active=replyState(current).active;
      const selectedOptions={...state.options,effort:submittedEffort.effort,serviceTier:submittedTier.serviceTier};
      const options=active?normalizeChatOptions(selectedOptions):validateChatOptions(status||{},selectedOptions);
      const context=active?undefined:contextControls.read();
      const submittedContextRevision=contextControls.revision;
      const result=await submitChat({api,runs:current,task,analysis:active?undefined:analysisDrafts.has(submittedContextOwner)?analysisDrafts.get(submittedContextOwner)==='on':(current.length?undefined:false),elicitation:active?undefined:elicitationDrafts.has(submittedContextOwner)?normalizeElicitation(elicitationDrafts.get(submittedContextOwner)):(current.length?undefined:'off'),model:previous&&!submittedModel.explicit?undefined:options.model,
        effort:chatEffortRequest(submittedEffort,status,options.model),serviceTier:chatServiceTierRequest(submittedTier,options.serviceTier),context,goal,pastChats:active?undefined:pastChatsDrafts.get(submittedContextOwner),
        debugTrace:active?undefined:current.length?selectedDebugTrace(submittedContextOwner,current):debugTraceDrafts.get(submittedContextOwner),
        planningMode:options.planningMode,planningExecutionMode:options.planningExecutionMode,attachmentIds:[...(state.attachmentIds.get(root())||[])],
        cwd:(()=>{try{return localStorage.getItem('blackice.next.cwd')||status?.cwd||'';}catch{return status?.cwd||'';}})()});
      const unchanged=consumeDraft&&state.inputOwner===submittedOwner&&state.inputRevision===submittedRevision;
      if(unchanged)consumeInput(submittedOwner,submittedRevision);
      else saveDraft();
      state.attachmentIds.set(root(),[]);persistAttachments();attachmentsUI.reset({cancelPending:false});
      if(result.mode==='direction') {
        hint(result.receipt.delivery==='rejected'?'Direction saved; live delivery was rejected.':result.receipt.delivery==='uncertain'?'Direction saved; live delivery is uncertain.':(result.receipt.queued===true||result.receipt.delivery==='queued')?'Direction queued.':'Direction delivered.');
      } else if(result.run?.id) {
        modelSelections.consume(submittedModel);
        effortSelections.consume(submittedEffort);
        tierSelections.consume(submittedTier);
        pastChatsDrafts.delete(submittedContextOwner);analysisDrafts.delete(submittedContextOwner);elicitationDrafts.delete(submittedContextOwner);debugTraceDrafts.delete(submittedContextOwner);
        const run=result.run;
        if(context!==undefined)contextControls.commit(submittedContextOwner,context,submittedContextRevision);
        const item=previous ? {...previous,runId:run.id,latestRunId:run.id}
          : {id:run.taskId||run.id,taskId:run.taskId||run.id,runId:run.id,title:task,updatedAt:new Date().toISOString(),status:run.status};
        if(!previous&&!unchanged&&state.inputOwner===submittedOwner){state.drafts.set(rootId(item),view.input.value);state.drafts.set(submittedOwner,'');state.inputOwner=rootId(item);saveDraft();}
        if(state.bucket!=='active'){state.bucket='active';view.bucket.value='active';state.list=[];state.selection.clear();state.selecting=false;}
        let placementError=null;
        if(!previous){try{const placed=await placeNewConversation(api,rootId(item),submittedFolder);folderUI.accept(placed.folderOrganization);item.folderId=submittedFolder;item.folderSource='manual';}catch(error){placementError=error;}}
        item.state='active';state.list=summaries([item,...state.list.filter(entry=>rootId(entry)!==rootId(item))]);
        state.pending=false;
        if(state.active)await open(item);
        else{state.selected=item;state.runs=[];state.loadError=false;try{localStorage.setItem('blackice.next.selected',rootId(item));}catch{}}
        if(placementError){hint('Message sent, but folder placement failed: '+placementError.message+' Use Move to folder; do not resend.');notify('Message sent; folder placement needs attention.',true);}
        else hint('Message sent. BLACKICE is working.');
      }else hint('Message accepted. Open the saved conversation to inspect the result.');
      void loadList();
      return result;
    } catch(error) {showError(error);notify(error.message,true);}
    finally {state.pending=false;updateHead();}
  }
  function paintLive() {
    state.liveTimer=null;
    if (!state.active || !state.stream.length) {state.stream.length=0;return;}
    const append=state.stream.join('');state.stream.length=0;
    const latest=state.runs.at(-1);
    if(!latest)return;
    const marker=[...view.timeline.querySelectorAll('[data-live-output]')].find(node=>node.dataset.liveOutput===latest.id);
    if(!marker)return;
    // Raw deltas can be interim planning text. Keep their transient preview
    // small; the accepted message event renders the complete chat response and
    // retains interim messages in Details, without promoting them to answers.
    // The raw token preview changes about twelve times a second. As an atomic live region it makes
    // assistive technology re-read up to 2,000 characters on every tick and can stall the page.
    if(marker.dataset.streaming!=='true'){marker.dataset.streaming='true';marker.dataset.streamPreview='';marker.classList?.add('next-chat-live-stream');marker.setAttribute('aria-live','off');marker.removeAttribute('aria-atomic');}
    marker.dataset.streamPreview=(marker.dataset.streamPreview+append).slice(-2000);
    marker.textContent=marker.dataset.streamPreview;
    marker.scrollTop=marker.scrollHeight;
    const atBottom=view.scroll.scrollHeight-view.scroll.scrollTop-view.scroll.clientHeight<140;
    if(atBottom)view.scroll.scrollTop=view.scroll.scrollHeight;
  }
  function queueLive(chunk) {
    if(!chunk || typeof chunk!=='string')return;
    state.stream.push(chunk);
    if(!state.liveTimer)state.liveTimer=setTimeout(paintLive,85);
  }
  let settleTimer=null;
  function onEvent(event) {
    visuals.onEvent(event);chatAnalysis.onEvent(event);
    promptTemplates.handleEvent(event);
    if(!state.active)return;
    if(goalControls.handleEvent(event))return;
    if(event.type==='connection.reconnected'){
      void loadList();
      if(state.selected)void open(state.selected,{refresh:!state.loadError&&state.runs.length>0});
      return;
    }
    if(event.type==='goal.updated'){
      const {conversationId,goal}=event.data||{};
      state.list=state.list.map(item=>rootId(item)===conversationId?{...item,goal:projectConversationGoal(goal)}:item);
      indexPaint();return;
    }
    if(['conversations.changed','conversations.updated'].includes(event.type)) {
      if(state.bulkSelection)return; // The final read reconciles catalog events during the batch.
      clearTimeout(state.listTimer);state.listTimer=setTimeout(()=>{void loadList();},800);return;
    }
    if(event.type==='runtime.status'){runtimeStatus=event.data||runtimeStatus;if(root()==='new')restoreExecution('new');refreshChoices(runtimeStatus);updateHead();return;}
    if(event.type==='run.updated'){
      const updated=event.data?.run||event.data;
      const item=state.list.find(item=>lastRunId(item)===event.runId);
      if(item&&updated?.id===event.runId&&(item.status!==updated.status||item.settled!==updated.settled)){
        item.status=updated.status;item.settled=updated.settled;
        if(listFlight)void loadList();
        indexPaint();
      }
      if(lastRunId(state.selected)===event.runId&&updated?.id===event.runId)state.selected={...state.selected,status:updated.status,settled:updated.settled};
    }
    if(!event.runId || !state.runs.some(run=>run.id===event.runId))return;
    const data=event.data || {};
    const currentRun=state.runs.find(run=>run.id===event.runId);
    if(event.type==='diagnostic.alarm'){
      currentRun.diagnosticAlarms=latestDiagnosticAlarms(currentRun.diagnosticAlarms,data);
      return;
    }
    if(applyChatSkillLoadEvent(currentRun,event)||applyChatPlanningModuleEvent(currentRun,event)){render({preserve:true});return;}
    if(event.type==='agent.event'&&data.type==='thread'&&concreteChatModel(data.model)){
      const node=currentRun.nodes?.[event.nodeId];if(node)node.resolvedModel=data.model;
      refreshChoices();
    }
    if(event.type==='agent.event'&&data.type==='context'&&data.context){
      const node=currentRun.nodes?.[event.nodeId];
      if(node)node.contextStatus=contextStatistics(data.context);
      updateHead();
    }
    if(event.type==='agent.event'&&data.type==='reasoning.trace'){
      const node=currentRun.nodes?.[event.nodeId];
      if(node){
        if(typeof data.rawThoughtsDelta==='string'&&data.rawThoughtsDelta)node.rawThoughts=(node.rawThoughts||'')+data.rawThoughtsDelta;
        else if(typeof data.rawThoughts==='string'&&data.rawThoughts)node.rawThoughts=data.rawThoughts;
        if(data.wireAudit&&typeof data.wireAudit==='object')node.wireAudit=data.wireAudit;
        if(Array.isArray(data.injectedSystemInstructions)&&data.injectedSystemInstructions.length)node.injectedSystemInstructions=data.injectedSystemInstructions;
        render({preserve:true});
      }
    }
    if(event.type==='node.updated'){
      const node=currentRun.nodes?.[event.nodeId],updated=data.node||data.state||data;
      if(node){
        // A node can finish or open for direction before the next run snapshot.
        for(const field of ['status','runtimePhase','threadId','turnId','rawThoughts','wireAudit','injectedSystemInstructions'])if(Object.hasOwn(updated,field))node[field]=updated[field];
        if(updated.contextStatus)node.contextStatus=contextStatistics(updated.contextStatus);
        if(updated.lastCompaction)node.lastCompaction=compactionStatistics(updated.lastCompaction);
        if(concreteChatModel(updated.resolvedModel))node.resolvedModel=updated.resolvedModel;
      }
      refreshChoices();updateHead();
    }
    const nextOrder=()=>{
      const previous=currentRun.timelineOrder??Math.max(0,...(currentRun.planningActivity||[]).map(row=>row.order||0),currentRun.precomputedMessages?.at(-1)?.order||0);
      currentRun.timelineOrder=previous+1;return currentRun.timelineOrder;
    };
    if(event.type==='agent.event' && data.type==='task.state' && data.state){
      const current=currentRun;
      if(current && Number(data.state.revision)>Number(current.taskState?.revision||0)){
        current.planningActivity=mergePlanningActivity(current.planningActivity,
          planningActivityForEvent(current.id,event,current.taskState,nextOrder()));
        current.taskState=data.state;
        render({preserve:true});
      }
    }
    if(event.type==='agent.event' && data.type==='shadowdancer.step'){
      const additions=planningActivityForEvent(currentRun.id,event,null,nextOrder());
      if(additions.length){currentRun.planningActivity=mergePlanningActivity(currentRun.planningActivity,additions);render({preserve:true});}
    }
    if(event.type==='agent.event' && data.type==='planning.reassessment'){
      if(data.module==='modular-outcome'){currentRun.outcomeRecoveryByNode||={};currentRun.outcomeRecoveryByNode[event.nodeId||'agent']=data.status;}
      currentRun.planningActivity=mergePlanningActivity(currentRun.planningActivity,
        planningActivityForEvent(currentRun.id,event,null,nextOrder()));
      render({preserve:true});
    }
    if(event.type==='agent.event' && data.type==='item' && data.stage==='started' && data.item?.type==='agentMessage'){
      const additions=planningActivityForEvent(currentRun.id,event,currentRun.taskState,nextOrder());
      if(additions.length){currentRun.planningActivity=mergePlanningActivity(currentRun.planningActivity,additions);render({preserve:true});}
    }
    if(event.type==='agent.event' && data.type==='steer' && data.accepted!==false && typeof data.text==='string' && data.text.trim()){
      const order=nextOrder(), nodeId=event.nodeId||'agent', id='direction:'+nodeId+':'+(event.at||order)+':'+data.text;
      const messages=currentRun.precomputedMessages ||= [];
      if(!messages.some(message=>message.id===id))messages.push({id,nodeId,role:'user',text:data.text,direction:true,delivery:data.delivery,at:event.at,order});
      render({preserve:true});
    }
    if(event.type==='agent.event' && data.type==='message' && typeof data.text==='string' && data.text.trim()){
      const current=state.runs.find(run=>run.id===event.runId);
      if(current){
        // Completion replaces its transient stream. A queued paint must not
        // append the same accepted answer again below its transcript section.
        if(current===state.runs.at(-1)){state.stream.length=0;clearTimeout(state.liveTimer);state.liveTimer=null;}
        const messages=current.precomputedMessages ||= [];
        const id=(event.nodeId||'agent')+':'+(data.itemId||('live-'+data.text.length+'-'+data.text.slice(0,24)));
        if(!messages.some(message=>message.id===id))
          messages.push({id,nodeId:event.nodeId||'agent',role:'assistant',text:data.text,
            phase:data.phase,provisional:data.provisional===true,at:event.at,order:nextOrder()});
        render({preserve:true});
      }
    }
    if(data.type==='delta'&&typeof data.delta==='string'&&event.runId===state.runs.at(-1)?.id)queueLive(data.delta);
    if(event.type==='run.updated') {
      const updated=data.run||data;
      if(updated?.id===event.runId) {
        const i=state.runs.findIndex(run=>run.id===event.runId);
        if(i>=0) {
          const old=state.runs[i];state.runs[i]=mergeChatRunUpdate(old,updated);
          if(updated.status==='failed'||JSON.stringify(state.runs[i].planningModuleReceipts)!==JSON.stringify(old.planningModuleReceipts)||(state.runs[i].skillLoadReceipts?.length||0)>(old.skillLoadReceipts?.length||0))render({preserve:true});
          refreshChoices();
          if(!running(updated)&&running(old)) {
            clearTimeout(settleTimer);
            settleTimer=setTimeout(()=>{if(state.active&&state.selected)void open(state.selected,{refresh:true});},220);
          }
          updateHead();
        }
      }
    }
    if(event.type==='node.updated'&&data.status==='completed') {
      clearTimeout(settleTimer);
      settleTimer=setTimeout(()=>{if(state.active&&state.selected)void open(state.selected,{refresh:true});},650);
    }
  }
  for(const [element,key] of [[view.model,'model'],[view.effort,'effort'],
    [view.tier,'serviceTier'],[view.executionMode,'planningExecutionMode']])element?.addEventListener('change',()=>{
      if(key==='model'){
        if(state.pending){refreshChoices(runtimeStatus);return;}
        try{
          const selection=modelContextSelection(modelChoices,element.value);
          state.options.model=modelSelections.choose(root(),selection.model,runtimeStatus);
          if(selection.contextPreset)contextControls.selectPreset(selection.contextPreset);
        }catch(error){refreshChoices();showError(error);return;}
      }else if(key==='effort'||key==='serviceTier'){
        const selections=key==='effort'?effortSelections:tierSelections;
        if(element.value==='inherit')selections.clear(root());
        else selections.choose(root(),element.value);
      }else state.options[key]=element.value;
      refreshChoices();persistOptions();
    });
  enableAutomatic.addEventListener('click',()=>{
    if(state.destroyed||!state.active||state.selected||root()!=='new'||selectedBucket()!=='active'||state.pending||state.managing||state.loading||state.attachmentsPending||contextControls.isCompacting()||state.options.planningExecutionMode!=='plan_only')return;
    newPlanningExecutionMode='automatic';state.options.planningExecutionMode='automatic';
    persistOptions();refreshChoices();updateHead();
    hint('Automatic enabled for this new draft. Send to start work.');
  });
  view.openPlan.addEventListener('click',()=>{const cycle=state.runs.at(-1)?.responseCycle;if(cycle?.requestId)onNavigate?.('planning',{requestId:cycle.requestId,nodeId:cycle.planRef?.nodeId});});
  function startNew(folderId=null){if(state.pending||state.managing||contextControls.isCompacting())return;newFolderId=folderId;try{if(folderId)localStorage.setItem('blackice.next.newChatFolder',folderId);else localStorage.removeItem('blackice.next.newChatFolder');}catch{}const changed=state.bucket!=='active';state.bucket='active';view.bucket.value='active';state.selection.clear();state.selecting=false;if(changed){state.list=[];state.indexLimit=CHAT_INDEX_BATCH;}showNew();if(changed)void loadList();}
  view.newButton.addEventListener('click',()=>startNew(null));
  view.browser.addEventListener('click',async()=>{
    if (browserLaunching || !state.selected || selectedBucket() !== 'active') return;
    const open = globalThis.window?.relayDesktop?.browserConversation;
    if (typeof open !== 'function') return showError('The native conversation browser is unavailable in this window.');
    const conversationId = root();
    browserLaunching = true; updateHead();
    try { await open({ action: 'open', conversationId }); }
    catch (error) { showError(error); }
    finally { browserLaunching = false; updateHead(); }
  });
  view.closeChat.addEventListener('click',()=>startNew(null));
  view.cwdButton?.addEventListener('click',async()=>{
    const picker=globalThis.window?.relayDesktop?.pickFolder;
    let current='';
    try{current=localStorage.getItem('blackice.next.cwd')||runtimeStatus?.cwd||'';}catch{}
    let chosen='';
    try{
      if(typeof picker==='function')chosen=await picker()||'';
      else if(typeof window.prompt==='function')chosen=(window.prompt('Working folder path',current)||'').trim();
      else return;
      if(!chosen)return;
      const {cwd}=await api('/api/runtime/working-folder','POST',{cwd:chosen});
      try{localStorage.setItem('blackice.next.cwd',cwd);}catch{}
      if(runtimeStatus)runtimeStatus={...runtimeStatus,cwd};
      updateHead();
      notify('Working folder updated: '+cwd);
    }catch(error){notify(error.message,true);}
  });
  // Search the full lightweight catalog after typing settles, but paint only
  // a bounded batch. A keystroke never synchronously rebuilds the sidebar.
  let searchTimer=null;
  view.search.addEventListener('input',()=>{
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>{searchTimer=null;indexPaint();},95);
  });
  view.bucket.addEventListener('change',()=>{
    if(managementLocksReads()||state.pending){view.bucket.value=state.bucket;return;}
    state.selecting=false;state.selection.clear();if(!state.archiveSelection)managementMessage('');closeTrash();
    state.bucket=view.bucket.value;state.list=[];state.indexLimit=CHAT_INDEX_BATCH;
      state.generation++;showNew({focus:false});void loadList();
  });
  view.analysis.addEventListener('change',()=>{if(!view.analysis.disabled)analysisDrafts.set(root(),view.analysis.value);});
  view.elicitation.addEventListener('change',()=>{if(!view.elicitation.disabled)elicitationDrafts.set(root(),view.elicitation.value);});
  view.pastChats.addEventListener('change',()=>{if(!view.pastChats.disabled)pastChatsDrafts.set(root(),view.pastChats.value);});
  view.debugTrace.addEventListener('change',()=>{if(!view.debugTrace.disabled)debugTraceDrafts.set(root(),view.debugTrace.value==='on');});
  view.form.addEventListener('submit',event=>{event.preventDefault();void send();});
  view.input.addEventListener('keydown',event=>{
    if(event.isComposing)return;
    if(event.key==='Enter'&&!event.shiftKey&&!event.ctrlKey&&!event.altKey&&!event.isComposing) {
      event.preventDefault();void send();
    }
  });
  view.input.addEventListener('input',()=>{state.inputRevision++;resize();scheduleDraft();updateHead();});
  view.list.addEventListener('click',event=>{for(const menu of view.list.querySelectorAll('.next-conversation-actions[open]'))if(!menu.contains(event.target))menu.open=false;});
  view.list.addEventListener('toggle',event=>{if(event.target.matches?.('.next-conversation-actions[open]'))event.target.querySelector('.next-conversation-menu')?.scrollIntoView({block:'nearest'});},true);
  view.list.addEventListener('keydown',event=>{
    if(event.key==='Escape'){for(const menu of view.list.querySelectorAll('.next-conversation-actions[open]')){menu.open=false;menu.querySelector('summary')?.focus();}return;}
    const row=event.target.closest?.('.next-conversation-row'),button=row?.querySelector('.next-conversation');
    if(!button||state.pending||state.managing)return;
    if(event.key==='F2'){event.preventDefault();const item=state.list.find(item=>rootId(item)===button.dataset.conversation);if(item)startRename(item);}
    if(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey){const menu=row.querySelector('.next-conversation-actions');if(menu){event.preventDefault();menu.open=true;menu.querySelector('button')?.focus();}}
  });
  view.list.addEventListener('contextmenu',event=>{
    const row=event.target.closest?.('.next-conversation-row'),menu=row?.querySelector('.next-conversation-actions');
    if(menu&&!state.pending&&!state.managing){event.preventDefault();for(const other of view.list.querySelectorAll('.next-conversation-actions[open]'))other.open=false;menu.open=true;menu.querySelector('button')?.focus();}
  });
  view.archive.addEventListener('click',()=>{if(state.selected)void requestManagement(selectedBucket()==='active'?'archive':'restore',selectionFor(state.selected));});
  view.trash.addEventListener('click',()=>{if(state.selected)void requestManagement('delete',selectionFor(state.selected));});
  view.rename.addEventListener('click',()=>{if(state.selected)startRename(state.selected);});
  view.stop.addEventListener('click',()=>{const target=state.runs.findLast(running);if(target)void runAction('stop',target.id);});
  view.mobileClose.addEventListener('click',()=>{view.shell.dataset.showList='false';view.mobileList.setAttribute('aria-expanded','false');view.mobileList.focus();});
  view.mobileList.addEventListener('click',()=>{view.shell.dataset.showList=view.shell.dataset.showList==='true'?'false':'true';view.mobileList.setAttribute('aria-expanded',view.shell.dataset.showList);});
  let findMatches=[],findIndex=-1;
  const paintFindMatches=({scroll=false}={})=>{
    const query=(view.findInput?.value||'').trim().toLowerCase();
    findMatches=query?state.runs.filter(run=>{
      const req=displayChatRequest(run)?.toLowerCase()||'';
      if(req.includes(query))return true;
      const msgs=Array.isArray(run.precomputedMessages)?run.precomputedMessages:messagesOfRun(run);
      return msgs.some(m=>String(m?.text||'').toLowerCase().includes(query));
    }).map(run=>run.id):[];
    if(!findMatches.length)findIndex=-1;
    else if(findIndex<0||findIndex>=findMatches.length)findIndex=findMatches.length-1;
    const currentId=findIndex>=0?findMatches[findIndex]:null;
    if(scroll&&currentId){
      const idx=state.runs.findIndex(run=>run.id===currentId);
      const needed=idx>=0?state.runs.length-idx:0;
      if(needed>state.count){state.count=needed;render({preserve:true});}
    }
    const matched=new Set(findMatches);
    for(const section of view.timeline.querySelectorAll('.next-chat-turn')){
      const id=section.dataset.runId;
      if(matched.has(id))section.dataset.searchMatch='true';else delete section.dataset.searchMatch;
      if(currentId&&id===currentId){section.dataset.searchCurrent='true';if(scroll)section.scrollIntoView?.({block:'center'});}
      else delete section.dataset.searchCurrent;
    }
    if(view.findStatus)view.findStatus.textContent=query?(findMatches.length?(findIndex+1)+' of '+findMatches.length+(findMatches.length===1?' turn':' turns'):'No matches'):'';
    if(view.findPrev)view.findPrev.disabled=!findMatches.length;
    if(view.findNext)view.findNext.disabled=!findMatches.length;
  };
  const openFind=()=>{if(!view.findBar)return;view.findBar.hidden=false;paintFindMatches();view.findInput?.focus();view.findInput?.select?.();};
  const closeFind=()=>{if(!view.findBar)return;view.findBar.hidden=true;if(view.findInput)view.findInput.value='';paintFindMatches();};
  const stepFind=delta=>{if(!findMatches.length)return;findIndex=(findIndex+delta+findMatches.length)%findMatches.length;paintFindMatches({scroll:true});};
  view.findToggle?.addEventListener('click',()=>{if(view.findBar?.hidden)openFind();else closeFind();});
  view.findClose?.addEventListener('click',closeFind);
  view.findPrev?.addEventListener('click',()=>stepFind(-1));
  view.findNext?.addEventListener('click',()=>stepFind(1));
  view.findInput?.addEventListener('input',()=>{findIndex=-1;paintFindMatches({scroll:true});});
  view.findInput?.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();closeFind();view.input?.focus();return;}
    if(event.key==='Enter'){event.preventDefault();stepFind(event.shiftKey?-1:1);}
  });
  const onChatKeydown=event=>{
    if(!state.active||state.destroyed)return;
    if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='f'){
      if(view.shell.ownerDocument.querySelector('dialog[open]'))return;
      event.preventDefault();openFind();
    }
  };
  view.shell.ownerDocument.addEventListener('keydown',onChatKeydown);
  return {
    enter() {
      if(state.active||state.destroyed)return;
      state.active=true;
      state.unsubscribe=events.subscribe(onEvent);
      restoreExecution(root(),state.runs);
      refreshChoices();
      view.bucket.value=state.bucket;attachmentsUI.refreshEditability();
      promptTemplates.enter();
      if(state.selected){
        if(!state.runs.length||state.runs.some(running)||Date.now()-state.lastLoadedAt>30000)void open(state.selected,{refresh:!state.loadError&&state.runs.length>0});
        void loadList();
      }
      else void loadList({initialize:true});
      updateHead();
    },
    leave() {

      promptTemplates.leave();
      goalControls.close();
      modelPicker.close({restoreFocus:false});
      state.active=false;turnReceiptsInspector.refresh(null);actionOutline.refresh(null);folderUI.stop();state.generation++;state.listRead++;state.unsubscribe?.();state.unsubscribe=null;
      listRequested=false;listInitialize=null;listController?.abort();
      closeTrash();if(view.renameDialog.open){view.renameDialog.close();if(!state.managing)renameTarget=null;}
      state.dataController?.abort();state.loading=false;artifacts.cancel();visuals.cancel();chatAnalysis.cancel();
      clearTimeout(state.listTimer);clearTimeout(state.liveTimer);clearTimeout(settleTimer);
      clearTimeout(searchTimer);searchTimer=null;
      clearTimeout(draftTimer);saveDraft();
      state.stream.length=0;
    },
    updateStatus(status) {if(status&&typeof status==='object'&&!Array.isArray(status)){runtimeStatus=status;if(root()==='new')restoreExecution('new');promptTemplates.updateStatus(status);refreshChoices(status);updateHead();}},
    startWithDraft(text,{analysis}={}){
      // A page handed over from the Browser: a fresh chat with the message box filled in, never sent for the user.
      if(typeof text!=='string'||!text||state.pending||state.managing)return;
      startNew(null);if(analysis===true)analysisDrafts.set(root(),'on');view.input.value=text.slice(0,20000);state.inputRevision++;resize();saveDraft();updateHead();view.input.focus();
    },
    openConversationId(id){if(!id)return;const item=state.list.find(row=>rootId(row)===id||lastRunId(row)===id)||{id,runId:id,title:'Conversation'};void open(item);},
    getState() {return {active:state.active,selected:root(),runCount:state.runs.length,listing:state.list.length,selectionCount:state.selection.size,managing:state.managing};},
    destroy(){this.leave();view.shell.ownerDocument.removeEventListener('keydown',onChatKeydown);state.destroyed=true;folderUI.destroy();goalControls.destroy();contextControls.destroy();activityInspector.destroy();turnReceiptsInspector.destroy();actionOutline.destroy();modelPicker.destroy();reader.close();artifacts.destroy();visuals.destroy();chatAnalysis.destroy();attachmentsUI.destroy();promptTemplates.destroy();mount.innerHTML='';}
  };
}
