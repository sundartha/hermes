import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_zeile_verschwindet";
const ANGENOMMEN = "2026-12-01T10:00:00.000Z";
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";

const zeileVerschwindetBeimSchreiben = (callId) => [
  `CREATE FUNCTION zeile_verschwindet() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN DELETE FROM call WHERE id = OLD.id; RETURN NULL; END $$`,
  `CREATE TRIGGER zeile_verschwindet BEFORE UPDATE ON call FOR EACH ROW
    WHEN (OLD.id = '${callId}') EXECUTE FUNCTION zeile_verschwindet()`,
];

async function bewachterAnruf(id) {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await store.drainFlushes();
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  const call = store.createCall({
    id,
    direction: "outbound",
    from: "+4915112345678",
    to: "+4915199999999",
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  call.answeredAt = ANGENOMMEN;
  await store.persistCall(id);
  await store.drainFlushes();
  return { store, db };
}

const SCHREIBEN = [
  { name: "markBilled", id: "call_verschwindet_abgerechnet", schreibe: (store, id) => store.markBilled(id) },
  {
    name: "recordWebhookAnchors",
    id: "call_verschwindet_anker",
    schreibe: (store, id) => store.recordWebhookAnchors(id, ["anker_nach_dem_loeschen"]),
  },
];

describe("Verschwindet die Zeile eines laufenden Anrufs beim Schreiben, verlässt er die Wache", () => {
  for (const { name, id, schreibe } of SCHREIBEN) {
    test(`${name}: das Schreiben endet ohne Fehler und der Anruf ist danach nicht mehr bewacht`, async () => {
      const { store, db } = await bewachterAnruf(id);
      assert.equal(store.anrufHierBewacht(id), true, "Vorbedingung: der bestätigt angelegte Anruf ist bewacht");
      for (const anweisung of zeileVerschwindetBeimSchreiben(id)) await db.exec(anweisung);

      await assert.doesNotReject(
        Promise.resolve(schreibe(store, id)).then(() => store.drainFlushes()),
        "ein Schreiben auf eine verschwundene Zeile fällt nicht mit Fehler aus",
      );

      assert.equal(
        store.anrufHierBewacht(id),
        false,
        "ein Anruf, dessen Zeile verschwunden ist, bleibt nicht auf der Wache",
      );
    });
  }
});
