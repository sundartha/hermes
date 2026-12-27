import test from "node:test";
import assert from "node:assert/strict";
import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgStore, makePgTestStore } from "../pg-helpers.js";

test("Mandant anlegen: die Nummernsuche liefert nichts, wenn die Datenbank den Mandanten der Nummer nicht liefert, und sonst die Nummer", async () => {
  const { db, runner } = await makePgTestStore();
  let mandantVerborgen = true;
  const client = {
    query: async (text, params) => {
      if (mandantVerborgen && /^\s*SELECT\b[^;]*\bFROM tenant WHERE id = \$1/.test(text)) return { rows: [] };
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  const store = makePgStore({ withClient: (fn) => fn(client) });
  await store.init();
  const id = "t_anlegen_nachladen_1";
  const e164 = "+4915198765432";
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_anlegen_1', $1, $2, 'telnyx', 'active')", [id, e164]);

  const { anrufe } = speicherBereiche(store);
  assert.equal(await anrufe.numberRecordByE164(e164), null);

  mandantVerborgen = false;
  const gefunden = await anrufe.numberRecordByE164(e164);
  assert.deepEqual([gefunden?.id, gefunden?.tenantId], ["num_anlegen_1", id]);
});
