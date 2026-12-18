import assert from "node:assert/strict";
import test from "node:test";
import { VapiProvider } from "../src/providers/vapi.js";
import { validateStructuredOutcome } from "../src/scoring.js";
import type { BenchmarkScenario } from "../src/types.js";

const SCENARIO: BenchmarkScenario = {
  id: "retail-check",
  category: "Local Retail",
  title: "Retail stock check",
  to: "+12125550199",
  business: "Example Hardware",
  on_behalf_of: "Alex Rivera",
  goal: "Check stock and price of drill kit. Information only.",
  collect: {
    in_stock: { type: "boolean", required: true },
    price_usd: { type: "number" },
  },
  max_minutes: 8,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("VapiProvider creates, polls, and extracts structuredData and transcript", async () => {
  let polls = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    if (method === "POST" && url === "https://api.vapi.ai/call") {
      return jsonResponse({
        id: "vapi_call_1",
        status: "queued",
        createdAt: "2026-11-01T15:00:00.000Z",
      });
    }
    if (method === "GET" && url === "https://api.vapi.ai/call/vapi_call_1") {
      polls += 1;
      return jsonResponse({
        id: "vapi_call_1",
        status: "ended",
        endedReason: "customer-ended-call",
        createdAt: "2026-11-01T15:00:00.000Z",
        startedAt: "2026-11-01T15:00:06.000Z",
        endedAt: "2026-11-01T15:01:06.000Z",
        cost: 0.14,
        analysis: {
          summary: "Drill kit is in stock for $149.",
          structuredData: { in_stock: true, price_usd: 149 },
        },
        artifact: {
          messages: [
            { role: "assistant", message: "Hi, checking stock on a drill kit.", secondsFromStart: 1 },
            { role: "user", message: "Yes, in stock for $149.", secondsFromStart: 5 },
          ],
        },
      });
    }
    throw new Error(`Unexpected ${method} ${url}`);
  };

  const provider = new VapiProvider({
    apiKey: "vapi_test",
    assistantId: "asst_1",
    phoneNumberId: "pn_1",
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
  });

  const run = await provider.runScenario(SCENARIO);
  assert.equal(polls, 1);
  assert.equal(run.status, "completed");
  assert.equal(run.request_to_connected_seconds, 6);
  assert.equal(run.request_to_completed_seconds, 66);
  assert.equal(run.duration_seconds, 60);
  assert.equal(run.cost_usd, 0.14);
  assert.equal(run.transcript?.length, 2);
  assert.equal(validateStructuredOutcome(SCENARIO.collect, run.outcome).schema_pass, true);
});
