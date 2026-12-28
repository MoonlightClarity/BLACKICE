const TREE_ICONS={"folder":"M3 7h7l2 2h9v11H3z M3 7V4h6l2 3","folderPlus":"M3 7h7l2 2h9v11H3z M3 7V4h6l2 3 M12 12v6 M9 15h6","plus":"M12 5v14 M5 12h14","check":"M5 12l4 4L19 6","close":"M6 6l12 12 M18 6 6 18","archive":"M3 5h18v4H3z M5 9v11h14V9 M9 13h6","restore":"M4 10a8 8 0 1 1 1 9 M4 4v6h6","trash":"M4 7h16 M9 7V4h6v3 M7 7l1 13h8l1-13"};
const treeSvg=name=>'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true" focusable="false"><path d="'+TREE_ICONS[name]+'"/></svg>';
import { bindChatSvgPreviews, bindChatCodeBlocks } from './svg-previews.mjs';
import { writeClipboard } from '../../clipboard.mjs';
import { text, formatDate } from '../core/dom.mjs';
import { runText, displayChatRequest, messagesOfRun, chatResponseState, windowedRuns, windowedMessages, CHAT_MESSAGE_BATCH, rootId, lastRunId, running, CHAT_INDEX_BATCH, conversationIndexWindow, conversationGoalStatus, projectSkillLoadReceipts, projectPlanningModuleReceipts } from './model.mjs';
import { chatOptionChoices } from './options-model.mjs';
import { modelContextChoices } from './model-context-options.mjs';
import { createRegisteredArtifactResolver } from '../../conversation-model.mjs';
import { chatToolFailure,projectToolFailureHistory } from './tool-failure.mjs';
import { taskPlanView } from '../../task-plan-model.mjs';
import { chatDisplayPhases, chatWorkSummary, chatProgressPreview, chatOutlineStatusLabel } from './planning-timeline.mjs';
import { GOAL_OBJECTIVE_LIMIT, GOAL_CRITERION_LIMIT, GOAL_CRITERIA_TOTAL_LIMIT } from './goals.mjs';

export const GOAL_DIALOG_HTML='<dialog id="next-chat-goal-dialog" class="next-chat-management-dialog next-chat-goal-dialog" aria-labelledby="next-chat-goal-title"><form id="next-chat-goal-form"><h2 id="next-chat-goal-title">Create Goal</h2><p>Goal Mode tracks one explicit objective and its completion evidence.</p><p id="next-chat-goal-context" class="next-chat-goal-context" hidden></p><label class="next-label">Objective<textarea id="next-chat-goal-input" class="next-field" rows="4" maxlength="'+GOAL_OBJECTIVE_LIMIT+'" required placeholder="Describe what you want BLACKICE to accomplish."></textarea></label><label class="next-label">Done when… (optional)<textarea id="next-chat-goal-criteria-input" class="next-field" rows="3" maxlength="'+GOAL_CRITERIA_TOTAL_LIMIT+'" aria-describedby="next-chat-goal-criteria-help" placeholder="For example: Compare the leading options and save a recommendation with sources."></textarea></label><p id="next-chat-goal-criteria-help" class="next-help">One completion criterion per line, up to '+GOAL_CRITERION_LIMIT.toLocaleString('en-US')+' characters each and '+GOAL_CRITERIA_TOTAL_LIMIT.toLocaleString('en-US')+' characters in total. These add to your objective. Leave empty to let the agent judge the scope and explain why the work is sufficient.</p><label class="next-label">When to finish<select id="next-chat-goal-completion-mode" class="next-field" aria-describedby="next-chat-goal-completion-help"><option value="objective">Finish when the objective and criteria are met</option><option value="manual">Keep working until I stop it or a limit is reached</option></select></label><p id="next-chat-goal-completion-help" class="next-help">Limits stop work without marking the goal complete.</p><label class="next-label">Turn limit (optional)<input id="next-chat-goal-limit" class="next-field" type="number" min="1" step="1" inputmode="numeric" placeholder="No limit"></label><label class="next-label">Stop at computer-local time (optional)<input id="next-chat-goal-deadline-input" class="next-field" type="datetime-local" step="1"></label><p class="next-help">A phrase such as until 6 AM EST also establishes an automatic stop. EST is fixed UTC-05:00; Eastern follows daylight saving time. Saved deadlines do not reset on Resume.</p><p class="next-help">Goal Mode is optional. Turning it off retains the saved goal and progress.</p><p id="next-chat-goal-error" role="alert" hidden></p><div class="next-chat-dialog-actions"><button id="next-chat-goal-cancel" type="button">Cancel</button><button id="next-chat-goal-save" type="submit" class="next-primary">Save Goal</button></div></form></dialog>';

// A failed run should show the diagnostic it actually saved, regardless of
// provider, model, tool or failure code. Keep the message as plain text.
export function chatRunError(run) {
  if (!run) return null;
  const failedNodes=Object.values(run.nodes||{}).filter(node=>node?.status==='failed');
  if(run.status!=='failed'&&!run.error&&!failedNodes.length) return null;
  const sources=[run.error,...failedNodes.map(node=>node.error)];
  const raw=sources.find(value=>typeof value==='string'&&value.trim()||typeof value?.message==='string'&&value.message.trim());
  const message=(typeof raw==='string'?raw:raw?.message)?.trim()||'This operation failed without a recorded error message.';
  const codes=[run.errorCode,...failedNodes.map(node=>node.errorCode),typeof raw==='object'?raw?.code:null];
  const code=codes.find(value=>typeof value==='string'&&value.trim()||Number.isFinite(value));
  return {message,code:code==null?null:String(code)};
}

