import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { ESLint } from "eslint";

import { BESTAENDE, bestandAuf, gewachseneEintraege } from "../../tools/pruefen.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const PRUEFEN = join(WURZEL, "tools/pruefen.mjs");
const LISTE_PFAD = "tools/basis/wackel-muster.json";
const REGEL = "hermes-tests/kein-wackel-muster";
const DATEI = "test/anrufe/altfall.test.js";
const ZEITGRENZE_MS = 120_000;
const ABSCHUSS = "harter-abschuss";

function schreibe(ordner, pfad, inhalt) {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
}

async function imWegwerfOrdner(lauf) {
  const ordner = realpathSync(mkdtempSync(join(tmpdir(), "wackel-zahl-")));
  try {
    return await lauf(ordner);
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

function mitListe(liste, quelltext) {
  return imWegwerfOrdner(async (ordner) => {
    schreibe(ordner, LISTE_PFAD, `${JSON.stringify(liste)}\n`);
    const eslint = new ESLint({ cwd: ordner, overrideConfigFile: join(WURZEL, "eslint.config.js") });
    const lauf = eslint.lintText(quelltext, { filePath: join(ordner, DATEI) });
    await assert.doesNotReject(lauf, "die Regel liest die Liste mit Zahlen");
    const [ergebnis] = await lauf;
    return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
  });
}

function abschuesse(anzahl) {
  return `const kind = {};\n${'kind.kill("SIGKILL");\n'.repeat(anzahl)}`;
}

function mitZahl(zahl, quelltext) {
  return mitListe({ [DATEI]: { [ABSCHUSS]: zahl } }, quelltext);
}

test("mehr Stellen als gelistet: jede Stelle wird mit Zeile, Muster und Weg gemeldet", async () => {
  const gefunden = await mitZahl(2, abschuesse(3));
  assert.deepEqual(gefunden.map((meldung) => meldung.line), [2, 3, 4]);
  for (const meldung of gefunden) {
    assert.match(meldung.message, /harter Abschuss/);
    assert.match(meldung.message, /vorher auf den Datenbankstand oder das Ereignis warten, dann beenden/);
  }
});

test("genau so viele Stellen wie gelistet bleiben grün", async () => {
  assert.deepEqual(await mitZahl(2, abschuesse(2)), []);
});

test("weniger Stellen als gelistet: ein Fund verlangt, die Zahl zu senken", async () => {
  const gefunden = await mitZahl(2, abschuesse(1));
  assert.deepEqual(
    gefunden.map((meldung) => meldung.message),
    [`Zahl in der Liste senken: ${DATEI} hat das Muster ${ABSCHUSS} nur noch 1-mal, gelistet sind 2.`],
  );
});

test("gelistete Datei ohne Stelle meldet weiter: Datei aus Liste streichen", async () => {
  const gefunden = await mitZahl(2, "export const a = 1;\n");
  assert.deepEqual(
    gefunden.map((meldung) => meldung.message),
    [`Datei aus Liste streichen: ${DATEI} hat das Muster ${ABSCHUSS} nicht mehr.`],
  );
});

test("nicht gelistetes Muster in gelisteter Datei wird weiter gemeldet", async () => {
  const gefunden = await mitZahl(1, `${abschuesse(1)}kind.listen(4321);\n`);
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].line, 3);
  assert.match(gefunden[0].message, /fester Port/);
});

function gitUmgebung() {
  const umgebung = { ...process.env };
  for (const name of Object.keys(umgebung)) if (name.startsWith("GIT_")) delete umgebung[name];
  return umgebung;
}

function git(ordner, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: ordner, env: gitUmgebung(), encoding: "utf8" }).trim();
}

function bestaende(vorher, nachher) {
  return imWegwerfOrdner(async (ordner) => {
    git(ordner, "init", "-q");
    schreibe(ordner, ".gitignore", "node_modules\n");
    schreibe(ordner, LISTE_PFAD, `${JSON.stringify(vorher)}\n`);
    symlinkSync(join(WURZEL, "node_modules"), join(ordner, "node_modules"));
    git(ordner, "add", "--", ".");
    git(ordner, "commit", "-q", "-m", "basis");
    const basis = git(ordner, "rev-parse", "HEAD");
    schreibe(ordner, LISTE_PFAD, `${JSON.stringify(nachher)}\n`);
    const ergebnis = await skriptLauf("pruefen.mjs bestaende", ["node", PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, env: gitUmgebung() });
    return { status: ergebnis.status, text: ergebnis.stdout };
  });
}

const OHNE_ZAHL = { "test/a.test.js": [ABSCHUSS] };
const ZWEI = { "test/a.test.js": { [ABSCHUSS]: 2 } };

test("Bestandsprüfung: von einer Zahl zurück zur Form ohne Zahl ist rot und nennt Liste und Datei", { timeout: ZEITGRENZE_MS }, async () => {
  const ergebnis = await bestaende(ZWEI, OHNE_ZAHL);
  assert.equal(ergebnis.status, 1, ergebnis.text);
  assert.match(ergebnis.text, /tools\/basis\/wackel-muster\.json: neu oder öfter eingefroren: .*test\/a\.test\.js/);
});

const WACKEL_BESTAND = BESTAENDE.find(({ datei }) => datei === LISTE_PFAD);

function neuImBestand(vorher, nachher) {
  return imWegwerfOrdner((ordner) => {
    const [alt, neu] = [vorher, nachher].map((liste, stelle) => {
      const datei = join(ordner, `${stelle}.json`);
      writeFileSync(datei, JSON.stringify(liste));
      return bestandAuf(null, { ...WACKEL_BESTAND, datei });
    });
    return gewachseneEintraege(alt, neu).length;
  });
}

const EINS = { "test/a.test.js": { [ABSCHUSS]: 1 } };

for (const [fall, vorher, nachher, neue] of [
  ["Zahl wächst von 1 auf 2", EINS, ZWEI, 1],
  ["Zahl sinkt von 2 auf 1", ZWEI, EINS, 0],
  ["Eintrag gestrichen", ZWEI, {}, 0],
  ["neue Datei kommt dazu", EINS, { ...EINS, "test/b.test.js": { [ABSCHUSS]: 1 } }, 1],
  ["weiteres Muster in gelisteter Datei", EINS, { "test/a.test.js": { [ABSCHUSS]: 1, "fester-port": 1 } }, 1],
  ["von ohne Zahl auf eine Zahl", OHNE_ZAHL, ZWEI, 0],
  ["Form ohne Zahl bleibt", OHNE_ZAHL, OHNE_ZAHL, 0],
  ["umbenannte Datei von ohne Zahl auf eine Zahl", OHNE_ZAHL, { "test/a.test.ts": { [ABSCHUSS]: 2 } }, 0],
  ["umbenannte Datei bleibt ohne Zahl", OHNE_ZAHL, { "test/a.test.ts": [ABSCHUSS] }, 0],
  ["umbenannte Datei von einer Zahl auf ohne Zahl", ZWEI, { "test/a.test.ts": [ABSCHUSS] }, 1],
  ["umbenannte Datei mit größerer Zahl", ZWEI, { "test/a.test.ts": { [ABSCHUSS]: 3 } }, 1],
]) {
  test(`Bestandsprüfung: ${fall} meldet ${neue} gewachsene Einträge`, async () => {
    assert.equal(await neuImBestand(vorher, nachher), neue);
  });
}
