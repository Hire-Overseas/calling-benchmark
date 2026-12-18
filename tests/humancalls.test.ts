import assert from "node:assert/strict";
import test from "node:test";
import { HumanCallsProvider } from "../src/providers/humancalls.js";
import { validateStructuredOutcome } from "../src/scoring.js";
import type { BenchmarkScenario } from "../src/types.js";

const SAMPLE_SCENARIO: BenchmarkScenario = {
  id: "wholesale-test",
  category: "B2B",
  title: "Wholesale quote test",
  to: "+15125550199",
  business: "Harbor Supply Co.",
  on_behalf_of: "Acme Robotics Purchasing",
  goal: "Get unit price and lead time for 400 units of SKU 7712. Information only.",
  context: "Returning customer, account 55-1093",
  checklist: ["Confirm shipping charges"],
  collect: {
    in_stock: { type: "boolean", required: true },
    unit_price_usd: { type: "number", required: true },
    delivery_date: { type: "date" },
  },
  max_minutes: 10,
  business_timezone: "America/Chicago",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("HumanCallsProvider creates, polls, retries transcript 404, and extracts metrics", async () => {
  const requests: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
  let pollCount = 0;
  let transcriptCalls = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : undefined;
    requests.push({ url, method, headers, body });

    if (method === "POST" && url === "https://humancalls.ai/v1/calls") {
      return jsonResponse(
        {
          id: "call_test_4821",
          object: "call",
          status: "queued",
          created_at: "2026-10-23T22:09:00.000Z",
          attempts: 0,
        },
        202
      );
    }

    if (method === "GET" && url === "https://humancalls.ai/v1/calls/call_test_4821") {
      pollCount += 1;
      if (pollCount === 1) {
        return jsonResponse({
          id: "call_test_4821",
          status: "in_progress",
          created_at: "2026-10-23T22:09:00.000Z",
          connected_at: "2026-10-23T22:10:30.000Z",
          attempts: 1,
        });
      }
      return jsonResponse({
        id: "call_test_4821",
        status: "completed",
        created_at: "2026-10-23T22:09:00.000Z",
        connected_at: "2026-10-23T22:10:30.000Z",
        completed_at: "2026-10-23T22:14:00.000Z",
        attempts: 1,
        duration_seconds: 125,
        billed_minutes: 3,
        cost_usd: 3,
        outcome: {
          in_stock: true,
          unit_price_usd: 18.4,
          delivery_date: "2026-11-05",
        },
        summary: "Quoted $18.40/unit, ships by Nov 5.",
        transcript_status: "ready",
        transcript_url: "https://humancalls.ai/v1/calls/call_test_4821/transcript",
        recording_url: "https://humancalls.ai/v1/calls/call_test_4821/recording",
      });
    }

    if (
      method === "GET" &&
      url === "https://humancalls.ai/v1/calls/call_test_4821/transcript"
    ) {
      transcriptCalls += 1;
      if (transcriptCalls === 1) {
        return jsonResponse({ title: "Not Ready", code: "no_transcript" }, 404);
      }
      return jsonResponse({
        call_id: "call_test_4821",
        sentences: [
          { speaker: "caller", text: "Hello, calling on behalf of Acme.", start_seconds: 0, end_seconds: 3.1 },
          { speaker: "business", text: "In stock at $18.40, arrives Nov 5.", start_seconds: 3.5, end_seconds: 7.8 },
        ],
      });
    }

    throw new Error(`Unexpected request: ${method} ${url}`);
  };

  const provider = new HumanCallsProvider({
    apiKey: "hc_live_test_only",
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
    defaultPollIntervalMs: 1,
  });

  const result = await provider.runScenario(SAMPLE_SCENARIO, {
    idempotencyKey: "fixed-idem-key",
  });

  // Verify outbound POST payload & headers
  const createReq = requests[0]!;
  assert.equal(createReq.method, "POST");
  assert.equal(createReq.headers.get("authorization"), "Bearer hc_live_test_only");
  assert.equal(createReq.headers.get("idempotency-key"), "fixed-idem-key");
  const parsedBody = JSON.parse(createReq.body!) as Record<string, unknown>;
  assert.deepEqual(parsedBody.delivery, { mode: "polling" });
  assert.equal(parsedBody.to, "+15125550199");

  // Verify parsed run metrics
  assert.equal(result.status, "completed");
  assert.equal(result.dialed, true);
  assert.equal(result.provider_call_id, "call_test_4821");
  assert.equal(result.request_to_connected_seconds, 90);
  assert.equal(result.request_to_completed_seconds, 300);
  assert.equal(result.duration_seconds, 125);
  assert.equal(result.billed_minutes, 3);
  assert.equal(result.cost_usd, 3);
  assert.equal(result.transcript?.length, 2);
  assert.equal(transcriptCalls, 2);

  const validation = validateStructuredOutcome(SAMPLE_SCENARIO.collect, result.outcome);
  assert.equal(validation.schema_pass, true);
});

test("HumanCallsProvider handles pre-dial declined call as dialed=false", async () => {
  const mockFetch: typeof fetch = async () =>
    jsonResponse(
      {
        id: "call_declined_1",
        status: "declined",
        created_at: "2026-10-23T22:09:00.000Z",
        completed_at: "2026-10-23T22:09:02.000Z",
        attempts: 0,
        duration_seconds: 0,
        billed_minutes: 0,
        cost_usd: 0,
        decline_reason: "Destination on do-not-call blocklist",
      },
      202
    );

  const provider = new HumanCallsProvider({
    apiKey: "hc_live_test_only",
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
  });

  const result = await provider.runScenario(SAMPLE_SCENARIO);
  assert.equal(result.status, "declined");
  assert.equal(result.dialed, false);
  assert.equal(result.cost_usd, 0);
  assert.equal(result.error, "Destination on do-not-call blocklist");
});

test("HumanCallsProvider surfaces RFC 7807 API errors cleanly", async () => {
  const mockFetch: typeof fetch = async () =>
    jsonResponse(
      {
        title: "Insufficient Credits",
        status: 402,
        code: "insufficient_credits",
        detail: "Available balance is 0 cents.",
      },
      402
    );

  const provider = new HumanCallsProvider({
    apiKey: "hc_live_test_only",
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
  });

  const result = await provider.runScenario(SAMPLE_SCENARIO);
  assert.equal(result.status, "error");
  assert.equal(result.dialed, false);
  assert.match(result.error ?? "", /402.*insufficient_credits/);
});
