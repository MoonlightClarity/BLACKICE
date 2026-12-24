# Live Demo: 57-Minute End-to-End Intelligence Analysis

<p align="center">
  <a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">
    <img src="https://raw.githubusercontent.com/MoonlightClarity/BLACKICE/main/docs/screenshots/blackice-demo.gif" alt="BLACKICE Live Demo: 57-Minute End-to-End Intelligence Analysis (Gemini Web + Neon + BLACKICE)" width="100%" />
  </a>
</p>

<p align="center">
  <strong><a href="https://www.youtube.com/watch?v=g6vcYIN7DMc">▶ Watch the Full 57-Minute Live Demo on YouTube</a></strong>
</p>

> **Provenance:** This entire investigation and video—primary-source OSINT collection, quantitative modeling, visual authoring, narration, live UI capture, and final assembly—was produced end-to-end through **Gemini Web with Neon driving BLACKICE**. Zero synthetic overlays, zero staged shortcuts, and zero feature-tour fluff.

Most AI demos are 90-second highlight reels of toy prompts. This demo takes the opposite approach: a single, uninterrupted **57-minute intelligence investigation** driven live from a blank BLACKICE workspace to a calibrated **ICD-203 assessment**, a **10,000-run Monte Carlo critical-path model**, and a custom **Draw Studio vector briefing graphic**.

**Key Intelligence Question (as of December 20, 2026):**
*Will transmission and interconnection queues, or physical equipment lead times (large power transformers ≥ 100 MVA and heavy-frame gas turbines), be the primary binding constraint on U.S. hyperscale AI data-center capacity additions in PJM and ERCOT through December 2028?*

**Bottom Line Up Front (BLUF):**
**Sequential Dual-Gate Bifurcation — High Confidence, Likely (75–85%).** Neither grid queues nor equipment lead times bind uniformly across the U.S. market. Greenfield front-of-the-meter campuses in PJM (55.3-month median) and ERCOT's newly formalized Batch Zero Studied pool (45.1-month median) are 95%–99.9% grid-and-regulatory bound. Pre-queued ERCOT Base sites (31.6 months), PJM behind-the-meter co-location campuses (34.8 months), and Bring-Your-Own-Generation gas turbine builds (49.4 months) clear the grid gate only to become 97.7%–100% physical-equipment bound by large power transformers, generator step-up units, and heavy-frame gas turbines.

**What Happens Live Inside BLACKICE:**
- **Analytic Framing (`Analysis` Workbench):** Locking in the KIQ, 24-month cutoff, four mutually exclusive hypotheses (H1–H4), and falsification criteria before opening a single external source.
- **Primary-Source OSINT (`Browser`):** Pulling live regulatory filings and supply-chain benchmarks from PJM, ERCOT, FERC, Wood Mackenzie/DOE/BLS, and GE Vernova—catching counter-intuitive signals like PJM's downward 2027–2029 load revisions and ERCOT's 180 GW Batch Zero overhaul.
- **Quantitative Verification & Stress-Testing (`Runtime` & Local Workspace):** Running a 10,000-trial Monte Carlo critical-path simulation across five project archetypes plus three adversarial sensitivity sweeps (25% faster LPT ramp, modular bridge-power ceilings, and a 35% 2027 capex pullback).
- **ICD-203 Tradecraft & Red-Teaming (`Analysis`):** Scoring hypotheses via Analysis of Competing Hypotheses (ACH), logging explicit collection gaps and reversal conditions, and calibrating confidence vs. likelihood.
- **Executive Visualization (`Draw` Studio):** Authoring a vector briefing graphic pairing the five-archetype critical-path bars against the December 2028 cutoff, ACH matrix, and four dated 2026–2028 signposts.

<details>
<summary><strong>Chapters, Primary Sources & Session Artifacts</strong></summary>

#### Chapters
- [`00:00`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=0s) — Framing the KIQ & Scope (Dec 2026 – Dec 2028)
- [`04:06`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=246s) — Competing Hypotheses (H1–H4) & Falsification Criteria
- [`08:36`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=516s) — Primary OSINT: PJM 2026 Long-Term Load Forecast
- [`12:36`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=756s) — Primary OSINT: PJM Capacity Auctions & Shortfalls
- [`17:03`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1023s) — Primary OSINT: ERCOT Batch Zero PUC Filing (180 GW)
- [`21:48`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1308s) — Primary OSINT: FERC Co-Location Tariff Order (EL26-67)
- [`27:15`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1635s) — Primary OSINT: LPT, GSU & Gas Turbine Supply Chains
- [`32:35`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=1955s) — Quantitative Verification: 10,000-Run Critical-Path Model
- [`37:36`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=2256s) — Sensitivity Stress-Testing & Break-Even Boundaries
- [`42:52`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=2572s) — ICD-203 Synthesis, ACH Matrix & Red-Team Audit
- [`48:14`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=2894s) — Draw Studio: Executive Intelligence Graphic
- [`53:01`](https://www.youtube.com/watch?v=g6vcYIN7DMc&t=3181s) — Dated Signposts (2026–2028), Provenance & Final BLUF

#### Primary Sources Examined Live
- PJM Inside Lines — 2026 Long-Term Load Forecast (Jan 14, 2026)
- PJM Interconnection — 2027/2028 Base Residual Auction Report (plus 2028/29 BRA & IMM data)
- ERCOT — Batch Zero Verification PUC Open Meeting Filing (Dec 17, 2026)
- FERC — Fact Sheet on PJM Co-Location & Behind-the-Meter Rules (Dec 18, 2025 / EL26-67)
- Energy Solutions / Wood Mackenzie / DOE / BLS — Transformer Lead Times & PPI Benchmarks (Nov 2026)
- Utility Dive / GE Vernova — Heavy-Frame Gas Turbine Backlog Disclosures (80–100 GW)

#### Artifacts Produced During the Session
- `verify_bottlenecks.py` — 10,000-run Monte Carlo critical-path simulation
- `quant_results.json` — Five-archetype lead-time distributions and binding-constraint shares
- `evidence_ledger.csv` — Primary-source evidence and provenance ledger
- `icd203_assessment_brief.md` — Full written ICD-203 intelligence brief
- **Draw Studio SVG** — Executive critical-path, ACH, and dated signpost graphic

</details>
