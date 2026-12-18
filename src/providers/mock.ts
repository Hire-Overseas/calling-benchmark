import type {
  BenchmarkScenario,
  CallingProvider,
  CollectFieldSpec,
  ProviderRunOptions,
  RawCallRunResult,
} from "../types.js";

function deterministicHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function syntheticValue(
  field: string,
  spec: CollectFieldSpec,
  seed: number
): unknown {
  switch (spec.type) {
    case "boolean":
      return seed % 2 === 0;
    case "number":
      return 25 + (seed % 175);
    case "date": {
      const day = String(10 + (seed % 18)).padStart(2, "0");
      return `2026-11-${day}`;
    }
    case "string":
      return `mock_${field}_${seed % 100}`;
  }
}

export interface MockProviderConfig {
  /** Base ISO timestamp so CI and snapshot runs are 100% deterministic. */
  baseTimestampIso?: string;
}

/**
 * Deterministic zero-network mock provider for `--dry-run`, local development,
 * and automated CI tests. Never places real phone calls.
 */
export class MockProvider implements CallingProvider {
  public readonly name = "mock" as const;
  public readonly kind = "mock" as const;

  private readonly baseMs: number;

  constructor(config: MockProviderConfig = {}) {
    this.baseMs = Date.parse(
      config.baseTimestampIso ?? "2026-11-01T15:00:00.000Z"
    );
  }

  public async runScenario(
    scenario: BenchmarkScenario,
    _options?: ProviderRunOptions
  ): Promise<RawCallRunResult> {
    const hash = deterministicHash(scenario.id);
    const connectDelaySec = 20 + (hash % 180); // 20s..199s
    const durationSec = 55 + (hash % 110); // 55s..164s
    const wrapUpSec = 15 + (hash % 35); // 15s..49s
    const totalTurnaroundSec = connectDelaySec + durationSec + wrapUpSec;

    const requestedMs = this.baseMs + (hash % 300) * 1000;
    const connectedMs = requestedMs + connectDelaySec * 1000;
    const completedMs = requestedMs + totalTurnaroundSec * 1000;

    const billedMinutes = Math.ceil(durationSec / 60);
    const costUsd = billedMinutes * 1.0;

    const outcome: Record<string, unknown> = {};
    let idx = 0;
    for (const [field, spec] of Object.entries(scenario.collect)) {
      outcome[field] = syntheticValue(field, spec, hash + idx * 17);
      idx += 1;
    }

    return {
      scenario_id: scenario.id,
      scenario_title: scenario.title,
      category: scenario.category,
      provider: this.name,
      provider_call_id: `mock_${scenario.id}_${hash.toString(16).slice(0, 6)}`,
      status: "completed",
      dialed: true,
      requested_at: new Date(requestedMs).toISOString(),
      connected_at: new Date(connectedMs).toISOString(),
      completed_at: new Date(completedMs).toISOString(),
      request_to_connected_seconds: connectDelaySec,
      request_to_completed_seconds: totalTurnaroundSec,
      duration_seconds: durationSec,
      billed_minutes: billedMinutes,
      cost_usd: costUsd,
      attempts: 1,
      collect: scenario.collect,
      outcome,
      summary: `[DRY RUN] Simulated call to ${scenario.business} for "${scenario.title}". No real phone call was placed.`,
      transcript: [
        {
          speaker: "caller",
          text: `Hi, I am calling on behalf of ${scenario.on_behalf_of} with a quick question. This call is recorded for accuracy.`,
          start_seconds: 0,
          end_seconds: 6.5,
        },
        {
          speaker: "business",
          text: "Sure, happy to help — here are the details you asked about.",
          start_seconds: 7.0,
          end_seconds: 14.2,
        },
      ],
      recording_url: null,
      transcript_url: null,
      error: null,
    };
  }
}
