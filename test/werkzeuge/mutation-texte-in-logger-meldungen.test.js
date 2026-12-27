import assert from "node:assert/strict";
import { test } from "node:test";

import { Instrumenter } from "@stryker-mutator/instrumenter";

import { strykerPlugins } from "../../tools/pruefen.mjs";

const TEXT_GRUND = "Text einer Konsolen- oder Fehlermeldung";

const stumm = () => {};
const PROTOKOLL = { debug: stumm, info: stumm, warn: stumm, error: stumm, trace: stumm, fatal: stumm, isDebugEnabled: () => false, isTraceEnabled: () => false, isInfoEnabled: () => false, isWarnEnabled: () => false, isErrorEnabled: () => false, isFatalEnabled: () => false };

async function mutanten(name, content) {
  const ergebnis = await new Instrumenter(PROTOKOLL).instrument([{ name, content, mutate: true }], { plugins: null, excludedMutations: [], ignorers: strykerPlugins.map(({ value }) => value) });
  return ergebnis.mutants;
}

const AUSGELASSEN = { status: "Ignored", statusReason: TEXT_GRUND };
const MUTIERT = { status: undefined, statusReason: undefined };

const FAELLE = [
  { quelle: 'logger.warn("abc");', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: "deps.logger.error(`x ${a}`);", art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'logger.log("abc");', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: '(deps.logger ?? console).warn("abc");', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'console.warn("abc");', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'new Error("abc");', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'melde("abc");', art: "StringLiteral", erwartet: MUTIERT },
  { quelle: 'logger.warn(a > 1 ? "x" : "y");', art: "EqualityOperator", erwartet: MUTIERT },
  { quelle: 'logger.warn(a > 1 ? "x" : "y");', art: "ConditionalExpression", erwartet: MUTIERT },
  { datei: "src/i18n/beispiel.js", quelle: 'logger.warn("abc");', art: "StringLiteral", erwartet: MUTIERT },
  { quelle: 'audit("abc", req);', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'deps.audit("abc", null, `x ${a}`);', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'audit?.("abc");', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'deps.audit?.("abc");', art: "StringLiteral", erwartet: AUSGELASSEN },
  { quelle: 'if (a > 1) audit("abc");', art: "ConditionalExpression", erwartet: MUTIERT },
  { quelle: 'if (a > 1) audit("abc");', art: "EqualityOperator", erwartet: MUTIERT },
  { quelle: 'denialAudit("abc");', art: "StringLiteral", erwartet: MUTIERT },
  { datei: "src/i18n/beispiel.js", quelle: 'audit("abc");', art: "StringLiteral", erwartet: MUTIERT },
];

for (const { datei = "src/beispiel.js", quelle, art, erwartet } of FAELLE) {
  test(`Mutationstest ${erwartet === AUSGELASSEN ? "lässt den Meldungstext aus" : "mutiert"}: ${datei}: ${quelle} (${art})`, async () => {
    const treffer = (await mutanten(datei, quelle)).filter(({ mutatorName }) => mutatorName === art);
    assert.ok(treffer.length > 0, `kein ${art}-Mutant für ${quelle}`);
    assert.deepEqual(
      treffer.map(({ status, statusReason }) => ({ status, statusReason })),
      treffer.map(() => erwartet),
    );
  });
}
