import { elapsedSeconds } from "../scoring.js";
import type {
  BenchmarkScenario,
  CallingProvider,
  CollectSchema,
  ProviderRunOptions,
  RawCallRunResult,
  TerminalCallStatus,
  TranscriptSentence,
} from "../types.js";

export interface VapiProviderConfig {
  apiKey: string;
  assistantId: string;
  phoneNumberId: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowImpl?: () => string;
  defaultPollIntervalMs?: number;
  defaultTimeoutMs?: number;
}

interface VapiCallResponse {
  id: string;
  status?: string;
  endedReason?: string;
  createdAt?: string;
  startedAt?: string;
  endedAt?: string;
  cost?: number;
  analysis?: {
    summary?: string;
    structuredData?: Record<string, unknown>;
  };
  artifact?: {
    transcript?: string;
    recordingUrl?: string;
    messages?: Array<{
      role?: string;
      message?: string;
      secondsFromStart?: number;
    }>;
  };
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function collectToJsonSchema(collect: CollectSchema): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, spec] of Object.entries(collect)) {
    const jsonType = spec.type === "date" ? "string" : spec.type;
    properties[key] = {
      type: jsonType,
      ...(spec.type === "date" ? { format: "date" } : {}),
      ...(spec.description ? { description: spec.description } : {}),
    };
    if (spec.required) {
      required.push(key);
    }
  }

  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function mapVapiStatus(call: VapiCallResponse): TerminalCallStatus {
  const reason = (call.endedReason ?? "").toLowerCase();
  if (
    reason.includes("no-answer") ||
    reason.includes("voicemail") ||
    reason.includes("busy")
  ) {
    return "no_answer";
  }
  if (
    reason.includes("error") ||
    reason.includes("failed") ||
    reason.includes("sip-error")
  ) {
    return "failed";
  }
  if (call.status === "ended") {
    return "completed";
  }
  return "failed";
}

function parseVapiTranscript(call: VapiCallResponse): TranscriptSentence[] | null {
  if (Array.isArray(call.artifact?.messages) && call.artifact.messages.length > 0) {
    return call.artifact.messages
      .filter((m) => typeof m.message === "string" && m.message.trim().length > 0)
      .map((m) => ({
        speaker: m.role === "bot" || m.role === "assistant" ? "caller" : "business",
        text: m.message!.trim(),
        start_seconds: m.secondsFromStart,
      }));
  }
  if (typeof call.artifact?.transcript === "string" && call.artifact.transcript.trim()) {
    return call.artifact.transcript
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const match = /^([^:]+):\s*(.*)$/.exec(line);
        if (match && match[1] && match[2]) {
          const rawSpeaker = match[1].toLowerCase();
          return {
            speaker:
              rawSpeaker.includes("ai") || rawSpeaker.includes("assistant")
                ? "caller"
                : "business",
            text: match[2],
          };
        }
        return { speaker: "unknown", text: line };
      });
  }
  return null;
}

/**
 * Vapi outbound AI voice adapter (`POST /call`, poll `GET /call/:id`).
 * Requires `VAPI_API_KEY`, `VAPI_ASSISTANT_ID`, and `VAPI_PHONE_NUMBER_ID`.
 */
export class VapiProvider implements CallingProvider {
  public readonly name = "vapi" as const;
  public readonly kind = "ai_voice" as const;

  private readonly apiKey: string;
  private readonly assistantId: string;
  private readonly phoneNumberId: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly nowImpl: () => string;
  private readonly defaultPollIntervalMs: number;
  private readonly defaultTimeoutMs: number;

