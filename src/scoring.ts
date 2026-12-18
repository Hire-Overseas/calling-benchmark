import type {
  BenchmarkSummary,
  CallRunResult,
  CollectFieldSpec,
  CollectSchema,
  ProviderName,
  SchemaFieldError,
  SchemaValidationResult,
} from "./types.js";

export const BENCHMARK_VERSION = "0.1.0";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function isValidIsoDateString(value: unknown): boolean {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) {
    return false;
  }
  const parts = value.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Computes the p-th percentile (0 <= p <= 100) using linear interpolation (R-7,
 * matching NumPy's default percentile and Excel PERCENTILE.INC).
 * Returns null for empty input.
 */
export function percentile(values: readonly number[], p: number): number | null {
  const finite = values
    .filter((v) => Number.isFinite(v))
    .slice()
    .sort((a, b) => a - b);

  if (finite.length === 0) {
    return null;
  }
  if (p <= 0) {
    return round2(finite[0]!);
  }
  if (p >= 100) {
    return round2(finite[finite.length - 1]!);
  }
  if (finite.length === 1) {
    return round2(finite[0]!);
  }

  const index = (p / 100) * (finite.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  const lowerVal = finite[lower]!;
  const upperVal = finite[upper]!;
  return round2(lowerVal + weight * (upperVal - lowerVal));
}

/**
 * Computes elapsed seconds between two ISO-8601 timestamps, or null if either is
 * missing/invalid or end precedes start.
 */
export function elapsedSeconds(
  startIso: string | null | undefined,
  endIso: string | null | undefined
): number | null {
  if (!startIso || !endIso) {
    return null;
  }
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return null;
  }
  return round2((endMs - startMs) / 1000);
}

/**
 * Deterministically validates a provider's structured JSON outcome against the
 * scenario's `collect` schema.
 *
 * Rules:
 * - Required fields must be present and non-null (and non-empty if string).
 * - Optional fields may be null or omitted (counts as schema-valid, not populated).
 * - Non-null values must strictly match `string`, `number` (finite), `boolean`,
 *   or `date` (valid calendar `YYYY-MM-DD`).
 */
export function validateStructuredOutcome(
  collectSchema: CollectSchema,
  outcome: Record<string, unknown> | null | undefined
): SchemaValidationResult {
  const entries = Object.entries(collectSchema);
  const totalFields = entries.length;
  let requiredFields = 0;
  let validFields = 0;
  let populatedFields = 0;
  let requiredPopulated = 0;
  const errors: SchemaFieldError[] = [];

  for (const [field, rawSpec] of entries) {
    const spec: CollectFieldSpec = rawSpec;
    const isRequired = Boolean(spec.required);
    if (isRequired) {
      requiredFields += 1;
    }

    const value =
      outcome && Object.prototype.hasOwnProperty.call(outcome, field)
        ? outcome[field]
        : undefined;

    if (value === undefined || value === null) {
      if (isRequired) {
        errors.push({
          field,
          reason: "missing_required",
          expected: spec.type,
          received: value ?? null,
        });
      } else {
        validFields += 1;
      }
      continue;
    }

    populatedFields += 1;
    if (isRequired) {
      requiredPopulated += 1;
    }

    switch (spec.type) {
      case "string": {
        if (typeof value !== "string") {
          errors.push({
            field,
            reason: "invalid_type",
            expected: "string",
            received: value,
          });
        } else if (value.trim().length === 0) {
          errors.push({
            field,
            reason: "empty_string",
            expected: "string",
            received: value,
          });
        } else {
          validFields += 1;
        }
        break;
      }
      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          errors.push({
            field,
            reason: "invalid_type",
            expected: "number",
            received: value,
          });
        } else {
          validFields += 1;
        }
        break;
      }
      case "boolean": {
        if (typeof value !== "boolean") {
          errors.push({
            field,
            reason: "invalid_type",
            expected: "boolean",
            received: value,
          });
        } else {
          validFields += 1;
        }
        break;
      }
      case "date": {
        if (!isValidIsoDateString(value)) {
          errors.push({
            field,
            reason: typeof value === "string" ? "invalid_date" : "invalid_type",
            expected: "date",
            received: value,
          });
        } else {
          validFields += 1;
        }
        break;
      }
    }
  }

  const compliancePct =
    totalFields === 0 ? 100 : round2((validFields / totalFields) * 100);
  const populatedPct =
    totalFields === 0 ? 100 : round2((populatedFields / totalFields) * 100);

  return {
    schema_pass: errors.length === 0 && (totalFields === 0 || outcome !== null && outcome !== undefined),
    total_fields: totalFields,
    required_fields: requiredFields,
    valid_fields: validFields,
    populated_fields: populatedFields,
    required_populated: requiredPopulated,
    compliance_pct: compliancePct,
    populated_pct: populatedPct,
    errors,
  };
}

