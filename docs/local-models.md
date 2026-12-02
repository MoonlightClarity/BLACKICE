# Local models in BLACKICE

Open **Config → Models → Local models** to load models on this computer. A *runtime* is the program that runs the model. BLACKICE supports its bundled llama.cpp runtime, Ollama and LM Studio.

Loading a model adds it to the Chat model picker. Choose it there to use it. Loading does not replace the app-wide default or change the model saved in an existing conversation.

## Quick start: load a GGUF file

The Windows x64 installer includes llama.cpp. Model weights are downloaded separately.

1. Download a compatible text-generation model in **GGUF** format and keep it in a permanent folder. Under **Choosing a model**, BLACKICE provides a Hugging Face search and a prompt you can copy into a chat for help choosing.
2. Open **Config → Models → Local models**. If needed, expand **More options** and choose **llama.cpp** under **Runtime**.
3. Select **Load GGUF file…** and confirm the downloaded file. You can also enter its absolute path and use **Load from path**.
4. After loading finishes, choose the model in Chat.

BLACKICE uses the original file rather than copying it. Renaming a Safetensors or PyTorch file to `.gguf` does not convert it. For those formats, use a compatible external runtime or API.

The bundled runtime includes BLACKICE's tool-schema repairs. See [Bundled llama.cpp](BUNDLED-LLAMA.md) for its exact version and platform support. A model appearing in the list does not establish its tool calling, vision support or quality for your task.

## Load, unload or remove a model

| Control | What it does |
| --- | --- |
| **Load** | Loads the selected model into the runtime and registers it in BLACKICE. |
| **Unload**, under **More options** | Releases the model's runtime memory. It keeps the weight files and conversations. Single-model llama.cpp servers are an exception; see below. |
| **Remove**, beside a local model in the Chat picker | Removes the saved picker entry, even if its file is missing. It keeps the weight files and chat history. Load it again to restore the entry. |
| **Refresh list** | Reads the model list from the selected runtime. |

For a BLACKICE-managed llama.cpp server, the default model sleep time is 120 idle seconds. A later request can wake it. Full idle-server shutdown is a separate advanced setting and is off by default.

## Use Ollama or LM Studio

Install and start the runtime first. BLACKICE's local loading controls use these addresses:

| Runtime | Local server address |
| --- | --- |
| Ollama | `http://127.0.0.1:11434` |
| LM Studio | `http://127.0.0.1:1234` |
| llama.cpp | `http://127.0.0.1:8080` |

In **More options**, choose the **Runtime**, select **Refresh list**, choose an available model, then select **Load**. Ollama and LM Studio accept the optional **Context length** for the next load. llama.cpp takes context settings when its server starts.

The local loading controls do not have an authentication-token field. If an independently managed server requires a token or uses another address, configure it through [Add API](API-PROVIDERS.md) and manage loading in that runtime.

### Import weights into Ollama

1. Select **Ollama** under **Runtime**.
2. Expand **More options → Import local weights into Ollama**.
3. Enter an absolute path to a `.gguf` file, or a directory containing `config.json` and `.safetensors` weights. Enter a **Local Ollama model name**.
4. Select **Import & load**, then choose the registered model in Chat.

BLACKICE creates a temporary Modelfile containing `FROM "<absolute path>"` and runs `ollama create <name> -f <Modelfile>`. It does not request quantization. For an FP16 workflow, supply FP16 weights. Supported architectures and import behavior depend on the installed Ollama version.

## Manage your own llama.cpp server

You can use an independently started `llama-server`. Its configuration and lifetime remain under your control.

Open PowerShell in the folder containing your runtime. For a folder of GGUF models, start router mode:

```powershell
.\llama-server.exe --host 127.0.0.1 --port 8080 --models-dir "C:\Models" --models-max 1 --no-models-autoload
```

Replace `C:\Models` with your folder. In BLACKICE, choose **llama.cpp**, select **Refresh list**, then select a model and **Load**. **Unload** releases it without deleting weights. This server supplies its own model list; BLACKICE's custom-folder setting does not change it.

You can also start a single model:

```powershell
.\llama-server.exe -m "C:\Models\my-model.gguf" --host 127.0.0.1 --port 8080
```

The running model can be added to Chat. **Unload** cannot release a model in this mode; stop or restart that server yourself.

Set external-server options in its launch command. For example, `--ctx-size 8192` sets its startup context. Available options depend on the runtime build.

## Configure BLACKICE's llama.cpp server

Expand **More options → Advanced runtime & model settings**. Leave **Custom llama-server path** blank to use the bundled runtime, or enter an absolute executable path. **Save launch defaults** saves changes for the next server launch; it does not restart a running server.

The custom models folder must already exist. Folder discovery can start or refresh an idle BLACKICE-managed router without loading a model. Restarting that router can unload cached weights. Missing saved files are skipped when launching other models, while their entries are retained in case the files return.

If a local response is active, BLACKICE preserves it. Retry a deferred **Load** after the response finishes. Independently managed servers keep their own launch settings.

### Context and memory

The context window is how much conversation a model can use in one request. For managed llama.cpp models, BLACKICE loads the model before checking the conversation's size and image support. It uses the running model's reported capacity for each parallel slot.

