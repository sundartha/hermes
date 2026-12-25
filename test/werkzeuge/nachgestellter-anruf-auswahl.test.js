import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { test } from "node:test";

import { karteAus } from "../../tools/bausteine.mjs";
import { nachgestellterAnrufBetroffen } from "../../tools/nachgestellter-anruf.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = join(WURZEL, "tools/nachgestellter-anruf.mjs");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const KARTE = "tools/bausteine.json";
const SZENARIO_ORDNER = "test/anrufe/nachgestellter-anruf/";
const SZENARIO_DATEIEN = [`${SZENARIO_ORDNER}weitere.test.js`, `${SZENARIO_ORDNER}zwei-instanzen.test.js`];
const SZENARIO_HILFE = `${SZENARIO_ORDNER}hilfe.js`;
const ANRUF_HILFE = "test/anrufe/hermes-mit-postgres.js";
const ANDERER_TEST = "test/anrufe/anderes.test.js";
const AUSFUEHRBAR = 0o755;
const ZEITGRENZE = { timeout: 120_000 };
const RELATIVER_IMPORT = /(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g;
const QUELLDATEI = /\.(?:[cm]?js|ts)$/;

const BESTAND = {
  "README.md": "Probe\n",
  "docs/notiz.md": "Notiz\n",
  "package.json": `${JSON.stringify({ type: "module" })}\n`,
  "src/anrufe/call-finish.ts": "export const ende = 1;\n",
  "src/telephony/adapters/telnyx/signature.ts": "export const signatur = 1;\n",
  "src/elevenlabs/convai.ts": "export const konversation = 1;\n",
  "src/anrufe/start/texte-erzeugen.ts": "export const texte = 1;\n",
  "src/billing/kostenarten.ts": "export const kosten = 1;\n",
  "src/begriffe/number-denylist.ts": "export const gesperrt = 1;\n",
  "src/begriffe/kontakt.ts": "export const kontakt = 1;\n",
  "tools/nachgestellter-anruf.mjs": "export {};\n",
  [ANRUF_HILFE]: 'export { ende } from "../../src/anrufe/call-finish.ts";\n',
  [SZENARIO_HILFE]: "export const hilfe = 1;\n",
  [SZENARIO_DATEIEN[1]]: `import { test } from "node:test";
import { ende } from "../hermes-mit-postgres.js";
import { kosten } from "../../../src/billing/kostenarten.ts";
import { hilfe } from "./hilfe.js";

test("zwei instanzen", () => [ende, kosten, hilfe]);
`,
  [SZENARIO_DATEIEN[0]]: `import { test } from "node:test";

test("weitere", () => {});
`,
  [ANDERER_TEST]: `import { test } from "node:test";

test("anderes", () => {});
`,
};

function gitUmgebung(zusatz = {}) {
  const ohneGit = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return { ...ohneGit, ...zusatz };
}

function git(ordner, ...argumente) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibe(ordner, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

function abhaengigkeitsgraph(ordner) {
  const dateien = git(ordner, "ls-files", "--cached", "--others", "--", "src", "test").split("\n").filter((pfad) => QUELLDATEI.test(pfad) && existsSync(join(ordner, pfad)));
  const module = dateien.map((source) => {
    const text = readFileSync(join(ordner, source), "utf8");
    const ziele = [...text.matchAll(RELATIVER_IMPORT)].map(([, verweis]) => posix.join(posix.dirname(source), verweis));
    return { source, dependencies: ziele.map((resolved) => ({ resolved })) };
  });
  return { modules: module, summary: { violations: [] } };
}

function attrappe(pfad, rest = "") {
  writeFileSync(pfad, `#!/bin/sh\n${rest}\nexit 0\n`);
  chmodSync(pfad, AUSFUEHRBAR);
}

function gitOrdner() {
  return dirname(execFileSync("which", ["git"], { encoding: "utf8" }).trim());
}

function neueProbe(arbeit) {
  const ordner = join(arbeit, "probe");
  const attrappen = join(arbeit, "attrappen");
  mkdirSync(ordner);
  mkdirSync(attrappen);
  git(ordner, "init", "-q");
  schreibe(ordner, BESTAND);
  mkdirSync(join(ordner, "tools"), { recursive: true });
  copyFileSync(join(WURZEL, KARTE), join(ordner, KARTE));
  git(ordner, "add", "--", ".");
  git(ordner, "commit", "-q", "-m", "basis");
  symlinkSync(process.execPath, join(attrappen, "node"));
  mkdirSync(join(ordner, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(ordner, ".git/info/exclude"), "node_modules\n");
  return { ordner, attrappen, basis: git(ordner, "rev-parse", "HEAD"), pfad: `${attrappen}:${gitOrdner()}:/usr/bin:/bin` };
}

async function mitProbe(ablauf, { depcruiseKaputt = false } = {}) {
  const arbeit = mkdtempSync(join(tmpdir(), "nachgestellter-anruf-auswahl-"));
  try {
    const probe = neueProbe(arbeit);
    const graphDatei = join(arbeit, "graph.json");
    attrappe(join(probe.ordner, "node_modules/.bin/depcruise"), depcruiseKaputt ? "exit 1" : `/bin/cat "${graphDatei}"`);
    const committe = (aenderung) => {
      aenderung(probe.ordner);
      writeFileSync(graphDatei, JSON.stringify(abhaengigkeitsgraph(probe.ordner)));
      git(probe.ordner, "add", "-A", "--", ".");
      git(probe.ordner, "commit", "-q", "--allow-empty", "-m", "aenderung");
    };
    const auswahl = async (aenderung = () => {}, basis = probe.basis) => {
      committe(aenderung);
      const lauf = await skriptLauf("nachgestellter-anruf.mjs", [process.execPath, WERKZEUG, "--basis", basis], { cwd: probe.ordner, env: gitUmgebung({ PATH: probe.pfad }) });
      return { code: lauf.status, stdout: lauf.stdout, stderr: lauf.stderr, ausgabe: lauf.ausgabe };
    };
    return await ablauf({ ...probe, arbeit, committe, auswahl });
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

const aendere = (pfad) => (ordner) => schreibe(ordner, { [pfad]: `${readFileSync(join(ordner, pfad), "utf8")}\n` });
const loesche = (pfad) => (ordner) => rmSync(join(ordner, pfad));

function ergebnisVon(lauf, anlass) {
  assert.equal(lauf.code, 0, `${anlass}: die Auswahl endet mit 0, Ausgabe:\n${lauf.ausgabe}`);
  return JSON.parse(lauf.stdout);
}

function erwarteBetroffen(lauf, anlass) {
  const ergebnis = ergebnisVon(lauf, anlass);
  assert.equal(ergebnis.betroffen, true, `${anlass}: die Änderung betrifft den Anrufbereich, Ausgabe:\n${lauf.ausgabe}`);
  assert.deepEqual([...ergebnis.dateien].sort(), SZENARIO_DATEIEN, `${anlass}: dateien sind alle Szenario-Dateien unter ${SZENARIO_ORDNER}`);
}

function erwarteNichtBetroffen(lauf, anlass) {
  const ergebnis = ergebnisVon(lauf, anlass);
  assert.equal(ergebnis.betroffen, false, `${anlass}: die Änderung betrifft den Anrufbereich nicht, Ausgabe:\n${lauf.ausgabe}`);
  assert.deepEqual(ergebnis.dateien, [], `${anlass}: bei betroffen=false ist dateien leer`);
}

function stderrZeilen({ stderr }) {
  return stderr.trim().split("\n").filter(Boolean);
}

function erwarteRot(lauf, anlass) {
  assert.notEqual(lauf.code, 0, `${anlass}: die Auswahl endet rot, nie mit betroffen=false, Ausgabe:\n${lauf.ausgabe}`);
  const zeilen = stderrZeilen(lauf);
  assert.equal(zeilen.length, 1, `${anlass}: die Auswahl nennt den Grund in genau einer Zeile auf stderr, stderr:\n${lauf.stderr}`);
  assert.doesNotMatch(lauf.stdout, /"betroffen"\s*:\s*false/, `${anlass}: kein betroffen=false`);
}

const BETROFFEN = [
  ["src/anrufe/call-finish.ts (Baustein anrufe) geändert", aendere("src/anrufe/call-finish.ts")],
  ["src/telephony/adapters/telnyx/signature.ts (Baustein telefonie) geändert", aendere("src/telephony/adapters/telnyx/signature.ts")],
  ["src/elevenlabs/convai.ts (Baustein elevenlabs) geändert", aendere("src/elevenlabs/convai.ts")],
  ["eine neue Datei unter src/anrufe/ angelegt", (ordner) => schreibe(ordner, { "src/anrufe/neu.ts": "export const neu = 1;\n" })],
  ["eine Datei aus src/anrufe/ gelöscht", loesche("src/anrufe/start/texte-erzeugen.ts")],
  ["eine Szenario-Datei geändert", aendere(SZENARIO_DATEIEN[0])],
  ["eine Hilfe im Szenario-Ordner geändert", aendere(SZENARIO_HILFE)],
  ["das Werkzeug tools/nachgestellter-anruf.mjs geändert", aendere("tools/nachgestellter-anruf.mjs")],
  [`nur ${ANRUF_HILFE} geändert, das eine Szenario-Datei laut betroffeneTests erreicht`, aendere(ANRUF_HILFE)],
  ["nur src/begriffe/number-denylist.ts geändert, die Denylist am neuen Ort unter src/begriffe/", aendere("src/begriffe/number-denylist.ts")],
];

const NICHT_BETROFFEN = [
  ["nur src/billing/kostenarten.ts geändert, auch wenn eine Szenario-Datei es importiert", aendere("src/billing/kostenarten.ts")],
  ["nur docs/ geändert", aendere("docs/notiz.md")],
  ["nur src/begriffe/kontakt.ts geändert, ein Begriff außerhalb der Anruf-Begriffe", aendere("src/begriffe/kontakt.ts")],
  [`nur ${ANDERER_TEST} geändert, der keine Szenario-Datei erreicht`, aendere(ANDERER_TEST)],
  ["keine Datei geändert", () => {}],
];

for (const [anlass, aenderung] of BETROFFEN) {
  test(`Nachgestellter Anruf, Auswahl: ${anlass} → betroffen mit allen Szenario-Dateien`, ZEITGRENZE, async () => {
    await mitProbe(async ({ auswahl }) => erwarteBetroffen(await auswahl(aenderung), anlass));
  });
}

for (const [anlass, aenderung] of NICHT_BETROFFEN) {
  test(`Nachgestellter Anruf, Auswahl: ${anlass} → betroffen=false mit leerer Liste`, ZEITGRENZE, async () => {
    await mitProbe(async ({ auswahl }) => erwarteNichtBetroffen(await auswahl(aenderung), anlass));
  });
}

test("Nachgestellter Anruf, Auswahl: PR B ohne Anrufdateien hinter PR A mit Anrufdateien in der Schlange ist gegen HEAD^1 nicht betroffen", ZEITGRENZE, async () => {
  await mitProbe(async ({ committe, auswahl, basis }) => {
    committe(aendere("src/anrufe/call-finish.ts"));
    erwarteNichtBetroffen(await auswahl(aendere("src/billing/kostenarten.ts"), "HEAD^1"), "PR B gegen HEAD^1");
    erwarteBetroffen(await auswahl(() => {}, basis), "gegen die Basis vor PR A gezählt");
  });
});

test("Nachgestellter Anruf, Auswahl: ein unlesbares tools/bausteine.json macht die Auswahl rot", ZEITGRENZE, async () => {
  await mitProbe(async ({ auswahl }) => {
    const lauf = await auswahl((ordner) => {
      aendere("docs/notiz.md")(ordner);
      schreibe(ordner, { [KARTE]: "{ kaputt" });
    });
    erwarteRot(lauf, "tools/bausteine.json unlesbar");
  });
});

test("Nachgestellter Anruf, Auswahl: ein Szenario-Ordner ohne Testdatei macht die Auswahl rot", ZEITGRENZE, async () => {
  await mitProbe(async ({ auswahl }) => {
    const lauf = await auswahl((ordner) => {
      for (const pfad of SZENARIO_DATEIEN) loesche(pfad)(ordner);
      aendere("docs/notiz.md")(ordner);
    });
    erwarteRot(lauf, "keine Szenario-Datei");
  });
});

test("Nachgestellter Anruf, Auswahl: scheitert betroffeneTests, ist die Auswahl rot", ZEITGRENZE, async () => {
  await mitProbe(async ({ auswahl }) => erwarteRot(await auswahl(aendere(ANDERER_TEST)), "depcruise scheitert"), { depcruiseKaputt: true });
});

test("Die Szenario-Dateien stehen nicht in der Testliste der Mutation, andere geänderte Testdateien schon", ZEITGRENZE, async () => {
  await mitProbe(async ({ arbeit, ordner, attrappen, basis, committe }) => {
    const planKopie = join(arbeit, "plan.json");
    attrappe(join(attrappen, "npx"), `cp "$MUTATION_PLAN" "${planKopie}"`);
    committe((probe) => {
      schreibe(probe, { "src/billing/kostenarten.ts": "export const kosten = 2;\n" });
      for (const pfad of [SZENARIO_DATEIEN[0], ANDERER_TEST]) aendere(pfad)(probe);
    });
    const lauf = await skriptLauf("pruefen.mjs mutation --zaehlen", [process.execPath, PRUEFEN, "mutation", "--zaehlen", "--basis", basis], { cwd: ordner, env: gitUmgebung({ PATH: `${attrappen}:${gitOrdner()}:/usr/bin:/bin` }) });
    assert.ok(existsSync(planKopie), `Die Mutation legt einen Plan an, Ausgabe:\n${lauf.stdout}${lauf.stderr}`);
    const plan = JSON.parse(readFileSync(planKopie, "utf8"));
    assert.ok(plan.tests.includes(ANDERER_TEST), `${ANDERER_TEST} steht in der Testliste der Mutation`);
    for (const pfad of SZENARIO_DATEIEN) {
      assert.ok(!plan.tests.includes(pfad), `${pfad} steht nicht in der Testliste der Mutation`);
      assert.ok(!plan.geaendert.includes(pfad), `${pfad} steht nicht unter den geänderten Testdateien der Mutation`);
    }
  });
});

const ANRUF_BEGRIFFE = [
  "src/begriffe/failure-reason.ts",
  "src/begriffe/sip-call-id.ts",
  "src/begriffe/number-denylist.ts",
  "src/begriffe/call-memory.ts",
  "src/begriffe/call-result.ts",
  "src/begriffe/inbound-bridge-state.ts",
  "src/begriffe/inbound-path-decision.ts",
  "src/begriffe/llm-provider.ts",
  "src/begriffe/anrufe.ts",
  "src/begriffe/anrufstart.ts",
  "src/utils/ergebnis-oder-null.ts",
];
const ANDERE_BEGRIFFE = ["src/begriffe/kontakt.ts", "src/begriffe/kostenarten.ts", "src/utils/zeitquelle.ts"];
const echteKarte = () => karteAus(JSON.parse(readFileSync(join(WURZEL, KARTE), "utf8")));

for (const pfad of ANRUF_BEGRIFFE) {
  test(`Nachgestellter Anruf, Auswahl: eine Änderung nur an ${pfad} betrifft den Anrufbereich wie am alten Ort`, () => {
    assert.equal(nachgestellterAnrufBetroffen([pfad], echteKarte()), true, `${pfad} gehört zu den Anruf-Begriffen, der nachgestellte Anruf läuft`);
  });
}

for (const pfad of ANDERE_BEGRIFFE) {
  test(`Nachgestellter Anruf, Auswahl: eine Änderung nur an ${pfad} betrifft den Anrufbereich nicht`, () => {
    assert.equal(nachgestellterAnrufBetroffen([pfad], echteKarte()), false);
  });
}
