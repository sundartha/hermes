import assert from "node:assert/strict";
import { test } from "node:test";

import { createPgPoolRunner, imMandantenArbeit } from "../../src/store/eingang.js";
import { merkeTrennungenNeuerPools } from "../helpers/pool-getrennt.js";
import { befuellteDatenbank } from "../last/bestand-welt.js";
import { makePgStore } from "../pg-helpers.js";

test("laufen im Haupt-Pool zwoelf Arbeitsschritte mit je drei gleichzeitigen Speicherfunktionen, doppelt so viele wie Verbindungen, werden alle fertig und haben gespeichert", { timeout: 60_000 }, async (t) => {
  const kunden = Array.from({ length: 12 }, (_, stelle) => `kunde-${stelle}`);
  const db = await befuellteDatenbank(
    t,
    kunden.map((mandant) => ({ mandant, konten: [], anrufe: 0 })),
  );
  if (!db) return;
  const allesGetrennt = merkeTrennungenNeuerPools(t);
  const { runner, poolZustand, close } = await createPgPoolRunner(db.adresse);
  try {
    const store = makePgStore(runner);
    const imSchritt = (kunde, arbeit) => runner.withClient((client) => imMandantenArbeit(client, { tenantId: kunde }, arbeit));
    const landUndAgent = (kunde) =>
      imSchritt(kunde, async (client) => {
        const { rows } = await client.query("SELECT t.country, s.agent_name FROM tenant t JOIN settings s ON s.tenant_id = t.id WHERE t.id = $1", [kunde]);
        return rows[0];
      });

    await Promise.all(
      kunden.map((kunde) =>
        imSchritt(kunde, () =>
          Promise.all([
            store.setTenantGeo(kunde, { country: "FR", timezone: "Europe/Paris" }),
            store.updateSettings(kunde, { agentName: "Klara" }),
            store.usageOf(kunde),
          ]),
        ),
      ),
    );

    assert.equal(poolZustand().offen, 6, "Zahl der geoeffneten Verbindungen");
    assert.deepEqual(
      await Promise.all(kunden.map(landUndAgent)),
      kunden.map(() => ({ country: "FR", agent_name: "Klara" })),
    );
  } finally {
    await close();
    await allesGetrennt();
  }
});
