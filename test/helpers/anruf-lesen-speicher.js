import { EventEmitter } from "node:events";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

export const ANRUFZEILE_LESEN_SQL = "SELECT * FROM call WHERE id = $1";
const ANRUFER = "+4915112347859";
const ZIELNUMMER = "+4930555007859";

export const alsKunde = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

export async function instanzAuf(db) {
  const verbindung = { vorAnweisung: async () => {} };
  const client = {
    query: async (text, werte) => {
      await verbindung.vorAnweisung(String(text), werte);
      return db.query(text, werte);
    },
    exec: (sql) => db.exec(sql),
  };
  const store = makePgStore({ withClient: (fn) => fn(client) });
  await store.init();
  return { store, verbindung };
}

export async function datenbankMitKunde(kunde) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanzAuf(db);
  await alsKunde(db, kunde);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [kunde]);
  return db;
}

export const neuerAnruf = (store, tenantId) =>
  store.createCall({ direction: "inbound", from: ANRUFER, to: ZIELNUMMER, tenantId, provider: "telnyx" });

export async function gespeicherterAnruf(store, tenantId) {
  const call = neuerAnruf(store, tenantId);
  await store.persistCall(call.id);
  return call.id;
}

export function schranke(passt) {
  const tor = Promise.withResolvers();
  const halteliste = new EventEmitter();
  const zustand = { gehalten: 0, offen: false };
  return {
    zustand,
    halteliste,
    async pruefe(text) {
      if (zustand.offen || !passt(text)) return;
      zustand.gehalten += 1;
      halteliste.emit("aenderung");
      await tor.promise;
    },
    oeffnen() {
      zustand.offen = true;
      tor.resolve();
    },
  };
}

export async function gegenproben(db, anzahl) {
  for (let runde = 0; runde < anzahl; runde += 1) await db.query("SELECT 1");
}