**Context tokens: 0** lets the runtime choose the model's context. A requested maximum may be larger than the memory actually allocated: GPU fitting can reduce it, and parallel slots can divide it. BLACKICE preserves a smaller explicit user limit and reserves space for output.

### Add image support with a vision projector

Some vision models need both a language-model GGUF and a separate, matching *projector* GGUF that processes images.

1. Open **Advanced runtime & model settings → Vision projector (per model)**.
2. Enter the exact **Local model ID** and the absolute path to the **Matching projector file**.
3. Choose **Projector placement** if needed: **GPU**, **CPU**, or **Runtime default**.
4. Select **Set vision projector**, then **Save launch defaults**. Use **Clear vision projector**, followed by saving, to remove it.

Keep the projector outside the scanned language-model folder so it is not offered as a standalone chat model. The model, projector, chat template and runtime build must support the same architecture. CPU placement can save GPU memory but take longer to process images.

Settings take effect at the next BLACKICE-managed launch. Once the running model reports image support, BLACKICE can send compatible tool images to it.

### Extend context with YaRN

YaRN is an optional context-extension method for models that support it.

Under **Advanced runtime & model settings → YaRN context extension (per model)**, enter the exact model ID, the original context specified by its publisher, and the target context, up to 262,144 tokens. Select **Set YaRN**, then **Save launch defaults**. **Clear YaRN** removes the selected model's override after saving.

The change applies at the next BLACKICE-managed launch. Saving does not load a model or restart a server. A larger requested window needs more memory and can reduce answer quality; it is not a measured usable context.

### Tune performance

Optional thread, batch and cache settings can be set globally or for an exact model. Leave optional fields blank to keep the runtime's defaults. Per-model overrides take precedence.

| Saved setting | llama.cpp option | What it controls |
| --- | --- | --- |
| `threads` | `--threads` | CPU threads used to generate a response |
| `threadsBatch` | `--threads-batch` | CPU threads used to process the prompt |
| `batchSize` | `--batch-size` | Prompt batch size |
| `ubatchSize` | `--ubatch-size` | Smaller processing batches within a prompt batch |
| `cacheTypeK` | `--cache-type-k` | Key-cache precision |
| `cacheTypeV` | `--cache-type-v` | Value-cache precision |

Key/value cache settings change the precision of temporary inference state; they do not rewrite model weights. `cacheRamMiB` controls the separate RAM prompt cache. A setting can be valid but unsupported by a particular model or attention backend.

Compare a small number of settings using the same model, prompt, output allowance and parallel-slot count. Check answer correctness as well as speed, actual context allocation and memory use. Measure cold startup separately from later responses. Include an image when checking a vision model's memory needs.

## Choose a separate Local default

Under **Local default model**, select a registered llama.cpp model and choose **Use as local default**. Chat then offers **Local · model name**. Choosing it saves that model's concrete identifier in the conversation.

This preference is separate from the app-wide default and existing chats. It does not load weights. Only registered models using the managed llama.cpp route at `http://127.0.0.1:8080/v1` are eligible.

Use **Clear local default** to remove the preference. If its file is missing or its provider is disabled, restore the model, choose another, or clear it. A saved preference is not proof that a model is available.

## Optional prepared MiniCPM setup

When **Set up MiniCPM for Local** is available, it downloads the pinned model and matching projector described in that panel. Opening the panel does not start a download or load a model.

Setup checks existing files before reuse, preserves per-model overrides, and respects a Local default that you explicitly selected or cleared. A first setup can initialize the Local default. It does not change the app-wide default, switch an existing chat, or load the model.

Read the completed stages in the result. A failed or cancelled setup may still have saved files or settings from an earlier stage; those confirmed stages can be reused. Completing setup does not establish the model's reliability for a task.

## For maintainers: APIs and verification

The llama.cpp client reads `GET /models` in router mode or `GET /v1/models` in single-model mode. Router loading and unloading use `POST /models/load` and `POST /models/unload`. Inference uses `http://127.0.0.1:8080/v1`. A successful load request is followed by a status check before BLACKICE reports the model loaded.

Per-model projector settings use this saved shape:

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

The local-session-only `POST /api/local-models/default` accepts:

```json
{
  "model": "local_llamacpp::model-id",
  "expectedLocalDefaultModel": null
}
```

Use `model: null` to clear it. Supply the currently saved preference as `expectedLocalDefaultModel`; a stale value returns `409`. `GET /api/local-models` returns `localDefaultModelStatus` and eligible `localDefaultChoices`. Eligibility describes registration and routing, separately from file/runtime availability.

For a read-only prerequisite check from a Windows x64 source checkout, replace the directory below with an installed or built bundle:

```powershell
node scripts/inspect-local-model-prerequisites.mjs 'C:\path\to\llama.cpp' 8080
```

This checks bundle integrity, enumerates devices, and reads the local server's model catalog. It does not start a server, load weights, submit a prompt, download files or change settings. Exit `0` means both a GPU and models were detected; exit `1` means at least one was not. A CPU runtime may still work when no GPU is detected. Inference and GPU offload remain `not_tested`.

HTTP and UI fixtures cover loading, server lifecycle, context checks and reported image support. They do not establish a model's accuracy, maximum-context recall or speed on a particular computer. Use the [bundled-runtime verification tools](BUNDLED-LLAMA.md) for isolated inference and lifecycle checks; results apply to the exact inputs checked.