export interface AggregateOptions {
  provider?: ProviderName;
  dryRun?: boolean;
  scenariosFile?: string;
  generatedAt?: string;
}

/**
 * Aggregates individual call runs into standardized benchmark summary metrics.
 */
export function aggregateResults(
  runs: readonly CallRunResult[],
  options: AggregateOptions = {}
): BenchmarkSummary {
  const provider: ProviderName =
    options.provider ?? runs[0]?.provider ?? "mock";
  const dialedRuns = runs.filter((r) => r.dialed);
  const completedRuns = runs.filter((r) => r.status === "completed");
  const failedRuns = runs.filter((r) => r.status === "failed");
  const noAnswerRuns = runs.filter((r) => r.status === "no_answer");
  const declinedOrCanceledRuns = runs.filter(
    (r) => r.status === "declined" || r.status === "canceled"
  );
  const errorOrTimeoutRuns = runs.filter(
    (r) => r.status === "error" || r.status === "timeout"
  );

  const connectTimes = runs
    .map((r) => r.request_to_connected_seconds)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

  const turnaroundTimes = completedRuns
    .map((r) => r.request_to_completed_seconds)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

  const durations = completedRuns
    .map((r) => r.duration_seconds)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

  const schemaPassCount = completedRuns.filter(
    (r) => r.schema_validation.schema_pass
  ).length;

  const meanCompliance =
    completedRuns.length === 0
      ? null
      : round2(
          completedRuns.reduce(
            (sum, r) => sum + r.schema_validation.compliance_pct,
            0
          ) / completedRuns.length
        );

  const meanPopulated =
    completedRuns.length === 0
      ? null
      : round2(
          completedRuns.reduce(
            (sum, r) => sum + r.schema_validation.populated_pct,
            0
          ) / completedRuns.length
        );

  const qaRated = runs.filter(
    (r) =>
      r.manual_qa !== null &&
      r.manual_qa !== undefined &&
      typeof r.manual_qa.score === "number"
  );
  const meanQaScore =
    qaRated.length === 0
      ? null
      : round2(
          qaRated.reduce((sum, r) => sum + r.manual_qa!.score, 0) /
            qaRated.length
        );

  const totalCost = round2(
    runs.reduce(
      (sum, r) =>
        sum + (typeof r.cost_usd === "number" && Number.isFinite(r.cost_usd) ? r.cost_usd : 0),
      0
    )
  );

  const costPerCompleted =
    completedRuns.length === 0 ? null : round2(totalCost / completedRuns.length);

  const completionRateOfDialed =
    dialedRuns.length === 0
      ? null
      : round2((completedRuns.length / dialedRuns.length) * 100);

  const schemaPassRate =
    completedRuns.length === 0
      ? null
      : round2((schemaPassCount / completedRuns.length) * 100);

  return {
    benchmark_version: BENCHMARK_VERSION,
    provider,
    dry_run: Boolean(options.dryRun),
    generated_at: options.generatedAt ?? new Date().toISOString(),
    scenarios_file: options.scenariosFile ?? "unknown",
    total_scenarios: runs.length,
    dialed_calls: dialedRuns.length,
    completed_calls: completedRuns.length,
    failed_calls: failedRuns.length,
    no_answer_calls: noAnswerRuns.length,
    declined_or_canceled_calls: declinedOrCanceledRuns.length,
    error_or_timeout_calls: errorOrTimeoutRuns.length,
    completion_rate_of_dialed_pct: completionRateOfDialed,
    request_to_connected_p50_seconds: percentile(connectTimes, 50),
    request_to_connected_p90_seconds: percentile(connectTimes, 90),
    request_to_completed_p50_seconds: percentile(turnaroundTimes, 50),
    request_to_completed_p90_seconds: percentile(turnaroundTimes, 90),
    duration_p50_seconds: percentile(durations, 50),
    schema_pass_rate_pct: schemaPassRate,
    mean_field_compliance_pct: meanCompliance,
    mean_field_populated_pct: meanPopulated,
    qa_rated_calls: qaRated.length,
    mean_qa_score_0_to_3: meanQaScore,
    total_cost_usd: totalCost,
    cost_per_completed_call_usd: costPerCompleted,
  };
}

function fmtSeconds(seconds: number | null): string {
  if (seconds === null) {
    return "n/a";
  }
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const mins = seconds / 60;
  return `${seconds.toFixed(1)}s (${mins.toFixed(1)} min)`;
}

function fmtPct(pct: number | null): string {
  return pct === null ? "n/a" : `${pct.toFixed(1)}%`;
}

