import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const REGEL = "hermes/modulweite-sammlung";
const BESTAND = "tools/basis/modulweite-sammlung.json";
const eslint = new ESLint({ cwd: WURZEL });

const IN_DEN_ORDNERN = ["src/elevenlabs/registry.ts", "src/telephony/call-lifecycle.ts", "src/routes/api-calls.ts"];
const AUSSERHALB = ["src/billing/abrechnung-nachholen.ts", "src/store/anruf-ende.ts"];
const HEUTIGE_STELLEN_JE_DATEI = {
  "src/elevenlabs/anrufstart-messung.ts": 1,
  "src/elevenlabs/b1-doppelankaendigung.ts": 2,
  "src/elevenlabs/nanp-area-codes.ts": 2,
  "src/elevenlabs/nicht-erreicht-frist.ts": 1,
  "src/elevenlabs/outbound.js": 2,
  "src/elevenlabs/vorspann-bruecke.ts": 1,
  "src/telephony/call-finish.ts": 2,
  "src/telephony/call-termination.ts": 1,
  "src/telephony/failure-reason.ts": 2,
  "src/telephony/outage-report.ts": 1,
};
const HEUTIGE_STELLEN = 15;

const NEUE_SAMMLUNGEN = [
  "const gesehen = new Map();\nexport const merke = (schluessel) => gesehen.set(schluessel, 1);\n",
  "const gesehen = new Set();\nexport const merke = (schluessel) => gesehen.add(schluessel);\n",
  "const gesehen = new Map<string, number>();\nexport const merke = (schluessel: string) => gesehen.set(schluessel, 1);\n",
  "const GRUENDE: ReadonlySet<string> = new Set([\"a\", \"b\"]);\nexport const bekannt = (grund: string) => GRUENDE.has(grund);\n",
  "let gesehen = new Set<string>();\nexport const leere = () => {\n  gesehen = new Set<string>();\n};\n",
  "export const GESEHEN = new Map<string, number>();\n",
];

const ERLAUBTE_SAMMLUNGEN = [
  "export function zaehle(eintraege: string[]) {\n  const gesehen = new Set(eintraege);\n  return gesehen.size;\n}\n",
  "export const zaehle = (eintraege: string[]) => {\n  const gesehen = new Map<string, number>();\n  for (const eintrag of eintraege) gesehen.set(eintrag, 1);\n  return gesehen.size;\n};\n",
  "export const neueSammlung = () => new Set<string>();\n",
];

async function regelMeldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], datei);
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

async function regelEingeschaltet(datei) {
  const konfiguriert = await eslint.calculateConfigForFile(resolve(WURZEL, datei));
  assert.ok(konfiguriert.rules[REGEL], `${REGEL} soll mit ${BESTAND} für ${datei} eingeschaltet sein`);
}

test("modulweite-sammlung: eine neue Map oder ein neues Set auf Modulebene unter elevenlabs, telephony und routes ist rot", async () => {
  for (const datei of IN_DEN_ORDNERN) {
    for (const quelltext of NEUE_SAMMLUNGEN) {
      const gefunden = await regelMeldungen(datei, quelltext);
      assert.equal(gefunden.length, 1, `${datei} soll die modulweite Sammlung melden:\n${quelltext}`);
    }
  }
});

test("modulweite-sammlung: eine Sammlung innerhalb einer Funktion ist erlaubt", async () => {
  await regelEingeschaltet(IN_DEN_ORDNERN[0]);
  for (const datei of IN_DEN_ORDNERN) {
    for (const quelltext of ERLAUBTE_SAMMLUNGEN) {
      assert.deepEqual(await regelMeldungen(datei, quelltext), [], `${datei}:\n${quelltext}`);
    }
  }
});

test("modulweite-sammlung: außerhalb von elevenlabs, telephony und routes meldet die Regel nichts", async () => {
  await regelEingeschaltet(IN_DEN_ORDNERN[0]);
  for (const datei of AUSSERHALB) {
    for (const quelltext of NEUE_SAMMLUNGEN) {
      assert.deepEqual(await regelMeldungen(datei, quelltext), [], `${datei}:\n${quelltext}`);
    }
  }
});

test("modulweite-sammlung: die Bestandsliste nennt genau die heutigen 15 Stellen", () => {
  assert.ok(existsSync(resolve(WURZEL, BESTAND)), `${BESTAND} soll die heutigen Stellen nennen`);
  const { befunde } = JSON.parse(readFileSync(resolve(WURZEL, BESTAND), "utf8"));
  assert.equal(befunde.length, HEUTIGE_STELLEN);
  const jeDatei = {};
  for (const eintrag of befunde) {
    const datei = eintrag.slice(0, eintrag.lastIndexOf("|"));
    jeDatei[datei] = (jeDatei[datei] ?? 0) + 1;
  }
  assert.deepEqual(jeDatei, HEUTIGE_STELLEN_JE_DATEI);
});

test("modulweite-sammlung: die heutigen Stellen stehen im Bestand und melden nichts", async () => {
  const ergebnisse = await eslint.lintFiles(Object.keys(HEUTIGE_STELLEN_JE_DATEI).map((datei) => resolve(WURZEL, datei)));
  const gefunden = ergebnisse.flatMap((ergebnis) => ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL));
  assert.deepEqual(gefunden, []);
  await regelEingeschaltet("src/elevenlabs/outbound.js");
});

test("modulweite-sammlung: ein überholter Eintrag der Bestandsliste wird gemeldet", async () => {
  const gefunden = await regelMeldungen("src/elevenlabs/outbound.js", "export const a = 1;\n");
  assert.ok(gefunden.length > 0, "zwei Einträge für src/elevenlabs/outbound.js ohne Stelle sollen als überholt gemeldet werden");
  for (const meldung of gefunden) assert.match(meldung.message, /überholt/);
});

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function schreibeBestand(ordner, befunde) {
  mkdirSync(dirname(join(ordner, BESTAND)), { recursive: true });
  writeFileSync(join(ordner, BESTAND), `${JSON.stringify({ befunde }, null, 2)}\n`);
}

function bestaendeNach(vorher, nachher) {
  const ordner = mkdtempSync(join(tmpdir(), "modulweite-sammlung-"));
  try {
    git(ordner, "init", "-q");
    writeFileSync(join(ordner, ".gitignore"), "node_modules\n");
    schreibeBestand(ordner, vorher);
    symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    schreibeBestand(ordner, nachher);
    const ergebnis = spawnSync("node", [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
    return { gruen: ergebnis.status === 0, text: ergebnis.stdout };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const ALTE_STELLE = "src/telephony/call-finish.ts|aaaaaaaaaaaaaaaa";
const NEUE_STELLE = "src/telephony/call-finish.ts|bbbbbbbbbbbbbbbb";

test("modulweite-sammlung: die Bestandsliste wächst nie, sie darf nur schrumpfen", () => {
  const gewachsen = bestaendeNach([ALTE_STELLE], [ALTE_STELLE, NEUE_STELLE]);
  assert.equal(gewachsen.gruen, false, `ein neuer Eintrag in ${BESTAND} soll die Prüfung der Bestände rot machen:\n${gewachsen.text}`);
  assert.match(gewachsen.text, /tools\/basis\/modulweite-sammlung\.json: neu oder öfter eingefroren/);
  const geschrumpft = bestaendeNach([ALTE_STELLE, NEUE_STELLE], [ALTE_STELLE]);
  assert.equal(geschrumpft.gruen, true, geschrumpft.text);
});
