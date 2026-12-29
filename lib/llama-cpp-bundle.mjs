import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
export const LLAMA_BUNDLE_VERSION = 'v1.0.0 (b13802)';
export const LLAMA_RUNTIME_ID = 'blackice-b13802-qwen3-unique-parameters-io-v4';
export const LLAMA_RUNTIME_COMMIT = 'cf8334daa97a30a5ec5bae9c16469afbf5999e58';
// QX4 pins bind the accepted model-free native build and deterministic local archive.
// The dedicated release URL is a planned publication target; upload is not attested here.
// No environment variable, installed manifest, or user setting can supply this trust anchor.
export const LLAMA_RUNTIME_REPAIR_PIN = Object.freeze({
  "runtimeId": "blackice-b13802-qwen3-unique-parameters-io-v4",
  "sourceCommit": "cf8334daa97a30a5ec5bae9c16469afbf5999e58",
  "release": "b13802",
  "sourceArchive": {
    "size": 46756910,
    "sha256": "e5e5b16cb29fe3d3e274f7247cdd5a8407f6f9100e200d4782366ac1064ae6db"
  },
  "buildManifest": {
    "schema": "blackice.minicpm.qx4.bundle.v1",
    "size": 5129,
    "sha256": "c59a708d6c27e4a66c786c8758c4b99a3c4dc48678983de403c0a938c5c0fdbf"
  },
  "executable": {
    "size": 14169088,
    "sha256": "35c2f41ca550bd01d38a9ebb8072e19a44fec44cfb7ddc0def3bc8edfaa8e21f"
  },
  "repairArchive": {
    "name": "blackice-b13802-qwen3-unique-parameters-io-v4.zip",
    "url": "https://github.com/MoonlightClarity/BLACKICE/releases/download/runtime-blackice-b13802-qwen3-unique-parameters-io-v4/blackice-b13802-qwen3-unique-parameters-io-v4.zip",
    "size": 19817570,
    "sha256": "4821197eac065a1b2bbaa015fa4f277c53bf2dcd8f0d00e3467b7a7336853d06"
  },
  "archives": {
    "cpu": {
      "name": "llama-b13802-bin-win-cpu-x64.zip",
      "size": 27821196,
      "sha256": "55e3a2d2c357e6b5d44a55c1490e60f8792fc4b31145e370f10ee487d3410a41"
    },
    "vulkan": {
      "name": "llama-b13802-bin-win-vulkan-x64.zip",
      "size": 31226264,
      "sha256": "160ac9b063b8063ce18e9b60c392f868a93806221f6881d2e2072bd0421b0a3b"
    }
  },
  "patches": [
    {
      "name": "llama-qwen3-object-schema.patch",
      "size": 11806,
      "sha256": "12997b062f8effd2f726e1e99750a4b939fecfbea976f01d14a676d790779b21"
    },
    {
      "name": "llama-qwen3-io-compat.patch",
      "size": 5782,
      "sha256": "4f8dff442a969b24901c5dc47882a782f3407d1e927b510430a3fcbf209188f9"
    },
    {
      "name": "llama-qwen3-action-schema.patch",
      "size": 29414,
      "sha256": "7dc42901384f54f93937803b0357be97fa2b173e7ad078eb907e27cf7b436678"
    },
    {
      "name": "llama-qwen3-unique-parameters.patch",
      "size": 20160,
      "sha256": "281be97bab40a7eb0f84eedd2431153d400230434dff13d761d54c8ab305779b"
    }
  ],
  "repairFiles": [
    {
      "path": "bin/ggml-base.dll",
      "size": 892416,
      "sha256": "c4c8b1ae2bba16f3ad8ca932edfb42aa608b0f3b911b445fe63a2378b6c4faf2"
    },
    {
      "path": "bin/ggml-cpu-alderlake.dll",
      "size": 1546752,
      "sha256": "c77cb3858eba10f4811a5b141084453a55106c7d7651309d0ce972a46f1396aa"
    },
    {
      "path": "bin/ggml-cpu-cannonlake.dll",
      "size": 1784320,
      "sha256": "9202912a6eebb6e6d390a192172e97792abbd6ad466f76ae11172884696dc54d"
    },
    {
      "path": "bin/ggml-cpu-cascadelake.dll",
      "size": 1752064,
      "sha256": "f78214368f60c6f2a557dee5640de779ca65e2c9128d8e6b66fbff46bd38241d"
    },
    {
      "path": "bin/ggml-cpu-cooperlake.dll",
      "size": 1761280,
      "sha256": "23fd69030130f4e7685b92d85e237e0e33b513775ca37c15401f0adc06a3ea70"
    },
    {
      "path": "bin/ggml-cpu-haswell.dll",
      "size": 1555456,
      "sha256": "dad0cccd178aea5a75bba2b4bb9f0852681145cb3f018ba5cd5d597f937a336b"
    },
    {
      "path": "bin/ggml-cpu-icelake.dll",
      "size": 1762816,
      "sha256": "ed39be66807dba9ead4610109c04350e3e2e342da2c9b3b7f496e2bfc79a66bb"
    },
    {
      "path": "bin/ggml-cpu-ivybridge.dll",
      "size": 1421824,
      "sha256": "6539422436bd9137633f61ec5b126ed3e5b35fe73e2b89a2e3885a8811e4ec1e"
    },
    {
      "path": "bin/ggml-cpu-piledriver.dll",
      "size": 1416704,
      "sha256": "243bedb7fd6c8f0266a9536b6480b9a568e283b5a47ec3bbf9118abf4db28b7a"
    },
    {
      "path": "bin/ggml-cpu-sandybridge.dll",
      "size": 1393152,
      "sha256": "c029ad2a7c93816ed05490dd499e069e7220e267d5d4200b7a0a066f1bcff141"
    },
    {
      "path": "bin/ggml-cpu-sapphirerapids.dll",
      "size": 2041344,
      "sha256": "7366aa31f97b57102c9e1cb534ee9081e9c097a6bcc4529daa02e589277b343b"
    },
    {
      "path": "bin/ggml-cpu-skylakex.dll",
      "size": 1776128,
      "sha256": "308ceb704f54b1e523f8e834de7345eff71763babea615464402958c03e50974"
    },
    {
      "path": "bin/ggml-cpu-sse42.dll",
      "size": 1015808,
      "sha256": "f955627fd837c13fe2a02f138eeec30adc0f68fdd6189f57c59b910498085de1"
    },
    {
      "path": "bin/ggml-cpu-x64.dll",
      "size": 1003008,
      "sha256": "42e5da8d497ae6a78567411b0aa37e8c72a2a70b3c196338e3f74d6438106268"
    },
    {
      "path": "bin/ggml-cpu-zen4.dll",
      "size": 1772032,
      "sha256": "cc5c501c3a37d2ad289904659de9ed1dfdf427126c2dd3f23e1b419557a7dcf8"
    },
    {
      "path": "bin/ggml-rpc.dll",
      "size": 253952,
      "sha256": "190d16170b46277357fa75dcc146b7bb11766b5ba5086288ef6c88446b8e460d"
    },
    {
      "path": "bin/ggml-vulkan.dll",
      "size": 8555008,
      "sha256": "1b9cc2331fab464a222a9e5ab9d0a469e792e844d1f266705aa66db9c7f99366"
    },
    {
      "path": "bin/ggml.dll",
      "size": 78848,
      "sha256": "d3fba38915aed2a958971d921f075045ce1563e7c41d10cf5df21a95151a3d9b"
    },
    {
      "path": "bin/libomp.dll",
      "size": 856064,
      "sha256": "1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40"
    },
    {
      "path": "bin/llama-server.exe",
      "size": 14169088,
      "sha256": "35c2f41ca550bd01d38a9ebb8072e19a44fec44cfb7ddc0def3bc8edfaa8e21f"
    }
  ],
  "files": [
    {
      "path": "LICENSE",
      "size": 1078,
      "sha256": "94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d"
    },
    {
      "path": "cpu/LICENSE-LLVM-OpenMP",
      "size": 19741,
      "sha256": "fdad1758a9e1f9d5a81e18879b3406772115edc92c24bfa36b70c654f325e8e4"
    },
    {
      "path": "cpu/ggml-base.dll",
      "size": 892416,
      "sha256": "c4c8b1ae2bba16f3ad8ca932edfb42aa608b0f3b911b445fe63a2378b6c4faf2"
    },
    {
      "path": "cpu/ggml-cpu-alderlake.dll",
      "size": 1546752,
      "sha256": "c77cb3858eba10f4811a5b141084453a55106c7d7651309d0ce972a46f1396aa"
    },
    {
      "path": "cpu/ggml-cpu-cannonlake.dll",
      "size": 1784320,
      "sha256": "9202912a6eebb6e6d390a192172e97792abbd6ad466f76ae11172884696dc54d"
    },
    {
      "path": "cpu/ggml-cpu-cascadelake.dll",
      "size": 1752064,
      "sha256": "f78214368f60c6f2a557dee5640de779ca65e2c9128d8e6b66fbff46bd38241d"
    },
    {
      "path": "cpu/ggml-cpu-cooperlake.dll",
      "size": 1761280,
      "sha256": "23fd69030130f4e7685b92d85e237e0e33b513775ca37c15401f0adc06a3ea70"
    },
    {
      "path": "cpu/ggml-cpu-haswell.dll",
      "size": 1555456,
      "sha256": "dad0cccd178aea5a75bba2b4bb9f0852681145cb3f018ba5cd5d597f937a336b"
    },
    {
      "path": "cpu/ggml-cpu-icelake.dll",
      "size": 1762816,
      "sha256": "ed39be66807dba9ead4610109c04350e3e2e342da2c9b3b7f496e2bfc79a66bb"
    },
    {
      "path": "cpu/ggml-cpu-ivybridge.dll",
      "size": 1421824,
      "sha256": "6539422436bd9137633f61ec5b126ed3e5b35fe73e2b89a2e3885a8811e4ec1e"
    },
    {
      "path": "cpu/ggml-cpu-piledriver.dll",
      "size": 1416704,
      "sha256": "243bedb7fd6c8f0266a9536b6480b9a568e283b5a47ec3bbf9118abf4db28b7a"
    },
    {
      "path": "cpu/ggml-cpu-sandybridge.dll",
      "size": 1393152,
      "sha256": "c029ad2a7c93816ed05490dd499e069e7220e267d5d4200b7a0a066f1bcff141"
    },
    {
      "path": "cpu/ggml-cpu-sapphirerapids.dll",
      "size": 2041344,
      "sha256": "7366aa31f97b57102c9e1cb534ee9081e9c097a6bcc4529daa02e589277b343b"
    },
    {
      "path": "cpu/ggml-cpu-skylakex.dll",
      "size": 1776128,
      "sha256": "308ceb704f54b1e523f8e834de7345eff71763babea615464402958c03e50974"
    },
    {
      "path": "cpu/ggml-cpu-sse42.dll",
      "size": 1015808,
      "sha256": "f955627fd837c13fe2a02f138eeec30adc0f68fdd6189f57c59b910498085de1"
    },
    {
      "path": "cpu/ggml-cpu-x64.dll",
      "size": 1003008,
      "sha256": "42e5da8d497ae6a78567411b0aa37e8c72a2a70b3c196338e3f74d6438106268"
    },
    {
      "path": "cpu/ggml-cpu-zen4.dll",
      "size": 1772032,
      "sha256": "cc5c501c3a37d2ad289904659de9ed1dfdf427126c2dd3f23e1b419557a7dcf8"
    },
    {
      "path": "cpu/ggml-rpc.dll",
      "size": 253952,
      "sha256": "190d16170b46277357fa75dcc146b7bb11766b5ba5086288ef6c88446b8e460d"
    },
    {
      "path": "cpu/ggml.dll",
      "size": 78848,
      "sha256": "d3fba38915aed2a958971d921f075045ce1563e7c41d10cf5df21a95151a3d9b"
    },
    {
      "path": "cpu/libomp.dll",
      "size": 856064,
      "sha256": "1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40"
    },
    {
      "path": "cpu/llama-batched-bench-impl.dll",
      "size": 63488,
      "sha256": "17cf68d5bb8d5ce5fda3b3486f5fa5825e20ed77c30ede6d74864a0385535454"
    },
    {
      "path": "cpu/llama-bench-impl.dll",
      "size": 412160,
      "sha256": "819a09f301d8c313813ca72fd79fb5b85b4e3601342f584b0f908858a8459243"
    },
    {
      "path": "cpu/llama-cli-impl.dll",
      "size": 3449856,
      "sha256": "6e8f162b3ec95e206f8556424cc6d231899d60f3877cf387c2a9658b5f518136"
    },
    {
      "path": "cpu/llama-common.dll",
      "size": 8982016,
      "sha256": "d00f8503ee0e5c93957dc45f1384631b4ae78fb347065d0f3e7e9f2d189f70c4"
    },
    {
      "path": "cpu/llama-completion-impl.dll",
      "size": 143360,
      "sha256": "377ac36644a0742d8c207d54d94fa7869af9ea701228265bba7cb146063c5e6b"
    },
    {
      "path": "cpu/llama-fit-params-impl.dll",
      "size": 49152,
      "sha256": "c79abbf7e89b7104d237f020f36ea60b3492893cab29ccc5cbe23659937afb3e"
    },
    {
      "path": "cpu/llama-perplexity-impl.dll",
      "size": 199168,
      "sha256": "6ceb1370cf939dc572a55e5ca48a8918177c0324d8fb6b601baed9189e61db68"
    },
    {
      "path": "cpu/llama-quantize-impl.dll",
      "size": 175104,
      "sha256": "f4c1ae971e855be86b65c62773304f0d5511c28a2b7a38db4a2ae762a1c7fd04"
    },
    {
      "path": "cpu/llama-server-impl.dll",
      "size": 10710016,
      "sha256": "f3084bad02eded23cb308fc50ad26ee247697dc28663b9c07bfeaae13abe96f1"
    },
    {
      "path": "cpu/llama-server.exe",
      "size": 14169088,
      "sha256": "35c2f41ca550bd01d38a9ebb8072e19a44fec44cfb7ddc0def3bc8edfaa8e21f"
    },
    {
      "path": "cpu/llama.dll",
      "size": 4756992,
      "sha256": "168c797d4e320f3e7dddf65ae5b2802f8dbe4bd1f2107a7216977a77aed92303"
    },
    {
      "path": "cpu/mtmd.dll",
      "size": 3520512,
      "sha256": "9e3b7ba2b20dd5b7833477d7450b7b77a45f9b4842152a7f7c58e82e01498714"
    },
    {
      "path": "patches/llama-qwen3-action-schema.patch",
      "size": 29414,
      "sha256": "7dc42901384f54f93937803b0357be97fa2b173e7ad078eb907e27cf7b436678"
    },
    {
      "path": "patches/llama-qwen3-io-compat.patch",
      "size": 5782,
      "sha256": "4f8dff442a969b24901c5dc47882a782f3407d1e927b510430a3fcbf209188f9"
    },
    {
      "path": "patches/llama-qwen3-object-schema.patch",
      "size": 11806,
      "sha256": "12997b062f8effd2f726e1e99750a4b939fecfbea976f01d14a676d790779b21"
    },
    {
      "path": "patches/llama-qwen3-unique-parameters.patch",
      "size": 20160,
      "sha256": "281be97bab40a7eb0f84eedd2431153d400230434dff13d761d54c8ab305779b"
    },
    {
      "path": "vulkan/LICENSE-LLVM-OpenMP",
      "size": 19741,
      "sha256": "fdad1758a9e1f9d5a81e18879b3406772115edc92c24bfa36b70c654f325e8e4"
    },
    {
      "path": "vulkan/ggml-base.dll",
      "size": 892416,
      "sha256": "c4c8b1ae2bba16f3ad8ca932edfb42aa608b0f3b911b445fe63a2378b6c4faf2"
    },
    {
      "path": "vulkan/ggml-cpu-alderlake.dll",
      "size": 1546752,
      "sha256": "c77cb3858eba10f4811a5b141084453a55106c7d7651309d0ce972a46f1396aa"
    },
    {
      "path": "vulkan/ggml-cpu-cannonlake.dll",
      "size": 1784320,
      "sha256": "9202912a6eebb6e6d390a192172e97792abbd6ad466f76ae11172884696dc54d"
    },
    {
      "path": "vulkan/ggml-cpu-cascadelake.dll",
      "size": 1752064,
      "sha256": "f78214368f60c6f2a557dee5640de779ca65e2c9128d8e6b66fbff46bd38241d"
    },
    {
      "path": "vulkan/ggml-cpu-cooperlake.dll",
      "size": 1761280,
      "sha256": "23fd69030130f4e7685b92d85e237e0e33b513775ca37c15401f0adc06a3ea70"
    },
    {
      "path": "vulkan/ggml-cpu-haswell.dll",
      "size": 1555456,
      "sha256": "dad0cccd178aea5a75bba2b4bb9f0852681145cb3f018ba5cd5d597f937a336b"
    },
    {
      "path": "vulkan/ggml-cpu-icelake.dll",
      "size": 1762816,
      "sha256": "ed39be66807dba9ead4610109c04350e3e2e342da2c9b3b7f496e2bfc79a66bb"
    },
    {
      "path": "vulkan/ggml-cpu-ivybridge.dll",
      "size": 1421824,
      "sha256": "6539422436bd9137633f61ec5b126ed3e5b35fe73e2b89a2e3885a8811e4ec1e"
    },
    {
      "path": "vulkan/ggml-cpu-piledriver.dll",
      "size": 1416704,
      "sha256": "243bedb7fd6c8f0266a9536b6480b9a568e283b5a47ec3bbf9118abf4db28b7a"
    },
    {
      "path": "vulkan/ggml-cpu-sandybridge.dll",
      "size": 1393152,
      "sha256": "c029ad2a7c93816ed05490dd499e069e7220e267d5d4200b7a0a066f1bcff141"
    },
    {
      "path": "vulkan/ggml-cpu-sapphirerapids.dll",
      "size": 2041344,
      "sha256": "7366aa31f97b57102c9e1cb534ee9081e9c097a6bcc4529daa02e589277b343b"
    },
    {
      "path": "vulkan/ggml-cpu-skylakex.dll",
      "size": 1776128,
      "sha256": "308ceb704f54b1e523f8e834de7345eff71763babea615464402958c03e50974"
    },
    {
      "path": "vulkan/ggml-cpu-sse42.dll",
      "size": 1015808,
      "sha256": "f955627fd837c13fe2a02f138eeec30adc0f68fdd6189f57c59b910498085de1"
    },
    {
      "path": "vulkan/ggml-cpu-x64.dll",
      "size": 1003008,
      "sha256": "42e5da8d497ae6a78567411b0aa37e8c72a2a70b3c196338e3f74d6438106268"
    },
    {
      "path": "vulkan/ggml-cpu-zen4.dll",
      "size": 1772032,
      "sha256": "cc5c501c3a37d2ad289904659de9ed1dfdf427126c2dd3f23e1b419557a7dcf8"
    },
    {
      "path": "vulkan/ggml-rpc.dll",
      "size": 253952,
      "sha256": "190d16170b46277357fa75dcc146b7bb11766b5ba5086288ef6c88446b8e460d"
    },
    {
      "path": "vulkan/ggml-vulkan.dll",
      "size": 8555008,
      "sha256": "1b9cc2331fab464a222a9e5ab9d0a469e792e844d1f266705aa66db9c7f99366"
    },
    {
      "path": "vulkan/ggml.dll",
      "size": 78848,
      "sha256": "d3fba38915aed2a958971d921f075045ce1563e7c41d10cf5df21a95151a3d9b"
    },
    {
      "path": "vulkan/libomp.dll",
      "size": 856064,
      "sha256": "1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40"
    },
    {
      "path": "vulkan/llama-batched-bench-impl.dll",
      "size": 63488,
      "sha256": "17cf68d5bb8d5ce5fda3b3486f5fa5825e20ed77c30ede6d74864a0385535454"
    },
    {
      "path": "vulkan/llama-bench-impl.dll",
      "size": 412160,
      "sha256": "819a09f301d8c313813ca72fd79fb5b85b4e3601342f584b0f908858a8459243"
    },
    {
      "path": "vulkan/llama-cli-impl.dll",
      "size": 3449856,
      "sha256": "6e8f162b3ec95e206f8556424cc6d231899d60f3877cf387c2a9658b5f518136"
    },
    {
      "path": "vulkan/llama-common.dll",
      "size": 8982016,
      "sha256": "d00f8503ee0e5c93957dc45f1384631b4ae78fb347065d0f3e7e9f2d189f70c4"
    },
    {
      "path": "vulkan/llama-completion-impl.dll",
      "size": 143360,
      "sha256": "377ac36644a0742d8c207d54d94fa7869af9ea701228265bba7cb146063c5e6b"
    },
    {
      "path": "vulkan/llama-fit-params-impl.dll",
      "size": 49152,
      "sha256": "c79abbf7e89b7104d237f020f36ea60b3492893cab29ccc5cbe23659937afb3e"
    },
    {
      "path": "vulkan/llama-perplexity-impl.dll",
      "size": 199168,
      "sha256": "6ceb1370cf939dc572a55e5ca48a8918177c0324d8fb6b601baed9189e61db68"
    },
    {
      "path": "vulkan/llama-quantize-impl.dll",
      "size": 175104,
      "sha256": "f4c1ae971e855be86b65c62773304f0d5511c28a2b7a38db4a2ae762a1c7fd04"
    },
    {
      "path": "vulkan/llama-server-impl.dll",
      "size": 10710016,
      "sha256": "f3084bad02eded23cb308fc50ad26ee247697dc28663b9c07bfeaae13abe96f1"
    },
    {
      "path": "vulkan/llama-server.exe",
      "size": 14169088,
      "sha256": "35c2f41ca550bd01d38a9ebb8072e19a44fec44cfb7ddc0def3bc8edfaa8e21f"
    },
    {
      "path": "vulkan/llama.dll",
      "size": 4756992,
      "sha256": "168c797d4e320f3e7dddf65ae5b2802f8dbe4bd1f2107a7216977a77aed92303"
    },
    {
      "path": "vulkan/mtmd.dll",
      "size": 3520512,
      "sha256": "9e3b7ba2b20dd5b7833477d7450b7b77a45f9b4842152a7f7c58e82e01498714"
    }
  ]
});
export const LLAMA_RUNTIME_PIN = Object.freeze({
  release:'b13802', sourceCommit:LLAMA_RUNTIME_COMMIT, stableRelease:'v1.0.0',
  cpu:{name:'llama-b13802-bin-win-cpu-x64.zip',size:27821196,sha256:'55e3a2d2c357e6b5d44a55c1490e60f8792fc4b31145e370f10ee487d3410a41'},
  vulkan:{name:'llama-b13802-bin-win-vulkan-x64.zip',size:31226264,sha256:'160ac9b063b8063ce18e9b60c392f868a93806221f6881d2e2072bd0421b0a3b'},
});
export const LLAMA_PATCH_NAMES = Object.freeze(['llama-qwen3-object-schema.patch','llama-qwen3-io-compat.patch','llama-qwen3-action-schema.patch','llama-qwen3-unique-parameters.patch']);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => Object.assign(Error(message),{code:'LLAMA_BUNDLE_INTEGRITY'});
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const fileIdentity = value => plain(value) && Number.isSafeInteger(value.size) && value.size >= 0 && /^[a-f0-9]{64}$/.test(value.sha256 || '');
const safeName = name => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
const runtimePath = value => value === 'LICENSE' || typeof value === 'string' && value.split('/').length === 2 && (
  ['cpu','vulkan'].includes(value.split('/')[0]) && safeName(value.split('/')[1]) && (/\.dll$/.test(value) || value.endsWith('/llama-server.exe') || value.split('/')[1].startsWith('LICENSE')) ||
  value.split('/')[0] === 'patches' && LLAMA_PATCH_NAMES.includes(value.split('/')[1]));
