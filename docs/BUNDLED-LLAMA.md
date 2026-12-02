# Bundled Windows local runtime

The Windows x64 installer includes **llama.cpp**, the program that runs local GGUF models. Open **Config → Models → Local models** and select **Load GGUF file…** to load a model you have already downloaded. No separate runtime installation, server address or API key is needed for this path.

Model weights are separate from the installer. BLACKICE downloads them only when you choose a setup action that does so. You can also use a custom llama-server executable or a server you manage yourself. See [Local models](local-models.md) for setup and tuning.

## How it runs

Leave the custom executable path blank to use the bundled runtime. BLACKICE checks its files against the shipped manifest, then checks for a usable Vulkan GPU. It uses the GPU build when that check succeeds, or the CPU build when Vulkan is unavailable.

If the bundled GPU server cannot start, BLACKICE can try the CPU build after the failed process has exited. This recovery does not change an independently managed server.

The local server starts when needed and listens only on loopback. By default, a model sleeps after **120 idle seconds**. Stopping the entire server after idle time is a separate advanced setting and is off by default. Closing BLACKICE stops the server process tree it started; servers you started separately keep running.

Switching GGUF models may require restarting BLACKICE's local server to apply the saved model list. BLACKICE applies this only while that server is idle. If a response is running, let it finish and retry **Load**. Saving launch settings alone does not restart the server.

This bundle is for **Windows x64**. Other operating systems and Windows ARM64 need a compatible custom runtime or an independently managed server.

## What is included

The bundle combines pinned upstream CPU and Vulkan builds with BLACKICE's repairs for Qwen3-style tool schemas.

| Component | Pinned identity |
| --- | --- |
| Upstream release/build | llama.cpp `v1.0.0`, binary build `b12359` |
| Upstream source | `b1b770d90d94cad9e9ea5b993bdbc383a522fb28` |
| BLACKICE runtime | `blackice-b12359-qwen3-unique-parameters-io-v3` |

[lib/llama-cpp-bundle.mjs](../lib/llama-cpp-bundle.mjs) records the archive sizes, SHA-256 checksums, patches, executable checksum and packaged files. Packaging verifies those inputs and writes a runtime manifest. The binaries include their licenses; downloaded ZIP archives and model weights are not installed as runtime files.

## Build from source

Follow [Signing and release](../SIGNING-AND-RELEASE.md) to prepare the pinned repair bundle and set `BLACKICE_LLAMA_REPAIR_BUNDLE` to its directory.

`node scripts/prepare-llama-runtime.mjs` uses that bundle to prepare `.build/llama.cpp`. The packaging command, `npm run package:public`, runs this step automatically. Required upstream archives come from the pinned GitHub release and are reused only after checksum verification.

## Verification tools for maintainers

`node --test tests/llama-cpp*.test.mjs tests/local-model*.test.mjs` covers runtime selection, damaged bundles, platform support, custom settings, local APIs, model activation and preserved chat defaults.

`node scripts/verify-bundled-llama.mjs <bundle-directory> <tiny-GGUF-test-file>` checks server startup, a local response, recovery from GPU startup failure, child-process cleanup and port closure. It uses temporary loopback ports and an isolated runtime. It does not start BLACKICE or access the normal profile. The GPU checks require a Windows host with a usable Vulkan device.

Results apply to the exact runtime, model and installer checked. A small model producing text does not establish another model's tool calling, image support, context recall or speed.
