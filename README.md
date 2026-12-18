# calling-benchmark

**An open-source, reproducible benchmark harness for evaluating human-in-the-loop calling APIs vs. AI voice agents on real business phone calls.**

Measure **turnaround time**, **dialed completion reliability**, **structured JSON accuracy**, **transcript-verified answer quality**, and **cost per completed call** across US and Canadian business phone calls in under 5 minutes.

---

## Why This Exists

Most voice benchmarks test synthetic audio latency or scripted sandbox conversations. Real-world business phone calls fail in completely different ways:

- **IVR menus & phone trees** ("Press 2 for parts, stay on the line for an operator")
- **Hold queues & transfers** (3–12 minutes of hold music before a live desk picks up)
- **Gatekeepers & social context** (front-desk staff hanging up on robotic voices or asking clarifying follow-up questions)
- **Structured data extraction** (returning typed JSON—booleans, prices, dates—that actually matches what the business said on the recording)
- **Total wall-clock turnaround vs. cost** (AI voice connects in seconds for pennies/minute when it works; human-in-the-loop takes a few minutes to pick up and costs ~$1/connected min, but handles IVRs, hold queues, and nuanced conversations without hanging up)

`calling-benchmark` gives developers, AI newsletter writers, and independent evaluators a neutral, zero-bloat TypeScript harness to run the exact same scenario set across **HumanCalls.ai**, **Vapi**, or custom providers—and publish reproducible reports via PR.

---

## 5-Minute Quickstart

Requires **Node.js 20+** and `pnpm` (or `npm`).

```bash
git clone https://github.com/Hire-Overseas/calling-benchmark.git
cd calling-benchmark
pnpm install
cp .env.example .env
```

### 1. Run a zero-cost dry run first (no network calls)

```bash
pnpm bench --provider humancalls --scenarios scenarios/sample-business-inquiries.json --dry-run --out runs/dry-run
```

This runs all 10 sample scenarios against the deterministic mock provider and writes:
- `runs/dry-run/results.json` — structured telemetry, schema validation diagnostics, and summary metrics
- `runs/dry-run/report.md` — GitHub-flavored Markdown report ready for a PR or write-up

### 2. Run against real targets (live mode)

`scenarios/sample-business-inquiries.json` intentionally uses fictional `555-01xx` placeholder numbers, and **live mode refuses to dial placeholder numbers** as a safety guardrail.

1. Copy the template to your own file and fill in real businesses **for which you have a legitimate inquiry**:
   ```bash
   cp scenarios/sample-business-inquiries.json scenarios/my-targets.json
   ```
2. Add your API key(s) to `.env` (see `.env.example`):
   - **HumanCalls.ai:** `HUMANCALLS_API_KEY`
   - **Vapi:** `VAPI_API_KEY`, `VAPI_ASSISTANT_ID`, `VAPI_PHONE_NUMBER_ID`
3. Run one or more providers politely (`--concurrency 1` by default):
   ```bash
   pnpm bench --provider humancalls --scenarios scenarios/my-targets.json --out runs/humancalls-live
   pnpm bench --provider vapi       --scenarios scenarios/my-targets.json --out runs/vapi-live
   ```

### 3. Grade transcript accuracy (0–3 rubric) & re-score

Automated JSON schema validation catches missing required fields and wrong types, but only listening to the recording or reading the transcript proves whether the extracted values are **factually true**.

Apply manual QA ratings interactively or from a JSON file:

```bash
# Interactive transcript walkthrough
pnpm bench score runs/humancalls-live/results.json --interactive --reviewer "@yourhandle"

# Or apply a pre-written ratings map ({ "<scenario_id>": { "score": 3, "notes": "..." } })
pnpm bench score runs/humancalls-live/results.json --qa qa-ratings.json
```

---

## Metrics Measured & Formulas

All scoring is pure, deterministic TypeScript (`src/scoring.ts`)—no LLM-as-a-judge arithmetic.

