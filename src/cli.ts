#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { createProviderFromEnv, MockProvider } from "./providers/index.js";
import {
  loadScenariosFromFile,
  rescoreArtifact,
  runBenchmark,
} from "./runner.js";
import { renderMarkdownReport } from "./scoring.js";
import type {
  BenchmarkRunArtifact,
  ManualQaRating,
  ProviderName,
  QaScore,
} from "./types.js";

const VALID_PROVIDERS = new Set<ProviderName>([
  "humancalls",
  "vapi",
  "mock",
]);

async function loadDotEnv(cwd: string): Promise<void> {
  const envPath = path.join(cwd, ".env");
  let raw: string;
  try {
    raw = await fs.readFile(envPath, "utf8");
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function printHelp(): void {
  console.log(`calling-benchmark — Open-source benchmark harness for human-in-the-loop calling APIs vs. AI voice agents

Usage:
  calling-benchmark [run] [options]
  calling-benchmark score <results.json> [options]

Run options:
  --provider <name>          Provider: humancalls | vapi | mock (default: humancalls, or mock with --dry-run)
  --scenarios <path>         Path to scenario JSON file (default: scenarios/sample-business-inquiries.json)
  --out <dir>                Output directory for results.json and report.md (default: runs/<timestamp>-<provider>)
  --dry-run                  Simulate calls with deterministic mock provider (zero network calls, $0 cost)
  --concurrency <n>          Max concurrent calls (default: 1)
  --limit <n>                Run only the first N scenarios
  --scenario <id1,id2>       Filter to specific scenario IDs
  --poll-interval-ms <ms>    Polling interval in milliseconds
  --timeout-ms <ms>          Per-call timeout in milliseconds
  --help, -h                 Show help

Score options:
  --qa <path>                JSON file mapping scenario_id -> { score: 0|1|2|3, notes?, reviewer? }
  --interactive              Interactively review transcripts and enter 0–3 QA scores
  --reviewer <name>          Reviewer label recorded in interactive mode
  --out <dir>                Output directory (defaults to the directory of <results.json>)
`);
}

interface ParsedArgs {
  command: "run" | "score" | "help";
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === "--help" || token === "-h") {
      return { command: "help", positionals, flags };
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }

  const first = positionals[0];
  if (first === "score") {
    return { command: "score", positionals: positionals.slice(1), flags };
  }
  if (first === "run") {
    return { command: "run", positionals: positionals.slice(1), flags };
  }
  return { command: "run", positionals, flags };
}

function getStringFlag(
  flags: Record<string, string | boolean>,
  name: string
): string | undefined {
  const val = flags[name];
  return typeof val === "string" ? val : undefined;
}

function getPositiveIntFlag(
  flags: Record<string, string | boolean>,
  name: string
): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Flag --${name} must be a positive integer (received "${raw}").`);
  }
  return parsed;
}

async function handleRun(flags: Record<string, string | boolean>): Promise<number> {
  const dryRun = Boolean(flags["dry-run"]);
  const rawProvider =
    getStringFlag(flags, "provider") ?? (dryRun ? "mock" : "humancalls");

  if (!VALID_PROVIDERS.has(rawProvider as ProviderName)) {
    throw new Error(
      `Unknown provider "${rawProvider}". Expected one of: humancalls, vapi, mock.`
    );
  }
  const providerName = rawProvider as ProviderName;

  const scenariosPath =
    getStringFlag(flags, "scenarios") ?? "scenarios/sample-business-inquiries.json";
  let scenarios = await loadScenariosFromFile(scenariosPath);

  const scenarioFilter = getStringFlag(flags, "scenario");
  if (scenarioFilter) {
    const wanted = new Set(
      scenarioFilter
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    scenarios = scenarios.filter((s) => wanted.has(s.id));
    if (scenarios.length === 0) {
      throw new Error(`No scenarios matched --scenario "${scenarioFilter}".`);
    }
  }

  const limit = getPositiveIntFlag(flags, "limit");
  if (limit !== undefined) {
    scenarios = scenarios.slice(0, limit);
  }

  const concurrency = getPositiveIntFlag(flags, "concurrency") ?? 1;
  const pollIntervalMs = getPositiveIntFlag(flags, "poll-interval-ms");
  const timeoutMs = getPositiveIntFlag(flags, "timeout-ms");

  const effectiveDryRun = dryRun || providerName === "mock";
  const provider = effectiveDryRun
    ? new MockProvider()
    : createProviderFromEnv(providerName, process.env);

  const timestampSlug = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .slice(0, 19);
  const outDir =
    getStringFlag(flags, "out") ??
    path.join("runs", `${timestampSlug}-${effectiveDryRun ? "dryrun" : providerName}`);

  console.log(
    `Running ${scenarios.length} scenario(s) with provider=${provider.name} (dryRun=${effectiveDryRun}, concurrency=${concurrency})...`
  );

  const artifact = await runBenchmark({
    provider,
    scenarios,
    scenariosFile: scenariosPath,
    dryRun: effectiveDryRun,
    concurrency,
    providerOptions: {
      pollIntervalMs,
      timeoutMs,
    },
    onScenarioStart: (scenario, idx, total) => {
      console.log(`[${idx + 1}/${total}] Starting ${scenario.id} (${scenario.title})`);
    },
    onScenarioComplete: (run, idx, total) => {
      const schemaLabel =
        run.status === "completed"
          ? run.schema_validation.schema_pass
            ? "schema=PASS"
            : `schema=FAIL(${run.schema_validation.errors.length})`
          : "schema=n/a";
      console.log(
        `[${idx + 1}/${total}] Finished ${run.scenario_id}: status=${run.status} ${schemaLabel} turnaround=${run.request_to_completed_seconds ?? "n/a"}s cost=$${(run.cost_usd ?? 0).toFixed(2)}`
      );
    },
  });

  await fs.mkdir(outDir, { recursive: true });
  const resultsJsonPath = path.join(outDir, "results.json");
  const reportMdPath = path.join(outDir, "report.md");
  const markdown = renderMarkdownReport(artifact.summary, artifact.runs);

  await fs.writeFile(resultsJsonPath, JSON.stringify(artifact, null, 2) + "\n", "utf8");
  await fs.writeFile(reportMdPath, markdown, "utf8");

  console.log("");
  console.log(`Wrote results: ${resultsJsonPath}`);
  console.log(`Wrote report:  ${reportMdPath}`);
  return 0;
}

async function promptInteractiveQa(
  artifact: BenchmarkRunArtifact,
  reviewer: string | undefined
): Promise<Record<string, ManualQaRating>> {
  const rl = readline.createInterface({ input, output });
  const ratings: Record<string, ManualQaRating> = {};

  console.log("\nInteractive QA Rubric (0–3):");
  console.log("  0 = Wrong, hallucinated, or contradictory to transcript");
  console.log("  1 = Major omissions or unverified/ambiguous core answers");
  console.log("  2 = Core fields accurate; minor formatting or optional detail missed");
  console.log("  3 = Complete, accurate, and directly supported by transcript");
  console.log("  (Press Enter to skip a call)\n");

  try {
    for (const run of artifact.runs) {
      console.log(`=== ${run.scenario_id} (${run.status}) ===`);
      console.log(`Summary: ${run.summary ?? "(none)"}`);
      console.log(`Outcome: ${JSON.stringify(run.outcome ?? null)}`);
      if (run.transcript && run.transcript.length > 0) {
        console.log("Transcript:");
        for (const s of run.transcript) {
          console.log(`  [${s.speaker}] ${s.text}`);
        }
      } else {
        console.log("Transcript: (none)");
      }

      const rawScore = (await rl.question("Score [0-3, or Enter to skip]: ")).trim();
      if (!rawScore) {
        continue;
      }
      const parsed = Number.parseInt(rawScore, 10);
      if (![0, 1, 2, 3].includes(parsed)) {
        console.log("Invalid score; skipping.");
        continue;
      }
      const notes = (await rl.question("Optional QA notes: ")).trim();
      ratings[run.scenario_id] = {
        score: parsed as QaScore,
        ...(notes ? { notes } : {}),
        ...(reviewer ? { reviewer } : {}),
        reviewed_at: new Date().toISOString(),
      };
    }
  } finally {
    rl.close();
  }

  return ratings;
}

function validateQaRatingsMap(raw: unknown): Record<string, ManualQaRating> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("QA ratings file must be a JSON object keyed by scenario_id.");
  }
  const result: Record<string, ManualQaRating> = {};
  for (const [scenarioId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== "object") {
      throw new Error(`QA rating for "${scenarioId}" must be an object.`);
    }
    const r = val as Partial<ManualQaRating>;
    if (
      typeof r.score !== "number" ||
      !Number.isInteger(r.score) ||
      r.score < 0 ||
      r.score > 3
    ) {
      throw new Error(
        `QA rating for "${scenarioId}" must have an integer score between 0 and 3.`
      );
    }
    result[scenarioId] = {
      score: r.score as QaScore,
      notes: typeof r.notes === "string" ? r.notes : undefined,
      reviewer: typeof r.reviewer === "string" ? r.reviewer : undefined,
      reviewed_at:
        typeof r.reviewed_at === "string"
          ? r.reviewed_at
          : new Date().toISOString(),
    };
  }
  return result;
}

async function handleScore(
  positionals: string[],
  flags: Record<string, string | boolean>
): Promise<number> {
  const inputPath = positionals[0];
  if (!inputPath) {
    throw new Error("Usage: calling-benchmark score <results.json> [--qa <qa.json>] [--interactive] [--out <dir>]");
  }

  const rawArtifact = JSON.parse(
    await fs.readFile(inputPath, "utf8")
  ) as BenchmarkRunArtifact;

  let qaRatings: Record<string, ManualQaRating> | undefined;
  const qaPath = getStringFlag(flags, "qa");
  if (qaPath) {
    const rawQa = JSON.parse(await fs.readFile(qaPath, "utf8")) as unknown;
    qaRatings = validateQaRatingsMap(rawQa);
  } else if (flags["interactive"]) {
    qaRatings = await promptInteractiveQa(
      rawArtifact,
      getStringFlag(flags, "reviewer")
    );
  }

  const rescored = rescoreArtifact(rawArtifact, qaRatings);
  const outDir = getStringFlag(flags, "out") ?? path.dirname(inputPath);
  await fs.mkdir(outDir, { recursive: true });

  const resultsJsonPath = path.join(outDir, "results.json");
  const reportMdPath = path.join(outDir, "report.md");
  const markdown = renderMarkdownReport(rescored.summary, rescored.runs);

  await fs.writeFile(resultsJsonPath, JSON.stringify(rescored, null, 2) + "\n", "utf8");
  await fs.writeFile(reportMdPath, markdown, "utf8");

  console.log(`Re-scored results: ${resultsJsonPath}`);
  console.log(`Updated report:    ${reportMdPath}`);
  return 0;
}

export async function runCli(argv: string[]): Promise<number> {
  await loadDotEnv(process.cwd());
  const parsed = parseArgs(argv);

  if (parsed.command === "help") {
    printHelp();
    return 0;
  }
  if (parsed.command === "score") {
    return handleScore(parsed.positionals, parsed.flags);
  }
  return handleRun(parsed.flags);
}

const isMain =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("cli.ts") ||
    process.argv[1].endsWith("cli.js") ||
    process.argv[1].endsWith("calling-benchmark"));

if (isMain) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Error: ${message}`);
      process.exitCode = 1;
    }
  );
}
