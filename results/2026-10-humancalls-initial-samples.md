# Vendor Baseline Samples — HumanCalls.ai (October 2026)

> **Disclosure — Vendor Baseline (n = 2, internal):** These two calls were placed internally by Hire Overseas, Inc. (the operator of HumanCalls.ai) during initial production verification on October 23, 2026. They are published strictly as a small, transparent **vendor baseline** to illustrate the telemetry format—not as a statistically significant or third-party benchmark. Independent developers and reviewers are warmly invited to run larger head-to-head evaluations (including Vapi, Retell, and other providers) and submit PRs using [`results/TEMPLATE.md`](./TEMPLATE.md).

## Metadata

- **Date tested:** 2026-10-23 (21:34–22:18 UTC / 5:34–6:18 PM America/New_York)
- **Tester / Affiliation:** Hire Overseas, Inc. (Vendor Baseline)
- **Provider:** `humancalls` (human-in-the-loop calling API)
- **Targets:** 2 legitimate NYC business inquiries (anonymized below; internal Twilio echo test excluded from business-call metrics)
- **Billing rate:** $1.00 / connected minute (rounded up to the started minute)

## Summary Metrics (n = 2 Business Inquiries)

| Metric | Value |
| --- | ---: |
| Dialed business calls | 2 / 2 |
| Completed calls | 2 / 2 (100.0%) |
| Request → Connected (median / p90) | 197.1s (3.3 min) / 342.1s (5.7 min) |
| Request → Completed (median / p90) | 390.6s (6.5 min) / 526.0s (8.8 min) |
| Connected call duration (median) | 90.0s (1.5 min) |
| Structured JSON schema pass rate (completed) | 100.0% (2 / 2) |
| Mean field compliance (completed) | 100.0% |
| Mean field population (completed) | 62.5% (5/5 on Sample 1; 1/4 on Sample 2) |
| Total spend (at $1/started min) | $4.00 |
| Cost per completed call | $2.00 |

_Note: With n = 2, linear-interpolated median (p50) is the midpoint of the two observations and p90 is `x_1 + 0.9 * (x_2 - x_1)`._

## Per-Scenario Breakdown (Anonymized)

| Sample | Category | Status | Req→Conn | Req→Done | Duration | Billed | Schema | Populated | Cost |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `sample-01-optical` | Healthcare / Optical Retail | `completed` | 378.3s (6.3 min) | 559.9s (9.3 min) | 83.0s | 2 min | PASS | 100.0% (5/5) | $2.00 |
| `sample-02-restaurant` | Hospitality / Dining | `completed` | 15.9s (0.3 min) | 221.2s (3.7 min) | 97.0s | 2 min | PASS | 25.0% (1/4) | $2.00 |

## Detailed Observations

### Sample 1 — Optical / Contact Lens Price & Lead-Time Quote (`sample-01-optical`)
- **Goal:** Request a self-pay quote for a 30-day supply (one 30-pack box per eye) of a specific daily contact lens SKU, confirm whether it is in stock for pickup, and get pickup and delivery lead times. Information only; no order or personal contact details.
- **Timings:** Requested `2026-10-23T22:09:05.663Z` → Connected `2026-10-23T22:15:23.960Z` (378.3s) → Completed `2026-10-23T22:18:25.522Z` (559.9s total). Connected duration: 83s.
- **Structured outcome returned (5/5 fields populated & type-valid):**
  ```json
  {
    "in_stock": false,
    "price_details": "$60 for 30-day pack",
    "pickup_lead_time": "5-7 days",
    "delivery_lead_time": "5-7 days",
    "price_total_both_eyes": "$120"
  }
  ```
- **Observation:** All 5 requested fields were populated cleanly and matched the call summary without placing an order or disclosing personal contact details.

### Sample 2 — Restaurant Table Availability & Walk-In Policy (`sample-02-restaurant`)
- **Goal:** Check Friday 7:00 PM table-for-2 availability; if unavailable, ask for closest alternative times, reservation instructions, and walk-in/waitlist options. Inquiry only.
- **Timings:** Requested `2026-10-23T21:34:50.527Z` → Connected `2026-10-23T21:35:06.423Z` (15.9s) → Completed `2026-10-23T21:38:31.727Z` (221.2s total). Connected duration: 97s.
- **Structured outcome returned (required field populated; optional fields null):**
  ```json
  {
    "available_at_7pm": false,
    "alternative_times": null,
    "reservation_instructions": null,
    "waitlist_or_walk_in_options": null
  }
  ```
- **Honest nuance worth noting:** Schema validation passed (the only required field, `available_at_7pm`, was populated with a valid boolean, and optional fields are permitted to be `null`). However, the summary stated *"Unfortunately no availability tonight at all for a reservation. Only walk-ins, they could not provide an ETA."* Ideally `waitlist_or_walk_in_options` would have been populated with `"Walk-ins only; no ETA provided"` instead of `null`. This illustrates why `calling-benchmark` reports **field population rate** and **0–3 manual transcript QA** alongside strict **JSON schema pass rate**.

## Privacy & Compliance Checklist

- [x] Business names, addresses, phone numbers, internal call IDs, and requester emails anonymized
- [x] No raw audio recordings or unconsented third-party employee details committed
- [x] Both calls were legitimate inquiries placed during normal local business hours
- [x] Vendor affiliation explicitly disclosed
