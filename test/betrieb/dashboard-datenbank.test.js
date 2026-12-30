import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufstartReihen, anweisungsReihen, DIENSTE, JETZT_MS } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";
import { sendetVon } from "./hermes-reihen.js";

const VERBINDUNGEN = "Belegte Datenbankverbindungen";
const TRANSAKTION = "Älteste offene Transaktion";
const ANTEIL_TOT = "Anteil toter Zeilen";
const ZEILEN = "Zeilen hinter dem Anteil";

function server(instanz, { belegt, grenze, aeltesteS }) {
  const { stand } = sendetVon(DIENSTE.produktion, instanz);
  return [
    ...stand("hermes_db_connections_used", {}, belegt),
    ...stand("hermes_db_connections_limit", {}, grenze),
    ...stand("hermes_db_transaction_oldest_age_seconds", {}, aeltesteS),
  ];
}

const EIN_SERVER = server("a", { belegt: 40, grenze: 100, aeltesteS: 90 });
const ZWEI_SERVER = [...EIN_SERVER, ...server("b", { belegt: 40, grenze: 100, aeltesteS: 90 })];

for (const { wer, reihen } of [
  { wer: "Meldet ein Server", reihen: EIN_SERVER },
  { wer: "Melden zwei Server derselben Datenbank denselben Stand von", reihen: ZWEI_SERVER },
]) {
  test(`${wer} 40 von 100 Verbindungen, zeigt „${VERBINDUNGEN}“ 40 belegt und die Grenze 100`, async () => {
    assert.deepEqual(await zeige(VERBINDUNGEN, { umgebung: "Produktion", reihen }), { belegt: 40, Grenze: 100 });
  });

  test(`${wer} 90 Sekunden, zeigt „${TRANSAKTION}“ eine Linie mit 90`, async () => {
    assert.deepEqual(Object.values(await zeige(TRANSAKTION, { umgebung: "Produktion", reihen })), [90]);
  });
}

function toteZeilen(instanz, tabelle, { anteil, tot, zeilen }) {
  const { stand } = sendetVon(DIENSTE.produktion, instanz);
  return [
    ...stand("hermes_db_rows_dead_share", { tabelle }, anteil),
    ...stand("hermes_db_rows_dead", { tabelle }, tot),
    ...stand("hermes_db_rows_counted", { tabelle }, zeilen),
  ];
}

const tabellenVon = (instanz) => [
  ...toteZeilen(instanz, "alle Tabellen", { anteil: 0.2, tot: 1000, zeilen: 5000 }),
  ...toteZeilen(instanz, "public.call", { anteil: 0.5, tot: 1000, zeilen: 2000 }),
];

for (const { wer, reihen } of [
  { wer: "Meldet ein Server", reihen: tabellenVon("a") },
  { wer: "Melden zwei Server derselben Datenbank denselben Stand von", reihen: [...tabellenVon("a"), ...tabellenVon("b")] },
]) {
  test(`${wer} 20 % toten Zeilen insgesamt und 50 % in public.call, zeigt „${ANTEIL_TOT}“ je eine Linie mit 0,2 und 0,5`, async () => {
    assert.deepEqual(await zeige(ANTEIL_TOT, { umgebung: "Produktion", reihen }), { "alle Tabellen": 0.2, "public.call": 0.5 });
  });

  test(`${wer} 20 % toten Zeilen insgesamt und 50 % in public.call, zeigt „${ZEILEN}“ beide mit ihren Zeilenzahlen, den höchsten Anteil oben`, async () => {
    const zeilen = await zeige(ZEILEN, { umgebung: "Produktion", reihen });
    assert.deepEqual(zeilen, [
      { Tabelle: "public.call", Anteil: "50 %", "Tote Zeilen": 1000, Zeilen: 2000 },
      { Tabelle: "alle Tabellen", Anteil: "20 %", "Tote Zeilen": 1000, Zeilen: 5000 },
    ]);
    assert.deepEqual(Object.keys(zeilen[0]), ["Tabelle", "Anteil", "Tote Zeilen", "Zeilen"], "Spalten von links nach rechts");
  });
}