const repairPath = value => typeof value === 'string' && /^bin\/[^/]+$/.test(value) && safeName(value.slice(4)) && (value === 'bin/llama-server.exe' || value.endsWith('.dll'));
const records = (values, validPath) => {
  if (!Array.isArray(values) || !values.length) throw fail('The runtime file inventory is missing.');
  const seen = new Set();
  return values.map(value => {
    if (!fileIdentity(value) || !validPath(value.path) || seen.has(value.path.toLowerCase())) throw fail('The runtime file inventory contains an invalid or duplicate path.');
    seen.add(value.path.toLowerCase());
    return {path:value.path,size:value.size,sha256:value.sha256};
  }).sort((a,b)=>a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
};
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
export function validateLlamaRepairPin(pin) {
  if (!plain(pin)) throw Object.assign(Error('The repaired bundled runtime has not been qualified. Supply the accepted QX4 pins before packaging or execution.'),{code:'LLAMA_REPAIR_UNQUALIFIED'});
  if (pin.runtimeId !== LLAMA_RUNTIME_ID || pin.sourceCommit !== LLAMA_RUNTIME_COMMIT || pin.release !== 'b13802' ||
      !fileIdentity(pin.sourceArchive) || !fileIdentity(pin.buildManifest) || pin.buildManifest.schema !== 'blackice.minicpm.qx4.bundle.v1' ||
      !fileIdentity(pin.executable) || pin.executable.size <= 0) throw fail('The runtime repair provenance is invalid.');
  const artifact=pin.repairArchive;
  let url;try{url=new URL(artifact?.url);}catch{throw fail('The portable repair archive URL is invalid.');}
  const parts=url.pathname.split('/'),tag=parts[5];
  if (!fileIdentity(artifact) || artifact.size<=0 || artifact.name!==pin.runtimeId+'.zip' ||
      url.origin!=='https://github.com' || url.username || url.password || url.search || url.hash ||
      ![pin.runtimeId,'runtime-'+pin.runtimeId].includes(tag) ||
      url.pathname!=='/MoonlightClarity/BLACKICE/releases/download/'+tag+'/'+artifact.name)
    throw fail('The repair archive must be a pinned, dedicated BLACKICE runtime asset.');
  for (const backend of ['cpu','vulkan']) {
    const asset = pin.archives?.[backend];
    if (!fileIdentity(asset) || asset.size <= 0 || asset.name !== LLAMA_RUNTIME_PIN[backend].name) throw fail('The official runtime archive identity is invalid.');
  }
  if (!Array.isArray(pin.patches) || pin.patches.length !== LLAMA_PATCH_NAMES.length) throw fail('All reviewed source patches are required.');
  const patches = LLAMA_PATCH_NAMES.map(name => {
    const matching = pin.patches.filter(item=>item?.name === name);
    if (matching.length !== 1 || !fileIdentity(matching[0]) || matching[0].size <= 0) throw fail('A reviewed source patch identity is invalid.');
    return {name,size:matching[0].size,sha256:matching[0].sha256};
  });
  const repairFiles = records(pin.repairFiles,repairPath), files = records(pin.files,runtimePath);
  if (repairFiles.length !== 20 || repairFiles.filter(file=>file.path.endsWith('.dll')).length !== 19) throw fail('The repair bundle must contain its complete twenty-file runtime closure.');
  const matchesExecutable = file => file && file.size === pin.executable.size && file.sha256 === pin.executable.sha256;
  if (!matchesExecutable(repairFiles.find(file=>file.path === 'bin/llama-server.exe'))) throw fail('The repair executable does not match its accepted identity.');
  for (const backend of ['cpu','vulkan']) if (!matchesExecutable(files.find(file=>file.path === backend+'/llama-server.exe'))) throw fail('Both backend variants must contain the same accepted repaired executable.');
  if (!files.some(file=>file.path === 'LICENSE')) throw fail('The runtime license is missing from the trusted inventory.');
  for (const patch of patches) {
    const file = files.find(file=>file.path === 'patches/'+patch.name);
    if (!file || file.size !== patch.size || file.sha256 !== patch.sha256) throw fail('The shipped patch does not match its accepted identity.');
  }
  return {
    runtimeId:pin.runtimeId,sourceCommit:pin.sourceCommit,release:pin.release,
    sourceArchive:{size:pin.sourceArchive.size,sha256:pin.sourceArchive.sha256},
    buildManifest:{schema:pin.buildManifest.schema,size:pin.buildManifest.size,sha256:pin.buildManifest.sha256},
    executable:{size:pin.executable.size,sha256:pin.executable.sha256},
    repairArchive:{name:artifact.name,url:artifact.url,size:artifact.size,sha256:artifact.sha256},
    archives:Object.fromEntries(['cpu','vulkan'].map(backend=>[backend,{name:pin.archives[backend].name,size:pin.archives[backend].size,sha256:pin.archives[backend].sha256}])),
    patches,repairFiles,files,
  };
}

/** Verify the portable build manifest against source-pinned identities, never its own claims. */
export function verifyLlamaRepairManifest(bytes, repairPin) {
  const pin = validateLlamaRepairPin(repairPin);
  if (!Buffer.isBuffer(bytes) || bytes.length !== pin.buildManifest.size || digest(bytes) !== pin.buildManifest.sha256)
    throw fail('The portable repair manifest does not match its accepted bytes.');
  let manifest;
  try { manifest = JSON.parse(bytes.toString('utf8')); } catch { throw fail('The portable repair manifest is invalid JSON.'); }
  const keys = (value,names) => plain(value) && same(Object.keys(value).sort(),[...names].sort());
  if (!keys(manifest,['schema','runtimeId','sourceCommit','release','archive','patches','files']) ||
      manifest.schema !== pin.buildManifest.schema || manifest.runtimeId !== pin.runtimeId ||
      manifest.sourceCommit !== pin.sourceCommit || manifest.release !== pin.release ||
      !keys(manifest.archive,['bytes','sha256']) || manifest.archive.bytes !== pin.sourceArchive.size ||
      manifest.archive.sha256 !== pin.sourceArchive.sha256)
    throw fail('The portable repair manifest has unexpected or mismatched provenance.');
  if (!Array.isArray(manifest.files) || manifest.files.some(file=>
      !keys(file,['name','relativePath','bytes','sha256']) || typeof file.relativePath !== 'string' ||
      file.name !== path.posix.basename(file.relativePath)) ||
      !same(records(manifest.files.map(file=>({path:file.relativePath,size:file.bytes,sha256:file.sha256})),repairPath),pin.repairFiles))
    throw fail('The portable repair manifest does not match the accepted twenty-file closure.');
  if (!Array.isArray(manifest.patches) || manifest.patches.length !== LLAMA_PATCH_NAMES.length ||
      manifest.patches.some(patch=>!keys(patch,['name','bytes','sha256'])))
    throw fail('The portable repair manifest must identify all reviewed patches.');
  const patches = LLAMA_PATCH_NAMES.map(name=>{
    const matches=manifest.patches.filter(patch=>patch.name===name);
    if(matches.length!==1)throw fail('The portable repair manifest has a missing or duplicate patch.');
    return {name,size:matches[0].bytes,sha256:matches[0].sha256};
  });
  if(!same(patches,pin.patches))throw fail('The portable repair patch identities do not match the accepted patches.');
  return manifest;
}

export function llamaBundleManifest(pin) {
  const accepted = validateLlamaRepairPin(pin);
  const provenance = {
    schema:'blackice.llama-runtime-provenance.v1',runtimeId:accepted.runtimeId,
    upstream:{release:accepted.release,sourceCommit:accepted.sourceCommit,sourceArchive:accepted.sourceArchive,archives:accepted.archives},
    buildManifest:accepted.buildManifest,repairArchive:accepted.repairArchive,patches:accepted.patches,executable:accepted.executable,
  };
  return {schema:'blackice.llama-runtime-bundle.v2',version:LLAMA_BUNDLE_VERSION,runtimeId:accepted.runtimeId,provenance,files:accepted.files};
}
export async function verifyLlamaFileTree(root, expectedFiles, {manifestBytes} = {}) {
  const info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw fail('The runtime root must be an ordinary directory.');
  const expected = new Map(expectedFiles.map(file=>[file.path,file]));
  if (manifestBytes) expected.set('manifest.json',{path:'manifest.json',size:manifestBytes.length,sha256:digest(manifestBytes)});
  const directories = new Set();
  for (const name of expected.keys()) {
    const parts = name.split('/');
    for (let i=1;i<parts.length;i++) directories.add(parts.slice(0,i).join('/'));
  }
  const visited = new Set();
  async function visit(directory, prefix='') {
    const entries = await fs.readdir(directory,{withFileTypes:true}), names = new Set();
    for (const entry of entries) {
      const relative = prefix+entry.name, key = entry.name.toLowerCase();
      if (names.has(key)) throw fail('The runtime contains case-colliding paths.');
      names.add(key);
      const filename = path.join(directory,entry.name), stat = await fs.lstat(filename);
      if (stat.isSymbolicLink()) throw fail('The runtime contains a linked path.');
      if (stat.isDirectory()) {
        if (!directories.has(relative)) throw fail('The runtime contains an unlisted directory.');
        await visit(filename,relative+'/');
      } else {
        const record = expected.get(relative);
        if (!stat.isFile() || !record || stat.size !== record.size || digest(await fs.readFile(filename)) !== record.sha256) throw fail('The runtime contains an unlisted, missing, or altered file.');
        visited.add(relative);
      }
    }
  }
  await visit(root);
  if (visited.size !== expected.size) throw fail('The runtime is missing a required file.');
}
export function createLlamaBundleVerifier(pin) {
  return async ({root,expected}={}) => {
    const manifest = llamaBundleManifest(pin), bytes = Buffer.from(JSON.stringify(manifest,null,2)+'\n');
    await verifyLlamaFileTree(root,manifest.files,{manifestBytes:bytes});
    const receipt = {
      schema:'blackice.llama-runtime-verification.v1',runtimeId:manifest.runtimeId,version:manifest.version,
      manifest:{size:bytes.length,sha256:digest(bytes)},inventorySha256:digest(JSON.stringify(manifest.files)),
      executable:manifest.provenance.executable,provenance:manifest.provenance,files:manifest.files,
      bytes:manifest.files.reduce((sum,file)=>sum+file.size,0),
    };
    if (expected !== undefined && (!plain(expected) || !same(receipt,expected))) throw fail('The packaged runtime does not match the verified preparation receipt.');
    return receipt;
  };
}
export const verifyLlamaBundle = createLlamaBundleVerifier(LLAMA_RUNTIME_REPAIR_PIN);
// Explicit internal test seam: production callers use the fixed verifier above.
export const llamaBundleTest = Object.freeze({createVerifier:createLlamaBundleVerifier});
export const defaultBundleRoot = () => typeof process.resourcesPath === 'string' ? path.join(process.resourcesPath, 'llama.cpp') : null;
export async function inspectLlamaBundle({root = defaultBundleRoot(), platform = process.platform, arch = process.arch, run = execute, verify = verifyLlamaBundle} = {}) {
  const unavailable = message => ({available:false,source:'unavailable',version:LLAMA_BUNDLE_VERSION,runtimeId:LLAMA_RUNTIME_ID,backend:null,message});
  if (platform !== 'win32' || arch !== 'x64') return unavailable('The bundled runtime is available for Windows x64. An existing local server or custom runtime can still be used.');
  if (!root) return unavailable('Bundled runtime unavailable in this development checkout. Prepare the pinned runtime or use a custom executable.');
  let integrity;
  try { integrity = await verify({root}); }
  catch (error) { return unavailable(error.code === 'LLAMA_REPAIR_UNQUALIFIED' ? error.message : 'The bundled runtime failed its integrity check. Repair BLACKICE; model files and settings are untouched.'); }
  const identity = {version:LLAMA_BUNDLE_VERSION,runtimeId:integrity.runtimeId,manifestSha256:integrity.manifest.sha256,inventorySha256:integrity.inventorySha256};
  const cpu = path.join(root,'cpu','llama-server.exe'), vulkan = path.join(root,'vulkan','llama-server.exe');
  try {
    const probe = await run(vulkan,['--list-devices'],{cwd:path.dirname(vulkan),windowsHide:true,timeout:10000,maxBuffer:65536});
    if (/^\s*Vulkan\d+:\s+\S/m.test(probe.stdout || '')) return {available:true,source:'bundled',...identity,backend:'Vulkan',executablePath:vulkan,fallbackPath:cpu,message:'Bundled runtime ready. Compatible Vulkan GPU detected; CPU fallback is included.'};
  } catch { /* Driver absence/failure is ordinary: use the independent CPU dependency set. */ }
  try { await run(cpu,['--version'],{cwd:path.dirname(cpu),windowsHide:true,timeout:10000,maxBuffer:65536}); }
  catch { return unavailable('The bundled CPU runtime cannot start on this computer. Use a compatible custom runtime or external server.'); }
  return {available:true,source:'bundled',...identity,backend:'CPU',executablePath:cpu,message:'Bundled runtime ready. CPU selected because no working Vulkan device was detected.'};
}
