import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { gewaehlterAnruf, kundenJeFall, pruefeAbgelehnt, sendeAuftrag } from "./auftrag-am-anruf-eingang.js";
import { starteAbbrechendeAttrappe } from "./vorspann-fahrzeug.js";

const GRENZE = { timeout: 120_000 };
const MANDANTEN_ANZAHL = 5;

const MANDATE = {
  decide_freely: "Termin an einem Werktag zwischen 9 und 12 Uhr, bis 60 Euro",
  fallback_order: "zuerst Donnerstag, sonst Freitag",
};

const mandanten = kundenJeFall("mandat", MANDANTEN_ANZAHL);
const umgebung = { mandanten };

before(async () => {
  umgebung.anbieter = await starteAbbrechendeAttrappe("mandat", mandanten.saat.tenants.map(({ id }) => id));
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: { ...umgebung.anbieter.env, ...mandanten.env },
    seed: seedState(mandanten.saat),
  });
}, GRENZE);

after(async () => {
  await umgebung.srv?.stop();
  await umgebung.anbieter?.close();
}, GRENZE);

const ANGENOMMEN = [
  { fall: "HM1 gueltiges Mandat: der Anruf traegt es", mandate: MANDATE, amAnruf: MANDATE },
  {
    fall: "HM2 nur das entfallene Feld on_out_of_scope: der Anruf geht ohne Mandat raus",
    mandate: { on_out_of_scope: "nope" },
    amAnruf: null,
  },
  {
    fall: "HM5 unbekanntes Feld im Mandat faellt weg, das bekannte bleibt",
    mandate: { decide_freely: "x", hack: "y" },
    amAnruf: { decide_freely: "x" },
  },
];
for (const { fall, mandate, amAnruf } of ANGENOMMEN) {
  test(fall, GRENZE, async () => {
    const anruf = gewaehlterAnruf(await sendeAuftrag(umgebung, { mandate }));
    assert.deepEqual(anruf.mandate, amAnruf);
  });
}

const ABGELEHNT = [
  {
    fall: "HM3 decide_freely ueber 1000 Zeichen",
    mandate: { decide_freely: "a".repeat(1001) },
    fehler: { error: "too_long", field: "mandate.decide_freely", max: 1000 },
  },
  { fall: "HM4 Mandat ist kein Objekt", mandate: "text", fehler: { error: "not_an_object", field: "mandate" } },
];
for (const { fall, mandate, fehler } of ABGELEHNT) {
  test(`${fall}: 400, kein Anruf`, GRENZE, async () => {
    pruefeAbgelehnt(await sendeAuftrag(umgebung, { mandate }), fehler);
  });
}
