import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  isPlaceholderPhoneNumber,
  loadScenariosFromFile,
  runBenchmark,
} from "../src/runner.js";
import type { CallingProvider } from "../src/types.js";

test("sample-business-inquiries.json contains 10 valid scenarios using placeholder numbers only", async () => {
  const filePath = path.resolve("scenarios/sample-business-inquiries.json");
  const scenarios = await loadScenariosFromFile(filePath);

  assert.equal(scenarios.length, 10);
  for (const scenario of scenarios) {
    assert.equal(
      isPlaceholderPhoneNumber(scenario.to),
      true,
      `Expected scenario ${scenario.id} to use a fictional 555-01xx number, got ${scenario.to}`
    );
    assert.ok(Object.keys(scenario.collect).length >= 3);
  }
});

test("runBenchmark refuses to dial placeholder 555 numbers in live mode", async () => {
  const scenarios = await loadScenariosFromFile(
    path.resolve("scenarios/sample-business-inquiries.json")
  );
  let called = false;
  const fakeLiveProvider: CallingProvider = {
    name: "humancalls",
    kind: "human",
    async runScenario() {
      called = true;
      throw new Error("Should never be invoked for placeholder numbers");
    },
  };

  await assert.rejects(
    () =>
      runBenchmark({
        provider: fakeLiveProvider,
        scenarios: scenarios.slice(0, 1),
        scenariosFile: "scenarios/sample-business-inquiries.json",
        dryRun: false,
      }),
    /Refusing to place live calls to placeholder 555 numbers/
  );
  assert.equal(called, false);
});
