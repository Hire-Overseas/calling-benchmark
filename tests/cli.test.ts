import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "../src/cli.js";
import type { BenchmarkRunArtifact } from "../src/types.js";

test("CLI --dry-run executes end-to-end and score subcommand applies QA ratings", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "calling-bench-test-"));

  try {
    const exitCode = await runCli([
      "--provider",
      "humancalls",
      "--scenarios",
      "scenarios/sample-business-inquiries.json",
      "--dry-run",
      "--limit",
      "3",
      "--out",
      tmpDir,
    ]);
    assert.equal(exitCode, 0);

    const resultsPath = path.join(tmpDir, "results.json");
    const reportPath = path.join(tmpDir, "report.md");

    const artifact = JSON.parse(
      await fs.readFile(resultsPath, "utf8")
    ) as BenchmarkRunArtifact;
    const report = await fs.readFile(reportPath, "utf8");

    assert.equal(artifact.summary.dry_run, true);
    assert.equal(artifact.summary.total_scenarios, 3);
    assert.equal(artifact.summary.completed_calls, 3);
    assert.equal(artifact.summary.completion_rate_of_dialed_pct, 100);
    assert.equal(artifact.summary.schema_pass_rate_pct, 100);
    assert.equal(artifact.runs.length, 3);
    assert.match(report, /DRY RUN \(Mock Provider\)/);

    // Apply manual QA scores via `score` subcommand
    const qaFile = path.join(tmpDir, "qa.json");
    await fs.writeFile(
      qaFile,
      JSON.stringify({
        "retail-stock-price": { score: 3, notes: "Verified", reviewer: "ci" },
        "restaurant-table-walkin": { score: 2, notes: "Minor omission", reviewer: "ci" },
      }),
      "utf8"
    );

    const scoreExit = await runCli(["score", resultsPath, "--qa", qaFile]);
    assert.equal(scoreExit, 0);

    const rescored = JSON.parse(
      await fs.readFile(resultsPath, "utf8")
    ) as BenchmarkRunArtifact;
    const updatedReport = await fs.readFile(reportPath, "utf8");

    assert.equal(rescored.summary.qa_rated_calls, 2);
    assert.equal(rescored.summary.mean_qa_score_0_to_3, 2.5);
    assert.match(updatedReport, /2\.50 \/ 3\.00 \(n=2\)/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