export function createChatFrame(mount) {
  mount.innerHTML = [
    '<div class="next-chat" id="next-chat"><aside class="next-chat-sidebar">',
    '<div class="next-sidebar-head"><div class="next-sidebar-row"><strong>Chats</strong><button id="next-chat-mobile-close" type="button" aria-label="Close conversations and folders">Close</button><button id="next-chat-archive-all" type="button" title="Archive all active chats across all folders">Archive all</button><button id="next-chat-empty-trash" type="button" hidden title="Permanently delete all chats in Trash from disk">Empty Trash</button><button id="next-chat-new" type="button">+ New</button></div>',
    '<input class="next-field next-sidebar-search" type="search" id="next-chat-search" placeholder="Search" aria-label="Find a conversation">',
    '<div class="next-sidebar-views"><select class="next-field next-sidebar-filter" id="next-chat-bucket" aria-label="Conversation view">',
    '<option value="active">Active</option><option value="archived">Archive</option><option value="deleted">Trash</option></select><button id="next-chat-select" type="button" aria-controls="next-chat-bulk" aria-expanded="false">Multi-select</button></div>',
    '<div class="next-chat-folder-picker"><button id="next-chat-folder-new" type="button" aria-label="New top-level folder" title="New top-level folder">'+treeSvg('folderPlus')+'</button></div>',
    '',
    '<p id="next-chat-folder-status" class="next-chat-folder-status" role="status" hidden></p><button id="next-chat-folder-undo" type="button" hidden>Undo last move</button>',
    '<section id="next-chat-bulk" class="next-chat-bulk" aria-label="Selected conversations" hidden>',
    '<div class="next-chat-bulk-heading"><span id="next-chat-bulk-count" role="status">0 selected</span><button id="next-chat-bulk-cancel" type="button">Cancel</button></div>',
    '<div class="next-chat-bulk-actions"><button id="next-chat-bulk-all" type="button">Select visible</button>',
    '<button id="next-chat-select-all" type="button" title="Select every chat across all folders in this history view, including chats outside your search">Select all</button>',
    '<button id="next-chat-select-except-current" type="button" title="Select every other chat across all folders in this history view, including chats outside your search">Select all except current</button>',
    '<button id="next-chat-select-older-7" type="button" hidden title="Select chats older than 7 days in this view">Older than 7d</button>',
    '<button id="next-chat-select-older-30" type="button" hidden title="Select chats older than 30 days in this view">Older than 30d</button></div>',
    '<div class="next-chat-bulk-actions"><button id="next-chat-bulk-archive" type="button" disabled>Archive</button>',
    '<button id="next-chat-bulk-restore" type="button" hidden disabled>Restore</button>',
    '<button id="next-chat-bulk-delete" type="button" disabled>Move to Trash</button>',
    '<button id="next-chat-bulk-purge" type="button" hidden disabled>Delete permanently</button></div></section>',
    '<p id="next-chat-management-status" class="next-chat-management-status" role="status" hidden></p></div>',
    '<div class="next-conversation-list" id="next-chat-list"></div></aside>',
    '<div class="next-chat-main"><header class="next-chat-head">',
    '<button id="next-chat-mobile-list" type="button" aria-label="Show conversations and folders" aria-expanded="false">Chats</button>',
    '<div class="next-chat-heading"><div class="next-chat-title-row"><strong id="next-chat-title">New conversation</strong><span id="next-chat-length" class="next-chat-length" hidden></span></div><small id="next-chat-subtitle">Local workspace</small></div>',
    '<div class="next-chat-head-actions"><button type="button" id="next-chat-browser" title="Open this conversation’s tabs in Browser" aria-label="Open conversation browser" hidden>Browser</button><button type="button" id="next-chat-find-toggle" title="Search within this conversation (Ctrl+F)">Find</button><button type="button" id="next-chat-reload-ui" title="Reload interface without stopping active Goals">Reload UI</button><button type="button" id="next-chat-rename" hidden>Rename</button>',
    '<button type="button" id="next-chat-close" hidden>Close chat</button>',
    '<button type="button" id="next-chat-archive" hidden>Archive</button>',
    '<button type="button" id="next-chat-delete" hidden>Move to Trash</button>',
    '<details id="next-chat-export" class="next-chat-export" hidden><summary>Export</summary><div>',
    '<a id="next-chat-export-markdown" download>Markdown</a><a id="next-chat-export-json" download>JSON</a></div></details>',
    '<button type="button" id="next-chat-stop" hidden>Stop</button></div></header>',
    '<div id="next-chat-find-bar" class="next-chat-find-bar" hidden><input id="next-chat-find-input" class="next-field" type="search" placeholder="Find in conversation…" aria-label="Find in conversation"><span id="next-chat-find-status" class="next-help" role="status"></span><button type="button" id="next-chat-find-prev" title="Previous match">Prev</button><button type="button" id="next-chat-find-next" title="Next match">Next</button><button type="button" id="next-chat-find-close">Close</button></div>',
    '<div class="next-chat-scroll" id="next-chat-scroll"><div class="next-chat-timeline" id="next-chat-timeline">',
    '<div class="next-chat-intro"><h1>What would you like to work on?</h1><p>BLACKICE can use your local workspace, tools, and connected services. Start a conversation or return to saved work.</p></div>',
    '</div></div><footer class="next-chat-composer-area"><section id="next-chat-cycle-notice" class="next-chat-cycle-notice" hidden><span id="next-chat-cycle-status" role="status"></span><button type="button" id="next-chat-open-plan">Open plan in Planning</button></section><section id="next-chat-goal-card" class="next-chat-goal-card" aria-label="Persistent Goal Mode" hidden><details id="next-chat-goal-details" class="next-chat-goal-details"><summary class="next-chat-goal-heading"><strong>Goal Mode</strong><span id="next-chat-goal-status" class="next-status-pill" role="status"></span><span id="next-chat-goal-deadline-brief" class="next-chat-goal-deadline-brief" hidden></span><span id="next-chat-goal-progress"></span><span class="next-chat-goal-disclosure">Details</span></summary><div class="next-chat-goal-expanded"><p id="next-chat-goal-deadline" class="next-chat-goal-deadline" hidden></p><p id="next-chat-goal-objective" tabindex="0"></p><p id="next-chat-goal-finish-mode"></p><section id="next-chat-goal-criteria-summary" class="next-chat-goal-criteria-summary" hidden><strong>Done when</strong><ul id="next-chat-goal-criteria-list"></ul></section><section id="next-chat-goal-completion-report" class="next-chat-goal-completion-report" hidden><strong>Why the agent marked this complete</strong><p id="next-chat-goal-completion-rationale" hidden></p><ul id="next-chat-goal-completion-proof" hidden></ul></section><p id="next-chat-goal-reason" hidden></p><div class="next-chat-goal-actions"><button id="next-chat-goal-edit" type="button">Edit goal</button><button id="next-chat-goal-pause" type="button" title="Pause current execution and automatic continuation. Saved work and recovery evidence are retained.">Turn off</button><button id="next-chat-goal-resume" type="button" hidden>Turn on</button><button id="next-chat-goal-clear" type="button" title="Remove this goal; keep the conversation">Clear</button></div></div></details></section><form class="next-chat-compose" id="next-chat-form">',
    '<textarea id="next-chat-input" class="next-chat-input" aria-label="Message BLACKICE" placeholder="Message BLACKICE…" rows="2"></textarea>',
    '<div id="next-chat-attachments"></div>',
    '<div class="next-chat-options"><div class="next-chat-model"><span>Model</span><select id="next-chat-model" aria-label="Model"><option value="default">Default</option></select></div>',
    '<label>Reasoning <select id="next-chat-effort"><option value="default">Loading…</option></select></label>',
    '<label>Speed <select id="next-chat-tier"><option value="default">Standard</option></select></label>',
    '<label title="Allow explicit BLACKICE lookups into other saved chats. This does not change the current conversation, browser state, local files, or model-provider memory. Saves when you send.">Search other chats <select id="next-chat-past-chats" aria-label="Search other BLACKICE chats"><option value="off">Off</option><option value="on">On demand</option></select></label>',
    '<label title="Let the model use the Analysis workspace in this conversation. It is slower and costs more, so it is only on when you turn it on. Saves when you send.">Analysis tool <select id="next-chat-analysis" aria-label="Let the model use the Analysis workspace"><option value="off">Off</option><option value="on">On</option></select></label>',
    '<label title="Opt-in adversarial audit for hard programming or cognitive-distortion tasks. Off by default; Crude is a cheaper unfiltered split, RAE adds the full audit toolkit. Saves when you send.">Adversarial audit <select id="next-chat-elicitation" aria-label="Adversarial audit mode"><option value="off">Off</option><option value="crude">Crude</option><option value="rae">RAE</option></select></label>',
    '<details class="next-chat-advanced-diagnostics"><summary>Advanced</summary><label title="Capture an expanded local provider and tool activity trace for the next turn. Export it from Receipts. Private inputs are redacted. Leave Off for ordinary use.">Deep diagnostics <select id="next-chat-debug-trace" aria-label="Capture deep diagnostics for the next response"><option value="off">Off</option><option value="on">On</option></select></label></details>',
    '<button id="next-chat-gateway-controls" class="next-chat-gateway-toggle" type="button" hidden title="Per-provider Prompt Gateway wire controls (falls back to your saved Global Default across all chats and providers)."><span id="next-chat-gateway-summary">Gateway wire</span></button>',
    '<input id="next-chat-execution-mode" type="hidden" value="automatic">',
    '<button id="next-chat-cwd" class="next-chat-cwd-button" type="button" title="Set or switch working folder">Folder…</button>',
    '<button id="next-chat-goal-toggle" class="next-chat-goal-toggle" type="button" role="switch" aria-checked="false">Goal: Off</button><span class="next-chat-spacer"></span><button class="next-primary" type="submit" id="next-chat-send">Send</button></div>',
    '</form>',
    '<p id="next-chat-hint" class="next-chat-hint" role="status">Enter to send · Shift+Enter for a new line</p>',
    '</footer></div>',
    '<dialog id="next-chat-gateway-dialog" class="next-chat-management-dialog next-chat-gateway-dialog" aria-labelledby="next-chat-gateway-title">' +
    '<div class="next-chat-gateway-dialog-body">' +
    '<div class="next-chat-gateway-dialog-head"><div><h2 id="next-chat-gateway-title">Gateway wire</h2><p id="next-chat-gateway-scope-hint" class="next-help">Saves per provider · inherits Global Default</p></div><button id="next-chat-gateway-close-top" type="button" aria-label="Close Gateway wire">Close</button></div>' +
    '<div class="next-chat-gateway-preset-row"><label class="next-chat-gateway-field" title="Apply and auto-save a built-in research-backed preset or one of your own custom presets. Selecting a preset updates the fields and saves immediately for this provider."><span>Preset</span><select id="next-chat-gateway-preset" class="next-field"><option value="">Custom / choose preset…</option></select></label><input id="next-chat-gateway-preset-name" class="next-field" type="text" hidden placeholder="New preset name…" maxlength="80"><button id="next-chat-gateway-save-preset" type="button" title="Save your current wire settings as a named custom preset reusable across all chats and Config.">Save preset</button><button id="next-chat-gateway-delete-preset" type="button" hidden title="Delete the currently selected custom preset.">Delete preset</button></div>' +
    '<section class="next-chat-gateway-section"><h3>1. Sampling &amp; Decoding</h3><div class="next-chat-gateway-grid">' +
    '<label class="next-chat-gateway-field" title="Temperature (0–2): Controls how sharp or random token selection is. Examples: 0.0 for deterministic code/math/JSON; 0.3 for balanced analysis; 0.8–1.2 for creative brainstorming."><span>Temp</span><input id="next-chat-gateway-temperature" class="next-field" type="number" min="0" max="2" step="0.05" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Top P / Nucleus Sampling (0–1): Keeps only the smallest set of top tokens whose probabilities sum to P. Examples: 0.05–0.2 cuts tail hallucinations sharply; 0.9–0.95 is a balanced default. Avoid stacking with Min P."><span>Top P</span><input id="next-chat-gateway-top-p" class="next-field" type="number" min="0" max="1" step="0.05" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Top K (1–500): Hard cap on how many candidate tokens the model can consider per step (Gemini, Anthropic, Compatible). Examples: 20–40 for focused prose/code; leave blank for provider default."><span>Top K</span><input id="next-chat-gateway-top-k" class="next-field" type="number" min="1" max="500" step="1" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Min P (0–1): Dynamic probability floor relative to the top token (DeepSeek, Qwen, vLLM, llama.cpp). Example: 0.05 drops any token <5% as likely as the top choice. Best used as the primary truncation sampler without Top P (ICLR 2025)."><span>Min P</span><input id="next-chat-gateway-min-p" class="next-field" type="number" min="0" max="1" step="0.01" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Frequency Penalty (-2 to 2): Penalizes tokens proportional to how many times they already appeared (OpenAI, Compatible, Gemini). Example: 0.1–0.4 breaks repetitive phrasing without hurting syntax."><span>Freq</span><input id="next-chat-gateway-freq-pen" class="next-field" type="number" min="-2" max="2" step="0.1" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Presence Penalty (-2 to 2): Flat nudge against any already-used token to encourage fresh topics and vocabulary. Example: 0.2–0.5 for creative writing or divergent brainstorming."><span>Pres</span><input id="next-chat-gateway-pres-pen" class="next-field" type="number" min="-2" max="2" step="0.1" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Repetition Penalty (0.5–2): Multiplicative anti-loop factor for Compatible / vLLM / DeepSeek / llama.cpp. Examples: 1.0 = off; 1.05–1.12 gently breaks degenerate loops in long reasoning."><span>Rep</span><input id="next-chat-gateway-rep-pen" class="next-field" type="number" min="0.5" max="2" step="0.05" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Seed (32-bit integer): Best-effort deterministic random seed for reproducible A/B prompt testing (OpenAI, Compatible, Gemini). Example: 42 or 1337."><span>Seed</span><input id="next-chat-gateway-seed" class="next-field" type="number" step="1" placeholder="Random"></label></div></section>' +
    '<section class="next-chat-gateway-section"><h3>2. Output Budget, Stopping &amp; Steering</h3><div class="next-chat-gateway-grid next-chat-gateway-grid-wide">' +
    '<label class="next-chat-gateway-field" title="Max Output Tokens: Hard ceiling on generated tokens for one response (includes internal CoT + visible reply on reasoning models). Examples: 4096 for concise answers; 32768+ for long code or deep reasoning."><span>Max out</span><input id="next-chat-gateway-max-output-tokens" class="next-field" type="number" min="1" max="1000000" step="1" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Response Format: Forces native structured output where supported (Gemini responseMimeType, OpenAI text.format, Compatible response_format). Example: JSON for strict machine-parseable objects."><span>Format</span><select id="next-chat-gateway-response-mime" class="next-field"><option value="">Default</option><option value="application/json">JSON</option><option value="text/plain">Plain text</option></select></label>' +
    '<label class="next-chat-gateway-field" title="Stop Sequences (up to 8, comma-separated): Halts generation the instant any exact string appears. Examples: END, </answer>, ###"><span>Stop</span><input id="next-chat-gateway-stop" class="next-field" type="text" placeholder="END, </answer>"></label>' +
    '<label class="next-chat-gateway-field" title="Assistant Prefill (Anthropic &amp; Compatible, user turns only): Pre-seeds the opening characters of the assistant reply. Examples: { to force JSON, or ## Verdict to enforce a starting heading."><span>Prefill</span><input id="next-chat-gateway-prefill" class="next-field" type="text" placeholder="{ or ## Verdict"></label></div></section>' +
    '<section class="next-chat-gateway-section"><h3>3. Caching &amp; CoT Budget</h3><div class="next-chat-gateway-grid next-chat-gateway-grid-wide">' +
    '<label class="next-chat-gateway-field" title="CoT Token Budget Cap (Gemini &amp; Anthropic): Optional hard token ceiling for internal thinking. Google Account/Gemini accepts 0–65535 (higher values are clamped automatically on the wire). Examples: 4096 for bounded reasoning; 16384 for deep analysis. Reasoning level (Low/Medium/High/Extra High) stays exclusively in Chat\'s Reasoning selector."><span>CoT budget cap</span><input id="next-chat-gateway-thinking-budget" class="next-field" type="number" min="0" max="500000" step="512" placeholder="Default"></label>' +
    '<label class="next-chat-gateway-field" title="Prompt Cache Key: Sticky prefix-caching key for OpenAI prompt_cache_key; on Anthropic routes also marks tool schemas with ephemeral cache_control. Example: project-alpha-v1."><span>Cache key</span><input id="next-chat-gateway-cache-key" class="next-field" type="text" placeholder="project-v1"></label></div></section>' +
    '<section class="next-chat-gateway-section"><h3>4. Provider Tool Schemas (Auto-Detected)</h3><div id="next-chat-gateway-tool-chips" class="next-chat-gateway-tool-chips"></div><div id="next-chat-gateway-tool-def" class="next-help">Hover or click any tool pill above to see what it does.</div>' +
    '<label class="next-chat-gateway-field next-chat-gateway-field-full" title="Allowed Provider Tools: Keeps BLACKICE as the sole system prompt while passing through only the provider-native tools you pick. Click detected pills above (● = auto-detected on wire) or type comma-separated names/wildcards. Examples: search_web, read_url_content or browser_* or * for all."><span>Allowed tools</span><input id="next-chat-gateway-provider-tools" class="next-field" type="text" placeholder="Click detected tools above or enter *"></label></section>' +
    '<section class="next-chat-gateway-section"><h3>5. Wire Inspection &amp; Compatibility Flags</h3><div class="next-chat-gateway-flags">' +
    '<label class="next-chat-gateway-check" title="Wire thinking trace: Sets includeThoughts: true on Google/Antigravity and records wire reasoning traces. Hosted closed-weight APIs (Gemini, Claude 4+, OpenAI) return thinking summaries; open-weight models (DeepSeek, MiniMax, Gemma, gpt-oss) return raw CoT."><input id="next-chat-gateway-include-thoughts" type="checkbox" checked><span>Wire thinking trace</span></label>' +
    '<label class="next-chat-gateway-check" title="Capture outbound payload: Records the exact client-side systemInstruction, generationConfig, and per-component Wire Token Attribution (System / Tools / History / User) in Chat\'s trace panel."><input id="next-chat-gateway-capture-payload" type="checkbox" checked><span>Capture outbound payload</span></label>' +
    '<label class="next-chat-gateway-check" title="Save full wire JSONL transcript (OFF by default): Opt-in disk capture of the complete client-side outbound JSON and raw inbound SSE stream (auth headers redacted) under data/wire-transcripts/. Can grow large over many turns; clean up anytime in Config → Storage &amp; Data."><input id="next-chat-gateway-save-wire-transcript" type="checkbox"><span>Save full wire JSONL to disk</span></label>' +
    '<label class="next-chat-gateway-check" title="Sanitize incompatible sampling params (OFF by default): Opt-in helper that drops fields known to cause upstream HTTP 400s — e.g. strips temperature/top_p on OpenAI o1/o3/o4 or temperature when Anthropic thinking is enabled."><input id="next-chat-gateway-sanitize-params" type="checkbox"><span>Sanitize incompatible sampling params</span></label></div></section>' +
    '<div class="next-chat-dialog-actions next-chat-gateway-dialog-actions"><span id="next-chat-gateway-status" class="next-help" role="status"></span><div class="next-chat-gateway-dialog-buttons"><button id="next-chat-gateway-reset" type="button" title="Clear this provider\'s custom override (reverts to your Global Default if one is saved, otherwise provider defaults).">Reset</button><button id="next-chat-gateway-save-default" type="button" title="Save these settings as your Global Default — automatically inherited by EVERY enabled Prompt Gateway route and conversation unless overridden per provider.">Save as default</button><button id="next-chat-gateway-save" type="button" class="next-primary" title="Save these settings for the current provider across all conversations.">Save</button><button id="next-chat-gateway-close" type="button">Done</button></div></div></div></dialog>',
    GOAL_DIALOG_HTML+'<dialog id="next-chat-trash-dialog" class="next-chat-management-dialog" aria-labelledby="next-chat-trash-title">',
    '<h2 id="next-chat-trash-title">Move to Trash?</h2><p id="next-chat-trash-message"></p><p id="next-chat-trash-note">You can restore the chats, but their Receipts will be permanently removed. Saved messages and files are preserved.</p>',
    '<div class="next-chat-dialog-actions"><button id="next-chat-trash-cancel" type="button" autofocus>Cancel</button><button id="next-chat-trash-confirm" type="button">Move to Trash</button></div></dialog>',
    '<dialog id="next-chat-rename-dialog" class="next-chat-management-dialog" aria-labelledby="next-chat-rename-title">',
    '<form id="next-chat-rename-form"><h2 id="next-chat-rename-title">Rename chat</h2><label class="next-label">Chat title<input id="next-chat-rename-input" class="next-field" maxlength="120" required></label>',
    '<p id="next-chat-rename-error" role="alert" hidden></p><div class="next-chat-dialog-actions"><button id="next-chat-rename-cancel" type="button">Cancel</button><button id="next-chat-rename-save" type="submit" class="next-primary">Save</button></div></form></dialog>',
    '<form id="next-chat-folder-form" class="next-chat-folder-draft" hidden><small id="next-chat-folder-draft-context"></small><span aria-hidden="true">'+treeSvg('folder')+'</span><input id="next-chat-folder-name" class="next-field" maxlength="60" required aria-label="New folder name"><button id="next-chat-folder-save" type="submit" aria-label="Create folder" title="Create folder">'+treeSvg('check')+'</button><button id="next-chat-folder-cancel" type="button" aria-label="Cancel folder creation" title="Cancel">'+treeSvg('close')+'</button><p id="next-chat-folder-dialog-error" role="alert" hidden></p></form>',
    '<dialog id="next-chat-folder-move-dialog" class="next-chat-management-dialog" aria-labelledby="next-chat-folder-move-title"><form id="next-chat-folder-move-form"><h2 id="next-chat-folder-move-title">Organize chat</h2><p id="next-chat-folder-move-reason"></p><label class="next-label">Find destination<input id="next-chat-folder-move-search" class="next-field" type="search" maxlength="256" autocomplete="off" placeholder="Search folder paths"></label><label class="next-label">Move to<select id="next-chat-folder-move-target" class="next-field" size="7" aria-label="Destination folder"><option value="">Unfiled</option></select></label><p id="next-chat-folder-move-count" class="next-help" role="status" aria-live="polite"></p><p class="next-help">Folder placement changes only when you move the chat. This never shares context with other chats.</p><div class="next-chat-dialog-actions"><button id="next-chat-folder-move-cancel" type="button">Cancel</button><button id="next-chat-folder-move-save" type="submit" class="next-primary">Move</button></div></form></dialog>',
    '<dialog id="next-chat-folder-delete-dialog" class="next-chat-management-dialog" aria-labelledby="next-chat-folder-delete-title"><h2 id="next-chat-folder-delete-title">Move folder?</h2><p id="next-chat-folder-delete-label"></p><p id="next-chat-folder-delete-error" role="alert" hidden></p><div class="next-chat-dialog-actions"><button id="next-chat-folder-delete-cancel" type="button">Cancel</button><button id="next-chat-folder-delete-confirm" type="button" class="next-primary">Delete folder only</button></div></dialog>',
    '</div>',
  ].join('');
  const find = id => mount.querySelector('#'+id);
  return { shell:find('next-chat'),list:find('next-chat-list'),search:find('next-chat-search'),bucket:find('next-chat-bucket'),
    folderNew:find('next-chat-folder-new'),
    folderStatus:find('next-chat-folder-status'),folderUndo:find('next-chat-folder-undo'),
    folderForm:find('next-chat-folder-form'),folderDraftContext:find('next-chat-folder-draft-context'),folderName:find('next-chat-folder-name'),folderDialogError:find('next-chat-folder-dialog-error'),folderCancel:find('next-chat-folder-cancel'),folderSave:find('next-chat-folder-save'),
    folderMoveDialog:find('next-chat-folder-move-dialog'),folderMoveForm:find('next-chat-folder-move-form'),folderMoveTitle:find('next-chat-folder-move-title'),folderMoveReason:find('next-chat-folder-move-reason'),folderMoveSearch:find('next-chat-folder-move-search'),folderMoveCount:find('next-chat-folder-move-count'),folderMoveTarget:find('next-chat-folder-move-target'),folderMoveCancel:find('next-chat-folder-move-cancel'),folderMoveSave:find('next-chat-folder-move-save'),
    folderDeleteDialog:find('next-chat-folder-delete-dialog'),folderDeleteTitle:find('next-chat-folder-delete-title'),folderDeleteError:find('next-chat-folder-delete-error'),folderDeleteLabel:find('next-chat-folder-delete-label'),folderDeleteCancel:find('next-chat-folder-delete-cancel'),folderDeleteConfirm:find('next-chat-folder-delete-confirm'),
    mobileClose:find('next-chat-mobile-close'),newButton:find('next-chat-new'),mobileList:find('next-chat-mobile-list'),
    title:find('next-chat-title'),length:find('next-chat-length'),subtitle:find('next-chat-subtitle'),browser:find('next-chat-browser'),findToggle:find('next-chat-find-toggle'),findBar:find('next-chat-find-bar'),findInput:find('next-chat-find-input'),findStatus:find('next-chat-find-status'),findPrev:find('next-chat-find-prev'),findNext:find('next-chat-find-next'),findClose:find('next-chat-find-close'),rename:find('next-chat-rename'),archive:find('next-chat-archive'),closeChat:find('next-chat-close'),
    trash:find('next-chat-delete'),exports:find('next-chat-export'),exportMarkdown:find('next-chat-export-markdown'),exportJson:find('next-chat-export-json'),
    archiveAll:find('next-chat-archive-all'),emptyTrash:find('next-chat-empty-trash'),selectAll:find('next-chat-select-all'),selectExceptCurrent:find('next-chat-select-except-current'),
    selectOlder7:find('next-chat-select-older-7'),selectOlder30:find('next-chat-select-older-30'),
    select:find('next-chat-select'),bulk:find('next-chat-bulk'),bulkCount:find('next-chat-bulk-count'),bulkCancel:find('next-chat-bulk-cancel'),bulkAll:find('next-chat-bulk-all'),
    bulkArchive:find('next-chat-bulk-archive'),bulkRestore:find('next-chat-bulk-restore'),bulkDelete:find('next-chat-bulk-delete'),bulkPurge:find('next-chat-bulk-purge'),managementStatus:find('next-chat-management-status'),
    trashDialog:find('next-chat-trash-dialog'),trashTitle:find('next-chat-trash-title'),trashMessage:find('next-chat-trash-message'),trashNote:find('next-chat-trash-note'),trashCancel:find('next-chat-trash-cancel'),trashConfirm:find('next-chat-trash-confirm'),
    renameDialog:find('next-chat-rename-dialog'),renameForm:find('next-chat-rename-form'),renameInput:find('next-chat-rename-input'),renameError:find('next-chat-rename-error'),renameCancel:find('next-chat-rename-cancel'),renameSave:find('next-chat-rename-save'),
    stop:find('next-chat-stop'),scroll:find('next-chat-scroll'),timeline:find('next-chat-timeline'),
    cycleNotice:find('next-chat-cycle-notice'),cycleStatus:find('next-chat-cycle-status'),openPlan:find('next-chat-open-plan'),executionMode:find('next-chat-execution-mode'),
    form:find('next-chat-form'),input:find('next-chat-input'),attachments:find('next-chat-attachments'),model:find('next-chat-model'),cwdButton:find('next-chat-cwd'),
    goalToggle:find('next-chat-goal-toggle'),goalCard:find('next-chat-goal-card'),goalDetails:find('next-chat-goal-details'),goalDeadlineBrief:find('next-chat-goal-deadline-brief'),goalStatus:find('next-chat-goal-status'),goalObjective:find('next-chat-goal-objective'),goalProgress:find('next-chat-goal-progress'),goalDeadline:find('next-chat-goal-deadline'),goalReason:find('next-chat-goal-reason'),goalFinishMode:find('next-chat-goal-finish-mode'),goalCriteriaSummary:find('next-chat-goal-criteria-summary'),goalCriteriaList:find('next-chat-goal-criteria-list'),goalCompletionReport:find('next-chat-goal-completion-report'),goalCompletionRationale:find('next-chat-goal-completion-rationale'),goalCompletionProof:find('next-chat-goal-completion-proof'),goalEdit:find('next-chat-goal-edit'),goalPause:find('next-chat-goal-pause'),goalResume:find('next-chat-goal-resume'),goalClear:find('next-chat-goal-clear'),goalDialog:find('next-chat-goal-dialog'),goalForm:find('next-chat-goal-form'),goalTitle:find('next-chat-goal-title'),goalInput:find('next-chat-goal-input'),goalCriteriaInput:find('next-chat-goal-criteria-input'),goalCompletionMode:find('next-chat-goal-completion-mode'),goalContext:find('next-chat-goal-context'),goalLimit:find('next-chat-goal-limit'),goalDeadlineInput:find('next-chat-goal-deadline-input'),goalError:find('next-chat-goal-error'),goalCancel:find('next-chat-goal-cancel'),goalSave:find('next-chat-goal-save'),
    effort:find('next-chat-effort'),tier:find('next-chat-tier'),debugTrace:find('next-chat-debug-trace'),pastChats:find('next-chat-past-chats'),analysis:find('next-chat-analysis'),elicitation:find('next-chat-elicitation'),send:find('next-chat-send'),hint:find('next-chat-hint'),
    gatewayControls:find('next-chat-gateway-controls'),gatewayDialog:find('next-chat-gateway-dialog'),gatewayClose:find('next-chat-gateway-close'),gatewayCloseTop:find('next-chat-gateway-close-top'),gatewaySummary:find('next-chat-gateway-summary'),gatewayPreset:find('next-chat-gateway-preset'),gatewayPresetName:find('next-chat-gateway-preset-name'),gatewaySavePreset:find('next-chat-gateway-save-preset'),gatewayDeletePreset:find('next-chat-gateway-delete-preset'),gatewayScopeHint:find('next-chat-gateway-scope-hint'),gatewayTemp:find('next-chat-gateway-temperature'),gatewayTopP:find('next-chat-gateway-top-p'),gatewayTopK:find('next-chat-gateway-top-k'),gatewayMinP:find('next-chat-gateway-min-p'),gatewayFreqPen:find('next-chat-gateway-freq-pen'),gatewayPresPen:find('next-chat-gateway-pres-pen'),gatewayRepPen:find('next-chat-gateway-rep-pen'),gatewaySeed:find('next-chat-gateway-seed'),gatewayMaxOut:find('next-chat-gateway-max-output-tokens'),gatewayRespMime:find('next-chat-gateway-response-mime'),gatewayThinkingBudget:find('next-chat-gateway-thinking-budget'),gatewayStop:find('next-chat-gateway-stop'),gatewayPrefill:find('next-chat-gateway-prefill'),gatewayCacheKey:find('next-chat-gateway-cache-key'),gatewayProviderTools:find('next-chat-gateway-provider-tools'),gatewayToolChips:find('next-chat-gateway-tool-chips'),gatewayToolDef:find('next-chat-gateway-tool-def'),gatewayIncludeThoughts:find('next-chat-gateway-include-thoughts'),gatewayCapturePayload:find('next-chat-gateway-capture-payload'),gatewaySaveWireTranscript:find('next-chat-gateway-save-wire-transcript'),gatewaySanitizeParams:find('next-chat-gateway-sanitize-params'),gatewaySave:find('next-chat-gateway-save'),gatewaySaveDefault:find('next-chat-gateway-save-default'),gatewayReset:find('next-chat-gateway-reset'),gatewayStatus:find('next-chat-gateway-status') };
}

