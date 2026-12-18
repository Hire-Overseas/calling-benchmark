# Community Benchmark Results

This directory stores reproducible benchmark write-ups and anonymized summary artifacts submitted by independent developers, researchers, and vendors.

## Transparency Rules

1. **Clear attribution:** Every submission must declare whether it is an **Independent** run or a **Vendor Baseline** run. Vendor baselines are useful as reference points, never as a substitute for third-party testing.
2. **Strict anonymization:** Never commit real third-party business names, addresses, phone numbers, employee names, raw audio recordings, or authenticated media URLs. Keep metrics, categories, redacted summaries, and schema/QA scores.
3. **Standardized schema:** If you include a JSON artifact alongside your Markdown write-up, validate it against [`results/schema.json`](./schema.json) after stripping any identifying transcript text or URLs.
4. **Honest failure reporting:** Include unanswered calls, IVR drop-offs, hold timeouts, and partial schema misses—never cherry-pick only successful runs.

## How to Submit a Run

1. Run the harness against your own legitimate target list:
   ```bash
   pnpm bench --provider humancalls --scenarios scenarios/my-targets.json --out runs/my-run
   ```
2. Optionally grade transcript-backed field accuracy using the 0–3 rubric:
   ```bash
   pnpm bench score runs/my-run/results.json --interactive --reviewer "@yourhandle"
   ```
3. Copy [`results/TEMPLATE.md`](./TEMPLATE.md) to `results/YYYY-MM-<your-handle>-<providers>.md`, fill in the summary table and observations, and open a Pull Request.

## Published Runs

| File | Date | Type | Providers | n (dialed) | Notes |
| --- | --- | --- | --- | ---: | --- |
| [`2026-10-humancalls-initial-samples.md`](./2026-10-humancalls-initial-samples.md) | 2026-10-23 | Vendor Baseline | `humancalls` | 2 | Initial anonymized internal test calls (optical price quote + restaurant availability) |
