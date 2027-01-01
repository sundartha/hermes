import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

const MANDANT = BOOTSTRAP_TENANT_ID;
const VERWAISTER_BESITZER = "alt-host:00000000-0000-4000-8000-000000000021";

async function besitzerDesAnrufs(callId) {
  const { rows } = await db.query("SELECT instanz FROM call WHERE id = $1", [callId]);
  return rows[0]?.instanz;
}

async function verwaisterAnruf(callId) {
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, max_duration_s, instanz)
     VALUES ($1, $2, 'token', 'outbound', 'active', now()::text, 3600, $3)`,
    [callId, MANDANT, VERWAISTER_BESITZER],
  );
}

test("Instanz-Kennung: ein neu angelegter Anruf trägt in der Spalte instanz die Kennung aus besitzLage", async () => {
  const anruf = speicher.createCall({ direction: "outbound", from: "+4930555008028", to: "+4915112348028", tenantId: MANDANT, provider: "telnyx" });
  await speicher.persistCall(anruf.id);
  const { eigene } = await speicher.besitzLage();
  assert.equal(await besitzerDesAnrufs(anruf.id), eigene, "erwartet: der neue Anruf gehört der eigenen Instanz");
});

for (const { fall, annehmen } of [
  {
    fall: "einen ausgehenden Anruf ab dem Start",
    annehmen: async () => {
      const ergebnis = await speicher.beanspruecheAnruf({
        felder: { direction: "outbound", from: "+4930555008028", to: "+4915112348030", tenantId: MANDANT, provider: "telnyx" },
        tenantId: MANDANT,
        platz: { tenantId: MANDANT, weg: "telnyx", hoechstzahlKunde: 5 },
        wartet: false,
        pruefe: async () => null,
        messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
      });
      return ergebnis.call;
    },
  },
  {
    fall: "einen eingehenden Anruf ab der Annahme",
    annehmen: () =>
      speicher.beanspruecheEingehend({
        felder: { direction: "inbound", from: "+4915112348031", to: "+4930555008028", tenantId: MANDANT, provider: "telnyx" },
        tenantId: MANDANT,
        weg: "telnyx",
      }),
  },
])
  test(`Instanz-Kennung: ${fall} führt die Instanz, die ihn angelegt hat`, async () => {
    const { id } = await annehmen();
    const { eigene } = await speicher.besitzLage();
    assert.deepEqual(
      { besitzer: await besitzerDesAnrufs(id), ueberwacht: speicher.anrufHierBewacht(id) },
      { besitzer: eigene, ueberwacht: true },
    );
  });

test("Instanz-Kennung: das Lebenszeichen steht unter der Kennung aus besitzLage", async () => {
  const takt = await speicher.starteInstanzTakt();
  try {
    const { rows } = await db.query("SELECT kennung FROM instanz_lebenszeichen");
    const { eigene } = await speicher.besitzLage();
    assert.deepEqual(rows.map((zeile) => zeile.kennung), [eigene], "erwartet: genau ein Lebenszeichen unter der eigenen Kennung");
  } finally {
    await takt.stoppen();
    await takt.abmelden();
  }
});

test("Instanz-Kennung: die Übernahme eines verwaisten Anrufs trägt die Kennung aus besitzLage ein", async () => {
  const callId = "call_kennung_uebernahme";
  await verwaisterAnruf(callId);
  const gewonnen = await speicher.uebernimmAnruf({ callId, tenantId: MANDANT, alt: VERWAISTER_BESITZER });
  const { eigene } = await speicher.besitzLage();
  assert.equal(gewonnen, true, "erwartet: die Übernahme des verwaisten Anrufs gelingt");
  assert.equal(await besitzerDesAnrufs(callId), eigene, "erwartet: nach der Übernahme gehört der Anruf der eigenen Instanz");
});

test("Instanz-Kennung: Hat eine andere Instanz den Anruf übernommen, ändert ein späteres Speichern der ersten den Besitzer nicht", async () => {
  const anruf = speicher.createCall({ direction: "outbound", from: "+4930555008028", to: "+4915112348029", tenantId: MANDANT, provider: "telnyx" });
  await speicher.persistCall(anruf.id);
  await db.query("UPDATE call SET instanz = $2 WHERE id = $1", [anruf.id, VERWAISTER_BESITZER]);
  await speicher.persistCall(anruf.id);
  await speicher.beendeAnrufEinmal(anruf.id, "completed", null);
  const { rows } = await db.query("SELECT instanz, status FROM call WHERE id = $1", [anruf.id]);
  assert.deepEqual(rows, [{ instanz: VERWAISTER_BESITZER, status: "completed" }]);
});
