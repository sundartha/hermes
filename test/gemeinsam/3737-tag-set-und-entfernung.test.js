import assert from "node:assert/strict";
import test from "node:test";
import { entferneKlammern } from "../../src/i18n/eingang.ts";
import { seedState } from "../helpers.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "./testdatenbank-bestand.js";

const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(db, seedState({ tenants: [{ id: "tenant-3737", status: "active" }] }));

const neuerAnruf = () =>
  store.createCall({
    direction: "outbound",
    from: "+4930123456",
    to: "+4989123456",
    tenantId: "tenant-3737",
    maxDurationS: 60,
  });

const ersterEintrag = async (call) => (await store.leseCall(call.id)).transcript[0];

const FAELLE = [
  ["[calm] Guten Tag.", "Guten Tag."],
  ["[freundlich] Super, dann passt das.", "Super, dann passt das."],
  ["Ja [thoughtful] also gut [softly].", "Ja also gut."],
  ["[warmly][patient] Moment.", "Moment."],
  ["Ende. [calm]", "Ende."],
  ["Ohne Marke.", "Ohne Marke."],
  ["Pouvez-vous répéter ?", "Pouvez-vous répéter ?"],
  ["Oui : le rendez-vous est à 15 h !", "Oui : le rendez-vous est à 15 h !"],
  ["Oui [calm] : voilà !", "Oui : voilà !"],
  ["Offene Klammer [ bleibt", "Offene Klammer [ bleibt"],
  ["Zeile [eins\nzwei] bleibt", "Zeile [eins\nzwei] bleibt"],
];

for (const [eingabe, erwartet] of FAELLE) {
  test(`Aus ${JSON.stringify(eingabe)} wird im Transkript ${JSON.stringify(erwartet)}`, () => {
    assert.equal(entferneKlammern(eingabe), erwartet);
  });
}

test("Transkript: Klammern von Hermes werden nicht gespeichert", async () => {
  const call = neuerAnruf();
  await store.addTranscript(call.id, "agent", "[calm] Guten Tag.");
  const eintrag = await ersterEintrag(call);
  assert.equal(eintrag.text, "Guten Tag.");
  assert.equal(eintrag.role, "agent");
});

test("Transkript: Klammern des Gegenübers werden nicht gespeichert", async () => {
  const call = neuerAnruf();
  await store.addTranscript(call.id, "caller", "Sag mal [excited] etwas.");
  const eintrag = await ersterEintrag(call);
  assert.equal(eintrag.text, "Sag mal etwas.");
  assert.equal(eintrag.role, "caller");
});

test("Zusammenfassung des Anbieters: Tags fallen weg, fehlende Zusammenfassung bleibt null", async () => {
  const call = neuerAnruf();
  await store.recordProviderCallResult(call.id, { summary: "[warmly] Termin vereinbart." });
  assert.equal((await store.leseCall(call.id)).summary, "Termin vereinbart.");
  await store.recordProviderCallResult(call.id, { summary: null });
  assert.equal((await store.leseCall(call.id)).summary, null);
});
