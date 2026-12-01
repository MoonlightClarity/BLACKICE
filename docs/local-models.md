# Local models in BLACKICE

BLACKICE can discover, load, unload and use models from local runtimes. The **Config → Models → Local models** panel is separate from optional cloud API connections. A loaded model is registered in the normal chat model picker; adding it does not replace the selected default model or rewrite existing conversations.

Use **Remove** beside a saved local model in the Chat picker to take it out of the list, even if its file is missing. This keeps model files and chat history. To add the model to the picker again, load it from Local models.

## Ollama

1. Install and start Ollama so its local API is available at `http://127.0.0.1:11434`.
2. Open **Config → Models → Local models → More options**, choose **Ollama** in **Runtime**, and select **Refresh list**.
3. Choose an installed model and **Load**.
4. To import local weights, expand **More options → Import local weights into Ollama**. Supply an absolute path to a `.gguf` file, or a directory containing `config.json` and `.safetensors` weights, and a local Ollama model name.
5. Choose the registered model (for example `local_ollama::my-model`) from the BLACKICE chat model picker.

The importer creates a temporary Ollama Modelfile with `FROM "<absolute path>"` and calls `ollama create <name> -f <Modelfile>`. It does **not** request quantization. Existing GGUF precision is unchanged by BLACKICE; imported Safetensors are passed to Ollama in their source format. Ollama's supported architectures and import behavior depend on its installed version. For an FP16 workflow, supply FP16 weights; BLACKICE never adds a 4-bit or 8-bit conversion step.

## LM Studio

Start LM Studio's local server at `http://127.0.0.1:1234`. In **Config → Models → Local models → More options**, choose **LM Studio** in **Runtime** and select **Refresh list**. Choose a downloaded LLM, then select **Load**. BLACKICE uses LM Studio's native load and unload APIs and registers the chosen model through its OpenAI-compatible chat endpoint. If authentication is enabled on the local server, additional connection configuration may be needed.

## llama.cpp 1.0 (direct server)

BLACKICE connects directly to the official `llama-server` OpenAI-compatible API. Neither Ollama nor LM Studio is required.

