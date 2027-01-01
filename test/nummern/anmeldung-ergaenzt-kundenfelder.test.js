import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { auftraegeIn, legeMandantAn, makePgTestStore, nummernIn } from "../pg-helpers.js";

const KUNDE = "t_anmeldung";
const ANDERER_KUNDE = "t_unbeteiligt";
const ANMELDUNG = {
  tenantId: KUNDE,
  idpSubject: "sub-neu",
  country: "US",
  hoechstens: 1,
  auftragUm: "2026-11-22T10:00:00.000Z",
  ergaenzung: { firstName: "Ada", lastName: "Lovelace", country: "DE", timezone: "Europe/Berlin" },
};
const ANGEMELDET = {
  status: "active",
  owner_name: "Ada Lovelace",
  first_name: "Ada",
  country: "DE",
  timezone: "Europe/Berlin",
  idp_subject: "sub-neu",
  private_number: null,
};

const kundeIn = async (db, tenantId) =>
  (await db.query("SELECT status, owner_name, first_name, country, timezone, idp_subject, private_number FROM tenant WHERE id = $1", [tenantId])).rows;

for (const { fall, vorher, nachher } of [
  { fall: "ohne Name und Anmeldekennung bekommt beides", vorher: {}, nachher: ANGEMELDET },
  { fall: "mit leerem Namen bekommt den angegebenen", vorher: { ownerName: "", firstName: "" }, nachher: ANGEMELDET },
  {
    fall: "mit Name behaelt ihn samt Vorname",
    vorher: { ownerName: "Grace Hopper", firstName: "Grace" },
    nachher: { ...ANGEMELDET, owner_name: "Grace Hopper", first_name: "Grace" },
  },
  {
    fall: "mit Name ohne Vorname bekommt keinen fremden Vornamen",
    vorher: { ownerName: "Grace Hopper" },
    nachher: { ...ANGEMELDET, owner_name: "Grace Hopper", first_name: null },
  },
  { fall: "mit Anmeldekennung behaelt sie", vorher: { idpSubject: "sub-alt" }, nachher: { ...ANGEMELDET, idp_subject: "sub-alt" } },
  {
    fall: "mit Land, Zeitzone und privater Nummer bekommt das neue Land mit Zeitzone und behaelt die private Nummer",
    vorher: { country: "US", timezone: "America/New_York", privateNumber: "+4915112340099" },
    nachher: { ...ANGEMELDET, private_number: "+4915112340099" },
  },
])
  test(`Anmeldung: ein Kunde ${fall}, und ein anderer Kunde bleibt unveraendert`, async () => {
    const { store, db } = await makePgTestStore();
    await legeMandantAn(db, KUNDE, vorher);
    await legeMandantAn(db, ANDERER_KUNDE, { country: "FR", timezone: "Europe/Paris" });
    const unbeteiligt = await kundeIn(db, ANDERER_KUNDE);

    const ergebnis = await store.meldeKundenAn(ANMELDUNG);

    assert.equal(ergebnis.ok, true, JSON.stringify(ergebnis));
    assert.deepEqual(await kundeIn(db, KUNDE), [nachher]);
    assert.deepEqual(await kundeIn(db, ANDERER_KUNDE), unbeteiligt);
  });

for (const [was, spalte] of [
  ["das Land", "country"],
  ["die Zeitzone", "timezone"],
  ["der Name", "owner_name"],
  ["die Anmeldekennung", "idp_subject"],
])
  test(`Anmeldung eines neuen Kunden: laesst sich ${was} nicht schreiben, bleiben weder Kunde noch Nummer noch Auftrag zurueck, und die naechste Anmeldung legt alles genau einmal an`, async (t) => {
    t.mock.method(console, "error", () => {});
    const { store, db } = await makePgTestStore();
    const stoerung = await stoereDatenbank(t, (text) => db.query(text), { tabelle: "tenant", bei: "UPDATE", wenn: `NEW.${spalte} IS DISTINCT FROM OLD.${spalte}` });

    await assert.rejects(store.meldeKundenAn(ANMELDUNG), { message: stoerung.meldung });
    assert.deepEqual({ kunde: await kundeIn(db, KUNDE), nummern: await nummernIn(db), auftraege: await auftraegeIn(db) }, { kunde: [], nummern: [], auftraege: [] });

    await stoerung.beheben();
    const { wert } = await store.meldeKundenAn(ANMELDUNG);
    assert.deepEqual(await kundeIn(db, KUNDE), [ANGEMELDET]);
    assert.deepEqual(await nummernIn(db), [{ id: wert.number.id, status: "provisioning", e164: null }]);
    assert.deepEqual(await auftraegeIn(db), [{ id: `job_${wert.number.id}`, status: "queued", lastError: null }]);
  });
