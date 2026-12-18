import crypto from "node:crypto";
import { elapsedSeconds } from "../scoring.js";
import type {
  BenchmarkScenario,
  CallingProvider,
  ProviderRunOptions,
  RawCallRunResult,
  TerminalCallStatus,
  TranscriptSentence,
} from "../types.js";

export interface HumanCallsProviderConfig {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowImpl?: () => string;
  defaultPollIntervalMs?: number;
  defaultTimeoutMs?: number;
}

interface HumanCallsCallResponse {
  id: string;
  status: string;
  created_at?: string | null;
  connected_at?: string | null;
  completed_at?: string | null;
  attempts?: number | null;
  duration_seconds?: number | null;
  billed_minutes?: number | null;
  cost_usd?: number | null;
  outcome?: Record<string, unknown> | null;
  summary?: string | null;
  decline_reason?: string | null;
  transcript_status?: string | null;
  transcript_url?: string | null;
  recording_url?: string | null;
}

interface HumanCallsTranscriptResponse {
  call_id?: string;
  sentences?: Array<{
    speaker: string;
    text: string;
    start_seconds?: number;
    end_seconds?: number;
    recording_sid?: string;
  }>;
}

const TERMINAL_STATUSES = new Set<string>([
  "completed",
  "failed",
  "no_answer",
  "declined",
  "canceled",
]);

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

async function parseErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) {
    return `HTTP ${res.status} ${res.statusText}`;
  }
  try {
    const parsed = JSON.parse(text) as {
      title?: string;
      detail?: string;
      code?: string;
    };
    const parts = [
      `HTTP ${res.status}`,
      parsed.code ? `[${parsed.code}]` : null,
      parsed.title,
      parsed.detail,
    ].filter(Boolean);
    return parts.join(" ");
  } catch {
    return `HTTP ${res.status}: ${text.slice(0, 300)}`;
  }
}

export class HumanCallsProvider implements CallingProvider {
  public readonly name = "humancalls" as const;
  public readonly kind = "human" as const;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly nowImpl: () => string;
  private readonly defaultPollIntervalMs: number;
  private readonly defaultTimeoutMs: number;