  constructor(config: VapiProviderConfig) {
    if (!config.apiKey?.trim()) {
      throw new Error("VapiProvider requires VAPI_API_KEY.");
    }
    if (!config.assistantId?.trim()) {
      throw new Error("VapiProvider requires VAPI_ASSISTANT_ID.");
    }
    if (!config.phoneNumberId?.trim()) {
      throw new Error("VapiProvider requires VAPI_PHONE_NUMBER_ID.");
    }
    this.apiKey = config.apiKey.trim();
    this.assistantId = config.assistantId.trim();
    this.phoneNumberId = config.phoneNumberId.trim();
    this.baseUrl = (config.baseUrl ?? "https://api.vapi.ai").replace(/\/+$/, "");
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.sleepImpl = config.sleepImpl ?? defaultSleep;
    this.nowImpl = config.nowImpl ?? (() => new Date().toISOString());
    this.defaultPollIntervalMs = config.defaultPollIntervalMs ?? 3_000;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 15 * 60 * 1000;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  public async runScenario(
    scenario: BenchmarkScenario,
    options: ProviderRunOptions = {}
  ): Promise<RawCallRunResult> {
    const requestedAtFallback = this.nowImpl();
    const pollIntervalMs = options.pollIntervalMs ?? this.defaultPollIntervalMs;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    const payload = {
      assistantId: this.assistantId,
      phoneNumberId: this.phoneNumberId,
      customer: {
        number: scenario.to,
        name: scenario.business,
      },
      assistantOverrides: {
        maxDurationSeconds: (scenario.max_minutes ?? 10) * 60,
        variableValues: {
          business: scenario.business,
          on_behalf_of: scenario.on_behalf_of,
          goal: scenario.goal,
          context: scenario.context ?? "",
        },
        analysisPlan: {
          structuredDataSchema: collectToJsonSchema(scenario.collect),
        },
      },
    };

    const createRes = await this.fetchImpl(`${this.baseUrl}/call`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(payload),
      signal: options.signal,
    });

    if (!createRes.ok) {
      const detail = await createRes.text().catch(() => createRes.statusText);
      return {
        scenario_id: scenario.id,
        scenario_title: scenario.title,
        category: scenario.category,
        provider: this.name,
        provider_call_id: null,
        status: "error",
        dialed: false,
        requested_at: requestedAtFallback,
        connected_at: null,
        completed_at: null,
        request_to_connected_seconds: null,
        request_to_completed_seconds: null,
        duration_seconds: null,
        billed_minutes: null,
        cost_usd: 0,
        attempts: 0,
        collect: scenario.collect,
        outcome: null,
        summary: null,
        transcript: null,
        error: `Vapi create call failed (HTTP ${createRes.status}): ${detail.slice(0, 300)}`,
      };
    }

    let call = (await createRes.json()) as VapiCallResponse;
    const requestedAt = call.createdAt ?? requestedAtFallback;
    const deadlineMs = Date.now() + timeoutMs;

    while (call.status !== "ended") {
      if (Date.now() >= deadlineMs) {
        return {
          scenario_id: scenario.id,
          scenario_title: scenario.title,
          category: scenario.category,
          provider: this.name,
          provider_call_id: call.id,
          status: "timeout",
          dialed: true,
          requested_at: requestedAt,
          connected_at: call.startedAt ?? null,
          completed_at: null,
          request_to_connected_seconds: elapsedSeconds(requestedAt, call.startedAt),
          request_to_completed_seconds: null,
          duration_seconds: null,
          billed_minutes: null,
          cost_usd: typeof call.cost === "number" ? call.cost : null,
          attempts: 1,
          collect: scenario.collect,
          outcome: call.analysis?.structuredData ?? null,
          summary: call.analysis?.summary ?? null,
          transcript: parseVapiTranscript(call),
          error: `Timed out after ${timeoutMs}ms waiting for Vapi call to end (status: ${call.status ?? "unknown"})`,
        };
      }

      await this.sleepImpl(pollIntervalMs, options.signal);

      const pollRes = await this.fetchImpl(
        `${this.baseUrl}/call/${encodeURIComponent(call.id)}`,
        {
          method: "GET",
          headers: this.headers(),
          signal: options.signal,
        }
      );

      if (pollRes.status === 429 || pollRes.status >= 500) {
        continue;
      }
      if (!pollRes.ok) {
        const detail = await pollRes.text().catch(() => pollRes.statusText);
        return {
          scenario_id: scenario.id,
          scenario_title: scenario.title,
          category: scenario.category,
          provider: this.name,
          provider_call_id: call.id,
          status: "error",
          dialed: true,
          requested_at: requestedAt,
          connected_at: call.startedAt ?? null,
          completed_at: null,
          request_to_connected_seconds: elapsedSeconds(requestedAt, call.startedAt),
          request_to_completed_seconds: null,
          duration_seconds: null,
          billed_minutes: null,
          cost_usd: typeof call.cost === "number" ? call.cost : null,
          attempts: 1,
          collect: scenario.collect,
          outcome: null,
          summary: null,
          transcript: null,
          error: `Vapi poll failed (HTTP ${pollRes.status}): ${detail.slice(0, 300)}`,
        };
      }

      call = (await pollRes.json()) as VapiCallResponse;
    }

    const durationSeconds = elapsedSeconds(call.startedAt, call.endedAt);
    const billedMinutes =
      durationSeconds !== null ? Math.ceil(durationSeconds / 60) : null;

    return {
      scenario_id: scenario.id,
      scenario_title: scenario.title,
      category: scenario.category,
      provider: this.name,
      provider_call_id: call.id,
      status: mapVapiStatus(call),
      dialed: true,
      requested_at: requestedAt,
      connected_at: call.startedAt ?? null,
      completed_at: call.endedAt ?? this.nowImpl(),
      request_to_connected_seconds: elapsedSeconds(requestedAt, call.startedAt),
      request_to_completed_seconds: elapsedSeconds(requestedAt, call.endedAt),
      duration_seconds: durationSeconds,
      billed_minutes: billedMinutes,
      cost_usd: typeof call.cost === "number" ? call.cost : null,
      attempts: 1,
      collect: scenario.collect,
      outcome: call.analysis?.structuredData ?? null,
      summary: call.analysis?.summary ?? null,
      transcript: parseVapiTranscript(call),
      recording_url: call.artifact?.recordingUrl ?? null,
      error:
        mapVapiStatus(call) === "failed"
          ? (call.endedReason ?? "Vapi call failed")
          : null,
    };
  }
}
