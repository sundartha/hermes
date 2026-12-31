import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { gewaehlterAnruf, kundenJeFall, pruefeAbgelehnt, sendeAuftrag } from "./auftrag-am-anruf-eingang.js";
import { starteAbbrechendeAttrappe } from "./vorspann-fahrzeug.js";

const GRENZE = { timeout: 120_000 };
const MANDANTEN_ANZAHL = 2;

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

test("HM1 gueltiges Mandat: der Anruf traegt es", GRENZE, async () => {
  const anruf = gewaehlterAnruf(await sendeAuftrag(umgebung, { mandate: MANDATE }));
  assert.deepEqual(anruf.mandate, MANDATE);
});

test("HM3 decide_freely ueber 1000 Zeichen: 400, kein Anruf", GRENZE, async () => {
  pruefeAbgelehnt(await sendeAuftrag(umgebung, { mandate: { decide_freely: "a".repeat(1001) } }), {
    error: "too_long",
    field: "mandate.decide_freely",
    max: 1000,
  });
});
