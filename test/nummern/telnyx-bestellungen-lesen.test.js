import assert from "node:assert/strict";
import { test } from "node:test";

import { TELNYX_MESSZEILE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = TELNYX_MESSZEILE_SCHLUESSEL;

const { numberProvisioning } = await import("../../src/telephony/registry.ts");

const BESTELLPFAD = "/v2/number_orders";
const NUMMERNPFAD = "/v2/phone_numbers";
const EIGENE_REFERENZ = "hermes-num_x";
const EIGENE_NUMMER = "+12025550101";
const FREMDE_NUMMER = "+12025550102";
const EIGENE_BESTELLUNG = {
  status: "success",
  customer_reference: EIGENE_REFERENZ,
  phone_numbers: [{ phone_number: EIGENE_NUMMER }],
};
const FREMDE_BESTELLUNG = {
  status: "success",
  customer_reference: "hermes-num_fremd",
  phone_numbers: [{ phone_number: FREMDE_NUMMER }],
};
const EIGENES_ERGEBNIS = { status: "success", e164: EIGENE_NUMMER, providerNumberId: `pnum_${EIGENE_NUMMER}` };

const antwort = (json) => ({ ok: true, status: 200, json, text: async () => "" });

function telnyxAntwortet(t, bestellKoerper) {
  const aufgeloest = [];
  t.mock.method(globalThis, "fetch", async (adresse) => {
    const { pathname, searchParams } = new URL(adresse);
    if (pathname === BESTELLPFAD) return antwort(bestellKoerper);
    assert.equal(pathname, NUMMERNPFAD, "nur Bestellungen und Nummern werden angefragt");
    const e164 = searchParams.get("filter[phone_number]");
    aufgeloest.push(e164);
    return antwort(async () => ({ data: [{ id: `pnum_${e164}`, phone_number: e164 }] }));
  });
  return aufgeloest;
}

const bestelle = () =>
  numberProvisioning().orderNumber({ e164: EIGENE_NUMMER, customerReference: EIGENE_REFERENZ });
const leseBestellungen = () => numberProvisioning().bestellungenZurReferenz(EIGENE_REFERENZ);

test("orderNumber: eine Bestellung mit Status failure gilt nicht als gekauft und nicht als offen", async (t) => {
  const aufgeloest = telnyxAntwortet(t, async () => ({ data: { ...EIGENE_BESTELLUNG, status: "failure" } }));

  await assert.rejects(bestelle(), (fehler) => {
    assert.match(fehler.message, /Status failure/);
    assert.notEqual(fehler.bestellungOffen, true, "eine gescheiterte Bestellung ist nicht offen");
    return true;
  });
  assert.deepEqual(aufgeloest, [], "keine Nummern-ID fuer eine gescheiterte Bestellung");
});

test("orderNumber: eine Antwort ohne data fuehrt mit der angefragten Nummer weiter", async (t) => {
  telnyxAntwortet(t, async () => ({}));

  assert.deepEqual(await bestelle(), { e164: EIGENE_NUMMER, providerNumberId: `pnum_${EIGENE_NUMMER}` });
});

test("bestellungenZurReferenz: eine Antwort ohne lesbares JSON ergibt keine Bestellungen", async (t) => {
  telnyxAntwortet(t, async () => {
    throw new SyntaxError("kein JSON");
  });

  assert.deepEqual(await leseBestellungen(), []);
});

test("bestellungenZurReferenz: eine Bestellung mit fremder Referenz wird weder geliefert noch aufgeloest", async (t) => {
  const aufgeloest = telnyxAntwortet(t, async () => ({ data: [FREMDE_BESTELLUNG, EIGENE_BESTELLUNG] }));

  assert.deepEqual(await leseBestellungen(), [EIGENES_ERGEBNIS]);
  assert.deepEqual(aufgeloest, [EIGENE_NUMMER]);
});

test("bestellungenZurReferenz: ein leerer Eintrag neben der eigenen Bestellung wird uebergangen", async (t) => {
  telnyxAntwortet(t, async () => ({ data: [null, EIGENE_BESTELLUNG] }));

  assert.deepEqual(await leseBestellungen(), [EIGENES_ERGEBNIS]);
});

test("bestellungenZurReferenz: eine offene Bestellung mit Rufnummer wird als offen und ohne Nummern-ID geliefert", async (t) => {
  telnyxAntwortet(t, async () => ({ data: [{ ...EIGENE_BESTELLUNG, status: "pending" }] }));

  assert.deepEqual(await leseBestellungen(), [{ status: "pending", e164: "+12025550101" }]);
});
