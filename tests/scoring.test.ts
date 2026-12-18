import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateResults,
  elapsedSeconds,
  percentile,
  renderMarkdownReport,
  validateStructuredOutcome,
} from "../src/scoring.js";
import type { CallRunResult, CollectSchema } from "../src/types.js";

test("percentile computes R-7 linear interpolation accurately", () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([42], 50), 42);
  assert.equal(percentile([42], 90), 42);
  assert.equal(percentile([10, 20, 30, 40], 50), 25);
  assert.equal(percentile([10, 20, 30, 40], 90), 37);
  // Matches our 2-sample baseline math: 15.9s and 378.3s
  assert.equal(percentile([378.3, 15.9], 50), 197.1);
  assert.equal(percentile([378.3, 15.9], 90), 342.06);
});

test("elapsedSeconds handles valid, invalid, and reversed timestamps", () => {
  assert.equal(
    elapsedSeconds("2026-10-23T21:34:50.527Z", "2026-10-23T21:35:06.423Z"),
    15.9
  );
  assert.equal(
    elapsedSeconds("2026-10-23T21:35:06.423Z", "2026-10-23T21:34:50.527Z"),
    null
  );
  assert.equal(elapsedSeconds(null, "2026-10-23T21:35:06.423Z"), null);
  assert.equal(elapsedSeconds("not-a-date", "2026-10-23T21:35:06.423Z"), null);
});

test("validateStructuredOutcome checks required fields and all 4 types", () => {
  const schema: CollectSchema = {
    in_stock: { type: "boolean", required: true },
    unit_price_usd: { type: "number", required: true },
    delivery_date: { type: "date", required: true },
    contact_name: { type: "string" },
  };

  const pass = validateStructuredOutcome(schema, {
    in_stock: true,
    unit_price_usd: 18.4,
    delivery_date: "2026-11-15",
    contact_name: null,
  });
  assert.equal(pass.schema_pass, true);
  assert.equal(pass.compliance_pct, 100);
  assert.equal(pass.populated_pct, 75);
  assert.equal(pass.errors.length, 0);

  const fail = validateStructuredOutcome(schema, {
    in_stock: "yes", // wrong type
    unit_price_usd: null, // missing required
    delivery_date: "2026-02-30", // impossible calendar date
    contact_name: "   ", // empty string
  });
  assert.equal(fail.schema_pass, false);
  assert.equal(fail.compliance_pct, 0);
  assert.equal(fail.errors.length, 4);
  assert.deepEqual(
    fail.errors.map((e) => [e.field, e.reason]),
    [
      ["in_stock", "invalid_type"],
      ["unit_price_usd", "missing_required"],
      ["delivery_date", "invalid_date"],
      ["contact_name", "empty_string"],
    ]
  );
});

test("aggregateResults computes dialed completion, schema rate, QA, and cost per completed call", () => {
  const collect: CollectSchema = {
    in_stock: { type: "boolean", required: true },
    notes: { type: "string" },
  };

  const runs: CallRunResult[] = [
    {
      scenario_id: "s1",
      scenario_title: "Retail stock",
      category: "Retail",
      provider: "humancalls",
      provider_call_id: "call_1",
      status: "completed",
      dialed: true,
      requested_at: "2026-11-01T15:00:00.000Z",
      connected_at: "2026-11-01T15:01:00.000Z",
      completed_at: "2026-11-01T15:04:00.000Z",
      request_to_connected_seconds: 60,
      request_to_completed_seconds: 240,
      duration_seconds: 90,
      billed_minutes: 2,
      cost_usd: 2,
      attempts: 1,
      collect,
      outcome: { in_stock: true, notes: "In aisle 4" },
      summary: "Confirmed in stock.",
      transcript: null,
      schema_validation: validateStructuredOutcome(collect, {
        in_stock: true,
        notes: "In aisle 4",
      }),
      manual_qa: { score: 3 },
    },
    {
      scenario_id: "s2",
      scenario_title: "Supplier quote",
      category: "B2B",
      provider: "humancalls",
      provider_call_id: "call_2",
      status: "completed",
      dialed: true,
      requested_at: "2026-11-01T15:10:00.000Z",
      connected_at: "2026-11-01T15:13:00.000Z",
      completed_at: "2026-11-01T15:18:00.000Z",
      request_to_connected_seconds: 180,
      request_to_completed_seconds: 480,
      duration_seconds: 150,
      billed_minutes: 3,
      cost_usd: 3,
      attempts: 1,
      collect,
      outcome: { in_stock: "unknown", notes: null },
      summary: "Unclear.",
      transcript: null,
      schema_validation: validateStructuredOutcome(collect, {
        in_stock: "unknown",
        notes: null,
      }),
      manual_qa: { score: 1 },
    },
    {
      scenario_id: "s3",
      scenario_title: "Closed shop",
      category: "Services",
      provider: "humancalls",
      provider_call_id: "call_3",
      status: "no_answer",
      dialed: true,
      requested_at: "2026-11-01T15:20:00.000Z",
      connected_at: null,
      completed_at: "2026-11-01T16:20:00.000Z",
      request_to_connected_seconds: null,
      request_to_completed_seconds: null,
      duration_seconds: 0,
      billed_minutes: 0,
      cost_usd: 0,
      attempts: 3,
      collect,
      outcome: null,
      summary: null,
      transcript: null,
      schema_validation: validateStructuredOutcome(collect, null),
    },
    {
      scenario_id: "s4",
      scenario_title: "DNC declined",
      category: "Services",
      provider: "humancalls",
      provider_call_id: "call_4",
      status: "declined",
      dialed: false,
      requested_at: "2026-11-01T15:25:00.000Z",
      connected_at: null,
      completed_at: "2026-11-01T15:25:02.000Z",
      request_to_connected_seconds: null,
      request_to_completed_seconds: null,
      duration_seconds: 0,
      billed_minutes: 0,
      cost_usd: 0,
      attempts: 0,
      collect,
      outcome: null,
      summary: null,
      transcript: null,
      error: "Destination on DNC list",
      schema_validation: validateStructuredOutcome(collect, null),
    },
  ];

  const summary = aggregateResults(runs, {
    provider: "humancalls",
    dryRun: false,
    scenariosFile: "scenarios/test.json",
  });

  assert.equal(summary.total_scenarios, 4);
  assert.equal(summary.dialed_calls, 3);
  assert.equal(summary.completed_calls, 2);
  assert.equal(summary.no_answer_calls, 1);
  assert.equal(summary.declined_or_canceled_calls, 1);
  assert.equal(summary.completion_rate_of_dialed_pct, 66.67);
  assert.equal(summary.request_to_connected_p50_seconds, 120);
  assert.equal(summary.request_to_completed_p50_seconds, 360);
  assert.equal(summary.schema_pass_rate_pct, 50);
  assert.equal(summary.qa_rated_calls, 2);
  assert.equal(summary.mean_qa_score_0_to_3, 2);
  assert.equal(summary.total_cost_usd, 5);
  assert.equal(summary.cost_per_completed_call_usd, 2.5);

  const md = renderMarkdownReport(summary, runs);
  assert.match(md, /# Calling Benchmark Report — `humancalls`/);
  assert.match(md, /66\.7%/);
  assert.match(md, /2\.00 \/ 3\.00 \(n=2\)/);
  assert.match(md, /\$2\.50/);
  assert.match(md, /Schema & Execution Diagnostics/);
});
