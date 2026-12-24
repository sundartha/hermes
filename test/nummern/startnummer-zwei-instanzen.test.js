import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import pg from "pg";

import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, pgliteAlsRolleOhneSuperuser, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const KUNDE = "t_start_kunde";
const ANDERER_KUNDE = "t_start_anderer";
const E164 = "+15005550006";
const NUMMER = "num_start_bestand";
const SCHREIBFEHLER = "Testaufbau: gesperrt";
const ALLE_ZEILEN = "SELECT * FROM nummern_aller_mandanten() WHERE e164 = $1";
const MANDANT = "SELECT id, status, kyc_level FROM tenant WHERE id = $1";

function zugriff(runner) {
  const alsMandant = (tenantId, sql, werte) =>
    runner.withClient(async (client) => {
      const kontext = (wert) => client.query("SELECT set_config('app.current_tenant', $1, false)", [wert]);
      await kontext(tenantId);
      try {
        return (await client.query(sql, werte)).rows;
      } finally {
        await kontext("");
      }
    });
  return {
    alsMandant,
    instanz: async (eigener = runner) => {
      const store = makePgStore(eigener);
      await store.init();
      return store;
    },
    kundeAnlegen: (tenantId) => alsMandant(tenantId, "INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]),
    nummerAnlegen: ({ tenantId, status = "active" }) =>
      alsMandant(tenantId, "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ($1, $2, $3, 'telnyx', $4, 'US')", [
        NUMMER,
        tenantId,
        E164,
        status,
      ]),
    zeilen: () => alsMandant(BOOTSTRAP_TENANT_ID, ALLE_ZEILEN, [E164]),
    mandant: (tenantId) => alsMandant(tenantId, MANDANT, [tenantId]),
  };
}

async function datenbank() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = {
    withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
  };
  const zugang = zugriff(runner);
  await zugang.instanz();
  return { ...zugang, db, runner };
}

async function echteDatenbank(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const pools = [];
  t.after(() => Promise.all(pools.map((pool) => pool.end())));
  const neuerRunner = () => {
    const pool = new pg.Pool({ connectionString: db.adresse });
    pool.on("error", () => {});
    pools.push(pool);
    return {
      async withClient(arbeit) {
        const client = await pool.connect();
        try {
          return await arbeit({ query: (text, werte) => client.query(text, werte), exec: (sql) => client.query(sql) });
        } finally {
          client.release();
        }
      },
    };
  };
  const runner = neuerRunner();
  const zugang = zugriff(runner);
  await zugang.instanz();
  return { ...zugang, adresse: db.adresse, runner, neuerRunner };
}

async function speichernGelingt(store) {
  store.save();
  await store.drainFlushes();
}

for (const { fall, mandanten } of [
  { fall: "fuer denselben neuen Kunden", mandanten: [KUNDE, KUNDE] },
  { fall: "fuer zwei verschiedene neue Kunden", mandanten: [KUNDE, ANDERER_KUNDE] },
  { fall: "fuer den Betreiber", mandanten: [BOOTSTRAP_TENANT_ID, BOOTSTRAP_TENANT_ID] },
]) {
  test(`Legen zwei Instanzen gleichzeitig dieselbe Startnummer ${fall} an, melden beide Erfolg und es gibt genau eine Zeile`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const umgebung = await echteDatenbank(t);
    if (!umgebung) return;
    const instanzen = [await umgebung.instanz(umgebung.neuerRunner()), await umgebung.instanz(umgebung.neuerRunner())];
    const sperren = await sperrAenderungen(t, umgebung.adresse);
    const beendet = new EventEmitter();
    let fertige = 0;

    const ergebnisse = await umgebung.runner.withClient(async (schranke) => {
      await schranke.query("BEGIN");
      await schranke.query("LOCK TABLE number IN SHARE MODE");
      const laeufe = instanzen.map((store, index) =>
        store.bootstrapTenant(E164, mandanten[index], "telnyx").finally(() => {
          fertige += 1;
          beendet.emit("aenderung");
        }),
      );
      const alle = Promise.allSettled(laeufe);
      try {
        await warteBis(t, { quellen: [sperren, beendet] }, async () => {
          const { sitzungen } = await sperren.lesen();
          return fertige > 0 || sitzungen.filter(({ wartet }) => wartet).length === instanzen.length;
        });
        assert.equal(fertige, 0, "beide Anlagen laufen, bevor eine von ihnen die Nummer schreiben kann");
      } finally {
        await schranke.query("COMMIT");
      }
      return alle;
    });

    assert.deepEqual(ergebnisse.map(({ status, reason }) => reason?.message ?? status), ["fulfilled", "fulfilled"]);
    const zeilen = await umgebung.zeilen();
    assert.equal(zeilen.length, 1);
    assert.equal(zeilen[0].status, "active");
    assert.ok(mandanten.includes(zeilen[0].tenant_id));
    for (const store of instanzen) {
      assert.equal((await store.numberRecordByE164(E164))?.tenantId, zeilen[0].tenant_id, "Anrufe landen auf beiden Instanzen beim selben Kunden");
      await speichernGelingt(store);
    }
    assert.deepEqual(await umgebung.zeilen(), zeilen, "spaeteres Speichern aendert daran nichts");
  });
}

