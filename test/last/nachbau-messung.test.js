import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { baueAb, messeLast, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { ROOT } from "../helpers.js";
import { ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 600_000;
const PRUEF_LAST = join(ROOT, "test/last/nachbau-pruef-last.mjs");
const KUNDENWERT = "kundin.messung@last.invalid";
const CPU_GRENZE = 0.5;
const CPU_SPIELRAUM_MS = 500;
const HOECHSTENS_ABFRAGEN = 10;
const SPEICHER_GRENZE_MB = 512;
const VIELE = 4000;
const WENIGE = 200;
const RECHEN_MS = 6000;
const MS_JE_SEKUNDE = 1000;
const SICHER_GERECHNET_MS = 5500;
const MINDESTENS_CPU_MS = 1000;
const ABBRUECHE = 200;
const SPERRE_MS = 25_000;
const MINDESTENS_OFFEN_S = 10;
const KLEINE_LAST = Object.freeze({ anrufe: 1, anweisungen: WENIGE, fremdeAnweisungen: 0, rechenMs: 0 });
const JE_ANRUF = ["anweisungen", "datenbankCpuMs", "datenbankZeitMs", "serverCpuMs"];

async function messe(aufbau, last) {
  const auftrag = { hermes: aufbau.hermes, datenbank: aufbau.datenbank, kundenwert: KUNDENWERT, ...last };
  const messung = await messeLast(aufbau, { art: "vergleich", k6Befehl: [process.execPath, PRUEF_LAST, JSON.stringify(auftrag)] });
  const ergebnis = JSON.parse(JSON.stringify(messung));
  assert.equal(ergebnis.anrufe, last.anrufe, `${last.kennung}: anrufe zählt nur die Anrufe dieser Last`);
  assert.deepEqual(Object.keys(ergebnis.jeAnruf ?? {}).sort(), JE_ANRUF, `${last.kennung}: das Ergebnis nennt die vier Kennzahlen je Anruf`);
  return ergebnis;
}

function summenDerLast(ergebnis, name) {
  const summen = Object.fromEntries(JE_ANRUF.map((feld) => [feld, ergebnis.jeAnruf[feld] * ergebnis.anrufe]));
  const moeglichMs = ergebnis.dauerS * MS_JE_SEKUNDE * CPU_GRENZE + CPU_SPIELRAUM_MS;
  for (const feld of ["serverCpuMs", "datenbankCpuMs"]) {
    assert.ok(summen[feld] > 0 && summen[feld] <= moeglichMs, `${name}: ${feld} zählt nur diese Last, mehr als ${moeglichMs} ms CPU gibt die Grenze von 0,5 CPU in ihrer Zeit nicht her, waren ${summen[feld]}`);
  }
  const speicher = ergebnis.serverSpeicherHoechstMb;
  assert.ok(speicher >= 1 && speicher <= SPEICHER_GRENZE_MB, `${name}: der höchste Arbeitsspeicher von Hermes liegt zwischen 1 und 512 MB, war ${speicher}`);
  return summen;
}

function pruefeAbfragen({ abfragen }) {
  assert.equal(abfragen.length, HOECHSTENS_ABFRAGEN, "von mehr als zehn verschiedenen Anweisungen stehen genau zehn da");
  for (const abfrage of abfragen) assert.deepEqual(Object.keys(abfrage).sort(), ["aufrufe", "text", "zeitMs"]);
  const zeiten = abfragen.map(({ zeitMs }) => zeitMs);
  assert.deepEqual(zeiten, [...zeiten].sort((erste, zweite) => zweite - erste), "die teuerste Anweisung steht zuerst");
  const teuer = abfragen.find(({ text }) => /^DO\b/.test(text));
  assert.equal(teuer?.aufrufe, 1, `die Anweisung, die ${RECHEN_MS} ms rechnet, steht mit einem Aufruf da: ${JSON.stringify(abfragen)}`);
  assert.ok(teuer.zeitMs >= SICHER_GERECHNET_MS, `ihre Zeit steht in Millisekunden da, war ${teuer.zeitMs}`);
  assert.ok(!JSON.stringify(abfragen).includes(KUNDENWERT), "kein Text enthält einen Wert aus einer Anfrage");
}

function pruefeOhneVerwaltung({ abfragen }) {
  assert.doesNotMatch(JSON.stringify(abfragen), /verwaltung|pg_stat_activity/, "Anweisungen anderer Rollen und der Messung selbst stehen nicht in der Liste");
}

function datenbankwerte({ ressourcen }) {
  assert.ok(ressourcen?.datenbank, `das Ergebnis des Nachbaus nennt unter ressourcen.datenbank Verbindungen, Sperren, Transaktionen und Fehler der Datenbank, war: ${JSON.stringify(ressourcen)}`);
  return ressourcen.datenbank;
}

async function pruefeFehlerNurInIhrerLast(aufbau) {
  const mitFehlern = datenbankwerte(await messe(aufbau, { ...KLEINE_LAST, kennung: "abbrueche", abbrueche: ABBRUECHE, deadlock: true }));
  assert.ok(mitFehlern.abgebrocheneTransaktionen.wert >= ABBRUECHE, `${ABBRUECHE} Transaktionen brachen während der Last ab, gemeldet: ${JSON.stringify(mitFehlern.abgebrocheneTransaktionen)}`);
  assert.deepEqual(mitFehlern.deadlocks, { wert: 1 }, "während der Last gab es einen Deadlock");

  const danach = datenbankwerte(await messe(aufbau, { ...KLEINE_LAST, kennung: "nach-abbruechen" }));
  assert.ok(danach.abgebrocheneTransaktionen.wert < ABBRUECHE, `die Abbrüche der vorigen Last zählen nicht mit, gemeldet: ${JSON.stringify(danach.abgebrocheneTransaktionen)}`);
  assert.deepEqual(danach.deadlocks, { wert: 0 }, "der Deadlock der vorigen Last zählt nicht mit");
}

async function pruefeSperre(aufbau) {
  const ergebnis = await messe(aufbau, { ...KLEINE_LAST, kennung: "sperre", sperreMs: SPERRE_MS });
  const { verbindungenWartend, laengsteTransaktionS } = datenbankwerte(ergebnis);
  assert.ok(verbindungenWartend.hoechst >= 1, `eine Verbindung wartete ${SPERRE_MS} ms auf eine Sperre, gemeldet: ${JSON.stringify(verbindungenWartend)}`);
  assert.ok(laengsteTransaktionS.hoechst >= MINDESTENS_OFFEN_S, `eine Transaktion blieb ${SPERRE_MS} ms offen, gemeldet in Sekunden: ${JSON.stringify(laengsteTransaktionS)}`);
  pruefeOhneVerwaltung(ergebnis);
}

async function pruefeGetrennteMessung(aufbau) {
  const ergebnis = await messe(aufbau, { ...KLEINE_LAST, kennung: "getrennt", trenneMessung: true });
  const { gescheiterteAblesungen } = datenbankwerte(ergebnis);
  assert.ok(ergebnis.getrennteVerbindungen >= 1, "die Last fand die Verbindung der Messung und trennte sie");
  assert.ok(gescheiterteAblesungen.wert >= 1, `die Ablesung über die getrennte Verbindung zählt als gescheitert, gemeldet: ${JSON.stringify(gescheiterteAblesungen)}`);
  for (const feld of JE_ANRUF) assert.ok(ergebnis.jeAnruf[feld] > 0, `jeAnruf.${feld} ist trotzdem gemessen, war ${ergebnis.jeAnruf[feld]}`);
}

test("Nachbau: jede Last auf demselben Aufbau nennt nur ihre eigenen Anrufe, Anweisungen von Hermes, CPU-Zeit und Datenbankzeit, ohne Anruf bleiben die Werte je Anruf leer", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const aufbau = await starteAufbau({ verzeichnis: ROOT });
  t.after(() => baueAb(aufbau));

  const schwere = await messe(aufbau, { kennung: "schwere-last", anrufe: 2, anweisungen: VIELE, fremdeAnweisungen: 0, rechenMs: RECHEN_MS });
  const schwer = summenDerLast(schwere, "schwere Last");
  assert.ok(schwer.anweisungen >= VIELE && schwer.anweisungen < 2 * VIELE, `${VIELE} Anweisungen und wenige eigene von Hermes, verteilt auf zwei Anrufe, waren zusammen ${schwer.anweisungen}`);
  assert.ok(schwer.datenbankZeitMs >= SICHER_GERECHNET_MS, `die Datenbank rechnete ${RECHEN_MS} ms für Hermes, gemeldet sind ${schwer.datenbankZeitMs}`);
  assert.ok(schwer.datenbankCpuMs >= MINDESTENS_CPU_MS, `das Rechnen kostet CPU-Zeit der Datenbank, gemeldet sind ${schwer.datenbankCpuMs} ms`);
  assert.ok(schwer.serverCpuMs < schwer.datenbankCpuMs, "gerechnet hat die Datenbank, nicht Hermes");
  pruefeAbfragen(schwere);
  pruefeOhneVerwaltung(schwere);

  const leichte = await messe(aufbau, { kennung: "leichte-last", anrufe: 1, anweisungen: WENIGE, fremdeAnweisungen: VIELE, rechenMs: 0 });
  const leicht = summenDerLast(leichte, "leichte Last");
  assert.ok(leicht.anweisungen >= WENIGE && leicht.anweisungen < VIELE, `weder die ${VIELE} Anweisungen der ersten Last noch die ${VIELE} der Verwaltung zählen mit, gemeldet sind ${leicht.anweisungen}`);
  assert.ok(leicht.datenbankZeitMs < SICHER_GERECHNET_MS, `die Datenbankzeit der ersten Last zählt nicht mit, gemeldet sind ${leicht.datenbankZeitMs} ms`);
  pruefeOhneVerwaltung(leichte);

  const ohneAnruf = await messe(aufbau, { kennung: "ohne-anruf", anrufe: 0, anweisungen: WENIGE, fremdeAnweisungen: 0, rechenMs: 0 });
  assert.deepEqual(ohneAnruf.jeAnruf, Object.fromEntries(JE_ANRUF.map((feld) => [feld, null])), "ohne Anruf gibt es keinen Wert je Anruf");

  await t.test("bricht eine Last Transaktionen ab und verklemmt zwei, nennt ihr Ergebnis die Abbrüche und den Deadlock, das der nächsten Last nicht mehr", () => pruefeFehlerNurInIhrerLast(aufbau));
  await t.test("wartet in einer Last eine Verbindung auf eine Sperre, nennt das Ergebnis sie und die lange offene Transaktion", () => pruefeSperre(aufbau));
  await t.test("wird die Verbindung der Messung während der Last getrennt, endet der Lauf trotzdem mit allen Kennzahlen und nennt die gescheiterte Ablesung", () => pruefeGetrennteMessung(aufbau));
});