test(`Ist keine Tabelle groß genug, zeigt „${ZEILEN}“ alle Tabellen mit 0 % bei 0 Zeilen, statt leer zu sein`, async () => {
  const reihen = toteZeilen("a", "alle Tabellen", { anteil: 0, tot: 0, zeilen: 0 });
  assert.deepEqual(await zeige(ZEILEN, { umgebung: "Produktion", reihen }), [{ Tabelle: "alle Tabellen", Anteil: "0 %", "Tote Zeilen": 0, Zeilen: 0 }]);
});

const JE_ANRUF = "Datenbankanweisungen je Anruf";
const vorStunden = (stunden) => JETZT_MS - stunden * 3_600_000;
const vonServer = (instanz) => ({ dienst: DIENSTE.produktion, instanz, lebtBisMs: JETZT_MS });
const anweisungen = (instanz, ...aufrufe) => anweisungsReihen({ ...vonServer(instanz), aufrufe });
const anrufe = (instanz, richtung, ...aufrufe) => anrufstartReihen({ ...vonServer(instanz), richtung, aufrufe });

for (const { wer, reihen } of [
  {
    wer: "Schickt ein Server 600 Anweisungen bei 12 ausgehenden und 8 eingehenden Anrufen",
    reihen: [
      ...anweisungen("a", { umMs: vorStunden(2), anzahl: 600 }),
      ...anrufe("a", "outbound", { umMs: vorStunden(2), anzahl: 12 }),
      ...anrufe("a", "inbound", { umMs: vorStunden(2), anzahl: 8 }),
    ],
  },
  {
    wer: "Schickt ein Server 400 Anweisungen bei 20 Anrufen und ein zweiter 200 ohne Anruf",
    reihen: [
      ...anweisungen("a", { umMs: vorStunden(2), anzahl: 400 }),
      ...anrufe("a", "outbound", { umMs: vorStunden(2), anzahl: 20 }),
      ...anweisungen("b", { umMs: vorStunden(2), anzahl: 200 }),
    ],
  },
  {
    wer: "Kommen vor dem Zeitraum 5.000 Anweisungen und 10 Anrufe zusammen und darin 600 und 20",
    reihen: [
      ...anweisungen("a", { umMs: vorStunden(5), anzahl: 5000 }, { umMs: vorStunden(2), anzahl: 600 }),
      ...anrufe("a", "outbound", { umMs: vorStunden(5), anzahl: 10 }, { umMs: vorStunden(2), anzahl: 20 }),
    ],
  },
]) {
  test(`${wer}, zeigt „${JE_ANRUF}“ 30 je Anruf aus 600 Anweisungen und 20 Anrufen`, async () => {
    const zeilen = await zeige(JE_ANRUF, { umgebung: "Produktion", zeitraum: "3h", reihen });
    assert.deepEqual(zeilen, [{ "Anweisungen je Anruf": 30, Anweisungen: 600, Anrufe: 20 }]);
    assert.deepEqual(Object.keys(zeilen[0]), ["Anweisungen je Anruf", "Anweisungen", "Anrufe"], "Spalten von links nach rechts");
  });
}

test(`Beginnt im Zeitraum kein Anruf, zeigt „${JE_ANRUF}“ die 600 Anweisungen, aber keinen Wert je Anruf`, async () => {
  const reihen = [...anweisungen("a", { umMs: vorStunden(2), anzahl: 600 }), ...anrufe("a", "outbound", { umMs: vorStunden(5), anzahl: 10 })];
  const [zeile] = await zeige(JE_ANRUF, { umgebung: "Produktion", zeitraum: "3h", reihen });
  assert.equal(zeile.Anweisungen, 600, "Anweisungen");
  assert.equal(zeile["Anweisungen je Anruf"], undefined, "Anweisungen je Anruf");
});
