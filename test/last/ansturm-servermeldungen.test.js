import assert from "node:assert/strict";
import { test } from "node:test";

import { fasseServermeldungenZusammen, starteServermeldungen } from "../../scripts/last/servermeldungen.mjs";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { istNichtGemessen } from "./ressourcen-welt.js";
import { servermeldung } from "./servermeldung.js";

const ZEITGRENZE = { timeout: 30_000 };
const BEGINN = 1_800_000_000_000;
const nach = (sekunden) => BEGINN + sekunden * 1000;
const KAUFPHASE = Object.freeze({ beginnMs: BEGINN, endeMs: nach(70) });
const meldung = (sekunden, instanz, werte) => ({ um: nach(sekunden), inhalt: servermeldung(instanz, werte) });
const serverwerte = (meldungen, server = 2) => fasseServermeldungenZusammen(meldungen, { server, ...KAUFPHASE }).server;

test("Meldungen der Server: Verzögerung der Ereignisschleife und wartende Datenbankzugriffe sind Durchschnitt und Höchstwert über beide Server", () => {
  const { eventloopP99Ms, dbPoolWartend } = serverwerte([
    meldung(30, "a", { verzoegerungMs: 20, wartendeZugriffe: 0 }),
    meldung(40, "b", { verzoegerungMs: 40, wartendeZugriffe: 6 }),
    meldung(90, "a", { verzoegerungMs: 90, wartendeZugriffe: 2 }),
    meldung(100, "b", { verzoegerungMs: 10, wartendeZugriffe: 4 }),
  ]);
  assert.deepEqual(
    { verzoegerung: [eventloopP99Ms.durchschnitt, eventloopP99Ms.hoechst], wartend: [dbPoolWartend.durchschnitt, dbPoolWartend.hoechst] },
    { verzoegerung: [40, 90], wartend: [3, 6] },
  );
});

test("Meldungen der Server: es zählt der älteste Auftrag über alle Arten von Aufträgen und beide Server", () => {
  const { warteschlangeAlterS } = serverwerte([meldung(30, "a", { alterS: { nummernkauf: 12, mailversand: 3 } }), meldung(40, "b", { alterS: { nummernkauf: 11, mailversand: 45 } })]);
  assert.equal(warteschlangeAlterS.hoechst, 45);
});

test("Meldungen der Server: was vor Beginn der Last oder nach der ersten Meldung danach kommt, zählt nicht mit", () => {
  const { eventloopP99Ms } = serverwerte([
    meldung(-10, "a", { verzoegerungMs: 800 }),
    meldung(-5, "b", { verzoegerungMs: 800 }),
    meldung(50, "a", { verzoegerungMs: 20 }),
    meldung(55, "b", { verzoegerungMs: 30 }),
    meldung(110, "a", { verzoegerungMs: 40 }),
    meldung(115, "b", { verzoegerungMs: 50 }),
    meldung(170, "a", { verzoegerungMs: 900 }),
    meldung(175, "b", { verzoegerungMs: 900 }),
  ]);
  assert.equal(eventloopP99Ms.hoechst, 50);
});

for (const [fall, meldungen, wert] of [
  ["steigen sie auf einem Server von 100 auf 105 und auf dem anderen von 0 auf 2, sind es 7", [meldung(-10, "a", { abgelehnt: 100 }), meldung(-5, "b"), meldung(80, "a", { abgelehnt: 105 }), meldung(85, "b", { abgelehnt: 2 })], 7],
  ["lehnt Hermes keinen ab, sind es 0, denn beide Server haben berichtet", [meldung(80, "a"), meldung(85, "b")], 0],
]) {
  test(`Meldungen der Server: abgelehnte Anrufe, ${fall}`, () => {
    assert.deepEqual(serverwerte(meldungen).abgelehnteAnrufe, { wert });
  });
}

for (const [fall, meldungen] of [
  ["kein Server meldet etwas", []],
  ["nur einer von zwei Servern meldet etwas", [meldung(30, "a"), meldung(90, "a")]],
  ["beide Server melden sich nur vor Beginn der Last", [meldung(-10, "a"), meldung(-5, "b")]],
]) {
  test(`Meldungen der Server: sind sie unvollständig, sind die Werte nicht gemessen statt 0 oder zu niedrig: ${fall}`, () => {
    const werte = serverwerte(meldungen);
    for (const name of ["eventloopP99Ms", "dbPoolWartend", "warteschlangeAlterS", "abgelehnteAnrufe"]) istNichtGemessen(werte[name], name);
  });
}

function meldetWieHermes({ url, instanz, wartend }) {
  return starteTelemetrie({ url, token: OTLP_MESSWERTE_TOKEN, instanzKennung: instanz, intervallMs: 50, poolZustand: () => ({ offen: 10, wartend }) });
}

test("Meldungen der Server: nach dem letzten Käufer wartet der Ansturm auf die nächste Meldung jedes Servers", ZEITGRENZE, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: nach(71) });
  const servermeldungen = await starteServermeldungen({ server: 2 });
  const hermes = [];
  t.after(async () => {
    await Promise.all(hermes.map((einer) => einer.stoppe()));
    await servermeldungen.beende();
  });
  hermes.push(await meldetWieHermes({ url: servermeldungen.url, instanz: "a", wartend: 2 }));
  const werte = servermeldungen.werte(KAUFPHASE);
  hermes.push(await meldetWieHermes({ url: servermeldungen.url, instanz: "b", wartend: 5 }));
  assert.equal((await werte).server.dbPoolWartend.hoechst, 5);
});

test("Meldungen der Server: meldet sich ein Server nach dem letzten Käufer nicht mehr, wartet der Ansturm höchstens 5 Minuten und nennt die Werte nicht gemessen", ZEITGRENZE, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: nach(30) });
  const servermeldungen = await starteServermeldungen({ server: 2 });
  t.after(() => servermeldungen.beende());
  await abrufMitFrist(`${servermeldungen.url}/v1/metrics`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(servermeldung("a")) });
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: nach(71) });
  const werte = servermeldungen.werte(KAUFPHASE);
  t.mock.timers.tick(300_000);
  istNichtGemessen((await werte).server.eventloopP99Ms, "Verzögerung der Ereignisschleife");
});
