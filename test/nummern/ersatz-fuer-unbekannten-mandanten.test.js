import assert from "node:assert/strict";
import { test } from "node:test";

import { legeMandantAn, legeNummernAn, makePgTestStore } from "../pg-helpers.js";

const ZEILEN_JE_MANDANT = `SELECT
  (SELECT count(*)::int FROM number WHERE tenant_id = $1) AS nummern,
  (SELECT count(*)::int FROM provisioning_job WHERE tenant_id = $1) AS auftraege`;

async function zeilenVon(db, tenantId) {
  const { nummern, auftraege } = (await db.query(ZEILEN_JE_MANDANT, [tenantId])).rows[0];
  return { nummern, auftraege };
}

const FAELLE = [
  {
    fall: "Mandant hat es nie gegeben",
    anfrage: { tenantId: "t_gibtsnicht", oldNumberId: "num_x" },
    vorbereiten: async () => {},
    erwartet: { t_gibtsnicht: { nummern: 0, auftraege: 0 } },
  },
  {
    fall: "Mandant hat sein Konto gelöscht",
    anfrage: { tenantId: "t_geloescht", oldNumberId: "num_alt" },
    vorbereiten: async ({ db }) => {
      await legeNummernAn(db, { numbers: [{ id: "num_alt", tenantId: "t_geloescht", e164: "+4930555001", status: "active" }] });
      await db.query("DELETE FROM tenant WHERE id = $1", ["t_geloescht"]);
    },
    erwartet: { t_geloescht: { nummern: 0, auftraege: 0 } },
  },
  {
    fall: "Mandant A fordert Ersatz für die Nummer von Mandant B an",
    anfrage: { tenantId: "t_a", oldNumberId: "num_b" },
    vorbereiten: async ({ store, db }) => {
      await legeMandantAn(store, "t_a");
      await legeNummernAn(db, { numbers: [{ id: "num_b", tenantId: "t_b", e164: "+4930555002", status: "active" }] });
    },
    erwartet: { t_a: { nummern: 0, auftraege: 0 }, t_b: { nummern: 1, auftraege: 0 } },
  },
];

for (const { fall, anfrage, vorbereiten, erwartet } of FAELLE) {
  test(`Ersatznummer: ${fall} → abgelehnt, keine Nummer und kein Kaufauftrag angelegt`, async () => {
    const { store, db } = await makePgTestStore();
    await vorbereiten({ store, db });

    await assert.rejects(store.ersatzAnfordern({ ...anfrage, maxNumbers: 3, lauf: "lauf_1" }));

    for (const [tenantId, zeilen] of Object.entries(erwartet)) assert.deepEqual(await zeilenVon(db, tenantId), zeilen, `Zeilen von ${tenantId}`);
  });
}
