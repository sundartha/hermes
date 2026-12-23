import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const ANMELDUNGEN_LESEN = /\bSELECT\s+[^;]*?\bsub\b[^;]*?\bFROM\s+account\b/i;

function zaehlenderRunner(db, abfragen) {
  const client = {
    query: (text, werte) => {
      abfragen.push(text);
      return db.query(text, werte);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

test("6e: beim Start lädt der Speicher keine Anmeldungen und hält keine Zuordnung Anmeldung -> Kunde im Speicher", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const ersterStart = makePgStoreMitSperre(zaehlenderRunner(db, []));
  await ersterStart.init();
  await db.query(`INSERT INTO tenant (id, status, country) VALUES ('t_kundin-6e', 'active', 'DE')`);
  await db.query(`INSERT INTO account (sub, tenant_id, email) VALUES ('sub-6e', 't_kundin-6e', 'kundin-6e@anmeldung.invalid')`);

  const abfragen = [];
  const speicher = makePgStoreMitSperre(zaehlenderRunner(db, abfragen));
  await speicher.init();

  assert.deepEqual(abfragen.filter((text) => ANMELDUNGEN_LESEN.test(text)), [], "der Start liest keine Anmeldungen");
  assert.equal("subIndex" in speicher.load(), false, "der Gesamtzustand enthält keine Zuordnung Anmeldung -> Kunde");
});
