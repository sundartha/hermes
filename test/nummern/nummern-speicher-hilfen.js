import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pg from "pg";

import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { neuePglite } from "../pglite-helfer.js";

const ADRESSE = "postgres://postgres@127.0.0.1:1/postgres";
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";

export const db = await neuePglite();
export const anweisungGehalten = new EventEmitter();
const gehalten = [];
let haltBei = null;

poolAufPglite(db, { exklusiv: false });
const PoolAufPglite = pg.Pool;
pg.Pool = class HaltenderPool extends PoolAufPglite {
  async connect() {
    const client = await super.connect();
    return {
      query(text, params) {
        if (!haltBei?.test(text)) return client.query(text, params);
        haltBei = null;
        return new Promise((erfuellen, ablehnen) => {
          gehalten.push(() => client.query(text, params).then(erfuellen, ablehnen));
          anweisungGehalten.emit("aenderung");
        });
      },
      release: (fehler) => client.release(fehler),
    };
  }
};

Object.assign(process.env, pgSpeicherUmgebung(ADRESSE));
export const speicher = await import("../../src/store.js").then(oeffneSpeicherAn);
await speicher.drainFlushes();

export function halteNaechste(muster) {
  haltBei = muster;
}

export const gehalteneAnweisungen = () => gehalten.length;

export function gehalteneFortsetzen() {
  haltBei = null;
  for (const fortsetzen of gehalten.splice(0)) fortsetzen();
}

export const nummer = (tenantId, id) => ({ id, tenantId, provider: "telnyx", status: "provisioning", country: "US" });

export const auftrag = (tenantId, id, numberId) => ({
  id,
  tenantId,
  numberId,
  kind: "provision_number",
  status: "queued",
  idempotencyKey: id,
  createdAt: ANGELEGT_AM,
  attempts: 0,
});

export const statusIn = async (tenantId, tabelle = "number") =>
  (await db.query(`SELECT id, status FROM ${tabelle} WHERE tenant_id = $1 ORDER BY id`, [tenantId])).rows.map(
    ({ id, status }) => [id, status],
  );

export async function sperren(name, bedingung, { ereignis = "UPDATE", tabelle = "number" } = {}) {
  await db.exec(`
    CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION '${name}'; END $$;
    CREATE TRIGGER ${name} BEFORE ${ereignis} ON ${tabelle}
      FOR EACH ROW WHEN (${bedingung}) EXECUTE FUNCTION ${name}();`);
  return () => db.exec(`DROP TRIGGER ${name} ON ${tabelle};`);
}

export async function mandant(tenantId) {
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]);
  assert.equal(await speicher.ensureTenant(tenantId), true);
}

export async function geschriebeneNummern(tenantId, ...ids) {
  await mandant(tenantId);
  const zeilen = ids.map((id) => nummer(tenantId, id));
  speicher.load().numbers.push(...zeilen);
  await speicher.nummernSichern(tenantId);
  return zeilen;
}
