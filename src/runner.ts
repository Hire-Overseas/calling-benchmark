import fs from "node:fs/promises";
import { aggregateResults, validateStructuredOutcome } from "./scoring.js";
import type {
  BenchmarkRunArtifact,
  BenchmarkScenario,
  CallingProvider,
  CallRunResult,
  CollectFieldType,
  ManualQaRating,
  ProviderName,
  ProviderRunOptions,
  ScenarioFile,
} from "./types.js";

const VALID_FIELD_TYPES = new Set<CollectFieldType>([
  "string",
  "number",
  "boolean",
  "date",
]);
const E164_RE = /^\+[1-9]\d{6,14}$/;
const PLACEHOLDER_555_RE = /^\+1(?:555\d{7}|\d{3}55501\d{2})$/;

export function isPlaceholderPhoneNumber(phone: string): boolean {
  const normalized = phone.replace(/[\s\-().]/g, "");
  return PLACEHOLDER_555_RE.test(normalized);
}

export function validateScenarioList(raw: unknown): BenchmarkScenario[] {
  let scenarios: unknown;
  if (Array.isArray(raw)) {
    scenarios = raw;
  } else if (
    raw &&
    typeof raw === "object" &&
    Array.isArray((raw as ScenarioFile).scenarios)
  ) {
    scenarios = (raw as ScenarioFile).scenarios;
  } else {
    throw new Error(
      'Scenario file must be a JSON array or an object with a "scenarios" array.'
    );
  }

  const list = scenarios as unknown[];
  if (list.length === 0) {
    throw new Error("Scenario file contains zero scenarios.");
  }

  const seenIds = new Set<string>();
  const validated: BenchmarkScenario[] = [];

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object") {
      throw new Error(`Scenario at index ${i} must be an object.`);
    }
    const s = item as Partial<BenchmarkScenario>;
    for (const reqField of [
      "id",
      "category",
      "title",
      "to",
      "business",
      "on_behalf_of",
      "goal",
    ] as const) {
      if (typeof s[reqField] !== "string" || s[reqField]!.trim().length === 0) {
        throw new Error(
          `Scenario at index ${i} is missing non-empty string field "${reqField}".`
        );
      }
    }

    if (seenIds.has(s.id!)) {
      throw new Error(`Duplicate scenario id "${s.id}".`);
    }
    seenIds.add(s.id!);

    const cleanPhone = s.to!.replace(/[\s\-().]/g, "");
    if (!E164_RE.test(cleanPhone)) {
      throw new Error(
        `Scenario "${s.id}" has invalid E.164 phone number "${s.to}". Expected e.g. +12125550100.`
      );
    }

    if (!s.collect || typeof s.collect !== "object" || Array.isArray(s.collect)) {
      throw new Error(`Scenario "${s.id}" must define a "collect" object.`);
    }

    const collectEntries = Object.entries(s.collect);
    if (collectEntries.length === 0) {
      throw new Error(
        `Scenario "${s.id}" must define at least one field in "collect".`
      );
    }

    for (const [fieldName, spec] of collectEntries) {
      if (!/^[a-z][a-z0-9_]*$/.test(fieldName)) {
        throw new Error(
          `Scenario "${s.id}" collect field "${fieldName}" must be lower_snake_case.`
        );
      }
      if (!spec || typeof spec !== "object" || !VALID_FIELD_TYPES.has(spec.type)) {
        throw new Error(
          `Scenario "${s.id}" collect field "${fieldName}" must have type string | number | boolean | date.`
        );
      }
    }

    validated.push({
      ...(s as BenchmarkScenario),
      to: cleanPhone,
    });
  }

  return validated;
}

export async function loadScenariosFromFile(
  filePath: string
): Promise<BenchmarkScenario[]> {
  const rawText = await fs.readFile(filePath, "utf8");
  const parsed = JSON.parse(rawText) as unknown;
  return validateScenarioList(parsed);
}

export interface RunBenchmarkOptions {
  provider: CallingProvider;
  scenarios: readonly BenchmarkScenario[];
  scenariosFile: string;
  dryRun?: boolean;
  concurrency?: number;
  providerOptions?: ProviderRunOptions;
  onScenarioStart?: (scenario: BenchmarkScenario, index: number, total: number) => void;
  onScenarioComplete?: (run: CallRunResult, index: number, total: number) => void;
}

export async function runBenchmark(
  options: RunBenchmarkOptions
): Promise<BenchmarkRunArtifact> {
  const {
    provider,
    scenarios,
    scenariosFile,
    dryRun = provider.kind === "mock",
    providerOptions,
    onScenarioStart,
    onScenarioComplete,
  } = options;

  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));

  if (!dryRun && provider.kind !== "mock") {
    const placeholderIds = scenarios
      .filter((s) => isPlaceholderPhoneNumber(s.to))
      .map((s) => `${s.id} (${s.to})`);
    if (placeholderIds.length > 0) {
      throw new Error(
        `Refusing to place live calls to placeholder 555 numbers: ${placeholderIds.join(", ")}. ` +
          `Copy scenarios/sample-business-inquiries.json to your own target file with legitimate business numbers, or pass --dry-run.`
      );
    }
  }

  const results: Array<CallRunResult | undefined> = new Array(scenarios.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= scenarios.length) {
        return;
      }

      const scenario = scenarios[currentIndex]!;
      onScenarioStart?.(scenario, currentIndex, scenarios.length);

      let rawRun;
      try {
        rawRun = await provider.runScenario(scenario, providerOptions);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        rawRun = {
          scenario_id: scenario.id,
          scenario_title: scenario.title,
          category: scenario.category,
          provider: provider.name,
          provider_call_id: null,
          status: "error" as const,
          dialed: false,
          requested_at: new Date().toISOString(),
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
          error: message,
        };
      }

      const schemaValidation = validateStructuredOutcome(
        scenario.collect,
        rawRun.outcome
      );

      const fullRun: CallRunResult = {
        ...rawRun,
        schema_validation: schemaValidation,
      };
      results[currentIndex] = fullRun;
      onScenarioComplete?.(fullRun, currentIndex, scenarios.length);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, scenarios.length) },
    () => worker()
  );
  await Promise.all(workers);

  const orderedRuns = results.filter((r): r is CallRunResult => r !== undefined);
  const summary = aggregateResults(orderedRuns, {
    provider: provider.name as ProviderName,
    dryRun,
    scenariosFile,
  });

  return {
    summary,
    runs: orderedRuns,
  };
}

/**
 * Re-validates every run's structured outcome, optionally merges manual QA ratings
 * (keyed by `scenario_id`), and recomputes the aggregate summary.
 */
export function rescoreArtifact(
  artifact: BenchmarkRunArtifact,
  qaRatings?: Record<string, ManualQaRating>
): BenchmarkRunArtifact {
  const updatedRuns: CallRunResult[] = artifact.runs.map((run) => {
    const mergedQa = qaRatings?.[run.scenario_id] ?? run.manual_qa ?? null;
    return {
      ...run,
      manual_qa: mergedQa,
      schema_validation: validateStructuredOutcome(run.collect, run.outcome),
    };
  });

  const summary = aggregateResults(updatedRuns, {
    provider: artifact.summary.provider,
    dryRun: artifact.summary.dry_run,
    scenariosFile: artifact.summary.scenarios_file,
    generatedAt: new Date().toISOString(),
  });

  return {
    summary,
    runs: updatedRuns,
  };
}
