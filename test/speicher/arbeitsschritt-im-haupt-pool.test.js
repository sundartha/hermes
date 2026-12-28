import assert from "node:assert/strict";
import { test } from "node:test";

import { createPgPoolRunner, makePortalStore } from "../../src/store/eingang.js";
import { merkeTrennungenNeuerPools } from "../helpers/pool-getrennt.js";
import { befuellteDatenbank } from "../last/bestand-welt.js";
import { makePgStore } from "../pg-helpers.js";

const KUNDE = "kunde-a";

test("speichert ein Arbeitsschritt im Haupt-Pool Land und Einstellungen eines Kunden, kommt er mit einer einzigen Datenbankverbindung und einer einzigen Transaktion aus", { timeout: 60_000 }, async (t) => {
  const db = await befuellteDatenbank(t, [{ mandant: KUNDE, konten: [], anrufe: 0 }]);
  if (!db) return;
  const allesGetrennt = merkeTrennungenNeuerPools(t);
  const { runner, poolZustand, close } = await createPgPoolRunner(db.adresse);
  try {
    const store = makePgStore(runner);
    const imSchritt = (arbeit) => makePortalStore(runner).withTenant(KUNDE, arbeit);

    await imSchritt(async () => {
      await store.setTenantGeo(KUNDE, { country: "FR", timezone: "Europe/Paris" });
      await store.updateSettings(KUNDE, { agentName: "Klara" });
    });

    assert.equal(poolZustand().offen, 1, "Zahl der geoeffneten Verbindungen");
    const { rows } = await imSchritt((client) =>
      client.query(
        `SELECT t.country, s.agent_name, t.xmin = s.xmin AS "eineTransaktion"
         FROM tenant t JOIN settings s ON s.tenant_id = t.id WHERE t.id = $1`,
        [KUNDE],
      ),
    );
    assert.deepEqual(rows, [{ country: "FR", agent_name: "Klara", eineTransaktion: true }]);
  } finally {
    await close();
    await allesGetrennt();
  }
});
