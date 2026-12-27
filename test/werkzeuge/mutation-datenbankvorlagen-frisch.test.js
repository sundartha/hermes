import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { saubereUmgebung } from "../helpers/abdeckung-im-plan.mjs";

const PRUEFEN = resolve(import.meta.dirname, "../../tools/pruefen.mjs");
const FRIST = Date.parse("2100-01-01");
const IMMER_ROTER_TESTLAUF = `import { appendFileSync } from "node:fs";
const lauf = process.env.__STRYKER_ACTIVE_MUTANT__ === undefined ? "Kontrolle" : "mit Fehler";
appendFileSync(process.env.PROBE_MERKDATEI, \`\${lauf}: \${process.env.TESTVORLAGEN_FRISCH ?? "nicht gesetzt"}\\n\`);
process.exitCode = 1;
`;

async function frischJeTestlauf(aussen) {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-vorlagen-"));
  try {
    const merkdatei = join(ordner, "merkdatei.txt");
    mkdirSync(join(ordner, "test"));
    writeFileSync(join(ordner, "test/testbaenke-run.mjs"), IMMER_ROTER_TESTLAUF);
    const plan = { frist: FRIST, tests: ["test/probe.test.js"], dateien: [], abdeckung: {}, protokoll: join(ordner, "protokoll.jsonl"), basisRot: join(ordner, "basis-rot.json") };
    writeFileSync(join(ordner, "plan.json"), JSON.stringify(plan));
    const env = saubereUmgebung({ TESTVORLAGEN_FRISCH: aussen, PROBE_MERKDATEI: merkdatei, TEIL: "0", TEILE: "1", __STRYKER_ACTIVE_MUTANT__: "1", MUTATION_PLAN: join(ordner, "plan.json") });
    await skriptLauf("pruefen.mjs mutant", [process.execPath, PRUEFEN, "mutant"], { cwd: ordner, env });
    return readFileSync(merkdatei, "utf8").trim().split("\n");
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

for (const { fall, aussen } of [
  { fall: "ist TESTVORLAGEN_FRISCH außen nicht gesetzt", aussen: undefined },
  { fall: "ist TESTVORLAGEN_FRISCH außen gesetzt", aussen: "von-aussen" },
]) {
  test(`Der Mutationslauf lässt nur Testläufe mit eingebautem Fehler ihre Datenbankvorlagen frisch bauen, Kontrollläufe nutzen den Vorrat: ${fall}`, async () => {
    assert.deepEqual(await frischJeTestlauf(aussen), ["mit Fehler: 1", "Kontrolle: nicht gesetzt", "Kontrolle: nicht gesetzt"]);
  });
}
