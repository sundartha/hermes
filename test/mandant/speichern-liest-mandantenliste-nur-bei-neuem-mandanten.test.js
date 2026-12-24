import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore } from "../pg-helpers.js";

const KUNDENTABELLE = /\btenant\b/;
const ABSCHLUSS = /^\s*COMMIT\b/;
const VORHANDENE = Object.freeze(["t_liste_vorhanden_1", "t_liste_vorhanden_2"]);

async function instanzMitMitschnitt() {
  const { db, runner } = await makePgTestStore();
  for (const id of VORHANDENE) await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  const anfragen = [];
  const client = {
    query: async (text, params) => {
      const ergebnis = await runner.withClient((echt) => echt.query(text, params));
      anfragen.push({ text, kennungen: (ergebnis.rows ?? []).map(({ id }) => id).filter(Boolean) });
      return ergebnis;
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  const store = makePgStore({ withClient: (fn) => fn(client) });
  await store.init();
  const speichern = async () => {
    anfragen.length = 0;
    await store.save();
    const kundenAnfragen = anfragen.filter(({ text }) => KUNDENTABELLE.test(text));
    return {
      gespeichert: anfragen.some(({ text }) => ABSCHLUSS.test(text)),
      kundenAnfragen: kundenAnfragen.length,
      geleseneKunden: kundenAnfragen.flatMap(({ kennungen }) => kennungen),
    };
  };
  return { db, store, speichern };
}

test("Mandant speichern: ohne neuen Mandanten fragt das Speichern die Kundentabelle nicht ab", async () => {
  const { speichern } = await instanzMitMitschnitt();

  assert.deepEqual(await speichern(), { gespeichert: true, kundenAnfragen: 0, geleseneKunden: [] });
});

test("Mandant speichern: ein neuer Mandant wird angelegt, ohne dass das Speichern die uebrigen Kunden liest", async () => {
  const { db, store, speichern } = await instanzMitMitschnitt();
  await speichern();
  const id = "t_liste_neu_1";
  store.load().tenants.push({ id, status: "active" });

  const { gespeichert, geleseneKunden } = await speichern();

  assert.equal(gespeichert, true);
  assert.deepEqual(geleseneKunden.filter((kennung) => kennung !== id), [], "gelesene fremde Kunden");
  assert.equal((await db.query("SELECT id FROM tenant WHERE id = $1", [id])).rows.length, 1);
});