| Metric | Definition & Formula |
| --- | --- |
| **Request → Connected (p50 / p90)** | Elapsed seconds from `requested_at` to `connected_at` across all calls that connected, aggregated via R-7 linear interpolation percentile (matching NumPy / Excel `PERCENTILE.INC`). |
| **Request → Completed (p50 / p90)** | End-to-end elapsed seconds from `requested_at` to `completed_at` across completed calls (includes queue wait, dialing, conversation, and post-call summary/analysis). |
| **Completion Rate (of dialed calls)** | `(completed_calls / dialed_calls) * 100`. Pre-dial policy declines or cancellations (`dialed = false`) are reported separately so safety blocks aren't conflated with telephony or agent failures. |
| **Structured JSON Schema Pass Rate** | Percentage of completed calls where **all required `collect` fields are present & non-null** AND **every non-null field strictly matches its declared type** (`string` non-empty, finite `number`, `boolean`, or valid calendar `YYYY-MM-DD` `date`). |
| **Mean Field Compliance %** | Mean across completed calls of `(schema_valid_fields / total_collect_fields) * 100`. Optional `null` fields are schema-valid. |
| **Mean Field Population %** | Mean across completed calls of `(non_null_fields / total_collect_fields) * 100`. Surfaces providers that pass schema checks by leaving optional fields `null`. |
| **Field Accuracy Rubric (0–3)** | Human QA score verifying extracted `outcome` against the call transcript/recording:<br>• **0** — Wrong, hallucinated, or contradicts transcript<br>• **1** — Major omissions or unverified/ambiguous core answers<br>• **2** — Core fields accurate; minor formatting issue or optional detail missed<br>• **3** — Complete, accurate, and directly supported by transcript |
| **Cost per Completed Call** | `total_cost_usd / completed_calls`, where `total_cost_usd` sums spend across all attempts in the run (including failed/no-answer calls if a provider bills for them). |

---

## Included Providers

| Provider | Type | Adapter | Required Env Vars |
| --- | --- | --- | --- |
| `humancalls` | Human-in-the-loop | [`src/providers/humancalls.ts`](./src/providers/humancalls.ts) | `HUMANCALLS_API_KEY` |
| `vapi` | AI voice agent | [`src/providers/vapi.ts`](./src/providers/vapi.ts) | `VAPI_API_KEY`, `VAPI_ASSISTANT_ID`, `VAPI_PHONE_NUMBER_ID` |
| `mock` | Deterministic local stub | [`src/providers/mock.ts`](./src/providers/mock.ts) | _(none)_ |

Want to benchmark Retell, ElevenLabs Conversational AI, OpenAI Realtime, Twilio + custom stack, or another human calling service? Implement the `CallingProvider` interface in [`src/types.ts`](./src/types.ts) and open a PR.

---

## Submitting Independent Results

Community runs live in [`results/`](./results/README.md):

1. Copy [`results/TEMPLATE.md`](./results/TEMPLATE.md) to `results/YYYY-MM-<your-handle>-<providers>.md`.
2. Paste the generated Markdown table from `report.md` and anonymize any real business names, phone numbers, and employee names.
3. Optional: attach an anonymized `results.json` conforming to [`results/schema.json`](./results/schema.json) (strip raw transcript PII and private media URLs first).
4. Disclose whether your run is **Independent** or a **Vendor Baseline**, and open a Pull Request.

See [`results/2026-10-humancalls-initial-samples.md`](./results/2026-10-humancalls-initial-samples.md) for an initial anonymized vendor baseline (n = 2).

---

## Responsible Testing Policy

Benchmarking real telephone infrastructure affects real people answering phones at real businesses. By using this repository, you agree to:

1. **Legitimate inquiries only:** Only dial a real business when you have a genuine, good-faith reason to ask the question (e.g., actual quotes, hours, availability, or logistics checks you need). Never run bulk synthetic load tests against random businesses.
2. **Respect calling hours:** Place calls strictly between **8:00 AM and 9:00 PM in the recipient's local time zone** during normal business hours. Keep `--concurrency 1` unless calling distinct businesses.
3. **Obey TCPA, FCC, and recording-consent laws:** Comply with US TCPA / FCC rules (including FCC 24-17 AI-voice restrictions) and one-party / all-party recording consent laws in both jurisdictions. Always disclose caller identity (human or AI) and call recording upfront, and hang up immediately if the business declines recording.
4. **No spam, cold sales, or sensitive data:** Never use this harness for telemarketing, cold outreach, debt collection, impersonation, or transmitting passwords, OTPs, SSNs, or payment card numbers.
5. **Anonymize published results:** Never publish third-party employee names, phone numbers, raw audio recordings, or identifiable unconsented transcripts in PRs or blog posts.

---

## Development & Tests

```bash
pnpm typecheck
pnpm test
pnpm build
```

All tests use mocked HTTP responses (`node:test` via `tsx`) and never place real phone calls.

## License

[MIT](./LICENSE) — Copyright (c) 2026 Hire Overseas, Inc.
