import assert from "node:assert/strict";
import { test } from "node:test";

import { numberStatusFor } from "../../src/store.js";
import { BASIS_ENV, aufbau } from "../helpers/ausgehende-sperren.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const MIGRATIONEN_LESEN_SQL = "SELECT name FROM schema_migrations ORDER BY name";
const MIGRATION_VERGESSEN_SQL = "DELETE FROM schema_migrations WHERE name = $1";
const NAMENSENDE = "_nummernzustand_vier_werte";
const NUMMER_ANLEGEN_SQL =
  "INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', $3, 'US')";
const ZUSTAENDE_LESEN_SQL = "SELECT id, status FROM number WHERE id LIKE 'num\\_bestand\\_%' ORDER BY id";

const BESTAND = [
  { name: "active", danach: "active", anzeige: "active" },
  { name: "capturing", danach: "provisioning", anzeige: "provisioning" },
  { name: "failed", danach: "failed", anzeige: "failed" },
  { name: "provisioning", danach: "provisioning", anzeige: "provisioning" },
  { name: "released", danach: "released", anzeige: "none" },
  { name: "requested", danach: "provisioning", anzeige: "provisioning" },
  { name: "suspended", danach: "released", anzeige: "none" },
];

async function mitBestandVorDerMigration(pruefen) {
  const seed = aufbau(BESTAND.map(({ name }) => ({ name })));
  const mandanten = vorspannMandantenUmgebung(seed.tenants.map((eintrag) => eintrag.id));
  let srv = await starteHermesAufPglite({ env: { ...BASIS_ENV, ...mandanten }, seed: { ...seed, numbers: [] } });
  try {
    for (const { name } of BESTAND) await srv.sql(NUMMER_ANLEGEN_SQL, [`num_bestand_${name}`, `t-${name}`, name]);
    const { rows } = await srv.sql(MIGRATIONEN_LESEN_SQL);
    const eigene = rows.filter(({ name }) => name.endsWith(NAMENSENDE));
    assert.equal(eigene.length, 1, `erwartet: genau eine Migration mit dem Namen <nummer>${NAMENSENDE}`);
    await srv.sql(MIGRATION_VERGESSEN_SQL, [eigene[0].name]);
    srv = await srv.neustart();
    await pruefen(srv);
  } finally {
    await srv.stop();
  }
}

test("Kriterium 14: nach der Migration gibt es keine Nummer mehr in requested, capturing oder suspended, und die Anzeige „wird eingerichtet“ bleibt", { timeout: ZEITGRENZE_MS }, async () => {
  await mitBestandVorDerMigration(async (srv) => {
    const { rows } = await srv.sql(ZUSTAENDE_LESEN_SQL);
    assert.deepEqual(
      rows,
      BESTAND.map(({ name, danach }) => ({ id: `num_bestand_${name}`, status: danach })),
      "die Migration bringt jede Nummer in einen der vier Zustaende und laesst die uebrigen stehen, auch unter der Zeilensperre je Mandant (RLS) auf number",
    );
    const zustand = await srv.leseSpeicher();
    for (const { name, anzeige } of BESTAND)
      assert.equal(numberStatusFor(zustand, `t-${name}`), anzeige, `Anzeige einer frueheren Nummer in ${name}`);
  });
});