  constructor(config: HumanCallsProviderConfig) {
    if (!config.apiKey || !config.apiKey.trim()) {
      throw new Error("HumanCallsProvider requires HUMANCALLS_API_KEY.");
    }
    this.apiKey = config.apiKey.trim();
    this.baseUrl = (config.baseUrl ?? "https://humancalls.ai").replace(/\/+$/, "");
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.sleepImpl = config.sleepImpl ?? defaultSleep;
    this.nowImpl = config.nowImpl ?? (() => new Date().toISOString());
    this.defaultPollIntervalMs = config.defaultPollIntervalMs ?? 5_000;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 45 * 60 * 1000;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
      ...extra,
    };
  }

  public async runScenario(
    scenario: BenchmarkScenario,
    options: ProviderRunOptions = {}
  ): Promise<RawCallRunResult> {
    const requestedAtFallback = this.nowImpl();
    const pollIntervalMs = options.pollIntervalMs ?? this.defaultPollIntervalMs;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const idempotencyKey =
      options.idempotencyKey ?? `bench-${scenario.id}-${crypto.randomUUID()}`;

    const body: Record<string, unknown> = {
      to: scenario.to,
      business: scenario.business,
      on_behalf_of: scenario.on_behalf_of,
      goal: scenario.goal,
      max_minutes: scenario.max_minutes ?? 10,
      collect: scenario.collect,
      delivery: { mode: "polling" },
      metadata: {
        benchmark_scenario_id: scenario.id,
        benchmark_category: scenario.category,
      },
    };
    if (scenario.context) {
      body.context = scenario.context;
    }
    if (scenario.checklist && scenario.checklist.length > 0) {
      body.checklist = scenario.checklist;
    }
    if (scenario.business_timezone) {
      body.business_timezone = scenario.business_timezone;
    }

    const createRes = await this.fetchImpl(`${this.baseUrl}/v1/calls`, {
      method: "POST",
      headers: this.headers({
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      }),
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!createRes.ok) {
      const detail = await parseErrorDetail(createRes);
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
        error: `Create call failed: ${detail}`,
      };
    }

    let call = (await createRes.json()) as HumanCallsCallResponse;
    const requestedAt = call.created_at ?? requestedAtFallback;
    let observedConnectedAt: string | null = call.connected_at ?? null;
    let sawDialingOrActive =
      call.status === "dialing" || call.status === "in_progress";

    const deadlineMs = Date.now() + timeoutMs;

    while (!TERMINAL_STATUSES.has(call.status)) {
      if (Date.now() >= deadlineMs) {
        return {
          scenario_id: scenario.id,
          scenario_title: scenario.title,
          category: scenario.category,
          provider: this.name,
          provider_call_id: call.id,
          status: "timeout",
          dialed:
            sawDialingOrActive ||
            (typeof call.attempts === "number" && call.attempts > 0),
          requested_at: requestedAt,
          connected_at: observedConnectedAt,
          completed_at: null,
          request_to_connected_seconds: elapsedSeconds(
            requestedAt,
            observedConnectedAt
          ),
          request_to_completed_seconds: null,
          duration_seconds: call.duration_seconds ?? null,
          billed_minutes: call.billed_minutes ?? null,
          cost_usd: call.cost_usd ?? null,
          attempts: call.attempts ?? null,
          collect: scenario.collect,
          outcome: call.outcome ?? null,
          summary: call.summary ?? null,
          transcript: null,
          recording_url: call.recording_url ?? null,
          transcript_url: call.transcript_url ?? null,
          error: `Timed out after ${timeoutMs}ms waiting for terminal status (last status: ${call.status})`,
        };
      }

      await this.sleepImpl(pollIntervalMs, options.signal);

      const pollRes = await this.fetchImpl(
        `${this.baseUrl}/v1/calls/${encodeURIComponent(call.id)}`,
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
        const detail = await parseErrorDetail(pollRes);
        return {
          scenario_id: scenario.id,
          scenario_title: scenario.title,
          category: scenario.category,
          provider: this.name,
          provider_call_id: call.id,
          status: "error",
          dialed:
            sawDialingOrActive ||
            (typeof call.attempts === "number" && call.attempts > 0),
          requested_at: requestedAt,
          connected_at: observedConnectedAt,
          completed_at: null,
          request_to_connected_seconds: elapsedSeconds(
            requestedAt,
            observedConnectedAt
          ),
          request_to_completed_seconds: null,
          duration_seconds: call.duration_seconds ?? null,
          billed_minutes: call.billed_minutes ?? null,
          cost_usd: call.cost_usd ?? null,
          attempts: call.attempts ?? null,
          collect: scenario.collect,
          outcome: call.outcome ?? null,
          summary: call.summary ?? null,
          transcript: null,
          error: `Polling call ${call.id} failed: ${detail}`,
        };
      }

      call = (await pollRes.json()) as HumanCallsCallResponse;
      if (call.status === "dialing" || call.status === "in_progress") {
        sawDialingOrActive = true;
      }
      if (call.connected_at && !observedConnectedAt) {
        observedConnectedAt = call.connected_at;
      } else if (call.status === "in_progress" && !observedConnectedAt) {
        observedConnectedAt = this.nowImpl();
      }
    }

    const connectedAt = call.connected_at ?? observedConnectedAt;
    const completedAt = call.completed_at ?? null;
    const terminalStatus = call.status as TerminalCallStatus;

    let transcript: TranscriptSentence[] | null = null;
    if (
      terminalStatus === "completed" ||
      call.transcript_status === "ready" ||
      Boolean(call.transcript_url)
    ) {
      transcript = await this.fetchTranscriptWithRetry(
        call.id,
        call.transcript_url ?? null,
        pollIntervalMs,
        options.signal
      );
    }

    const dialed =
      sawDialingOrActive ||
      (typeof call.attempts === "number" && call.attempts > 0) ||
      (typeof call.duration_seconds === "number" && call.duration_seconds > 0) ||
      terminalStatus === "completed" ||
      terminalStatus === "no_answer";

    return {
      scenario_id: scenario.id,
      scenario_title: scenario.title,
      category: scenario.category,
      provider: this.name,
      provider_call_id: call.id,
      status: terminalStatus,
      dialed,
      requested_at: requestedAt,
      connected_at: connectedAt,
      completed_at: completedAt,
      request_to_connected_seconds: elapsedSeconds(requestedAt, connectedAt),
      request_to_completed_seconds: elapsedSeconds(requestedAt, completedAt),
      duration_seconds:
        typeof call.duration_seconds === "number" ? call.duration_seconds : null,
      billed_minutes:
        typeof call.billed_minutes === "number" ? call.billed_minutes : null,
      cost_usd: typeof call.cost_usd === "number" ? call.cost_usd : null,
      attempts: typeof call.attempts === "number" ? call.attempts : null,
      collect: scenario.collect,
      outcome: call.outcome ?? null,
      summary: call.summary ?? null,
      transcript,
      recording_url: call.recording_url ?? null,
      transcript_url: call.transcript_url ?? null,
      error: call.decline_reason ?? null,
    };
  }

  private async fetchTranscriptWithRetry(
    callId: string,
    transcriptUrl: string | null,
    pollIntervalMs: number,
    signal?: AbortSignal
  ): Promise<TranscriptSentence[] | null> {
    const url =
      transcriptUrl ??
      `${this.baseUrl}/v1/calls/${encodeURIComponent(callId)}/transcript`;
    const maxAttempts = 3;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const res = await this.fetchImpl(url, {
        method: "GET",
        headers: this.headers(),
        signal,
      });

      if (res.ok) {
        const data = (await res.json()) as HumanCallsTranscriptResponse;
        if (Array.isArray(data.sentences)) {
          return data.sentences.map((s) => ({
            speaker: s.speaker,
            text: s.text,
            start_seconds: s.start_seconds,
            end_seconds: s.end_seconds,
            recording_sid: s.recording_sid,
          }));
        }
        return null;
      }

      if (res.status === 404 && attempt < maxAttempts - 1) {
        await this.sleepImpl(Math.min(pollIntervalMs, 2_000), signal);
        continue;
      }
      return null;
    }

    return null;
  }
}
