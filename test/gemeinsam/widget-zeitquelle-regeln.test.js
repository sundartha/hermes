import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const UHR_REGEL = "hermes/uhr-nur-aus-zeitquelle";
const ZEIT_REGEL = "hermes/zeiteinheiten-aus-timer";
const WIDGET_ZEITQUELLE = "src/ui/widgets/gemeinsam/zeitquelle.ts";
const SERVER_ZEITQUELLE = "src/utils/zeitquelle.ts";
const SERVER_TIMER = "src/utils/timer.ts";
const FLUEGEL_ANIMATION = "src/ui/widgets/gemeinsam/fluegel-animation.ts";

const WIDGET_PROBEN = ["src/ui/widgets/uebersetzung/start.ts", "src/ui/widgets/gemeinsam/fluegel-netz.ts"];
const SERVER_PROBEN = ["src/ui/widget-catalog.ts", "src/telephony/probe-uhr.js"];

const eslint = new ESLint({ cwd: WURZEL });

async function befunde(datei, quelltext, regel) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  const abbrueche = ergebnis.messages.filter((meldung) => meldung.fatal).map((meldung) => meldung.message);
  assert.deepEqual(abbrueche, [], `${datei} gibt es und ESLint prüft sie mit den Regeln für src/`);
  return ergebnis.messages.filter((meldung) => meldung.ruleId === regel);
}

async function erwarteMeldungMitQuelle({ datei, quelltext, regel, quelle }) {
  const gefunden = await befunde(datei, quelltext, regel);
  assert.equal(gefunden.length, 1, `${regel}: ${quelltext.trim()} in ${datei} wurde nicht genau einmal gemeldet`);
  assert.ok(
    gefunden[0].message.includes(quelle),
    `${regel}: die Meldung für ${datei} verweist auf ${quelle}, war aber: ${gefunden[0].message}`,
  );
}

async function erwarteKeineMeldung(datei, quelltext, regel) {
  const gefunden = await befunde(datei, quelltext, regel);
  assert.deepEqual(gefunden.map((meldung) => meldung.message), [], `${regel}: ${datei} wurde gemeldet`);
}

const UHR_AUSDRUECKE = [
  ["setTimeout(…)", "export const a = (rueckruf) => setTimeout(rueckruf, 5);\n"],
  ["setInterval(…)", "export const a = (rueckruf) => setInterval(rueckruf, 5);\n"],
  ["clearTimeout(…)", "export const a = (wecker) => clearTimeout(wecker);\n"],
  ["clearInterval(…)", "export const a = (takt) => clearInterval(takt);\n"],
  ["Date.now()", "export const a = () => Date.now();\n"],
  ["performance.now()", "export const a = () => performance.now();\n"],
];
const SEKUNDEN_RECHNUNG = ["x / 1000", "export const a = (x) => x / 1000;\n"];

for (const datei of WIDGET_PROBEN) {
  for (const [name, quelltext] of UHR_AUSDRUECKE)
    test(`Widget-Zeitquelle: ${name} in ${datei} wird gemeldet und verweist auf die Zeitquelle der Widgets`, () =>
      erwarteMeldungMitQuelle({ datei, quelltext, regel: UHR_REGEL, quelle: WIDGET_ZEITQUELLE }));

  test(`Widget-Zeitquelle: ${SEKUNDEN_RECHNUNG[0]} in ${datei} wird gemeldet und verweist auf die Zeitquelle der Widgets`, () =>
    erwarteMeldungMitQuelle({ datei, quelltext: SEKUNDEN_RECHNUNG[1], regel: ZEIT_REGEL, quelle: WIDGET_ZEITQUELLE }));
}

for (const datei of SERVER_PROBEN) {
  for (const [name, quelltext] of UHR_AUSDRUECKE)
    test(`Widget-Zeitquelle: ${name} in der Server-Datei ${datei} verweist weiter auf ${SERVER_ZEITQUELLE}`, () =>
      erwarteMeldungMitQuelle({ datei, quelltext, regel: UHR_REGEL, quelle: SERVER_ZEITQUELLE }));

  test(`Widget-Zeitquelle: ${SEKUNDEN_RECHNUNG[0]} in der Server-Datei ${datei} verweist weiter auf ${SERVER_TIMER}`, () =>
    erwarteMeldungMitQuelle({ datei, quelltext: SEKUNDEN_RECHNUNG[1], regel: ZEIT_REGEL, quelle: SERVER_TIMER }));
}

const ALLE_AUSDRUECKE = [...UHR_AUSDRUECKE.map(([, quelltext]) => quelltext), SEKUNDEN_RECHNUNG[1]].join("");

test("Widget-Zeitquelle: die Zeitquelle der Widgets selbst wird von keiner der beiden Regeln gemeldet", async () => {
  await erwarteKeineMeldung(WIDGET_ZEITQUELLE, ALLE_AUSDRUECKE.replaceAll("export const a", "export const b"), UHR_REGEL);
  await erwarteKeineMeldung(WIDGET_ZEITQUELLE, SEKUNDEN_RECHNUNG[1], ZEIT_REGEL);
});

test("Widget-Zeitquelle: eine Server-Datei bekommt die Zeitquelle der Widgets nicht als Ausnahme", async () => {
  for (const datei of SERVER_PROBEN) {
    const uhr = await befunde(datei, UHR_AUSDRUECKE[0][1], UHR_REGEL);
    const zeit = await befunde(datei, SEKUNDEN_RECHNUNG[1], ZEIT_REGEL);
    for (const meldung of [...uhr, ...zeit])
      assert.equal(meldung.message.includes(WIDGET_ZEITQUELLE), false, `${datei} nennt die Widget-Quelle: ${meldung.message}`);
    assert.equal(uhr.length, 1, `${datei}: setTimeout wird gemeldet`);
    assert.equal(zeit.length, 1, `${datei}: / 1000 wird gemeldet`);
  }
});

test("Widget-Zeitquelle: fluegel-animation.ts bleibt in beiden Regeln ohne Meldung", async () => {
  const quelltext = "export const a = () => Date.now();\nexport const b = (f: () => void) => setTimeout(f, 5);\nexport const c = (x) => x / 1000;\n";
  await erwarteKeineMeldung(FLUEGEL_ANIMATION, quelltext, UHR_REGEL);
  await erwarteKeineMeldung(FLUEGEL_ANIMATION, quelltext, ZEIT_REGEL);
});