1. The Windows x64 installer includes a pinned **llama.cpp** runtime; no separate runtime installation is needed. The pinned bundle includes the QX4 tool-schema repair. See [bundled runtime provenance](BUNDLED-LLAMA.md) for the exact upstream and repair revisions. Custom setups can use a compatible `llama-server` from the [upstream release](https://github.com/ggml-org/llama.cpp/releases/tag/v1.0.0), but an upstream binary is not proof that it contains BLACKICE's qualified repair. Model weights remain separate.
2. Under **Config → Models → Local models**, select **llama.cpp** in **More options → Runtime** if another runtime is selected. Click **Load GGUF file…** and confirm the file to load it immediately. To return to a saved model, select it and click **Load**. Switching does not require deleting the previous model or its weights.
3. **More options** contains folder discovery, runtime setup, and tuning. Discovery starts or refreshes the owned idle router without loading a model. The router may unload cached weights when it restarts. BLACKICE does not create a missing custom folder. Unavailable saved files are skipped when launching other models; their entries are retained if the files return.

For an independently managed server, follow this separate path:

1. Put existing GGUF weights in a folder (for example `C:\Models`). From a terminal, start **router mode**:

   ```powershell
   llama-server --host 127.0.0.1 --port 8080 --models-dir "C:\Models" --models-max 1 --no-models-autoload
   ```

2. Open **Config → Models → Local models → More options**, choose **llama.cpp** in **Runtime**, and select **Refresh list**. An independently managed server supplies its own catalog and does not use the BLACKICE folder setting.
3. Choose an available model, then **Load**. BLACKICE calls `POST /models/load`, confirms the model is loaded, and registers `local_llamacpp::model-id` without changing any conversation defaults.
4. **Unload** calls `POST /models/unload`; it releases the active model but never deletes its GGUF weights or saved BLACKICE conversations.

**Single-model mode:** An existing `llama-server -m "C:\Models\my-model.gguf" --host 127.0.0.1 --port 8080` is also supported. The already-running model appears in BLACKICE and can be added to Chat, but it cannot be unloaded through the router API; stop or restart its server process instead.

**External server options:** Configure an independently managed server through its own launch flags; for example, `--ctx-size 8192` sets the startup context. Available tuning features depend on that runtime build. For a BLACKICE-managed router, use **More options → Advanced runtime & model settings** for context, GPU placement, parallel slots and cache settings. Saved values apply at the next owned launch, rather than through the model load request.

BLACKICE reads `GET /models` (router) or `GET /v1/models` (single process), sends inference through `http://127.0.0.1:8080/v1`, and does not change source weight precision or request quantization. The locally running server's model, template, and hardware determine tool calling and multimodal support; discovery is not a guarantee of successful agent use.

## Runtime behavior

- **Load** brings a downloaded model into the chosen runtime. Ollama and LM Studio accept an optional context window; llama.cpp takes context settings at server startup.
- **Unload** releases runtime memory without deleting the weight files or conversation history.
- **Import & load** registers a new Ollama model from a local file/folder, then loads and registers it with BLACKICE.
- Local runtime APIs are bound to `127.0.0.1`; these endpoints do not upload model files to cloud providers.
- Ollama and LM Studio need an installed and running external server. BLACKICE can start its included llama.cpp router on demand; independently managed servers can still be used.
- Ollama, LM Studio and llama.cpp models vary in tool-calling support, context size and memory needs. Model availability does not by itself guarantee compatibility with every BLACKICE agent workflow.


### Context capacity and active memory

For managed local llama.cpp models, BLACKICE loads the selected model before checking the conversation budget and image capability. It refreshes the running model's per-slot context capacity, so an unloaded model's fallback estimate does not remain the admission limit. The same preparation applies to manual compaction. Existing conversations keep their saved provider address and model.

`ctxSize: 0` asks the runtime to choose the model's native context. A requested or advertised maximum is not proof that this much context was allocated: GPU fitting can reduce it, and parallel slots can divide it. BLACKICE uses the actual per-slot limit and preserves a smaller explicit user context setting. The input budget also reserves room for output and safety headroom.

### Vision projector (per model)

Some multimodal GGUF models need a separate matching projector GGUF. Under **Advanced runtime & model settings**, enter the exact saved model ID and the absolute projector path in the per-model vision section, stage the setting, and save the launch defaults. Store the projector outside the scanned language-model folder so it is not offered as a standalone chat model.

The matching language model, projector, chat template, and runtime build must all support the same architecture. A projector from another model is not interchangeable. The optional placement setting selects GPU or CPU vision encoding; leaving it unspecified retains the runtime default. CPU placement can preserve GPU space for language inference and context, at the cost of image-encoding time.

Saved settings take effect at the next owned launch. Independently managed servers retain their own launch configuration. Once the live model reports image support, the compatible provider can send images returned by BLACKICE tools through its existing image transport.

The stored override is:

```json
{
  "modelOverrides": {
    "exact-model-id": {
      "mmprojPath": "C:\\ModelProjectors\\matching-mmproj-F16.gguf",
      "mmprojOffload": false
    }
  }
}
```

### Optional llama.cpp tuning

Advanced launch settings support these optional values globally or inside an exact model's `modelOverrides` entry. Blank optional controls omit the setting and retain the runtime's default.

| Setting | Runtime option | Purpose |
| --- | --- | --- |
| `threads` | `--threads` | CPU threads used during generation |
| `threadsBatch` | `--threads-batch` | CPU threads used during prompt processing |
| `batchSize` | `--batch-size` | Logical prompt batch size |
| `ubatchSize` | `--ubatch-size` | Physical prompt microbatch size |
| `cacheTypeK` | `--cache-type-k` | Key-cache precision |
| `cacheTypeV` | `--cache-type-v` | Value-cache precision |

Supported cache names are validated before saving, but usable combinations still depend on the runtime, model architecture, and attention backend. KV-cache quantization changes inference-state precision; it does not rewrite the model weights. `cacheRamMiB` controls the separate RAM prompt cache and does not select KV-cache precision.

Tune a small set of configurations on the actual machine. Keep the model, prompt, sampling, output allowance, and parallel-slot count fixed when comparing speed. Record actual context allocation, offloaded layers, memory headroom, time to first answer, prompt/generation throughput, and answer correctness. Cold initialization and steady inference need separate measurements. Include a real image when sizing a vision configuration: the runtime's fit estimate may not include all projector memory.

A faster backend or larger window does not by itself improve coding accuracy. Keep reasoning/thinking behavior and answer quality visible when evaluating generation settings.

### Optional YaRN context extension

With **llama.cpp** selected in **Config → Models → Local models → More options → Runtime**, open **Advanced runtime & model settings → YaRN context extension (per model)**. Enter the exact local model ID, the original context documented for that GGUF, and a larger target (up to 262,144 tokens). Choose **Set YaRN**, then **Save launch defaults**. **Clear YaRN** removes that setting for the selected model only after saving. The bundled router applies the model-specific preset at its next owned launch; existing models and independently managed servers are not changed. No restart or load occurs while saving.

The requested target is not a measured usable context. Use only a model that documents YaRN compatibility, and allow for additional memory use and potential quality loss. Verify the model's actual runtime context after loading before relying on the extension.

### Validation scope

Controlled HTTP and UI fixtures cover single-server mode, router lifecycle, context admission, image capabilities, and per-slot context metadata. These fixtures do not establish model availability, maximum-window recall, coding quality, or performance on a particular host. Sleeping processes are shown as sleeping rather than resident in memory; inference can wake them.

Bundled-runtime implementation and provenance: [Bundled llama.cpp](BUNDLED-LLAMA.md). Packaging and native installation evidence belongs to the exact release and runtime hashes checked; an older installer check does not qualify a current build or establish model performance.

### Read-only prerequisite check

From a source checkout on Windows x64, run:

```powershell
node scripts/inspect-local-model-prerequisites.mjs '<installed-or-built-llama.cpp-directory>' [local-llama-port]
```

The default server port is 8080. This command validates the bundled runtime and
runs its existing device enumeration. Independently, it uses BLACKICE's normal
llama.cpp catalog client to detect available model IDs on the specified local
server. It reports counts rather than model names, and does not start a server,
load weights, submit a prompt, download anything, or change profile settings.

The JSON separates an empty catalog from an unavailable catalog, and a failed
Vulkan probe from a successful probe with no devices. Stage durations are for
triage, not performance benchmarks. Exit 0 means both prerequisite checks
detected something; exit 1 means at least one did not. An available CPU runtime
can still work even if the GPU prerequisite is not met. Neither a catalog entry
nor GPU enumeration proves inference or GPU offload. Those are marked
`not_tested`. Use the separate isolated runtime fixture for inference/runtime
lifecycle tests.

## A separate local default

In **Config → Models → Local models**, choose an available registered llama.cpp model under **Local default model**, then select **Use as local default**. **Clear local default** removes this preference. This setting uses the managed compatible route at `http://127.0.0.1:8080/v1`; custom inference endpoints and other provider types are not eligible.

Chat displays the selected model as **Local · model name**. Choosing it saves the concrete `provider::model` identifier through the existing model picker. Changing the local preference leaves the app-wide default and models already selected in existing chats intact. The choice still follows normal provider visibility, activation, availability and removal checks.

The preference records a saved registration, not proof that weights exist or a model is loaded. Missing or disabled models remain visibly unavailable; use **Load GGUF file…** to restore a model, choose another, or clear the preference. Saving or clearing the preference does not load a model, download weights, or initialize a model profile.

The local-session-only `POST /api/local-models/default` accepts `{ "model": "local_llamacpp::model-id", "expectedLocalDefaultModel": null }`; `model: null` clears the preference. Supply the current nullable preference as `expectedLocalDefaultModel`. A stale value returns `409` without changing it. `GET /api/local-models` includes `localDefaultModelStatus` (`model`, `eligible`, `reason`) and minimal `localDefaultChoices` for registered eligible models. `eligible` describes registration and routing; it is separate from runtime/file availability. The ordinary app status includes the same preference status.

## Optional prepared model setup

When **Set up MiniCPM for Local** is available in the Local models panel, it prepares the pinned model and matching vision projector described there. This is an optional download; opening the panel never downloads weights or loads a model.

Setup verifies existing files before reusing them and reports missing or mismatched configured assets. It preserves existing model overrides and an explicitly selected or cleared Local default. A new setup can initialize the Local default, but does not change the app-wide default, select the model in an existing chat, or load it.

Read the setup result for completed stages. A failed or cancelled operation can still leave verified files or saved settings from an earlier stage; retrying should preserve and reuse those confirmed effects. The setup action does not establish the model's reliability for a task.