function fmtUsd(usd: number | null): string {
  return usd === null ? "n/a" : `$${usd.toFixed(2)}`;
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Renders a GitHub-flavored Markdown report ready to paste into a PR under `results/`
 * or an independent evaluation write-up.
 */
export function renderMarkdownReport(
  summary: BenchmarkSummary,
  runs: readonly CallRunResult[]
): string {
  const lines: string[] = [];
  const modeLabel = summary.dry_run ? "DRY RUN (Mock Provider)" : "LIVE RUN";

  lines.push(`# Calling Benchmark Report — \`${summary.provider}\``);
  lines.push("");
  lines.push(`- **Mode:** ${modeLabel}`);
  lines.push(`- **Generated at:** ${summary.generated_at}`);
  lines.push(`- **Harness version:** ${summary.benchmark_version}`);
  lines.push(`- **Scenarios file:** \`${summary.scenarios_file}\``);
  lines.push(`- **Scenarios attempted:** ${summary.total_scenarios}`);
  lines.push("");
  lines.push("## Summary Metrics");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | ---: |");
  lines.push(`| Dialed calls | ${summary.dialed_calls} / ${summary.total_scenarios} |`);
  lines.push(`| Completed calls | ${summary.completed_calls} |`);
  lines.push(
    `| Completion rate (of dialed calls) | ${fmtPct(summary.completion_rate_of_dialed_pct)} |`
  );
  lines.push(
    `| Request → Connected (median / p90) | ${fmtSeconds(summary.request_to_connected_p50_seconds)} / ${fmtSeconds(summary.request_to_connected_p90_seconds)} |`
  );
  lines.push(
    `| Request → Completed (median / p90) | ${fmtSeconds(summary.request_to_completed_p50_seconds)} / ${fmtSeconds(summary.request_to_completed_p90_seconds)} |`
  );
  lines.push(
    `| Connected call duration (median) | ${fmtSeconds(summary.duration_p50_seconds)} |`
  );
  lines.push(
    `| Structured JSON schema pass rate (completed) | ${fmtPct(summary.schema_pass_rate_pct)} |`
  );
  lines.push(
    `| Mean field compliance (completed) | ${fmtPct(summary.mean_field_compliance_pct)} |`
  );
  lines.push(
    `| Mean field population (completed) | ${fmtPct(summary.mean_field_populated_pct)} |`
  );
  lines.push(
    `| Manual QA field accuracy (0–3 rubric) | ${
      summary.mean_qa_score_0_to_3 === null
        ? "unrated"
        : `${summary.mean_qa_score_0_to_3.toFixed(2)} / 3.00 (n=${summary.qa_rated_calls})`
    } |`
  );
  lines.push(`| Total spend | ${fmtUsd(summary.total_cost_usd)} |`);
  lines.push(
    `| Cost per completed call | ${fmtUsd(summary.cost_per_completed_call_usd)} |`
  );
  lines.push("");

  lines.push("## Per-Scenario Breakdown");
  lines.push("");
  lines.push(
    "| Scenario | Category | Status | Req→Conn | Req→Done | Duration | Schema | Populated | QA (0–3) | Cost |"
  );
  lines.push("| --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |");

  for (const run of runs) {
    const schemaBadge =
      run.status !== "completed"
        ? "—"
        : run.schema_validation.schema_pass
          ? "PASS"
          : `FAIL (${run.schema_validation.errors.length})`;
    const qaCell =
      run.manual_qa !== null && run.manual_qa !== undefined
        ? `${run.manual_qa.score}/3`
        : "—";

    lines.push(
      `| \`${escapeCell(run.scenario_id)}\` | ${escapeCell(run.category)} | \`${run.status}\` | ${fmtSeconds(run.request_to_connected_seconds)} | ${fmtSeconds(run.request_to_completed_seconds)} | ${fmtSeconds(run.duration_seconds)} | ${schemaBadge} | ${fmtPct(run.schema_validation.populated_pct)} | ${qaCell} | ${fmtUsd(run.cost_usd)} |`
    );
  }

  const runsWithErrors = runs.filter(
    (r) => r.error || (r.status === "completed" && r.schema_validation.errors.length > 0)
  );
  if (runsWithErrors.length > 0) {
    lines.push("");
    lines.push("## Schema & Execution Diagnostics");
    lines.push("");
    for (const run of runsWithErrors) {
      lines.push(`### \`${run.scenario_id}\` (${run.status})`);
      if (run.error) {
        lines.push(`- **Execution error:** ${run.error}`);
      }
      for (const err of run.schema_validation.errors) {
        lines.push(
          `- **Field \`${err.field}\`:** ${err.reason} (expected \`${err.expected}\`, received \`${JSON.stringify(err.received)}\`)`
        );
      }
      lines.push("");
    }
  }

  lines.push("");
  lines.push("---");
  lines.push(
    "_Generated by [`calling-benchmark`](https://github.com/Hire-Overseas/calling-benchmark). Never publish unconsented third-party employee names, phone numbers, or raw audio._"
  );
  lines.push("");

  return lines.join("\n");
}
