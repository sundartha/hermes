import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE } from "../last/grafana-welt.js";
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
