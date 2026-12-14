# Run a model on a Colab GPU

A paid Google AI plan (the one behind higher Antigravity limits) includes Colab compute units: 200 a month on AI Pro. Free trials and storage-only plans do not.

**Free accounts:** without compute units this breaks Colab's [terms](https://research.google.com/colaboratory/faq.html), which ban SSH on free runtimes. Free runtimes are also unstable: GPUs are not guaranteed and can disconnect at any time. Google may restrict your account.

## Set up

1. Get compute units: a paid Google AI plan, or the [Colab plans page](https://colab.research.google.com/signup).
2. Install [Python 3.10+](https://www.python.org/downloads/).
3. Open **Config → Models → Local models → Remote GPU**.
4. Press **Install Colab tool**.
5. Press **Sign in**, tick every permission, and paste the code back.
6. Choose a GPU and press **Start**.
7. In Chat, pick the **Remote GPU** model. Press **Stop** when done.

## GPUs

| GPU | VRAM |
|---|---|
| T4 | 16 GB |
| L4 | 24 GB |
| A100 | 40 GB |
| H100 | 80 GB |
| G4 | 96 GB |

A T4 costs about 1.3 units an hour. BLACKICE stops the runtime when it closes, after 30 idle minutes, and when about 10 minutes of units remain. Without that last stop, a lower-tier GPU can carry on into the free tier without saying so; you can turn it off under **Model and automatic stop**.

If a runtime cannot be stopped from BLACKICE, stop it in [Colab](https://colab.research.google.com) under **Runtime → Manage sessions**. Do not give other people access to your runtime.
