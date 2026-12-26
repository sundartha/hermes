import assert from "node:assert/strict";
import { test } from "node:test";

import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { grafana as grenzenGrafana, laufe as laufeGrenzen } from "./grenzen-welt.js";
import { prometheus, reihe } from "./prometheus-nachbau.js";
import { baueWelt } from "./render-neustart-welt.js";
import { istNichtGemessen, laufe, melde, nenntZahl, ressourcenTabelle, teil } from "./ressourcen-welt.js";
import { METRIK_ADRESSE, UMGEBUNG } from "./staging-zugaenge.js";

const EVENTLOOP = "hermes_eventloop_delay_p99_milliseconds";
const POOL = "hermes_db_pool_waiting";
const ALTER = "hermes_queue_oldest_age_seconds";
const VERSAEUMT = "hermes_call_deadline_missed_total";
const ABGELEHNT = "hermes_call_denied_total";
const BELEGT = "hermes_lines_occupied";
const MOEGLICH = "hermes_lines_capacity";
const A = `${STAGING_DIENST}-abc-1`;
const B = `${STAGING_DIENST}-abc-2`;
const PRODUKTION = "srv-d8m0fhflk1mc73bno570-68f8bd56b6-hb8jm";
const IM_LAUF_S = 100;
const LANGE_VORHER_S = 1500;
const HTTP_KAPUTT = 500;
const SERVERWERTE = ["eventloopP99Ms", "dbPoolWartend", "warteschlangeAlterS", "versaeumteFristen", "abgelehnteAnrufe"];
const GRUEN = Object.freeze({ gruen: true, gruende: [] });

const immer = (wert) => () => wert;
const spitze = (hoechst, sonst) => (vorS) => (vorS > IM_LAUF_S / 2 && vorS < IM_LAUF_S ? hoechst : sonst);
const steigt = (vorher, nachher) => (vorS) => (vorS < IM_LAUF_S ? nachher : vorher);
const nurVorDemLauf = (wert) => (vorS) => (vorS > LANGE_VORHER_S ? wert : undefined);
const vorDemFenster = (wert) => (vorS) => (vorS > 200 ? wert : undefined);
const plaetze = (labels, belegt, moeglich) => [reihe(BELEGT, labels, belegt), reihe(MOEGLICH, labels, immer(moeglich))];
const lebt = reihe(EVENTLOOP, { instance: A }, immer(20));

const STAGING = Object.freeze([
  reihe(EVENTLOOP, { instance: A }, spitze(37, 20)),
  reihe(EVENTLOOP, { instance: B }, immer(25)),
  reihe(POOL, { instance: A }, spitze(2, 0)),
  reihe(ALTER, { instance: B }, spitze(14, 1)),
  reihe(VERSAEUMT, { instance: A, art: "abschluss" }, steigt(0, 6)),
  reihe(VERSAEUMT, { instance: B, art: "abschluss" }, steigt(40, 45)),
  reihe(ABGELEHNT, { instance: A, grund: "ausgelastet" }, steigt(undefined, 5)),
  reihe(ABGELEHNT, { instance: B, grund: "ausgelastet" }, steigt(100, 112)),
  ...plaetze({ instance: A, anbieter: "telnyx" }, spitze(8, 1), 10),
  ...plaetze({ instance: B, anbieter: "telnyx" }, immer(7), 10),
  ...plaetze({ instance: A, anbieter: "elevenlabs" }, spitze(3, 0), 20),
]);
const PRODUKTIONSWERTE = Object.freeze([
  ...[EVENTLOOP, POOL, ALTER].map((name) => reihe(name, { instance: PRODUKTION }, immer(5000))),
  ...[VERSAEUMT, ABGELEHNT].map((name) => reihe(name, { instance: PRODUKTION }, steigt(0, 900))),
  ...["telnyx", "elevenlabs"].flatMap((anbieter) => plaetze({ instance: PRODUKTION, anbieter }, immer(700), 800)),
]);

