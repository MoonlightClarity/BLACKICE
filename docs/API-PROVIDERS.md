# API providers

Use **Config → Models → Add API** to connect a model service with an API key or a compatible server address. A saved connection supplies models to the Chat model picker. **Accounts** holds the native Codex account connection, and **Local models** holds local runtime controls.

**Config → App connections** serves a different purpose: it lets an outside assistant, such as ChatGPT or Gemini, use BLACKICE's tools. It does not add that assistant's models to the BLACKICE model picker.

## Add a connection

1. Open **Config → Models → Add API** and choose **Connect another endpoint**. There are also **Set up OpenRouter** and **Set up Mistral API** shortcuts.
2. Choose a **Provider**. The form supplies its API address and protocol, along with links to the provider's documentation and key page.
3. Enter the API key or request headers the service requires. For **Custom API**, enter the address and select the protocol yourself.
4. Select **Check connection** or **Load models**. These read the form and request a live model list; they do not save the connection or send a model prompt.
5. Select the models you want, then choose **Save connection**. If the service does not list models, enter its **Exact model ID** and choose **Add model ID** before saving.
6. Choose the saved model in Chat. To change the app-wide default, set it separately in **Config → General**.

Adding, checking or enabling a connection does not choose a new default or change the model saved in an existing conversation.

## Supported protocols and presets

A preset fills in connection settings for the protocol shown below. It does not add every feature of the provider's own API.

| Protocol | Presets |
| --- | --- |
| OpenAI Responses | OpenAI |
| Anthropic Messages | Anthropic |
| OpenAI Chat Completions compatible | OpenRouter, Kilo Gateway, Kilo free models, Pollinations, Mistral API, Groq, Cerebras, Google Gemini, NVIDIA NIM, Hugging Face, DeepInfra |
| Local Chat Completions compatible | Ollama, LM Studio, llama.cpp |
| Choose one of the three protocols | Custom API |

The Gemini preset uses Google's OpenAI compatibility API. It does not expose Google's native Interactions, file-upload or provider-managed tool APIs. The NVIDIA preset uses its hosted LLM endpoint; other model-specific endpoints may need a custom connection. Use [Local models](local-models.md) for local model loading and unloading.

**Pollinations Classic** is retained for existing connections. Its editor offers **Use Pollinations settings** to prepare a draft with the current preset. Check the new key and model IDs, then save the draft to apply it.

Presets and their reference links are defined in [public/provider-catalog.mjs](../public/provider-catalog.mjs). Available models, prices and account limits can change; the provider's live response and account settings determine access.

## Add or refresh models

Select a saved connection and choose **Manage models / Add models**. Search its catalog by name or model ID, or filter by context size, tools, vision input, and free or zero-price models. These filters describe information reported by the provider. A zero price does not promise unlimited use, and an unknown capability does not count as supported.

Selections are kept as you move between result pages. Choose **Save selected models** to apply your changes. An exact model ID can be added even when catalog lookup is unavailable.

**Refresh model list and limits** has an additional effect for an unchanged saved connection: after a complete, nonempty live catalog is retrieved, BLACKICE removes saved IDs the provider no longer lists. It also clears any default that points to a removed ID. The result tells you what was removed; existing conversation history is kept. Failed, empty or superseded responses do not remove selections. Ordinary catalog browsing and **Check connection** do not perform this cleanup.

Before cleanup, a saved model absent from the current catalog is marked **Not listed**. If some limits could not be retrieved, the refresh button becomes **Retry model limits**.

## If a provider is missing from the picker

Expand **Hidden providers** in the Chat model picker or the API connection list, then choose **Restore**. Hiding a provider only removes it from model menus; its saved connection and running chats remain.

If the provider is disabled, choose **Enable connection**. If it needs credentials, choose **Set up connection**. Use **Add a provider** in the Chat picker to open setup for a provider you have not connected.

## What a connection check tells you

| Result | Meaning |
| --- | --- |
| Catalog available | The service returned a valid model list. |
| Credentials verified | A supported authenticated catalog or account check accepted the supplied credentials. |
| Public catalog loaded | The model list is public; reading it does not verify an entered key. |
| Model generation | Not tested by an API connection check. A real request can still fail because of account access, credits, rate limits or model features. |

If lookup fails, BLACKICE keeps your draft and selected IDs. Previously retrieved results may be shown as stale. Reading a catalog is not evidence that a model can complete an agent task.

## Change saved credentials

Leave **API key** blank to keep the existing key for an unchanged API address and protocol. Enter a key to replace it, or select **Remove saved API key** to clear it. A saved replacement or removal takes precedence over older profile or environment values and remains in effect after restart.

These actions do not edit the profile's `.env` file. Connections without a saved replacement or removal continue using their configured credential sources. Changing the API origin or protocol requires an explicit key/header choice; BLACKICE does not copy credentials to the new target automatically.

Blank request headers keep the saved set. Replacement headers replace the whole set; **Remove saved headers** clears it.

## For maintainers

Check current official API documentation before changing a preset, and check a read-only catalog response where available. Record what the implemented protocol supports. Keep public catalog access separate from key verification and model generation.

Catalog/parser changes need fixtures for the documented response shape. Provider-specific continuation data must survive streaming, saved conversation history and later tool requests. Do not fill unknown limits with guesses, advertise an unimplemented protocol, or turn a current zero-price listing into a permanent free-tier promise.