// Keep DOM identity while live metadata changes. The cache contains only the
// exposed window, so the full searchable catalog never becomes a DOM cache.
const indexViews = new WeakMap();

export function paintIndex(view, items, chosen, onSelect, {limit=CHAT_INDEX_BATCH,onMore,selecting=false,selection=new Map(),onToggle,onAction,busy=false,readingDisabled=busy,folderNames=new Map(),folders=[],groupFolders=false,showEmptyFolders=true,onFolderToggle,onFolderDelete,onFolderMove,onFolderRename,onFolderNew,onFolderCreate,onFolderArchive,onFolderRestore,folderState='active',folderDraft=null,expandFolders=false}={}) {
  const list=view.list,doc=list.ownerDocument;
  let cache=indexViews.get(list);
  if(!cache){cache={rows:new Map(),groups:new Map()};indexViews.set(list,cache);}
  cache.onMore=onMore;
  cache.onFolderMove=onFolderMove;
  if(!cache.dropBound){cache.dropBound=true;list.addEventListener('dragover',e=>{if(cache.drag&&e.target===list)e.preventDefault();});list.addEventListener('drop',e=>{if(e.target!==list||!cache.drag)return;e.preventDefault();const drag=cache.drag;cache.drag=null;void drag.commit(null);});}

  const {shown,hidden,pinned}=conversationIndexWindow(items,limit,chosen);
  const visible=pinned?[pinned,...shown]:shown,order=[],retained=new Set();
  const groupedRows=new Map(),groupCounts=new Map();let moved=false;
  const folderKey=item=>folderNames.has(item.folderId)?item.folderId:'';
  const parentByFolder=new Map(),childrenByParent=new Map(),matchingFolders=new Set();
  const parentOf=id=>parentByFolder.get(id)??null;
  if(groupFolders){
    for(const {id,parentId=null} of folders){
      parentByFolder.set(id,parentId);
      if(!childrenByParent.has(parentId))childrenByParent.set(parentId,[]);
      childrenByParent.get(parentId).push(id);
    }
    for(const item of items){const key=folderKey(item);groupCounts.set(key,(groupCounts.get(key)||0)+1);}
    // Search includes ancestors of every match, even when its row is on a later page.
    if(!showEmptyFolders)for(let id of groupCounts.keys()){
      while(id&&!matchingFolders.has(id)){matchingFolders.add(id);id=parentOf(id);}
    }
  }
  const exposed=()=>visible.filter(item=>{let key=folderKey(item);while(key!==null){if(!cache.groups.get(key)?.node.open)return false;key=parentOf(key);}return true;});
  const focused=list.contains(doc.activeElement)?doc.activeElement:null,scrollTop=list.scrollTop;
  const setText=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
  const marker=(key,label,className,tag='p')=>{
    if(!cache[key]){const node=doc.createElement(tag);node.className=className;cache[key]=node;}
    setText(cache[key],label);return cache[key];
  };
  if(!items.length)order.push(marker('empty','No conversations here.','next-chat-placeholder'));
  if(pinned&&!groupFolders)order.push(marker('pinned','Current conversation','next-conversation-pinned-label'));
  for(const item of visible){
    const id=rootId(item),title=String(item.rootTitle||item.title||'Conversation');
    const bucket=item.state||'active',actions=Boolean(onAction)&&!selecting;
    let entry=cache.rows.get(id);
    if(!entry){
      const row=doc.createElement('div');row.className='next-conversation-row';
      entry={row,selecting:false,hasActions:false,bucket:'',controls:new Map(),exports:[],choice:null,check:null,menu:null,summary:null};
      cache.rows.set(id,entry);
      const button=text(row,'','button','next-conversation');
      button.type='button';button.dataset.conversation=id;
      button.draggable=true;button.addEventListener('dragstart',event=>{const commit=cache.onFolderMove?.('chat',id);if(!commit){event.preventDefault();return;}cache.drag={commit};event.dataTransfer?.setData('text/plain',id);event.stopPropagation();});button.addEventListener('dragend',()=>cache.drag=null);
      entry.button=button;entry.titleNode=text(button,'','span','next-conversation-title');
      const foot=text(button,'','span','next-conversation-meta');
      entry.statusNode=text(foot,'');entry.dateNode=text(foot,'');
      entry.folderNode=text(button,'','small','next-conversation-folder-provenance');
      button.addEventListener('click',()=>entry.onSelect?.(entry.item));
    }
    if(entry.selecting!==selecting){
      entry.selecting=selecting;
      if(selecting){
        const choice=doc.createElement('label');choice.className='next-conversation-choice';
        const check=text(choice,'','input');check.type='checkbox';check.dataset.chatSelect=id;
        check.setAttribute('aria-label','Select '+title);
        check.addEventListener('change',()=>entry.onToggle?.(entry.item,check.checked));
        entry.choice=choice;entry.check=check;
        entry.row.insertBefore(choice,entry.button);
      }else{
        entry.choice?.remove();entry.choice=null;entry.check=null;
      }
    }
    if(entry.hasActions!==actions||(actions&&entry.bucket!==bucket)){
      entry.menu?.remove();entry.menu=null;entry.summary=null;entry.controls.clear();entry.exports.length=0;
      entry.hasActions=actions;entry.bucket=bucket;
      if(actions){
        const menu=text(entry.row,'','details','next-conversation-actions');entry.menu=menu;
        entry.summary=text(menu,'…','summary');
        entry.summary.setAttribute('aria-label','Actions for '+title);
        const contents=text(menu,'','div','next-conversation-menu');
        for(const [action,label]of [...(bucket!=='deleted'?[['rename','Rename']]:[]),['move_folder','Move to folder...'],[bucket==='active'?'archive':'restore',bucket==='active'?'Archive':'Restore'],...(bucket!=='deleted'?[['delete','Move to Trash']]:[['purge','Delete permanently']])]){
          const control=text(contents,label,'button');control.type='button';control.dataset.chatAction=action;
          entry.controls.set(action,control);
          control.addEventListener('click',()=>{menu.open=false;entry.onAction?.(entry.item,action);});
        }
        for(const [format,label]of [['markdown','Export Markdown'],['json','Export JSON']]){
          const link=text(contents,label,'a');link.download='';entry.exports.push([link,format]);
        }
        entry.runId=null;
      }
    }else if(!actions){
      entry.bucket=bucket;
    }
    // Event handlers read the latest row and callbacks even when a refreshed
    // catalog has identical visible text but a newer continuation identifier.
    entry.item=item;entry.onSelect=onSelect;entry.onToggle=onToggle;entry.onAction=onAction;
    if(entry.title!==title){
      entry.button.title=title;
      setText(entry.titleNode,title);entry.title=title;
      entry.check?.setAttribute('aria-label','Select '+title);
      entry.summary?.setAttribute('aria-label','Actions for '+title);
    }
    const status=conversationGoalStatus(item.goal,item)||String(item.status==='completed'&&item.settled===true?(Object.values(item.nodes||{}).some(node=>node.directoryOutcome==='incomplete')?'Task incomplete':'Finished'):item.status==='completed'&&item.settled===false?'Finishing…':item.status||'Saved').replaceAll('_',' ');
    if(entry.status!==status){setText(entry.statusNode,status);entry.status=status;}
    const date=item.updatedAt||item.createdAt;
    if(entry.date!==date){setText(entry.dateNode,formatDate(date));entry.date=date;}
    const folderName=item.folderId?folderNames.get(item.folderId)||'Folder':null;
    const badge=folderName?folderName:'',reason=item.folderReason||'';
    if(entry.folderBadge!==badge){
      setText(entry.folderNode,badge);
      entry.folderNode.hidden=!badge;
      entry.folderBadge=badge;
    }
    if(entry.folderReason!==reason){entry.folderNode.title=reason;entry.folderReason=reason;}
    const selected=id===chosen;
    if(entry.selected!==selected){entry.button.setAttribute('aria-current',String(selected));entry.selected=selected;}
    if(entry.button.disabled!==readingDisabled)entry.button.disabled=readingDisabled;
    if(entry.check){
      const checked=selection.has(id);
      if(entry.check.checked!==checked)entry.check.checked=checked;
      if(entry.check.disabled!==busy)entry.check.disabled=busy;
    }
    const working=running(item);
    for(const [action,control]of entry.controls){
      const disabled=busy||((action==='delete'||action==='purge')&&working);
      if(control.disabled!==disabled)control.disabled=disabled;
      if(action==='delete'||action==='purge'){
        const hint=working?(action==='purge'?'Stop this chat before deleting it permanently.':'Stop this chat before moving it to Trash.'):'';
        if(control.title!==hint)control.title=hint;
      }
    }
    const runId=lastRunId(item);
    if(entry.runId!==runId){
      for(const [link,format]of entry.exports)link.href='/api/conversations/'+encodeURIComponent(runId)+'/export?format='+format;
      entry.runId=runId;
    }
    retained.add(id);
    if(groupFolders){const key=folderNames.has(item.folderId)?item.folderId:'';
      if(!groupedRows.has(key))groupedRows.set(key,[]);groupedRows.get(key).push(entry.row);
    }else order.push(entry.row);
  }
  const renderedGroups=[];
  if(groupFolders){
    const allGroups=[...folderNames.entries(),['','Unfiled']];
    for(const [key,name] of allGroups){
      const rows=groupedRows.get(key)||[],total=groupCounts.get(key)||0;
      if(!total&&(key===''||!showEmptyFolders&&!matchingFolders.has(key)))continue;
      let group=cache.groups.get(key);
      if(!group){
        const node=doc.createElement('details');node.className='next-chat-folder-group';node.dataset.chatFolder=key;
        const summary=text(node,'','summary','next-chat-folder-heading');
        const icon=text(summary,'','span','next-chat-tree-folder-icon');icon.setAttribute('aria-hidden','true');icon.innerHTML=treeSvg('folder');
        const label=text(summary,'',key?'button':'span',key?'next-chat-folder-name':''),count=text(summary,'','small');
        if(key){label.type='button';label.addEventListener('click',event=>{
          event.preventDefault();event.stopPropagation();if(group.editor)return;
          const commitRename=group.onRename?.();if(!commitRename)return;
          const input=doc.createElement('input');input.className='next-chat-folder-rename';input.value=group.label.textContent;input.maxLength=60;input.setAttribute('aria-label','Folder name');input.draggable=false;
          group.editor=input;label.hidden=true;summary.insertBefore(input,label);
          const finish=()=>{input.remove();group.editor=null;label.hidden=false;label.focus();};
          input.addEventListener('click',event=>event.stopPropagation());
          input.addEventListener('dragstart',event=>{event.preventDefault();event.stopPropagation();});
          input.addEventListener('keydown',async event=>{
            event.stopPropagation();if(event.key==='Escape'){event.preventDefault();if(!input.disabled)finish();return;}
            if(event.key!=='Enter')return;event.preventDefault();const value=input.value.trim();if(!value||input.disabled){input.setAttribute('aria-invalid','true');return;}
            input.disabled=true;const ok=await commitRename(value);input.disabled=false;
            if(ok)finish();else{input.setAttribute('aria-invalid','true');input.focus();}
          });input.focus();input.select();
        });}
        const body=text(node,'','div','next-chat-folder-children');
        const child=key?text(summary,'','button','next-chat-folder-create'):null;if(child){child.innerHTML=treeSvg('folderPlus');child.type='button';child.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();group.onCreate?.();});}
        const newChat=text(summary,'','button','next-chat-folder-new-chat');newChat.innerHTML=treeSvg('plus');newChat.type='button';newChat.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();group.onNew?.();});
        const remove=key?text(summary,'×','button','next-chat-folder-remove'):null;
        if(remove){remove.innerHTML=treeSvg('trash');remove.type='button';remove.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();group.onDelete?.();});}
        const archive=key?text(summary,'','button','next-chat-folder-archive'):null;const restore=key?text(summary,'','button','next-chat-folder-restore'):null;
        for(const [control,icon,action] of [[archive,'archive','onArchive'],[restore,'restore','onRestore']])if(control){control.innerHTML=treeSvg(icon);control.type='button';control.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();group[action]?.();});}
        summary.draggable=Boolean(key);summary.tabIndex=0;
        summary.addEventListener('dragstart',event=>{if(group.editor){event.preventDefault();return;}const commit=group.beginMove?.();if(!commit){event.preventDefault();return;}cache.drag={commit};event.dataTransfer?.setData('text/plain',key);event.stopPropagation();});
        summary.addEventListener('dragend',()=>cache.drag=null);
        summary.addEventListener('dragover',event=>{if(cache.drag){event.preventDefault();event.stopPropagation();}});
        summary.addEventListener('drop',event=>{if(!cache.drag)return;event.preventDefault();event.stopPropagation();const drag=cache.drag;cache.drag=null;void drag.commit(key||null);});
        summary.addEventListener('keydown',event=>{if(![summary,group.label].includes(event.target)||group.editor||!event.ctrlKey||event.key!=='Enter'||!key)return;event.preventDefault();event.stopPropagation();group.keyboardMove?.(event.shiftKey);});
        group={node,label,count,body,newChat,remove,child,archive,restore};cache.groups.set(key,group);node.open=true;
        node.addEventListener('toggle',()=>{group.onToggle?.();});
      }
      group.onToggle=()=>onFolderToggle?.(exposed());
      group.onDelete=()=>onFolderDelete?.(key);
      group.onArchive=()=>onFolderArchive?.(key);group.onRestore=()=>onFolderRestore?.(key);
      for(const [control,show,label] of [[group.archive,folderState==='active'&&onFolderArchive,'Archive '+name+' folder and its chats'],[group.restore,folderState!=='active'&&onFolderRestore,'Restore '+name+' folder and its chats']])if(control){control.hidden=!show;control.disabled=busy;control.setAttribute('aria-label',label);control.title=label;}
      group.onCreate=()=>onFolderCreate?.(key);
      if(group.child){group.child.hidden=!onFolderCreate||folderState!=='active';group.child.disabled=busy||Boolean(folderDraft);group.child.setAttribute('aria-label','New subfolder in '+name);group.child.title='New subfolder in '+name;}
      group.beginMove=()=>onFolderMove?.('folder',key);
      group.keyboardMove=out=>{const commit=group.beginMove();if(!commit)return;const parent=parentOf(key),siblings=childrenByParent.get(parent)||[],index=siblings.indexOf(key);if(out){if(parent)void commit(parentOf(parent));}else if(index>0)void commit(siblings[index-1]);};
      if(group.remove){group.remove.disabled=busy;group.remove.hidden=!onFolderDelete||folderState==='deleted';group.remove.setAttribute('aria-label','Move '+name+' folder and its chats to Trash');}
      group.onRename=()=>onFolderRename?.(key);
      group.onNew=()=>onFolderNew?.(key||null);group.newChat.hidden=!onFolderNew||folderState!=='active';group.newChat.disabled=busy;group.newChat.setAttribute('aria-label','New chat in '+name);
      if(group.editor&&(folderState!=='active'||!onFolderRename||!group.editor.isConnected&&group.node.isConnected)){
        group.editor.remove();group.editor=null;group.label.hidden=false;
      }
      if(key){group.label.disabled=busy||!onFolderRename||folderState!=='active';group.label.setAttribute('aria-label','Rename '+name+' folder');group.label.title='Rename folder';}
      if(expandFolders&&total){if(!group.searchExpanded)group.beforeSearchOpen=group.node.open;group.searchExpanded=true;group.node.open=true;}
      else if(group.searchExpanded){group.node.open=group.beforeSearchOpen;group.searchExpanded=false;}
      setText(group.label,name);setText(group.count,String(total));
      const containsChosen=visible.some(item=>rootId(item)===chosen&&(folderNames.has(item.folderId)?item.folderId:'')===key);
      if(containsChosen&&group.chosen!==chosen)group.node.open=true;
      group.chosen=containsChosen?chosen:null;
      const childFolders=childrenByParent.get(key)||[];
      const children=[...rows,...childFolders.filter(id=>showEmptyFolders||matchingFolders.has(id)).map(id=>cache.groups.get(id)?.node).filter(Boolean)];
      if(folderDraft?.parentId===key){children.unshift(folderDraft.node);let p=key;while(p){cache.groups.get(p)&&(cache.groups.get(p).node.open=true);p=parentOf(p);}}
      if(!rows.length&&!childFolders.length&&folderDraft?.parentId!==key){if(!group.empty)group.empty=text(doc.createElement('div'),'','p','next-chat-folder-empty');setText(group.empty,total?'Load more chats below to see this folder.':'No chats in this folder.');children.push(group.empty);}
      for(let i=0;i<children.length;i++)if(group.body.childNodes[i]!==children[i]){group.body.insertBefore(children[i],group.body.childNodes[i]||null);moved=true;}
      while(group.body.childNodes.length>children.length)group.body.lastChild.remove();
      renderedGroups.push([key,group]);
    }
  }
  if(groupFolders){
    for(const [key,group] of renderedGroups){
      const parent=parentOf(key),container=parent?cache.groups.get(parent):null;
      if(container){if(group.node.parentElement!==container.body)container.body.append(group.node);if(group.chosen||expandFolders)container.node.open=true;}else order.push(group.node);
    }
  }
  for(const [key,group]of cache.groups){
    if(group.editor&&!group.node.isConnected){group.editor.remove();group.editor=null;group.label.hidden=false;}
  }
  if(groupFolders&&cache.chosen!==chosen){let parent=parentOf(folderKey(items.find(item=>rootId(item)===chosen)||{}));while(parent){const group=cache.groups.get(parent);if(group)group.node.open=true;parent=parentOf(parent);}cache.chosen=chosen;}
  if(folderDraft&&(!folderDraft.parentId||!renderedGroups.some(([id])=>id===folderDraft.parentId)))order.unshift(folderDraft.node);
  if(hidden>0){
    const more=marker('more','Show '+Math.min(CHAT_INDEX_BATCH,hidden)+' more ('+hidden+' remaining)','next-conversation-more','button');
    if(!cache.moreBound){more.type='button';more.addEventListener('click',()=>cache.onMore?.());cache.moreBound=true;}
    order.push(more);
  }
  // Move only rows whose order changed. Unchanged updates do not replace
  // children, close a menu, blur a focused control, or reset the scroll position.
  for(let index=0;index<order.length;index++){
    const existing=list.childNodes[index]||null;
    if(existing!==order[index]){list.insertBefore(order[index],existing);moved=true;}
  }
  while(list.childNodes.length>order.length){list.lastChild.remove();moved=true;}
  for(const id of cache.rows.keys())if(!retained.has(id))cache.rows.delete(id);
  if(moved){
    list.scrollTop=scrollTop;
    if(focused?.isConnected&&doc.activeElement!==focused)focused.focus({preventScroll:true});
  }
  return groupFolders?exposed():visible;
}