for (const art of ["kurz", "last", "spitze", "dauer", "stress"]) {
  test(`Lastlauf ${art}: Ergebnis und Tabelle nennen die Servermesswerte und je Anbieter die Leitungsplaetze von Staging, die Produktion zaehlt nie mit`, async (t) => {
    const lauf = await laufe(t, { art, metrik: prometheus([...STAGING, ...PRODUKTIONSWERTE]) });
    const server = teil(lauf, "server");
    assert.deepEqual(Object.fromEntries(SERVERWERTE.map((name) => [name, server[name]])), {
      eventloopP99Ms: { hoechst: 37 },
      dbPoolWartend: { hoechst: 2 },
      warteschlangeAlterS: { hoechst: 14 },
      versaeumteFristen: { wert: 11 },
      abgelehnteAnrufe: { wert: 17 },
    });
    assert.deepEqual(teil(lauf, "leitungsplaetze"), {
      telnyx: { belegt: { hoechst: 8 }, moeglich: { hoechst: 10 } },
      elevenlabs: { belegt: { hoechst: 3 }, moeglich: { hoechst: 20 } },
    });
    const tabelle = ressourcenTabelle(lauf.zusammenfassung);
    const zeile = tabelle.server();
    nenntZahl(`${zeile.auslastung} ${zeile.stau}`, 37);
    for (const zahl of [2, 14]) nenntZahl(zeile.stau, zahl);
    for (const zahl of [11, 17]) nenntZahl(zeile.fehler, zahl);
    const leitungen = tabelle.leitungsplaetze();
    for (const zahl of [8, 10, 3, 20]) nenntZahl(leitungen.auslastung, zahl);
    for (const zelle of [leitungen.stau, leitungen.fehler]) assert.match(zelle, /^–/, "Hermes hat dafuer keinen eigenen Messwert");
  });
}

const ABGELEHNTE = [
  ["lehnt Hermes zum ersten Mal ueberhaupt Anrufe ab, zaehlen alle 5", [reihe(ABGELEHNT, { instance: A }, steigt(undefined, 5))], { wert: 5 }],
  ["gab es vorher schon 100, zaehlen nur die 5 neuen", [reihe(ABGELEHNT, { instance: A }, steigt(100, 105))], { wert: 5 }],
  ["gab es vorher schon 100 und keine neuen, sind es 0", [reihe(ABGELEHNT, { instance: A }, immer(100))], { wert: 0 }],
  ["zwei Gruende einer Instanz zaehlen zusammen", [reihe(ABGELEHNT, { instance: A, grund: "x" }, steigt(undefined, 2)), reihe(ABGELEHNT, { instance: A, grund: "y" }, steigt(7, 10))], { wert: 5 }],
  ["eine vor dem Lauf beendete Instanz zaehlt nicht", [reihe(ABGELEHNT, { instance: B }, nurVorDemLauf(50)), reihe(ABGELEHNT, { instance: A }, steigt(undefined, 5))], { wert: 5 }],
  ["hat Hermes noch nie abgelehnt, sind es 0", [], { wert: 0 }],
  ["lehnt nur die Produktion ab, sind es 0", [reihe(ABGELEHNT, { instance: PRODUKTION }, steigt(0, 40))], { wert: 0 }],
];

for (const [name, reihen, erwartet] of ABGELEHNTE) {
  test(`Lastlauf Servermesswerte: abgelehnte Anrufe, ${name}`, async (t) => {
    const lauf = await laufe(t, { metrik: prometheus([lebt, ...reihen]) });
    assert.deepEqual(teil(lauf, "server").abgelehnteAnrufe, erwartet);
  });
}

const letztePunkte = (vorher, vorletzter, letzter) => (vorS) => (vorS < 60 ? letzter : vorS < 120 ? vorletzter : vorher);
const nachNeustartVorBeginn = (vorS) => (vorS > 180 ? 100 : 20);
const ZAEHLER = [
  ["abgelehnteAnrufe", ABGELEHNT],
  ["versaeumteFristen", VERSAEUMT],
];
const ZUWAECHSE = [
  ["steigt der Zaehler von 0 auf 50 und dann auf 100, sind es genau 100 und keine Hochrechnung", [[A, letztePunkte(0, 50, 100)]], 100],
  ["erscheint der Zaehler erst im Lauf mit 5 und steigt auf 8, sind es 8", [[A, letztePunkte(undefined, 5, 8)]], 8],
  ["bleibt der Zaehler bei 100, sind es 0", [[A, immer(100)]], 0],
  ["startet Hermes bei 100 mit gleicher Kennung neu und zaehlt dann 20 und 40, sind es 40", [[A, letztePunkte(100, 20, 40)]], 40],
  ["steht schon der erste Messwert im Fenster nach dem Neustart bei 20 statt 100, sind es 20", [[A, nachNeustartVorBeginn]], 20],
  ["startet Hermes bei 100 neu und zaehlt danach nichts, sind es 0", [[A, letztePunkte(100, 0, 0)]], 0],
  ["startet nur eine von zwei Instanzen neu, zaehlen die Zuwaechse beider", [[A, letztePunkte(100, 20, 40)], [B, letztePunkte(7, 7, 10)]], 43],
];

for (const [feld, metrik] of ZAEHLER) {
  for (const [name, instanzen, wert] of ZUWAECHSE) {
    test(`Lastlauf Servermesswerte: ${feld}, ${name}`, async (t) => {
      const lauf = await laufe(t, { metrik: prometheus([lebt, ...instanzen.map(([instance, wertVor]) => reihe(metrik, { instance }, wertVor))]) });
      assert.deepEqual(teil(lauf, "server")[feld], { wert });
    });
  }
}

