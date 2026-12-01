# Bundled Windows local runtime

The Windows x64 installer includes llama.cpp. Choose an existing GGUF model under **Config → Models → Local models → Load GGUF file…**; no separate runtime installation, server URL, or API key is required. Model weights are separate and are downloaded only through an explicit setup action. Custom executable paths and external servers remain supported.

## Runtime provenance

The bundled runtime combines pinned upstream CPU and Vulkan distributions with BLACKICE's QX4 repairs for native Qwen3-style tool schemas. The current identities are:

| Component | Pinned identity |
| --- | --- |
| Upstream release/build | llama.cpp `v1.0.0`, binary build `b12359` |
| Upstream source | `b1b770d90d94cad9e9ea5b993bdbc383a522fb28` |
| BLACKICE runtime | `blackice-b12359-qwen3-unique-parameters-io-v3` |

The authoritative archive sizes, SHA-256 hashes, patch list, executable hash and packaged file tree are in [lib/llama-cpp-bundle.mjs](../lib/llama-cpp-bundle.mjs). Packaging verifies those inputs and writes a runtime manifest. The llama.cpp and dependency licenses travel with the binaries; models and downloaded ZIP archives are not installed as runtime files.

From a source checkout, follow the [build and release guide](../SIGNING-AND-RELEASE.md) to materialize the accepted repair input and set `BLACKICE_LLAMA_REPAIR_BUNDLE`. `node scripts/prepare-llama-runtime.mjs` consumes that input and prepares `.build/llama.cpp`; `npm run package:public` invokes the preparation automatically. Required upstream archives are downloaded from the pinned GitHub release and reused only after checksum verification.

## Runtime behavior

A blank executable path selects the bundled runtime. Files are checked against its manifest before probing. A successful Vulkan device probe selects the GPU runtime; unavailable Vulkan support selects the independent CPU build. GPU router startup failure can retry on CPU after the failed owned process exits. Missing models, invalid settings and external endpoints do not trigger that fallback.

The router starts on demand and binds to loopback. The default idle model sleep is 120 seconds. Full idle-process shutdown is a separate advanced setting, disabled by default. Closing BLACKICE terminates only the process tree it started; independently managed llama.cpp servers keep running.

Selecting another GGUF applies the saved catalog revision when the owned router can restart while idle. An active local response is preserved, and a deferred load can be retried after it finishes. Saving launch settings alone never restarts the router. See [Local models](local-models.md) for context, vision projector, tuning and model selection controls.

The packaged runtime supports Windows x64. Other operating systems and Windows ARM64 require a compatible custom runtime or an independently managed server; this bundle does not qualify those configurations.

## Verification tools

`node --test tests/llama-cpp*.test.mjs tests/local-model*.test.mjs` covers runtime selection, corruption handling, unsupported platforms, custom settings, local API behavior, activation and preserved chat defaults.

`node scripts/verify-bundled-llama.mjs <bundle-directory> <tiny-GGUF-test-file>` exercises router startup, local inference, GPU-start-failure CPU recovery, child process termination and port closure. It uses ephemeral loopback ports and an isolated runtime, without starting BLACKICE or accessing its profile. The GPU branch requires a Windows host with a usable Vulkan device; test weights are not product assets.

Qualification applies to the exact runtime, model and installer inputs checked. A successful text response from a small test model does not establish another model's tool calling, vision support, context recall or performance.
