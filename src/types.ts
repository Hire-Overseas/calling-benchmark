export type ProviderName = "humancalls" | "vapi" | "mock";

export type CollectFieldType = "string" | "number" | "boolean" | "date";

export interface CollectFieldSpec {
  type: CollectFieldType;
  description?: string;
  required?: boolean;
}

export type CollectSchema = Record<string, CollectFieldSpec>;

export interface BenchmarkScenario {
  id: string;
  category: string;
  title: string;
  /** E.164 phone number, e.g. +12125550100 */
  to: string;
  business: string;
  on_behalf_of: string;
  goal: string;
  context?: string;
  checklist?: string[];
  collect: CollectSchema;
  max_minutes?: number;
  business_timezone?: string;
  notes?: string;
}

export interface ScenarioFile {
  version: string;
  description?: string;
  scenarios: BenchmarkScenario[];
}

export type TerminalCallStatus =
  | "completed"
  | "failed"
  | "no_answer"
  | "declined"
  | "canceled"
  | "timeout"
  | "error";

export interface TranscriptSentence {
  speaker: string;
  text: string;
  start_seconds?: number;
  end_seconds?: number;
  recording_sid?: string;
}

/**
 * 0-3 Human QA Field Accuracy Rubric (graded against the call transcript/recording):
 * 0 = Wrong, hallucinated, or contradictory to the call transcript
 * 1 = Major omissions or unverified/ambiguous answers on core requested fields
 * 2 = Core fields accurate; minor formatting issue or optional detail missed
 * 3 = Complete, accurate, and directly supported by the call transcript
 */
export type QaScore = 0 | 1 | 2 | 3;

export interface ManualQaRating {
  score: QaScore;
  notes?: string;
  reviewer?: string;
  reviewed_at?: string;
}

export interface SchemaFieldError {
  field: string;
  reason: "missing_required" | "invalid_type" | "invalid_date" | "empty_string";
  expected: CollectFieldType;
  received: unknown;
}

export interface SchemaValidationResult {
  schema_pass: boolean;
  total_fields: number;
  required_fields: number;
  valid_fields: number;
  populated_fields: number;
  required_populated: number;
  compliance_pct: number;
  populated_pct: number;
  errors: SchemaFieldError[];
}

export interface RawCallRunResult {
  scenario_id: string;
  scenario_title: string;
  category: string;
  provider: ProviderName;
  provider_call_id: string | null;
  status: TerminalCallStatus;
  dialed: boolean;
  requested_at: string;
  connected_at: string | null;
  completed_at: string | null;
  request_to_connected_seconds: number | null;
  request_to_completed_seconds: number | null;
  duration_seconds: number | null;
  billed_minutes: number | null;
  cost_usd: number | null;
  attempts: number | null;
  collect: CollectSchema;
  outcome: Record<string, unknown> | null;
  summary: string | null;
  transcript: TranscriptSentence[] | null;
  recording_url?: string | null;
  transcript_url?: string | null;
  error?: string | null;
  manual_qa?: ManualQaRating | null;
}

export interface CallRunResult extends RawCallRunResult {
  schema_validation: SchemaValidationResult;
}

export interface BenchmarkSummary {
  benchmark_version: string;
  provider: ProviderName;
  dry_run: boolean;
  generated_at: string;
  scenarios_file: string;
  total_scenarios: number;
  dialed_calls: number;
  completed_calls: number;
  failed_calls: number;
  no_answer_calls: number;
  declined_or_canceled_calls: number;
  error_or_timeout_calls: number;
  completion_rate_of_dialed_pct: number | null;
  request_to_connected_p50_seconds: number | null;
  request_to_connected_p90_seconds: number | null;
  request_to_completed_p50_seconds: number | null;
  request_to_completed_p90_seconds: number | null;
  duration_p50_seconds: number | null;
  schema_pass_rate_pct: number | null;
  mean_field_compliance_pct: number | null;
  mean_field_populated_pct: number | null;
  qa_rated_calls: number;
  mean_qa_score_0_to_3: number | null;
  total_cost_usd: number;
  cost_per_completed_call_usd: number | null;
}

export interface BenchmarkRunArtifact {
  summary: BenchmarkSummary;
  runs: CallRunResult[];
}

export interface ProviderRunOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface CallingProvider {
  readonly name: ProviderName;
  readonly kind: "human" | "ai_voice" | "mock";
  runScenario(
    scenario: BenchmarkScenario,
    options?: ProviderRunOptions
  ): Promise<RawCallRunResult>;
}