const VERSTUMMT = [
  ["und hatte noch nie abgelehnt", []],
  ["und hatte davor schon 100 abgelehnt", [reihe(ABGELEHNT, { instance: A }, vorDemFenster(100))]],
];

for (const [name, reihen] of VERSTUMMT) {
  test(`Lastlauf Servermesswerte: sendet Staging seit Beginn des Laufs nichts mehr ${name}, ist die Zahl abgelehnter Anrufe nicht gemessen statt 0`, async (t) => {
    const lauf = await laufe(t, { metrik: prometheus([reihe(EVENTLOOP, { instance: A }, vorDemFenster(20)), ...reihen]) });
    istNichtGemessen(teil(lauf, "server").abgelehnteAnrufe, "abgelehnteAnrufe");
  });
}

function alleNichtGemessen(lauf) {
  const server = teil(lauf, "server");
  const { telnyx, elevenlabs } = teil(lauf, "leitungsplaetze");
  const werte = { ...Object.fromEntries(SERVERWERTE.map((name) => [name, server[name]])), telnyxBelegt: telnyx.belegt, telnyxMoeglich: telnyx.moeglich, elevenlabsBelegt: elevenlabs.belegt, elevenlabsMoeglich: elevenlabs.moeglich };
  for (const [name, wert] of Object.entries(werte)) istNichtGemessen(wert, name);
  return Object.values(werte).map(({ nichtGemessen }) => nichtGemessen);
}

test("Lastlauf Servermesswerte: sendet Staging im Lauf gar keine Messwerte, ist auch die Zahl abgelehnter Anrufe nicht gemessen statt 0", async (t) => {
  const lauf = await laufe(t, { metrik: prometheus(PRODUKTIONSWERTE) });
  alleNichtGemessen(lauf);
  assert.deepEqual([lauf.urteil, lauf.ergebnis.gueltig, lauf.code], [GRUEN, true, 0]);
});

test("Lastlauf Servermesswerte: scheitert nur eine Abfrage, bleiben die uebrigen Werte stehen, und der fehlende ist nicht 0", async (t) => {
  const grafana = prometheus(STAGING);
  const lauf = await laufe(t, { metrik: (frage) => (frage.includes(ABGELEHNT) ? new Response("{}", { status: HTTP_KAPUTT }) : grafana(frage)) });
  const server = teil(lauf, "server");
  istNichtGemessen(server.abgelehnteAnrufe, "abgelehnteAnrufe");
  assert.deepEqual([server.eventloopP99Ms, server.versaeumteFristen], [{ hoechst: 37 }, { wert: 11 }]);
  assert.deepEqual(teil(lauf, "leitungsplaetze").telnyx.belegt, { hoechst: 8 });
});

test("Lastlauf Servermesswerte: fehlen nur die Leitungsplaetze eines Anbieters, bleiben die des anderen stehen", async (t) => {
  const { telnyx, elevenlabs } = teil(await laufe(t, { metrik: prometheus([lebt, ...plaetze({ instance: A, anbieter: "elevenlabs" }, immer(3), 20)]) }), "leitungsplaetze");
  istNichtGemessen(telnyx.belegt, "belegte Plaetze bei Telnyx");
  istNichtGemessen(telnyx.moeglich, "moegliche Plaetze bei Telnyx");
  assert.deepEqual(elevenlabs, { belegt: { hoechst: 3 }, moeglich: { hoechst: 20 } });
});

test("Lastlauf Servermesswerte: bei 40 Minuten Lauf zaehlt auch, was in den ersten Minuten geschah, aber nichts von davor", async (t) => {
  const [dauerS, vorBeginnS] = [2400, 3600];
  const frueh = (vorS) => vorS > dauerS - 200 && vorS < dauerS - 60;
  const lange = (vorS) => vorS > vorBeginnS;
  const lauf = await laufe(t, {
    art: "dauer",
    dauerMs: dauerS * 1000,
    metrik: prometheus([
      reihe(EVENTLOOP, { instance: A }, (vorS) => (lange(vorS) ? 900 : frueh(vorS) ? 41 : 20)),
      reihe(ABGELEHNT, { instance: A }, (vorS) => (vorS > dauerS - 100 ? 100 : 103)),
      reihe(ABGELEHNT, { instance: B }, (vorS) => (lange(vorS) ? 1 : 60)),
      ...plaetze({ instance: A, anbieter: "telnyx" }, (vorS) => (lange(vorS) ? 10 : frueh(vorS) ? 9 : 0), 10),
    ]),
  });
  const { eventloopP99Ms, abgelehnteAnrufe } = teil(lauf, "server");
  assert.deepEqual([eventloopP99Ms, abgelehnteAnrufe], [{ hoechst: 41 }, { wert: 3 }]);
  assert.deepEqual(teil(lauf, "leitungsplaetze").telnyx.belegt, { hoechst: 9 });
});