export function paintIntroduction(view, message = '') {
  view.timeline.innerHTML='';
  const intro=text(view.timeline,'','div','next-chat-intro');
  text(intro,'What would you like to work on?','h1');
  text(intro,message||'Start a new conversation, or choose saved work from the left.','p');
}
/**
 * Message categorization for callers that only need phase counts. Transcript
 * rendering uses chatTimeline so a later planning return keeps its chronology.
 */
export function chatMessagePhases(messages) {
  const directions=[], thinking=[], responding=[];
  for(const message of Array.isArray(messages)?messages:[]){
    if(message?.role==='user'){directions.push(message);continue;}
    if(message?.role!=='assistant')continue;
    const final=['final_answer','unverified_answer','outcome'].includes(message.phase);
    if(!final && (message.provisional || ['commentary','working','progress'].includes(message.phase)))
      thinking.push(message);
    else responding.push(message);
  }
  return {directions,thinking,responding};
}

const historyViews = new WeakMap();

// Anchor to visible content, rather than adding the transcript's total height
// change: new output below the reader must not move older text under the cursor.
export function captureChatScroll(view) {
  const scroll=view.scroll,top=scroll.scrollTop;
  const atBottom=scroll.scrollHeight-top-scroll.clientHeight<100;
  if(atBottom)return {atBottom};
  const edge=scroll.getBoundingClientRect().top;
  const turn=Array.from(view.timeline.querySelectorAll('.next-chat-turn'))
    .find(node=>node.getBoundingClientRect().bottom>edge);
  const anchor=Array.from(turn?.querySelectorAll('[data-scroll-anchor]')||[])
    .find(node=>node.getBoundingClientRect().bottom>edge);
  return {atBottom,top,key:anchor?.dataset.scrollAnchor,offset:anchor?.getBoundingClientRect().top-edge};
}

