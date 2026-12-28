import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_einstellungen_abriss";
const SPEICHERN_SCHEITERT_SQL = `CREATE FUNCTION einstellungen_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Einstellungen nicht gespeichert'; END $$;
  CREATE TRIGGER einstellungen_gesperrt BEFORE INSERT OR UPDATE ON settings FOR EACH ROW EXECUTE FUNCTION einstellungen_gesperrt()`;

function runnerMitAbrissBeimZuruecknehmen(db, verworfen) {
  const client = {
    query: async (text, werte) => {
      const antwort = await db.query(text, werte);
      if (text === "ROLLBACK") throw new Error("Verbindung beim Zuruecknehmen abgerissen");
      return antwort;
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (arbeit) => arbeit(client, (fehler) => verworfen.push(fehler.message)) };
}

async function kundeMitGestoerterDatenbank() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const verworfen = [];
  const store = makePgStore(runnerMitAbrissBeimZuruecknehmen(db, verworfen));
  await store.init();
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [KUNDE]);
  await db.exec(SPEICHERN_SCHEITERT_SQL);
  return { store, verworfen };
}

test("scheitert das Speichern der Einstellungen und danach auch das Zuruecknehmen, erfaehrt der Aufrufer, warum das Speichern scheiterte", async () => {
  const { store } = await kundeMitGestoerterDatenbank();

  await assert.rejects(store.updateSettings(KUNDE, { agentName: "Klara" }), { message: "Einstellungen nicht gespeichert" });
});

test("scheitert das Speichern der Einstellungen und danach auch das Zuruecknehmen, wird die Verbindung genau einmal verworfen, statt mit offener Transaktion an den naechsten Kunden zu gehen", async () => {
  const { store, verworfen } = await kundeMitGestoerterDatenbank();

  await assert.rejects(store.updateSettings(KUNDE, { agentName: "Klara" }));

  assert.deepEqual(verworfen, ["Verbindung beim Zuruecknehmen abgerissen"]);
});