const GEHEIM = [METRIK_ADRESSE, new URL(METRIK_ADRESSE).hostname, UMGEBUNG.STAGING_METRIK_TOKEN];
const netzfehler = () => {
  const meldung = `GET ${METRIK_ADRESSE}/api/v1/query authorization: Bearer ${UMGEBUNG.STAGING_METRIK_TOKEN}`;
  return Promise.reject(new TypeError(meldung, { cause: Object.assign(new Error(meldung), { code: "ENETUNREACH" }) }));
};
const AUSFAELLE = [
  ["nicht erreichbar ist", netzfehler, "metrik_nicht_erreichbar (ENETUNREACH)"],
  ["mit 500 antwortet", () => new Response(JSON.stringify({ data: { result: [{ value: [0, "1"] }] } }), { status: HTTP_KAPUTT }), "metrik_unlesbar"],
  ["kein JSON liefert", () => new Response("kein json"), "metrik_unlesbar"],
];

function pruefeAusfall(lauf, grund) {
  assert.deepEqual([...new Set(alleNichtGemessen(lauf))], [grund]);
  teil(lauf, "ersatz");
  teil(lauf, "lasttreiber");
  const { server, leitungsplaetze } = ressourcenTabelle(lauf.zusammenfassung);
  for (const zelle of [server().stau, server().fehler, leitungsplaetze().auslastung]) assert.ok(zelle.includes(`nicht gemessen (${grund})`), `die Zelle nennt den Grund, war: ${zelle}`);
  for (const geheim of GEHEIM) assert.ok(!lauf.ausgabe.includes(geheim), `${geheim} steht in der Ausgabe`);
}

for (const [name, metrik, grund] of AUSFAELLE) {
  for (const art of ["kurz", "last", "spitze", "dauer"]) {
    test(`Lastlauf ${art}: wenn Grafana nach dem Lauf ${name}, endet er gruen mit seinem Urteil, und die Servermesswerte sind nicht gemessen (${grund})`, async (t) => {
      const lauf = await laufe(t, { art, metrik });
      pruefeAusfall(lauf, grund);
      assert.deepEqual([lauf.urteil, lauf.ergebnis.gueltig, lauf.code], [GRUEN, true, 0]);
    });
  }

  test(`Lastlauf ausfall: wenn Grafana nach dem Lauf ${name}, endet er gruen mit Q9 und Q10, und die Servermesswerte sind nicht gemessen (${grund})`, async (t) => {
    const welt = baueWelt(t);
    const abfrage = async (adresse, optionen) => (new URL(adresse).origin === METRIK_ADRESSE && welt.stand.k6EndeMs !== undefined ? metrik() : welt.abfrage(adresse, optionen));
    const lauf = melde(await welt.laufe({ abfrage }));
    pruefeAusfall(lauf, grund);
    assert.deepEqual([lauf.urteil, lauf.code], [GRUEN, 0]);
    assert.match(lauf.zusammenfassung, /^Q9 /m);
  });
}

const EIGENE_BERICHTE = [
  ["ausfall", (t) => baueWelt(t).laufe()],
  ["grenzen", (t) => laufeGrenzen(t)],
];

for (const [art, starte] of EIGENE_BERICHTE) {
  test(`Lastlauf ${art}: Ergebnis und Tabelle nennen Servermesswerte und Leitungsplaetze`, async (t) => {
    const lauf = melde(await starte(t));
    assert.deepEqual(teil(lauf, "server").eventloopP99Ms, { hoechst: 0 });
    const { telnyx, elevenlabs } = teil(lauf, "leitungsplaetze");
    for (const { belegt, moeglich } of [telnyx, elevenlabs]) assert.ok(belegt !== undefined && moeglich !== undefined);
    const tabelle = ressourcenTabelle(lauf.zusammenfassung);
    tabelle.server();
    tabelle.leitungsplaetze();
  });
}

test("Lastlauf grenzen: die versaeumten Fristen im Ergebnis sind dieselbe Zahl wie im Bericht der Art", async (t) => {
  const versaeumt = [{ instance: A, wert: 3 }, { instance: B, wert: 4 }, { instance: PRODUKTION, wert: 90 }];
  const lauf = melde(await laufeGrenzen(t, { antworten: { metrik: grenzenGrafana({ versaeumt }) } }));
  assert.deepEqual(teil(lauf, "server").versaeumteFristen, { wert: 7 });
  assert.match(lauf.zusammenfassung, new RegExp(`${VERSAEUMT}.*\\b7\\b`));
});