export function restoreChatScroll(view,position,{follow=false}={}) {
  const scroll=view.scroll;
  if(follow||position.atBottom){scroll.scrollTop=scroll.scrollHeight;return;}
  const anchor=position.key&&Array.from(view.timeline.querySelectorAll('[data-scroll-anchor]'))
    .find(node=>node.dataset.scrollAnchor===position.key);
  if(anchor)scroll.scrollTop+=anchor.getBoundingClientRect().top-scroll.getBoundingClientRect().top-position.offset;
  else scroll.scrollTop=position.top;
}

const TRANSIENT_PROVIDER_FAILURE_CODES = new Set([
  'PROVIDER_SERVICE',
  'PROVIDER_RATE_LIMIT',
  'PROVIDER_NETWORK',
  'PROVIDER_TIMEOUT',
  'PROVIDER_IDLE_TIMEOUT',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_PROTOCOL',
  'PROVIDER_HTTP',
]);

export function paintHistory(view, runs, { count=12, markdown, goal=null, onOlder, onStop, onArtifact, onMoreMessages, onReusePrompt, messageLimits, getAttachment }={}) {
  const doc=view.timeline.ownerDocument;
  let cache=historyViews.get(view.timeline);
  if(!cache){cache={turns:new Map(),disclosures:new Map()};historyViews.set(view.timeline,cache);}
  // Retain nested disclosure state even while its closed parent is unmounted.
  const disclosures=cache.disclosures;
  for(const node of view.timeline.querySelectorAll('details[data-disclosure-id]'))disclosures.set(node.dataset.disclosureId,node.open);
  cache.callbacks={onOlder,onStop,onArtifact,onMoreMessages,onReusePrompt};
  const focused=doc.activeElement;
  const focusId=focused?.tagName==='SUMMARY'?focused.parentElement?.dataset.disclosureId:null;
  let restoreFocus=null;
  const disclosure=(parent,key,className)=>{
    const node=text(parent,'','details',className);node.dataset.disclosureId=key;
    node.open=disclosures.get(key)===true;
    const summary=text(node,'','summary');
    node.addEventListener('toggle',()=>{if(node.isConnected)disclosures.set(key,node.open);});
    if(key===focusId)restoreFocus=summary;
    return {node,summary};
  };
  const populate=(node,build)=>{
    let built=false;
    const show=()=>{if(node.open&&!built){built=true;build();}};
    node.addEventListener('toggle',show);show();
  };
  const {shown,hidden}=windowedRuns(runs,count), fragment=doc.createDocumentFragment(),order=[],retained=new Set();
  if (hidden > 0) {
    const older=text(fragment,'Show earlier responses ('+hidden+')','button','next-older');
    older.type='button';older.addEventListener('click',()=>cache.callbacks.onOlder?.());order.push(older);
  }
  if (!shown.length) {
    const placeholder=text(fragment,'The conversation has no saved responses yet.','div','next-chat-intro');
    placeholder.dataset.empty='true';
    order.push(placeholder);
  }
  for (let index=0; index<shown.length; index++) {
    const run=shown[index];
    const request=displayChatRequest(run);
    const earlier=index>0?shown[index-1]:undefined;
    const allMessages=Array.isArray(run.precomputedMessages)?run.precomputedMessages:messagesOfRun(run);
    const delivery=chatResponseState(run,allMessages);
    const {shown:messages,hidden:olderMessages}=windowedMessages(
      allMessages,messageLimits?.get(run.id)??CHAT_MESSAGE_BATCH);
    const failure=chatRunError(run),toolFailure=run.toolFailure??chatToolFailure(run),toolFailureHistory=projectToolFailureHistory(run.toolFailureHistory);
    const laterAutoContinuation=Boolean(failure)&&shown.slice(index+1).some(later=>
      Boolean(later.autonomy?.automatic)&&(later.parentRunId===run.id||later.retryOf===run.id||Boolean(run.autonomy?.automatic)||Boolean(goal)));
    const waitingGoalRetry=Boolean(failure&&index===shown.length-1&&goal&&goal.status==='waiting'&&(!goal.currentRunId||goal.currentRunId===run.id));
    const transientAutoRetry=Boolean(failure&&TRANSIENT_PROVIDER_FAILURE_CODES.has(failure.code)&&(laterAutoContinuation||waitingGoalRetry));
    const skillLoads=projectSkillLoadReceipts(run.skillLoadReceipts);
    const planningModules=projectPlanningModuleReceipts(run);
    const signature=[run,...planningModules.flatMap(receipt=>[receipt.moduleId,receipt.phase]),...skillLoads.flatMap(receipt=>[receipt.type,receipt.skillId,receipt.title]),run.status,run.settled,run.output,failure?.message,failure?.code,transientAutoRetry,laterAutoContinuation,waitingGoalRetry,toolFailure?.label,toolFailure?.detail,JSON.stringify(toolFailureHistory),request,run.retryOf,earlier&&displayChatRequest(earlier),
      run===shown.at(-1),run.taskState,run.taskState?.revision,run.planningActivity,run.workflow,markdown,
      delivery.missing,delivery.pausedAfterPlan,delivery.needsFollowup,delivery.errors.join('\n'),
      messageLimits?.get(run.id),allMessages.length,...(run.attachmentIds||[]).flatMap(id=>[id,getAttachment?.(id)?.name]),
      ...messages.flatMap(message=>[message.id,message.text,message.phase,message.provisional,message.role,message.at,message.order,message.nodeId,message.direction])];
    const previous=cache.turns.get(run.id);
    retained.add(run.id);
    if(!running(run)&&previous&&signature.length===previous.signature.length&&signature.every((value,i)=>value===previous.signature[i])){
      order.push(previous.section);continue;
    }
    const section=text(fragment,'','section','next-chat-turn');section.dataset.runId=run.id;order.push(section);
    cache.turns.set(run.id,{section,signature});
    // Build once per visible turn: otherwise each streamed message searches
    // the entire workflow node array for its display name.
    const nodeNames=new Map();
    for(const node of run.workflow?.nodes||[]){
      if(node?.id&&!nodeNames.has(node.id))nodeNames.set(node.id,node.name||'BLACKICE');
    }
    // Suppress duplicate original prompt when a retry carries the same request.
    if (request && !(run.retryOf && earlier && displayChatRequest(earlier)===request)) {
      const user=text(section,'','article','next-message');user.dataset.role='user';
      user.dataset.scrollAnchor=run.id+':request';
      text(user,'You','div','next-message-title');
      text(user,request,'div','next-message-body');
      const fileIds=Array.isArray(run.attachmentIds)?[...new Set(run.attachmentIds)]:[];
      if(fileIds.length){
        const files=text(user,'','div','next-message-files');
        files.setAttribute('aria-label',fileIds.length===1?'1 attached file':fileIds.length+' attached files');
        text(files,'Attached','span','next-message-files-label');
        for(const id of fileIds){
          const name=getAttachment?.(id)?.name;
          const filename=typeof name==='string'&&name.trim()?name:'Filename unavailable';
          const chip=text(files,'📎 '+filename,'span','next-message-file');
          chip.title=filename;
        }
      }
    }
    if(planningModules.length){
      const activity=text(section,'','div','next-chat-planning-modules');
      activity.setAttribute('aria-label','Planning module activity');
      if(running(run))activity.setAttribute('role','status');
      for(const receipt of planningModules)text(activity,receipt.title+': '+receipt.label,'div','next-chat-activity');
    }
    if(skillLoads.length){
      const receipts=text(section,'','div');
      if(running(run))receipts.setAttribute('role','status');
      for(const receipt of skillLoads)
        text(receipts,(receipt.type==='skill_context_submitted'?(receipt.source==='user'?'Owner-edited guidance sent: ':'Bundled guidance sent: '):'Skill loaded: ')+receipt.title,'div','next-chat-activity next-chat-skill-loaded');
    }

    if(olderMessages>0){
      const more=text(section,'Show earlier messages ('+olderMessages+')','button','next-older next-message-more');
      more.type='button';more.dataset.messageRun=run.id;
      more.addEventListener('click',()=>cache.callbacks.onMoreMessages?.(run.id));
    }
    const state=run===shown.at(-1)?run.taskState:null;
    const planView=state?taskPlanView(state,{runStatus:run.status,settled:run.settled}):null;
    const resolveArtifact=createRegisteredArtifactResolver(run);
    const appendAssistant=(parent,message)=>{
      const body=text(parent,'','div','next-message-body');
      if(running(run)||typeof markdown!=='function')body.textContent=message.text;
      else {
        body.innerHTML=markdown(message.text,{resolveArtifact,svgPreviews:true});
        bindChatSvgPreviews(body);
        bindChatCodeBlocks(body);
        body.addEventListener('click',event=>{const link=event.target.closest?.('[data-task-artifact][data-task-id]');if(link&&body.contains(link)){event.preventDefault();cache.callbacks.onArtifact?.({taskId:link.dataset.taskId,artifactId:link.dataset.taskArtifact});}});
      }
    };
    const phases=chatDisplayPhases(run,messages);
    const isWork=phase=>phase.phase==='plan'||phase.phase==='think'||phase.provisional;
    const workPhases=phases.filter(isWork);
    const progress=chatWorkSummary(workPhases);
    for(const phase of phases){
      if(phase.phase==='direction'){
        for(const entry of phase.entries){
          const article=text(section,'','article','next-message');article.dataset.role='user';
          article.dataset.scrollAnchor=run.id+':'+entry.id;
          text(article,'You','div','next-message-title');text(article,entry.message.text,'div','next-message-body');
        }
      }else if(!isWork(phase)){
        const article=text(section,'','article','next-message next-chat-response');
        article.dataset.role='assistant';article.dataset.timelineId=phase.id;
        article.dataset.scrollAnchor=run.id+':'+phase.id;
        for(const entry of phase.entries)appendAssistant(article,entry.message);
      }
    }
    if(transientAutoRetry){
      const {node:retryNote,summary}=disclosure(section,run.id+':retry','next-chat-retry-note');
      text(summary,laterAutoContinuation
        ?'Temporary provider interruption — Goal Mode continued automatically'
        :'Temporary provider interruption — Goal Mode will retry automatically…','span');
      populate(retryNote,()=>{
        const body=text(retryNote,'','div','next-chat-retry-note-body');
        if(failure.code)text(body,failure.code,'code','next-chat-run-error-code');
        text(body,failure.message,'p','next-chat-run-error-message');
      });
    }else if(failure){
      const panel=text(section,'','div','next-chat-run-error');
      panel.dataset.scrollAnchor=run.id+':error';
      panel.setAttribute('role','alert');
      const heading=text(panel,'','div','next-chat-run-error-heading');
      text(heading,'Error','strong');
      if(failure.code)text(heading,failure.code,'code','next-chat-run-error-code');
      text(panel,failure.message,'p','next-chat-run-error-message');
    }
    const recoveryEvent=[...(run.events||[])].reverse().find(event=>event.data?.type==='planning.reassessment'&&event.data?.module==='modular-outcome');
    const recoveryStatus=run.outcomeRecoveryByNode?Object.entries(run.outcomeRecoveryByNode).some(([id,status])=>status==='recovering'&&(!run.nodes?.[id]?.status||run.nodes[id].status==='running'))?'recovering':'inactive':recoveryEvent?.data?.status;
    if(running(run)&&recoveryStatus==='recovering'){
      const warning=text(section,'Efficiency warning: trying a different approach.','div','next-chat-efficiency-warning');
      warning.setAttribute('role','status');warning.setAttribute('aria-live','polite');
    }
    if(running(run)&&recoveryStatus!=='recovering'){
      const live=text(section,'','div','next-chat-activity');
      live.dataset.liveOutput=run.id;live.setAttribute('role','status');
      live.setAttribute('aria-live','polite');live.setAttribute('aria-atomic','true');
      const focus=planView?.focus;
      const current=focus&&['active','blocked'].includes(focus.status)?focus:null;
      const preview=run.status==='queued'?'Waiting to start…':current?.blockedReason||current?.title||
        (phases.at(-1)?.phase==='respond'?'Finishing…':progress.preview)||'Working…';
      live.textContent=chatProgressPreview(preview==='Saved progress'?'Working…':preview);
    }
    const hasPlan=Boolean(state&&Array.isArray(state.steps)&&state.steps.length);
    if(workPhases.length||hasPlan){
      const {node:audit,summary}=disclosure(section,run.id+':details','next-chat-details');
      summary.textContent=hasPlan?'Plan':'Details';
      summary.setAttribute('aria-label',hasPlan?'Plan: expandable steps and evidence':'Details: recorded actions');
      populate(audit,()=>{
        const body=text(audit,'','div','next-chat-details-body');
        if(hasPlan){
          const {done,total,skipped}=planView.progress;
          text(body,done+' of '+total+' steps complete'+(skipped?' · '+skipped+' skipped':''),'p','next-help next-chat-outline-progress');
          const appendOutline=(list,items)=>{
            for(const item of items){
              const row=text(list,'','li','next-chat-outline-item');row.dataset.stepId=item.id;row.dataset.stepNumber=item.number;
              const fields=[['Done when',item.doneWhen],['Evidence',item.evidence],['Blocked by',item.blockedReason]]
                .filter(([,value])=>typeof value==='string'&&value.trim());
              let line,content;
              if(item.children.length||fields.length){
                const branch=disclosure(row,run.id+':step:'+item.id,'next-chat-outline-node');
                line=branch.summary;line.className='next-chat-outline-line';
                content=text(branch.node,'','div','next-chat-outline-content');
              }else line=text(row,'','div','next-chat-outline-line next-chat-outline-leaf');
              text(line,item.number,'span','next-chat-outline-number');
              text(line,item.title,'span','next-chat-outline-title');
              const badge=text(line,chatOutlineStatusLabel(item),'small','next-chat-outline-state');badge.dataset.state=item.status||'pending';
              if(item.isGroup)badge.title='Recorded progress of the saved steps in this group';
              const appendFields=()=>{
                if(item.children.length)appendOutline(text(content,'','ol','next-chat-plan-outline'),item.children);
                for(const [label,value]of fields){
                  const field=text(content,'','p','next-chat-outline-evidence');
                  text(field,label+' · ','strong');text(field,value,'span');
                }
              };
              if(content)populate(content.parentElement,appendFields);
            }
          };
          appendOutline(text(body,'','ol','next-chat-plan-outline'),planView.roots);
        }
        if(workPhases.length){
          const {node:history,summary:historySummary}=disclosure(body,run.id+':history','next-chat-outline-history');
          historySummary.textContent='History';
          populate(history,()=>{
            if(progress.count)text(history,progress.count+' recorded '+(progress.count===1?'update':'updates'),'p','next-help next-chat-details-count');
            const list=text(history,'','ol','next-chat-audit-outline');
            for(const phase of phases){
              if(!isWork(phase)&&phase.phase!=='direction')continue;
              for(const entry of phase.entries){
                const row=text(list,'','li');row.dataset.phase=phase.phase;
                if(!entry.message){row.dataset.activityId=entry.id;row.dataset.activitySource=entry.source;}
                const {node:record,summary:recordSummary}=disclosure(row,run.id+':activity:'+entry.id,'next-chat-audit-node');
                const label=entry.message?(phase.phase==='direction'?'You · ':'')+chatProgressPreview(entry.message.text):
                  [nodeNames.size>1&&nodeNames.get(entry.nodeId),entry.title].filter(Boolean).join(' · ');
                text(recordSummary,label,'span');
                if(entry.at)text(recordSummary,new Date(entry.at).toLocaleTimeString(),'time','next-help');
                populate(record,()=>{
                  const content=text(record,'','div','next-chat-outline-evidence');
                  if(entry.message){
                    if(phase.phase==='direction')text(content,entry.message.text,'p');
                    else appendAssistant(content,entry.message);
                  }else text(content,entry.text,'p');
                  if(entry.nextStepId)text(content,'Next saved step: '+entry.nextStepId,'p','next-help');
                });
              }
            }
          });
        }
      });
    }
    if(state){
      if(Array.isArray(state.artifacts)&&state.artifacts.length){
        const {node:details,summary}=disclosure(section,run.id+':files','next-chat-details');
        summary.textContent='Files · '+state.artifacts.length;
        populate(details,()=>{
          for(const artifact of state.artifacts){
            if(typeof artifact.id!=='string')continue;
            const file=text(details,'','div','next-chat-saved-file');
            const button=text(file,artifact.title||artifact.fileName||'Saved file','button');
            button.type='button';
            button.addEventListener('click',()=>cache.callbacks.onArtifact?.({
              taskId:state.taskId||run.taskId,artifactId:artifact.id,
            }));
            if(artifact.size!=null)text(file,Number(artifact.size).toLocaleString()+' bytes','span','next-help');
          }
        });
      }
    }
    // The primary failure already appears in its alert above. Keep distinct
    // node diagnostics, without repeating that same saved message below it.
    const additionalErrors=transientAutoRetry?[]:delivery.errors.filter(error=>error!==failure?.message);
    if((!transientAutoRetry&&delivery.needsFollowup)||additionalErrors.length){
      const note=text(section,'','div','next-chat-result-note');
      if(delivery.missing)text(note,'This turn ended without a response. Send a follow-up to continue this conversation.','p','next-help');
      else if(delivery.needsFollowup&&!delivery.errors.length)text(note,'The turn failed before a response was received. Send a follow-up to continue this conversation.','p','next-help');
      for(const error of additionalErrors)text(note,error,'p','next-chat-error');
      if(delivery.needsFollowup&&run===shown.at(-1)&&view.input){
        const followup=text(note,'Write a follow-up','button');followup.type='button';
        // Preserve the draft and saved context. Never replay an empty turn's tools.
        followup.addEventListener('click',()=>view.input.focus());
      }
    }
    const traceNodes=Object.values(run.nodes||{}).filter(node=>node&&(node.rawThoughts||node.wireAudit||Array.isArray(node.injectedSystemInstructions)&&node.injectedSystemInstructions.length));
    const wireAudits=traceNodes.map(node=>node.wireAudit).filter(audit=>audit&&typeof audit==='object'&&audit.gatewayActive!==false);
    const injectedItems=[];
    const seenInjected=new Set();
    const pushInjected=list=>{
      if(!Array.isArray(list))return;
      for(const item of list){
        if(!item||typeof item!=='object'||!String(item.text||'').trim())continue;
        const key=`${item.direction||''}|${item.tag||''}|${item.kind||''}|${item.stripped?1:0}|${String(item.text).slice(0,240)}`;
        if(seenInjected.has(key))continue;
        seenInjected.add(key);
        injectedItems.push(item);
      }
    };
    for(const node of traceNodes){
      pushInjected(node.injectedSystemInstructions);
      pushInjected(node.wireAudit?.injectedSystemInstructions);
      pushInjected(node.wireAudit?.lastRewrite?.injectedSystemInstructions);
    }
    if(injectedItems.length){
      const banner=document.createElement('div');
      banner.className='next-chat-system-injection-banner';
      banner.setAttribute('role','status');
      banner.style.cssText='margin:10px 0;padding:10px 12px;border-radius:8px;border:1px solid rgba(245,158,11,0.55);background:rgba(245,158,11,0.10);';
      const header=document.createElement('div');
      header.style.cssText='display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;';
      const titleEl=text(header,`Mid-turn provider system instruction${injectedItems.length>1?'s':''} detected (${injectedItems.length})`,'strong');
      titleEl.style.cssText='font-size:12.5px;color:#fbbf24;';
      const allText=injectedItems.map((it,idx)=>`[${idx+1}] ${it.tag||it.kind||'role:system'} (${it.stripped?'stripped by Prompt Gateway':'injected during inference'})\n${it.text}`).join('\n\n---\n\n');
      const copyBtn=text(header,'Copy injected text','button');copyBtn.type='button';copyBtn.style.cssText='font-size:11px;padding:2px 8px;';
      copyBtn.addEventListener('click',async()=>{
        if(copyBtn.disabled)return;
        copyBtn.disabled=true;
        try{await writeClipboard(allText);copyBtn.textContent='Copied';}
        catch{copyBtn.textContent='Copy failed';}
        finally{copyBtn.disabled=false;setTimeout(()=>{copyBtn.textContent='Copy injected text';},1800);}
      });
      banner.appendChild(header);
      for(const item of injectedItems){
        const entry=document.createElement('div');
        entry.style.cssText='margin-top:6px;padding-top:6px;border-top:1px solid rgba(245,158,11,0.22);';
        const metaRow=document.createElement('div');
        metaRow.style.cssText='display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:11.5px;margin-bottom:4px;opacity:0.9;';
        const badge=text(metaRow,item.stripped?'Intercepted & stripped by Prompt Gateway':'Injected during inference (active)','span');
        badge.style.cssText=item.stripped
          ?'padding:1px 6px;border-radius:4px;background:rgba(16,185,129,0.18);color:#6ee7b7;font-weight:600;'
          :'padding:1px 6px;border-radius:4px;background:rgba(239,68,68,0.22);color:#fca5a5;font-weight:600;';
        const metaBits=[item.tag||item.kind||'role:system',item.source||'',item.direction==='outbound-request'?'payload':'response'].filter(Boolean);
        text(metaRow,metaBits.join(' · '),'span','next-help');
        entry.appendChild(metaRow);
        const pre=text(entry,item.text,'pre','next-chat-raw-cot');
        pre.style.cssText='white-space:pre-wrap;word-break:break-word;max-height:16rem;overflow:auto;font-size:12px;line-height:1.45;padding:8px 10px;border-radius:6px;margin:0;background:rgba(0,0,0,0.26);';
        banner.appendChild(entry);
      }
      section.appendChild(banner);
    }
    const rawThoughtsText=wireAudits.length?traceNodes.map(node=>typeof node.rawThoughts==='string'?node.rawThoughts.trim():'').filter(Boolean).join('\n\n---\n\n'):'';
    if(wireAudits.length){
      const {node:details,summary}=disclosure(section,run.id+':raw-cot','next-chat-details');
      const totalRewritten=wireAudits.reduce((sum,a)=>sum+(Number(a.rewrittenRequests)||0),0);
      const fidelitySet=new Set(wireAudits.map(a=>a.thoughtFidelity).filter(f=>f&&f!=='none'));
      const inferredFidelity=fidelitySet.size===1?[...fidelitySet][0]:fidelitySet.size>1?'mixed':(wireAudits.some(a=>a.route==='google-account'||a.route==='claude-code-account')?'summary':'');
      const traceTitle=inferredFidelity==='summary'?'Thinking Summary & Wire Trace':inferredFidelity==='raw'?'Raw Chain of Thought & Wire Trace':'Wire Thinking Trace & Audit';
      const billedThoughtTokens=traceNodes.reduce((sum,node)=>sum+(Number(node?.usage?.thoughtTokens)||Number(node?.usage?.reasoningOutputTokens)||0),0);
      const summaryParts=[];
      if(rawThoughtsText){
        const ratioNote=billedThoughtTokens>0?` (~${Math.round(rawThoughtsText.length/4).toLocaleString()} est. / ${billedThoughtTokens.toLocaleString()} billed tok)`:'';
        summaryParts.push(traceTitle+' · '+rawThoughtsText.length.toLocaleString()+' chars'+ratioNote);
      } else summaryParts.push(traceTitle);
      if(wireAudits.length)summaryParts.push('Gateway '+totalRewritten+' rewritten');
      summary.textContent=summaryParts.join(' · ');
      populate(details,()=>{
        for(const audit of wireAudits){
          const lr=audit.lastRewrite||{};
          const bits=[
            audit.route?('Route: '+audit.route):'',
            lr.upstreamModel?('Model: '+lr.upstreamModel):'',
            audit.thoughtFidelity&&audit.thoughtFidelity!=='none'?('Trace fidelity: '+(audit.thoughtFidelity==='summary'?'provider thinking summary':audit.thoughtFidelity==='raw'?'raw CoT':'mixed (summary + raw)')):'',
            Number.isFinite(lr.originalSystemChars)||Number.isFinite(lr.gatewaySystemChars)?('Client system prompt: '+(lr.originalSystemChars??0)+' -> '+(lr.gatewaySystemChars??0)+' chars'):'',
            Number.isFinite(lr.strippedTools)&&lr.strippedTools>0?('Stripped '+lr.strippedTools+' vendor tools'):'',
            Array.isArray(lr.keptTools)&&lr.keptTools.length?('Kept tools: '+lr.keptTools.join(', ')):'',
            Number.isFinite(lr.upstreamStatus)?('HTTP '+lr.upstreamStatus):'',
            Number.isFinite(lr.requestBytes)?(lr.requestBytes.toLocaleString()+' B'):'',
          ].filter(Boolean);
          if(bits.length)text(details,bits.join(' · '),'p','next-help');
          if(Array.isArray(lr.sanitizedParams)&&lr.sanitizedParams.length){
            text(details,'Sanitized incompatible params: '+lr.sanitizedParams.join(', '),'p','next-help');
          }
          if(lr.breakdown&&typeof lr.breakdown==='object'&&lr.breakdown.totalEstimatedTokens>0){
            const b=lr.breakdown,tot=b.totalEstimatedTokens;
            const segs=[
              {label:'System',val:b.systemTokens||0,color:'#3b82f6'},
              {label:'Tools'+(b.toolCount?` (${b.toolCount})`:''),val:b.toolsTokens||0,color:'#8b5cf6'},
              {label:'History',val:b.historyTokens||0,color:'#10b981'},
              {label:'User',val:b.userTokens||0,color:'#f59e0b'},
            ];
            text(details,'Client-wire token attribution (~'+tot.toLocaleString()+' est.): '+segs.filter(s=>s.val>0).map(s=>`${s.label} ${s.val.toLocaleString()} (${Math.round(s.val*100/tot)}%)`).join(' · '),'p','next-help');
            const bar=document.createElement('div');
            bar.style.cssText='display:flex;height:6px;border-radius:999px;overflow:hidden;margin:4px 0 8px;background:rgba(148,163,184,0.2);';
            for(const s of segs){
              if(!s.val)continue;
              const seg=document.createElement('div');
              seg.style.cssText=`width:${(s.val*100/tot).toFixed(2)}%;background:${s.color};`;
              seg.title=`${s.label}: ~${s.val.toLocaleString()} tokens`;
              bar.appendChild(seg);
            }
            details.appendChild(bar);
          }
          if(lr.generationConfig&&typeof lr.generationConfig==='object'&&Object.keys(lr.generationConfig).length){
            text(details,'Wire generationConfig: '+JSON.stringify(lr.generationConfig),'p','next-help');
          }
          if(typeof audit.wireTranscriptPath==='string'&&audit.wireTranscriptPath){
            const txRow=text(details,'','div','next-turn-meta');
            const sizeLabel=Number.isFinite(audit.wireTranscriptBytes)?` (${audit.wireTranscriptBytes.toLocaleString()} B)`:'';
            text(txRow,'Wire transcript on disk'+sizeLabel+': '+audit.wireTranscriptPath,'span','next-help');
            const copyPathBtn=text(txRow,'Copy path','button');copyPathBtn.type='button';copyPathBtn.title='Copy full client-side wire JSONL transcript path (outbound JSON + raw inbound SSE, auth headers redacted)';
            copyPathBtn.addEventListener('click',async()=>{
              if(copyPathBtn.disabled)return;
              copyPathBtn.disabled=true;
              try{await writeClipboard(audit.wireTranscriptPath);copyPathBtn.textContent='Copied';}
              catch{copyPathBtn.textContent='Copy failed';}
              finally{copyPathBtn.disabled=false;setTimeout(()=>{copyPathBtn.textContent='Copy path';},1800);}
            });
          }
          if(typeof lr.outboundSystemPrompt==='string'&&lr.outboundSystemPrompt.length){
            const {node:sysDetails,summary:sysSummary}=disclosure(details,run.id+':wire-sys:'+(audit.route||'route'),'next-chat-details');
            sysSummary.textContent='Client-side outbound systemInstruction sent on wire · '+lr.outboundSystemPrompt.length.toLocaleString()+' chars';
            populate(sysDetails,()=>{
              text(sysDetails,'Local gateway controls the client-to-server wire only. Hosted closed-weight providers (Google, Anthropic, OpenAI) may still inject server-side policy blocks behind the endpoint.','p','next-help');
              const sysActions=text(sysDetails,'','div','next-turn-meta');
              const copySys=text(sysActions,'Copy outbound system prompt','button');copySys.type='button';copySys.title='Copy exact client-side outbound systemInstruction sent on the wire';
              copySys.addEventListener('click',async()=>{
                if(copySys.disabled)return;
                copySys.disabled=true;
                try{await writeClipboard(lr.outboundSystemPrompt);copySys.textContent='Copied';}
                catch{copySys.textContent='Copy failed';}
                finally{copySys.disabled=false;setTimeout(()=>{copySys.textContent='Copy outbound system prompt';},1800);}
              });
              const sysPre=text(sysDetails,lr.outboundSystemPrompt,'pre','next-chat-raw-cot');
              sysPre.style.cssText='white-space:pre-wrap;word-break:break-word;max-height:20rem;overflow:auto;font-size:12px;line-height:1.45;padding:10px;border-radius:6px;margin-top:6px;background:rgba(0,0,0,0.22);';
            });
          }
        }
        if(rawThoughtsText){
          const actions=text(details,'','div','next-turn-meta');
          const copyLabel=inferredFidelity==='summary'?'Copy thinking summary':inferredFidelity==='raw'?'Copy raw CoT':'Copy thinking trace';
          const copyCot=text(actions,copyLabel,'button');copyCot.type='button';copyCot.title='Copy captured wire thinking trace';
          copyCot.addEventListener('click',async()=>{
            if(copyCot.disabled)return;
            copyCot.disabled=true;
            try{await writeClipboard(rawThoughtsText);copyCot.textContent='Copied';}
            catch{copyCot.textContent='Copy failed';}
            finally{copyCot.disabled=false;setTimeout(()=>{copyCot.textContent=copyLabel;},1800);}
          });
          const pre=text(details,rawThoughtsText,'pre','next-chat-raw-cot');
          pre.style.cssText='white-space:pre-wrap;word-break:break-word;max-height:28rem;overflow:auto;font-size:12px;line-height:1.45;padding:10px;border-radius:6px;margin-top:6px;background:rgba(0,0,0,0.22);';
        }
      });
    }
    const footer=text(section,'','div','next-turn-meta');
    const directoryIncomplete=Object.values(run.nodes||{}).some(node=>node.directoryOutcome==='incomplete');
    const completedLabel=directoryIncomplete?'Task incomplete':delivery.missing?'No response received':delivery.pausedAfterPlan?'Plan ready':'Response saved';
    const pill=text(footer,run.status==='completed'&&run.settled===true?completedLabel:run.status==='completed'&&run.settled===false?'Finishing…':run.status||'saved','span','next-status-pill');
    pill.dataset.state=run.status||'saved';
    if(run.settled===true){
      const startMs=Date.parse(run.startedAt||run.createdAt||''),endMs=Date.parse(run.finishedAt||'');
      if(Number.isFinite(startMs)&&Number.isFinite(endMs)&&endMs>=startMs){
        const sec=(endMs-startMs)/1000;
        text(footer,sec<60?(sec<10?sec.toFixed(1):Math.round(sec))+'s':Math.floor(sec/60)+'m '+Math.round(sec%60)+'s','span','next-turn-note');
      }
      const usageNodes=Object.values(run.nodes||{}).filter(node=>!node?.reused&&node?.usage);
      const tokens=Number.isFinite(run.usage?.totalTokens)?run.usage.totalTokens:usageNodes.reduce((sum,n)=>sum+(Number(n.usage?.totalTokens)||0),0);
      if(tokens>0)text(footer,tokens.toLocaleString()+' tokens','span','next-turn-note');
    }
    const answerText=phases.filter(phase=>!isWork(phase)&&phase.phase!=='direction').flatMap(phase=>phase.entries.map(entry=>entry.message?.text||'')).filter(Boolean).join('\n\n');
    if(answerText&&run.settled===true){
      const copyAnswer=text(footer,'Copy','button');copyAnswer.type='button';copyAnswer.title='Copy response text';
      copyAnswer.addEventListener('click',async()=>{
        if(copyAnswer.disabled)return;
        copyAnswer.disabled=true;
        try{await writeClipboard(answerText);copyAnswer.textContent='Copied';}
        catch{copyAnswer.textContent='Copy failed';}
        finally{copyAnswer.disabled=false;setTimeout(()=>{copyAnswer.textContent='Copy';},1800);}
      });
    }
    if(request&&run.settled===true&&cache.callbacks.onReusePrompt){
      const reuse=text(footer,'Reuse prompt','button');reuse.type='button';reuse.title='Copy this prompt back into the message composer';
      reuse.addEventListener('click',()=>cache.callbacks.onReusePrompt?.(request));
    }
    if(toolFailureHistory?.receipts?.length){
      const history=text(footer,'','details','next-turn-note');
      text(history,'Tool failure receipts ('+toolFailureHistory.total+')','summary');
      for(const row of toolFailureHistory.receipts){
        const stamp=row.at?row.at.replace('T',' ').replace(/\.\d{3}Z$/,' UTC'):'';
        const disposition=row.recovered?' · recovered':row.actionDispatched===false?' · not dispatched':row.actionDispatched===true?' · dispatched':' · dispatch unknown';
        text(history,[stamp,row.tool,row.action,row.code,Number.isInteger(row.exitCode)?'exit '+row.exitCode:''].filter(Boolean).join(' · ')+disposition,'p');
      }
      if(toolFailureHistory.omitted)text(history,toolFailureHistory.omitted+' older failures not included in this bounded Chat receipt.','p');
    }else if(toolFailure&&run.settled===true){
      const receipt=text(footer,'','details','next-turn-note');
      text(receipt,toolFailure.label,'summary');
      text(receipt,toolFailure.detail,'p');
    }
    if(run.status==='failed'&&run.settled===true&&Object.values(run.nodes||{}).some(node=>node.directoryCheckpoint==='partial-source-notes'))text(footer,'Task incomplete. Directory keeps the partial, agent-reported source notes.','span','next-turn-note');
    if(run.status==='completed'&&run.settled===true&&hasPlan&&!planView.complete)text(footer,'Unfinished steps','span','next-turn-note');
    if (['failed','cancelled'].includes(run.status) && run.settled===true && !delivery.needsFollowup) {
      const retry=text(footer,'Retry','button');retry.type='button';retry.addEventListener('click',()=>cache.callbacks.onStop?.('retry',run.id));
    }
    if(running(run)){const stop=text(footer,'Stop','button');stop.type='button';stop.addEventListener('click',()=>cache.callbacks.onStop?.('stop',run.id));}
  }
  // Replacing the full transcript throws away Chromium's remembered sizes for
  // content-visibility turns and forces layout again during the next scroll.
  for(let i=0;i<order.length;i++)if(view.timeline.childNodes[i]!==order[i])view.timeline.insertBefore(order[i],view.timeline.childNodes[i]||null);
  while(view.timeline.childNodes.length>order.length)view.timeline.lastChild.remove();
  for(const id of cache.turns.keys())if(!retained.has(id))cache.turns.delete(id);
  for(const key of disclosures.keys())if(!shown.some(run=>key.startsWith(run.id+':')))disclosures.delete(key);
  if(restoreFocus&&doc.activeElement!==focused)restoreFocus.focus({preventScroll:true});
}
export function paintModels(view,status,selected={},context,restoreEffortLabel,restoreTierLabel) {
  const canonical=chatOptionChoices(status||{},typeof selected==='string'?{model:selected}:selected);
  const choices=context===undefined?canonical:modelContextChoices(status||{},canonical,context);
  const fill=(select,items,value,{retain=false}={})=>{
    if(!select)return;
    // Runtime status can arrive repeatedly while the model menu is open.
    // Keep the existing option nodes when the choices are unchanged so a
    // status paint cannot interrupt keyboard focus or native select input.
    const same=select.options?.length===items.length&&items.every((row,i)=>{
      const option=select.options[i];
      return option.value===row.id&&option.textContent===row.label&&option.disabled===Boolean(row.disabled);
    });
    if(!same){
      const fragment=select.ownerDocument.createDocumentFragment();
      for(const row of items){
        const option=select.ownerDocument.createElement('option');
        option.value=row.id;option.textContent=row.label;option.disabled=Boolean(row.disabled);
        fragment.append(option);
      }
      select.replaceChildren(fragment);
    }
    const chosen=items.some(row=>row.id===value&&(retain||!row.disabled))?value:'default';
    if(select.value!==chosen)select.value=chosen;
  };
  fill(view.model,choices.models,choices.modelValue??choices.selected.model,{retain:true});
  if(view.model) {
    const current=choices.defaultInfo;
    const detail=current?.connectionRemoved?'The default API connection was removed. Choose another model.':current?.id?'Default resolves to '+current.id+(current.available?'':' (currently unavailable)'):'Default model has not yet been resolved.';
    view.model.title=detail;
    view.model.setAttribute('aria-label','Model. '+detail);
  }
  const adjustable=choices.efforts.length>1;
  fill(view.effort,choices.efforts,choices.selected.effort,{retain:true});
  if(view.effort)view.effort.disabled=!adjustable;
  const tierRows=restoreTierLabel ? [{id:'inherit',label:restoreTierLabel},...choices.tiers] : choices.tiers;
  fill(view.tier,tierRows,choices.selected.serviceTier,{retain:true});
  if(view.executionMode)view.executionMode.value=choices.selected.planningExecutionMode;
  return choices;
}
