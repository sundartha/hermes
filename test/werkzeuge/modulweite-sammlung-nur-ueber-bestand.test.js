import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { befundSchluessel } from "../../tools/eslint-rules/bestand.js";
import { regelMeldungen } from "../helpers/eslint-regel.js";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const REGEL = "hermes/modulweite-sammlung";
const BESTAND = "tools/basis/modulweite-sammlung.json";
const meldungen = regelMeldungen(REGEL);

const IN_DEN_ORDNERN = ["src/elevenlabs/registry.ts", "src/anrufe/call-lifecycle.ts", "src/billing/routen/stripe-webhook.ts", "src/anrufe/routen/api-calls.ts", "src/betrieb/routen/intern-status.ts", "src/posteingang/routen/api-inbox.ts"];
const WEITERE_ENDUNGEN = ["src/elevenlabs/neu.mts", "src/telephony/neu.mts", "src/billing/routen/neu.mts", "src/telephony/neu.mjs", "src/telephony/neu.cts", "src/telephony/neu.cjs"];
const AUSSERHALB = ["src/billing/abrechnung-nachholen.ts", "src/anrufdaten/anruf-ende.ts"];
const EINGEFRORENE_DATEI = "src/elevenlabs/erfunden.ts";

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

test("modulweite-sammlung: eine neue Map oder ein neues Set auf Modulebene unter elevenlabs, anrufe und in den routen-Ordnern der Bereiche ist rot", async () => {
  for (const datei of IN_DEN_ORDNERN) {
    for (const quelltext of NEUE_SAMMLUNGEN) {
      const gefunden = await meldungen(datei, quelltext);
      assert.equal(gefunden.length, 1, `${datei} soll die modulweite Sammlung melden:\n${quelltext}`);
    }
  }
});

test("modulweite-sammlung: in src/nummern/provisioning-geo.ts bleibt eine neue Map oder ein neues Set auf Modulebene rot", async () => {
  for (const quelltext of NEUE_SAMMLUNGEN) {
    const gefunden = await meldungen("src/nummern/provisioning-geo.ts", quelltext);
    assert.equal(gefunden.length, 1, `src/nummern/provisioning-geo.ts soll die modulweite Sammlung melden:\n${quelltext}`);
  }
});

test("modulweite-sammlung: eine Sammlung innerhalb einer Funktion ist erlaubt", async () => {
  for (const datei of IN_DEN_ORDNERN) {
    for (const quelltext of ERLAUBTE_SAMMLUNGEN) {
      assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}:\n${quelltext}`);
    }
  }
});

test("modulweite-sammlung: in src/billing/abrechnung-nachholen.ts und src/anrufdaten/anruf-ende.ts, die nicht zu den Ordnern der Regel gehören, meldet sie nichts", async () => {
  for (const datei of AUSSERHALB) {
    for (const quelltext of NEUE_SAMMLUNGEN) {
      assert.deepEqual(await meldungen(datei, quelltext), [], `${datei}:\n${quelltext}`);
    }
  }
});

function meldungenMitBestand(t, befunde) {
  const ordner = mkdtempSync(join(tmpdir(), "modulweite-sammlung-liste-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  const bestand = join(ordner, "bestand.json");
  writeFileSync(bestand, JSON.stringify({ befunde }));
  return regelMeldungen(REGEL, undefined, { bestand });
}

const EINGEFRORENE_STELLE = befundSchluessel(EINGEFRORENE_DATEI, "gesehen = new Map()");

test("modulweite-sammlung: eine eingefrorene Stelle der Bestandsliste bleibt still, eine weitere in derselben Datei ist rot", async (t) => {
  const mitBestand = meldungenMitBestand(t, [EINGEFRORENE_STELLE]);
  assert.deepEqual(await mitBestand(EINGEFRORENE_DATEI, "const gesehen = new Map();\n"), []);
  const gefunden = await mitBestand(EINGEFRORENE_DATEI, "const gesehen = new Map();\nconst weitere = new Set();\n");
  assert.deepEqual(gefunden.map(({ line }) => line), [2], "nur die neue Stelle in Zeile 2 wird gemeldet");
});

test("modulweite-sammlung: ein überholter Eintrag der Bestandsliste wird gemeldet", async (t) => {
  const mitBestand = meldungenMitBestand(t, [EINGEFRORENE_STELLE]);
  const gefunden = await mitBestand(EINGEFRORENE_DATEI, "export const a = 1;\n");
  assert.equal(gefunden.length, 1, "ein Eintrag ohne Stelle soll einmal als überholt gemeldet werden");
  assert.match(gefunden[0].message, /überholt/);
});

test("modulweite-sammlung: unter src/anrufe und src/begriffe ist eine neue Map oder ein neues Set auf Modulebene rot", async () => {
  for (const datei of ["src/anrufe/neu.js", "src/begriffe/neu.js", "src/utils/ergebnis-oder-null.js"]) {
    for (const quelltext of NEUE_SAMMLUNGEN.slice(0, 2)) {
      const gefunden = await meldungen(datei, quelltext);
      assert.equal(gefunden.length, 1, `${datei} soll die modulweite Sammlung melden wie unter telephony:\n${quelltext}`);
    }
  }
});

test("modulweite-sammlung: die Regel gilt unter elevenlabs, telephony und routes auch für .mts, .cts, .mjs und .cjs", async () => {
  for (const datei of WEITERE_ENDUNGEN) {
    const gefunden = await meldungen(datei, "const gesehen = new Map();\n");
    assert.equal(gefunden.length, 1, `${datei} soll die modulweite Sammlung melden wie eine .ts-Datei`);
  }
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

function bestaendeNach(t, vorher, nachher) {
  const ordner = mkdtempSync(join(tmpdir(), "modulweite-sammlung-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  git(ordner, "init", "-q");
  writeFileSync(join(ordner, ".gitignore"), "node_modules\n");
  schreibeBestand(ordner, vorher);
  symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
  git(ordner, "add", "--", ".");
  git(ordner, "commit", "-q", "-m", "basis");
  const basis = git(ordner, "rev-parse", "HEAD");
  schreibeBestand(ordner, nachher);
  const lauf = spawnSync(process.execPath, [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" });
  return { gruen: lauf.status === 0, text: `${lauf.stdout}${lauf.stderr}` };
}

const ALTE_STELLE = "src/anrufe/call-finish.ts|aaaaaaaaaaaaaaaa";
const NEUE_STELLE = "src/anrufe/call-finish.ts|bbbbbbbbbbbbbbbb";

test("modulweite-sammlung: die Bestandsliste wächst nie, sie darf nur schrumpfen", (t) => {
  const gewachsen = bestaendeNach(t, [ALTE_STELLE], [ALTE_STELLE, NEUE_STELLE]);
  assert.equal(gewachsen.gruen, false, `ein neuer Eintrag in ${BESTAND} soll den Schritt bestaende rot machen:\n${gewachsen.text}`);
  assert.match(gewachsen.text, /tools\/basis\/modulweite-sammlung\.json: neu oder öfter eingefroren/);
  const geschrumpft = bestaendeNach(t, [ALTE_STELLE, NEUE_STELLE], [ALTE_STELLE]);
  assert.equal(geschrumpft.gruen, true, `ein gestrichener Eintrag in ${BESTAND} lässt den Schritt bestaende grün:\n${geschrumpft.text}`);
});
