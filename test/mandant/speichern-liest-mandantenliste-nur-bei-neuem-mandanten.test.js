import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANTENLISTE_LESEN = /^\s*SELECT id FROM tenant\s*;?\s*$/;
const ABSCHLUSS = /^\s*COMMIT\b/;

async function instanzMitMitschnitt({ vorhandene = [] } = {}) {
  const { db, runner } = await makePgTestStore();
  for (const id of vorhandene) await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  const anfragen = [];
  const client = {
    query: async (text, params) => {
      anfragen.push(text);
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  const store = makePgStore({ withClient: (fn) => fn(client) });
  await store.init();
  const speichern = async () => {
    anfragen.length = 0;
    await store.save();
    return {
      abschluesse: anfragen.filter((text) => ABSCHLUSS.test(text)).length,
      listenAbfragen: anfragen.filter((text) => MANDANTENLISTE_LESEN.test(text)).length,
    };
  };
  return { db, store, speichern };
}

test("Mandant speichern: kennt die Instanz alle Mandanten vom Laden, liest das Speichern die Mandantenliste nicht", async () => {
  const vorhandene = ["t_liste_geladen_1", "t_liste_geladen_2"];
  const { store, speichern } = await instanzMitMitschnitt({ vorhandene });
  const geladen = store.load().tenants.map(({ id }) => id);
  assert.deepEqual(vorhandene.filter((id) => geladen.includes(id)), vorhandene);

  assert.deepEqual(await speichern(), { abschluesse: 1, listenAbfragen: 0 });
});

test("Mandant speichern: ein Speichern ohne neuen Mandanten merkt keine Kennung vor, ein spaeter neuer Mandant wird angelegt", async () => {
  const { db, store, speichern } = await instanzMitMitschnitt();
  await speichern();
  const id = "Stryker was here";
  store.load().tenants.push({ id, status: "active" });

  await speichern();

  assert.equal((await db.query("SELECT id FROM tenant WHERE id = $1", [id])).rows.length, 1);
});

test("Mandant speichern: nach dem Anlegen eines neuen Mandanten liest das naechste Speichern die Mandantenliste nicht", async () => {
  const { db, store, speichern } = await instanzMitMitschnitt();
  const id = "t_liste_neu_1";
  store.load().tenants.push({ id, status: "active" });

  assert.deepEqual(await speichern(), { abschluesse: 1, listenAbfragen: 1 });
  assert.equal((await db.query("SELECT id FROM tenant WHERE id = $1", [id])).rows.length, 1);

  assert.deepEqual(await speichern(), { abschluesse: 1, listenAbfragen: 0 });
});