for (const { fall, tenantId, status, anrufBei } of [
  { fall: "aktiv beim selben Kunden", tenantId: KUNDE, status: "active", anrufBei: KUNDE },
  { fall: "freigegeben beim selben Kunden", tenantId: KUNDE, status: "released", anrufBei: null },
  { fall: "aktiv bei einem anderen Kunden", tenantId: ANDERER_KUNDE, status: "active", anrufBei: ANDERER_KUNDE },
  { fall: "freigegeben bei einem anderen Kunden", tenantId: ANDERER_KUNDE, status: "released", anrufBei: null },
]) {
  for (const weg of ["bootstrapTenant", "seedBootstrapNumber"]) {
    test(`${weg}: Kam dieselbe Rufnummer nach dem Start von A dazu, ${fall}, bleibt sie unveraendert die einzige und Anrufe landen wie vorher`, async () => {
      const db = await datenbank();
      await db.kundeAnlegen(KUNDE);
      await db.kundeAnlegen(ANDERER_KUNDE);
      const a = await db.instanz();
      const b = await db.instanz();
      await db.nummerAnlegen({ tenantId, status });
      const vorher = await db.zeilen();
      assert.equal(vorher.length, 1);

      await a[weg](E164, KUNDE, "telnyx");

      assert.deepEqual(await db.zeilen(), vorher);
      for (const store of [a, b]) assert.equal((await store.numberRecordByE164(E164))?.tenantId ?? null, anrufBei);
      await speichernGelingt(a);
      assert.deepEqual(await db.zeilen(), vorher, "spaeteres Speichern von A aendert daran nichts");
    });
  }
}

test("Eine angelegte Startnummer sieht eine schon laufende zweite Instanz beim naechsten Anruf, auch wenn A den Kunden noch nicht kannte", async () => {
  const db = await datenbank();
  const a = await db.instanz();
  const b = await db.instanz();
  await db.kundeAnlegen(KUNDE);

  await a.seedBootstrapNumber(E164, KUNDE, "telnyx");

  assert.equal((await b.numberRecordByE164(E164))?.tenantId, KUNDE);
  assert.equal(await a.ensureTenant(KUNDE), true);
  const [zeile] = await db.zeilen();
  assert.deepEqual(
    { status: zeile.status, provider: zeile.provider, country: zeile.country },
    { status: "active", provider: "telnyx", country: "DE" },
  );
});

test("Startet Hermes auf einer leeren Datenbank mit BOOTSTRAP_E164, gibt es den Betreiber mit voller Freischaltung, und eine schon laufende zweite Instanz findet seine Nummer beim naechsten Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await echteDatenbank(t);
  if (!umgebung) return;
  const andere = await umgebung.instanz(umgebung.neuerRunner());
  assert.equal(await andere.numberRecordByE164(E164), null);

  const hermes = await starteHermesAufEchtemPostgres(umgebung.adresse, { BOOTSTRAP_E164: E164, BOOTSTRAP_PROVIDER: "telnyx" });
  try {
    assert.equal((await andere.numberRecordByE164(E164))?.tenantId, BOOTSTRAP_TENANT_ID);
    assert.deepEqual(await umgebung.mandant(BOOTSTRAP_TENANT_ID), [{ id: BOOTSTRAP_TENANT_ID, status: "active", kyc_level: "id_verified" }]);
    assert.deepEqual((await umgebung.zeilen()).map(({ status, provider }) => ({ status, provider })), [{ status: "active", provider: "telnyx" }]);
  } finally {
    await hermes.stop();
  }
});

test("Scheitert das Schreiben der Startnummer, bleibt weder Kunde noch Nummer zurueck, auch spaeteres Speichern holt sie nicht nach, und der naechste Versuch gelingt", async () => {
  const db = await datenbank();
  const a = await db.instanz();
  await db.db.exec(`
    CREATE FUNCTION test_start_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION '${SCHREIBFEHLER}'; END $$;
    CREATE TRIGGER test_start_gesperrt BEFORE INSERT ON number FOR EACH ROW EXECUTE FUNCTION test_start_gesperrt();`);

  await assert.rejects(a.bootstrapTenant(E164, KUNDE, "telnyx"), { message: SCHREIBFEHLER });
  await a.drainFlushes().catch(() => {});
  assert.deepEqual(await db.mandant(KUNDE), []);

  await db.db.exec("DROP TRIGGER test_start_gesperrt ON number");
  await speichernGelingt(a);
  assert.deepEqual(await db.mandant(KUNDE), []);
  assert.deepEqual(await db.zeilen(), []);

  await a.bootstrapTenant(E164, KUNDE, "telnyx");
  assert.deepEqual(await db.mandant(KUNDE), [{ id: KUNDE, status: "active", kyc_level: null }]);
  assert.deepEqual((await db.zeilen()).map((zeile) => zeile.tenant_id), [KUNDE]);
});

test("Hat eine andere Instanz den Kunden geloescht, legt erst die neue Startnummer ihn auf A wieder an, und zwar leer", async () => {
  const db = await datenbank();
  await db.kundeAnlegen(KUNDE);
  await db.alsMandant(KUNDE, "UPDATE tenant SET kyc_level = 'card' WHERE id = $1", [KUNDE]);
  const a = await db.instanz();
  await db.alsMandant(KUNDE, "DELETE FROM tenant WHERE id = $1", [KUNDE]);
  await speichernGelingt(a);
  assert.deepEqual(await db.mandant(KUNDE), [], "das Speichern allein legt ihn nicht wieder an");

  await a.bootstrapTenant(E164, KUNDE, "telnyx");

  assert.deepEqual(await db.mandant(KUNDE), [{ id: KUNDE, status: "active", kyc_level: null }]);
  assert.deepEqual((await db.zeilen()).map((zeile) => zeile.tenant_id), [KUNDE]);
});

test("Eine Startnummer fuer einen Kunden, den es nicht gibt, wird abgelehnt und legt ihn nicht an", async () => {
  const db = await datenbank();
  const a = await db.instanz();

  await assert.rejects(a.seedBootstrapNumber(E164, KUNDE, "telnyx"));

  assert.deepEqual(await db.mandant(KUNDE), []);
  assert.deepEqual(await db.zeilen(), []);
});
