# Third-party notices

Copyright 2026 BLACKICE

BLACKICE-authored portions are licensed under the [Apache License, Version 2.0](LICENSE). Bundled third-party software, data, reference material, and fonts retain their own copyright notices and license terms. The project license does not replace those terms.

This file indexes the preserved notices and provenance records. It is not a substitute for the complete license texts in those files and does not modify them.

## Browser add-ons

The personal browser uses `electron-chrome-extensions` 4.10.0 and `electron-chrome-web-store` 0.13.0 from [electron-browser-shell](https://github.com/samuelmaddock/electron-browser-shell), under the MIT License, copyright 2021 Samuel Maddock. The complete upstream MIT notice is retained with the packaged `node_modules/electron-chrome-extensions/LICENSE.md`; it applies to both upstream packages. Their production dependencies retain the license files distributed in their own package directories. `package-lock.json` pins the shipped dependency versions. Preserve these notices and packaged preload scripts with the add-on runtime.

## Browser request filtering

| Component | License and preserved material |
| --- | --- |
| Ghostery adblocker 2.20.1 and its bundled `@remusao` libraries | Mozilla Public License 2.0. Complete notices and license texts are retained in [ADBLOCK-NOTICES.md](lib/vendor/ADBLOCK-NOTICES.md). The exact original source files are preserved in [adblock-source.json](lib/vendor/adblock-source.json). |
| `tldts` components included in the filtering bundle | MIT. Their copyright notices and license text are retained in [ADBLOCK-NOTICES.md](lib/vendor/ADBLOCK-NOTICES.md), with the original sources in [adblock-source.json](lib/vendor/adblock-source.json). |
| EasyList and EasyPrivacy snapshots | Distributed under CC BY-SA 3.0, the option selected in the existing bundled notices. Attribution: **The EasyList authors**, <https://easylist.to/>. Original list comments, source URLs, retrieval metadata, and integrity digests are retained in [adblock-filter-data.json](lib/vendor/adblock-filter-data.json) and [ADBLOCK-NOTICES.md](lib/vendor/ADBLOCK-NOTICES.md). |

The source archive in `adblock-source.json` stores its original `records` and `files` objects in the `data` field, encoded as base64-compressed gzip. Decoding that field and decompressing it exposes the preserved source files and their licenses. The filter-list snapshots use a separate losslessly compressed bundle. Preserve both bundles and their notices when redistributing these components.

The Apache license for BLACKICE-authored integration code does not change the MPL, MIT, or CC BY-SA terms of these bundled components. The bundled components retain their upstream licensing obligations.

## Catalyst reference catalog

The bundled catalog is derived from [Catalyst](https://github.com/MoonlightClarity/Catalyst), pinned to commit `1c50eea56ea4c05de8055084583145882dc8d302`, under Apache License 2.0.

Preserved material:

- [LICENSE.txt](lib/vendor/catalyst/LICENSE.txt): upstream license text.
- [NOTICE.md](lib/vendor/catalyst/NOTICE.md): attribution, source pin, and BLACKICE adaptation notice.
- [LICENSES.md](lib/vendor/catalyst/LICENSES.md): upstream licensing information.
- [retrieval-manifest.json](lib/vendor/catalyst/retrieval-manifest.json): source-file paths, byte lengths, and integrity digests.
- [catalog.json](lib/vendor/catalyst/catalog.json): the pinned materialized catalog and its source metadata.

Keep the upstream source and attribution files with the catalog. BLACKICE checks the pinned catalog and retrieval-manifest hashes when loading this material.

## Adapted skill workflows

BLACKICE's on-demand catalog includes original instructions informed by the [REA Skill directory at the reviewed revision](https://github.com/smartworldarafath/REA_Skill/tree/5ec6a00f8a1b40c7f33b0064c9e1b252e83cb299/skills). The following sources informed these adaptations.

| BLACKICE methods | Reviewed source |
| --- | --- |
| Packaged application recovery, file format recovery, and message format interoperability | REA Skill's [binary analysis](https://github.com/smartworldarafath/REA_Skill/tree/5ec6a00f8a1b40c7f33b0064c9e1b252e83cb299/skills/rea-binary-disassembly), [web bundle recovery](https://github.com/smartworldarafath/REA_Skill/tree/5ec6a00f8a1b40c7f33b0064c9e1b252e83cb299/skills/rea-web-bundle-recovery), [storage recovery](https://github.com/smartworldarafath/REA_Skill/tree/5ec6a00f8a1b40c7f33b0064c9e1b252e83cb299/skills/rea-database-storage-recovery), and [protocol recovery](https://github.com/smartworldarafath/REA_Skill/tree/5ec6a00f8a1b40c7f33b0064c9e1b252e83cb299/skills/rea-protocol-api-recovery) |
| Evaluate code review feedback and the test-first section of Verify a code change | Superpowers' [receiving-code-review](https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/receiving-code-review) and [test-driven-development](https://github.com/smartworldarafath/REA_Skill/tree/5ec6a00f8a1b40c7f33b0064c9e1b252e83cb299/skills/superpowers/test-driven-development) |
| Compare findings across research studies, triage an inbox, and translate a scanned document | ECC's [scientific-thinking-literature-review](https://github.com/affaan-m/ECC/tree/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/scientific-thinking-literature-review), [email-ops](https://github.com/affaan-m/ECC/tree/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/email-ops), and [visa-doc-translate](https://github.com/affaan-m/ECC/tree/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/skills/visa-doc-translate) |
| Review visual hierarchy and layout | [UI Craft](https://github.com/educlopez/ui-craft/blob/70b19c6e3683834084fdbfa712a31638f9f5b7a0/.agents/skills/ui-craft/SKILL.md) |

MIT License

Copyright (c) 2026 Arafath Rahman

Copyright (c) 2025 Jesse Vincent

Copyright (c) 2026 Affaan Mustafa

Copyright (c) 2026 Eduardo Calvo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## PDF processing

The bundled PDF integration uses `@hyzyla/pdfium` 3.0.0 and its PDFium WebAssembly binary.

| Preserved file | Purpose |
| --- | --- |
| [LICENSE-wrapper.md](lib/vendor/pdfium/LICENSE-wrapper.md) | MIT license and notices for the JavaScript wrapper. |
| [LICENSE-PDFium.txt](lib/vendor/pdfium/LICENSE-PDFium.txt) | Preserved PDFium notices, including the BSD notice and accompanying Apache license text. The complete file governs the components it identifies. |
| [provenance.json](lib/vendor/pdfium/provenance.json) | Provenance for the bundled wrapper and PDFium artifacts. |

Retain these files with `index.esm.js` and `pdfium.wasm`. The BLACKICE project license does not relicense the wrapper or the WebAssembly binary.

## Fonts

The bundled font files retain their accompanying Open Font License notices:

| Font files | Preserved notice |
| --- | --- |
| `IBMPlexMono-Regular.ttf`, `IBMPlexMono-Medium.ttf` | [ibmplexmono-OFL.txt](public/assets/fonts/ibmplexmono-OFL.txt) |
| `Oxanium-Variable.ttf` | [oxanium-OFL.txt](public/assets/fonts/oxanium-OFL.txt) |
| `ShareTechMono-Regular.ttf` | [sharetechmono-OFL.txt](public/assets/fonts/sharetechmono-OFL.txt) |

Keep the complete font notices, including any reserved font names, with the corresponding fonts. The project license does not replace these notices.

## Electron and packaged runtime components

The application uses Electron. Binary distributions must retain the license and third-party notice files supplied with the exact Electron runtime being packaged, including the notices for its bundled Chromium and other components. Preserve files such as `LICENSE.electron.txt` and `LICENSES.chromium.html` when provided by that distribution; this index does not replace them.

Build dependencies installed through npm also retain their own licenses. `package-lock.json` records package versions and declared license expressions, but those metadata entries do not replace the complete notices included with packages or binary distributions.

## Historical guest-video dependency (retired)

Earlier optional Windows VM Workbench guest-video source used the Go JPEG encoder [github.com/gen2brain/jpegn](https://github.com/gen2brain/jpegn) at v0.6.2 (MIT, copyright 2025 Milan Nikolic). The Workbench and its guest-video distribution were subsequently retired. The former locally linked license, go.mod and go.sum paths do **not** exist in the current source tree and are not claims about current bundled binaries.

This attribution is preserved for historical source provenance. If guest video is reintroduced, a release must include the exact redistributable MIT license text and module/version records for the actual restored component rather than reusing these retired paths.
## Redistribution

Include the root [LICENSE](LICENSE), [NOTICE](NOTICE), and this index in source and binary packages. Preserve the third-party license, attribution, source, and provenance files alongside the components they describe. Follow each component's own terms for its redistribution or modification; do not replace upstream notices with the BLACKICE Apache license.

## Bundled llama.cpp runtime (Windows x64)

The bundled runtime is based on official ggml-org/llama.cpp v1.0.0, binary build b12359, source commit b1b770d90, with BLACKICE's pinned QX4 tool-schema repair. The upstream CPU and Vulkan archives, repaired server, and source patches are SHA-256 pinned in [llama-cpp-bundle.mjs](lib/llama-cpp-bundle.mjs). Packaging preserves the upstream dependency and license files and includes the repair patches and manifest; see [bundled runtime provenance](https://github.com/MoonlightClarity/BLACKICE/blob/main/docs/BUNDLED-LLAMA.md).

llama.cpp is MIT licensed; the complete license is in [llama.cpp-LICENSE](https://github.com/MoonlightClarity/BLACKICE/blob/main/desktop/llama.cpp-LICENSE) and shipped alongside the runtime. The upstream LLVM OpenMP license is preserved in each backend directory. No model weights are bundled.
