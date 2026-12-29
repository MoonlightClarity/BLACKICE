# Run a model on a Colab GPU (Deprecated)

> **Deprecated:** The Google Colab Remote GPU feature is deprecated and hidden from active setup because Colab GPU allocation is too unreliable in practice. Use **Local models** (`llama.cpp`, Ollama, LM Studio) or an **API connection** instead. If you still have an active Colab runtime from an earlier version, BLACKICE still lets you **Stop** it cleanly (or stop it directly in [Colab](https://colab.research.google.com) under **Runtime → Manage sessions**).

---

*Legacy reference below:*

A paid Google AI plan (the one behind higher Antigravity limits) includes Colab compute units: 200 a month on AI Pro. Free trials and storage-only plans do not.

**Free accounts:** without compute units this breaks Colab's [terms](https://research.google.com/colaboratory/faq.html), which ban SSH on free runtimes. Free runtimes are also unstable: GPUs are not guaranteed and can disconnect at any time. Google may restrict your account.

## Set up

1. Get compute units: a paid Google AI plan, or the [Colab plans page](https://colab.research.google.com/signup).
2. Install [Python 3.10+](https://www.python.org/downloads/).
3. Open **Config → Models → Local models → Remote GPU**.
4. Press **Install Colab tool**.
5. Press **Sign in**, tick every permission, and paste the code back.
6. Choose a GPU and press **Start**.
7. In Chat, pick the **Colab GPU** model. Press **Stop** when done.

## GPUs and models

The default is **Qwen4 35B Uncensored at 6-bit with 272k context on an A100**, [SC117's abliterated build](https://huggingface.co/SC117/Qwen4-35B-A3B-abliterated-UD-GGUF); the original model is also listed. Colab does not always have an A100 free; if Start says so, try again or choose an L4, which runs the 4-bit build with 64k context. Change either beside **Start**.

| GPU | Units an hour | Tested models |
|---|---|---|
| T4, 16 GB | 1.32 | Qwen3.5 9B |
| L4, 24 GB | 2.73 | Qwen4 35B at 4-bit, 64k; Qwen3.8 27B |
| A100, 40 GB | 9.59 | Qwen4 35B Uncensored at 6-bit, 272k |

H100 and G4 are not tested.

Keep reasoning on with the uncensored build: its author measures more refusals with it off. It runs with the model card's sampling settings.

Start usually takes 3 to 10 minutes. It sets up a blank Colab machine, so llama.cpp and the model download there again, not to your computer. It stays set up until it is stopped.

In the model picker the rented model is listed in its own **Colab GPU** group, apart from local and API models. While it is stopped, choosing it opens these settings; nothing spends units until you press **Start**.

Add any GGUF model from Hugging Face under **Add models**; **Remove model** takes yours off the list again. For a split model, name its first file. **Refresh** asks Colab again and reconnects to a runtime that could not be reached.

A runtime runs, and uses units, until you press **Stop**. Set **Stop at** to have it stopped at a time on your computer's clock. Under **Automatic stops** you can also have it stopped after some idle minutes or when BLACKICE closes; both are off unless you turn them on. Left running, it is picked up again when you reopen BLACKICE, and **Stop at** still applies while BLACKICE is closed, as long as the computer is on. Colab can also reclaim a runtime itself.

One stop is on to begin with: when about 10 minutes of units remain. Without it, a lower-tier GPU can carry on into the free tier without saying so.

If a runtime cannot be stopped from BLACKICE, stop it in [Colab](https://colab.research.google.com) under **Runtime → Manage sessions**. Do not give other people access to your runtime.
