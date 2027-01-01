import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import pg from "pg";

import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { neben, nummerVorDemCommitAnhalten } from "../gemeinsam/offene-transaktion.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser, warteBis } from "../pg-helpers.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const ZEITGRENZE_MS = 120_000;
const SUB = "sub-anmeldung";
const KUNDE = tenantIdForSubject(SUB);
const ANDERER_SUB = "sub-anmeldung-anderer";
const ANDERER_KUNDE = tenantIdForSubject(ANDERER_SUB);
const ANGABEN = { idpSubject: SUB, firstName: "Ada", lastName: "Lovelace", country: "DE" };
const GESPEICHERTE_ANGABEN = {
  ownerName: "Ada Lovelace",
  firstName: "Ada",
  country: "DE",
  timezone: "Europe/Berlin",
};
const NICHT_GESPEICHERT = { status: 503, error: "persistence_failed" };
const NUMMER_EINFUEGEN = /^\s*INSERT\s+INTO\s+number\b/i;

function nacheinander() {
  let kette = Promise.resolve();
  return (arbeit) => {
    const lauf = kette.then(arbeit);
    kette = lauf.catch(() => {});
    return lauf;
  };
}

function testdatenbankRunner(db) {
  const allein = nacheinander();
  return { withClient: (arbeit) => allein(() => arbeit(db)) };
}

function poolRunner(pool) {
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
}

function nachDemSpeichernGestoert(runner, stoerung) {
  return {
    withClient: (arbeit) =>
      runner.withClient((client) => {
        let nummerGeschrieben = false;
        return arbeit({
          ...client,
          query: async (text, werte) => {
            if (stoerung.ausgefallen) throw new Error("Datenbank antwortet nicht");
            const ergebnis = await client.query(text, werte);
            nummerGeschrieben ||= NUMMER_EINFUEGEN.test(text);
            if (stoerung.nachDemSpeichern && nummerGeschrieben && text === "COMMIT") stoerung.ausfallen();
            return ergebnis;
          },
        });
      }),
  };
}

function zugang(t, runner) {
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, () => {});
  const alsMandant = (tenantId, sql, werte = [tenantId]) =>
    runner.withClient(async (client) => {
      const kontext = (wert) => client.query("SELECT set_config('app.current_tenant', $1, false)", [wert]);
      await kontext(tenantId);
      try {
        return (await client.query(sql, werte)).rows.map((zeile) => ({ ...zeile }));
      } finally {
        await kontext("");
      }
    });

  async function server({ laeufer = runner } = {}) {
    const stoerung = {
      nachDemSpeichern: false,
      ausgefallen: false,
      ausfallen: () => {
        stoerung.ausgefallen = true;
      },
    };
    const store = makePgStoreMitSperre(nachDemSpeichernGestoert(laeufer, stoerung));
    await store.init();
    const app = await startRouterApp(
      makeOnboardRoutes({
        store,
        mandantZuAnmeldung: mandantZuAnmeldungIn(store),
        config: withConfigNamespaces({
          ...OHNE_EL_ZUGANG,
          provisioningEnabled: false,
          geoEnabled: false,
          provisioningCountry: "US",
          forceNumberCountry: "",
          maxNumbersPerTenant: 1,
        }),
        audit: () => {},
        provisioning: {},
        operatorAuth: operatorAuthPassThrough(),
      }),
    );
    t.after(app.close);
    return {
      store,
      stoerung,
      anmelden: async (angaben = ANGABEN) => {
        const antwort = await abrufMitFrist(`${app.base}/api/onboard`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(angaben),
        });
        return { ...(await antwort.json()), status: antwort.status };
      },
      nummernkennungen: async (kunde) => (await store.nummernbildVon(kunde)).numbers.map(({ id }) => id),
    };
  }

  return {
    server,
    alsMandant,
    kundeAnlegen: (tenantId, felder = {}) => {
      const spalten = Object.entries({ id: tenantId, status: "active", ...felder });
      return alsMandant(
        tenantId,
        `INSERT INTO tenant (${spalten.map(([name]) => name).join(", ")}) VALUES (${spalten.map((_spalte, index) => `$${index + 1}`).join(", ")})`,
        spalten.map(([, wert]) => wert),
      );
    },
    nummerAnlegen: (tenantId, id, status = "active") =>
      alsMandant(tenantId, "INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', $3, 'US')", [id, tenantId, status]),
    kundenzeile: async (tenantId) => (await alsMandant(tenantId, "SELECT * FROM tenant WHERE id = $1"))[0] ?? null,
    nummern: (tenantId) => alsMandant(tenantId, "SELECT id, status FROM number WHERE tenant_id = $1 ORDER BY id"),
  };
}

async function datenbank(t) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = testdatenbankRunner(db);
  await makePgStoreMitSperre(runner).init();
  return { ...zugang(t, runner), ausfuehren: (sql) => runner.withClient((client) => client.exec(sql)) };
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
    return poolRunner(pool);
  };
  const runner = neuerRunner();
  await makePgStoreMitSperre(runner).init();
  return { ...zugang(t, runner), adresse: db.adresse, runner, neuerRunner };
}

const sperren = (tabelle, ereignis, bedingung = "true") => `
  CREATE OR REPLACE FUNCTION test_anmeldung_gesperrt() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_anmeldung_gesperrt BEFORE ${ereignis} ON ${tabelle}
    FOR EACH ROW WHEN (${bedingung}) EXECUTE FUNCTION test_anmeldung_gesperrt();`;
const freigeben = (tabelle) => `DROP TRIGGER test_anmeldung_gesperrt ON ${tabelle}`;

test("Meldet sich ein neuer Kunde auf Server A an, liest Server B sofort seine Angaben und seine Nummer", async (t) => {
  const db = await datenbank(t);
  const a = await db.server();
  const b = await db.server();

  const antwort = await a.anmelden();

  assert.equal(antwort.status, 200, JSON.stringify(antwort));
  const kunde = await b.store.kunde(KUNDE);
  assert.deepEqual(Object.fromEntries(Object.keys(GESPEICHERTE_ANGABEN).map((feld) => [feld, kunde[feld]])), GESPEICHERTE_ANGABEN);
  const { numbers } = await b.store.nummernbildVon(KUNDE);
  assert.deepEqual(numbers.map(({ id, status }) => ({ id, status })), [{ id: antwort.numberId, status: "provisioning" }]);
});

const NEUER_KUNDE = null;
const BESTEHENDER_KUNDE = { country: "US", timezone: "America/New_York" };

for (const { was, vorher, tabelle, ereignis, bedingung } of [
  { was: "der neue Kunde", vorher: NEUER_KUNDE, tabelle: "tenant", ereignis: "INSERT" },
  { was: "die Nummer eines neuen Kunden", vorher: NEUER_KUNDE, tabelle: "number", ereignis: "INSERT" },
  { was: "die Nummer eines bestehenden Kunden", vorher: BESTEHENDER_KUNDE, tabelle: "number", ereignis: "INSERT" },
  {
    was: "der Name eines bestehenden Kunden",
    vorher: BESTEHENDER_KUNDE,
    tabelle: "tenant",
    ereignis: "UPDATE",
    bedingung: "NEW.owner_name IS DISTINCT FROM OLD.owner_name",
  },
  {
    was: "die Verknüpfung eines bestehenden Kunden mit seinem Login",
    vorher: BESTEHENDER_KUNDE,
    tabelle: "tenant",
    ereignis: "UPDATE",
    bedingung: "NEW.idp_subject IS DISTINCT FROM OLD.idp_subject",
  },
]) {
  test(`Lässt sich ${was} nicht speichern, antwortet die Anmeldung 503 und hinterlässt nichts, und der nächste Versuch gelingt`, async (t) => {
    const db = await datenbank(t);
    if (vorher) await db.kundeAnlegen(KUNDE, vorher);
    const a = await db.server();
    const zeileVorher = await db.kundenzeile(KUNDE);
    await db.ausfuehren(sperren(tabelle, ereignis, bedingung));

    assert.deepEqual(await a.anmelden(), NICHT_GESPEICHERT);

    await Promise.allSettled([a.store.schreibvorgaengeAbwarten()]);
    await db.ausfuehren(freigeben(tabelle));
    assert.deepEqual(await db.kundenzeile(KUNDE), zeileVorher, "nach dem Fehler");
    assert.deepEqual(await db.nummern(KUNDE), []);

    const gelungen = await a.anmelden();
    assert.equal(gelungen.status, 200, JSON.stringify(gelungen));
    assert.deepEqual(await db.nummern(KUNDE), [{ id: gelungen.numberId, status: "provisioning" }]);
    const { owner_name: name, idp_subject: login } = await db.kundenzeile(KUNDE);
    assert.deepEqual({ name, login }, { name: "Ada Lovelace", login: SUB });
  });
}

const BESTANDSKUNDE = { country: "US", kyc_level: "card", stripe_customer_id: "cus_anmeldung" };
const ALTE_NUMMER = "num_anmeldung_alt";

for (const { wer, vorDemStart, nachDemStart } of [
  { wer: "ein neuer Kunde", vorDemStart: false, nachDemStart: false },
  { wer: "ein Kunde, den A kennt", vorDemStart: true, nachDemStart: false },
  { wer: "ein Kunde, den A noch nicht kennt", vorDemStart: false, nachDemStart: true },
]) {
  test(`Fällt die Datenbank aus, sobald die Anmeldung gespeichert ist (${wer}), ist sie trotzdem gelungen, und A arbeitet danach mit dem richtigen Stand weiter`, async (t) => {
    const db = await datenbank(t);
    const bestandAnlegen = async () => {
      await db.kundeAnlegen(KUNDE, BESTANDSKUNDE);
      await db.nummerAnlegen(KUNDE, ALTE_NUMMER, "released");
    };
    if (vorDemStart) await bestandAnlegen();
    const a = await db.server();
    if (nachDemStart) await bestandAnlegen();
    a.stoerung.nachDemSpeichern = true;

    const antwort = await a.anmelden();

    assert.equal(a.stoerung.ausgefallen, true, "die Datenbank fiel nach dem Speichern aus");
    assert.equal(antwort.status, 200, JSON.stringify(antwort));

    Object.assign(a.stoerung, { nachDemSpeichern: false, ausgefallen: false });
    await Promise.allSettled([a.store.schreibvorgaengeAbwarten()]);
    const gespeichert = await db.kundenzeile(KUNDE);
    assert.equal(gespeichert.owner_name, "Ada Lovelace");
    assert.deepEqual(await a.anmelden(), { status: 409, error: "tenant_cap" }, "A kennt die gespeicherte Nummer");
    assert.equal(await a.store.ensureTenant(KUNDE), true);
    const kennungen = await a.nummernkennungen(KUNDE);
    assert.equal(new Set(kennungen).size, kennungen.length, "A führt keine Nummer doppelt");
    assert.deepEqual(await db.kundenzeile(KUNDE), gespeichert, "A lässt den Kunden danach, wie er ist");
  });
}

test("Meldet sich ein Kunde an, der nach dem Start von A dazukam, führt A danach jede seiner Nummern genau einmal und lässt seine übrigen Daten stehen", async (t) => {
  const db = await datenbank(t);
  const a = await db.server();
  await db.kundeAnlegen(KUNDE, BESTANDSKUNDE);
  await db.nummerAnlegen(KUNDE, ALTE_NUMMER, "released");

  const antwort = await a.anmelden();

  assert.equal(antwort.status, 200, JSON.stringify(antwort));
  const kennungen = await a.nummernkennungen(KUNDE);
  assert.deepEqual(kennungen.sort(), [ALTE_NUMMER, antwort.numberId].sort());
  const { kyc_level, stripe_customer_id, status } = await db.kundenzeile(KUNDE);
  assert.deepEqual({ kyc_level, stripe_customer_id, status }, { kyc_level: "card", stripe_customer_id: "cus_anmeldung", status: "active" });
});

async function gleichzeitigAnmelden(t, umgebung, angaben) {
  const neuerServer = () => umgebung.server({ laeufer: umgebung.neuerRunner() });
  const instanzen = [await neuerServer(), await neuerServer()];
  const quelle = await sperrAenderungen(t, umgebung.adresse);
  const beendet = new EventEmitter();
  let fertige = 0;
  return umgebung.runner.withClient(async (schranke) => {
    await schranke.query("BEGIN");
    await schranke.query("LOCK TABLE number IN SHARE MODE");
    const laeufe = instanzen.map((instanz, index) =>
      instanz.anmelden(angaben[index]).finally(() => {
        fertige += 1;
        beendet.emit("aenderung");
      }),
    );
    const alle = Promise.allSettled(laeufe);
    try {
      await warteBis(t, { quellen: [quelle, beendet] }, async () => {
        const { sitzungen } = await quelle.lesen();
        return fertige > 0 || sitzungen.filter(({ wartet }) => wartet).length >= instanzen.length;
      });
      assert.equal(fertige, 0, "beide Anmeldungen laufen, bevor eine von ihnen die Nummer schreiben kann");
    } finally {
      await schranke.query("COMMIT");
    }
    return (await alle).map(({ value, reason }) => value ?? { status: reason.message });
  });
}

test("Meldet sich derselbe neue Kunde gleichzeitig auf zwei Servern an, gelingt eine Anmeldung, die andere bekommt tenant_cap, und es gibt einen Kunden mit einer Nummer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await echteDatenbank(t);
  if (!umgebung) return;

  const antworten = await gleichzeitigAnmelden(t, umgebung, [ANGABEN, ANGABEN]);

  const [gelungen, abgelehnt] = antworten.sort((eine, andere) => eine.status - andere.status);
  assert.equal(gelungen.status, 200, JSON.stringify(gelungen));
  assert.deepEqual(abgelehnt, { status: 409, error: "tenant_cap" });
  assert.deepEqual(await umgebung.alsMandant(KUNDE, "SELECT id, status FROM tenant WHERE idp_subject = $1", [SUB]), [{ id: KUNDE, status: "active" }]);
  assert.deepEqual(await umgebung.nummern(KUNDE), [{ id: gelungen.numberId, status: "provisioning" }]);
});

test("Meldet sich ein Kunde an, waehrend die Anmeldung eines anderen auf einem anderen Server noch nicht abgeschlossen ist, bekommt er seine Nummer, ohne auf ihn zu warten", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await echteDatenbank(t);
  if (!umgebung) return;
  const halt = nummerVorDemCommitAnhalten(umgebung.neuerRunner());
  const a = await umgebung.server({ laeufer: halt.runner });
  const b = await umgebung.server({ laeufer: umgebung.neuerRunner() });

  const antworten = await neben(t, {
    adresse: umgebung.adresse,
    halt,
    offen: () => a.anmelden(),
    daneben: () => b.anmelden({ ...ANGABEN, idpSubject: ANDERER_SUB }),
  });

  assert.equal(antworten.daneben.status, 200, JSON.stringify(antworten.daneben));
  assert.equal(antworten.offen.status, 200, JSON.stringify(antworten.offen));
  assert.deepEqual(await umgebung.nummern(ANDERER_KUNDE), [{ id: antworten.daneben.numberId, status: "provisioning" }]);
  assert.deepEqual(await umgebung.nummern(KUNDE), [{ id: antworten.offen.numberId, status: "provisioning" }]);
});

const HAENGENDE_TRANSAKTIONEN = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'";

test("Lehnt Server A eine Anmeldung mit tenant_cap ab, bleibt keine Transaktion offen, und nach der Freigabe der Nummer gelingt die Anmeldung auf Server B", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await echteDatenbank(t);
  if (!umgebung) return;
  await umgebung.kundeAnlegen(KUNDE);
  await umgebung.nummerAnlegen(KUNDE, "num_anmeldung_eigen");
  const a = await umgebung.server({ laeufer: umgebung.neuerRunner() });
  const b = await umgebung.server({ laeufer: umgebung.neuerRunner() });

  assert.deepEqual(await a.anmelden(), { status: 409, error: "tenant_cap" });
  assert.deepEqual(await umgebung.alsMandant(KUNDE, HAENGENDE_TRANSAKTIONEN, []), [{ anzahl: 0 }]);

  await umgebung.alsMandant(KUNDE, "UPDATE number SET status = 'released' WHERE tenant_id = $1");
  const gelungen = await b.anmelden();
  assert.equal(gelungen.status, 200, JSON.stringify(gelungen));
});

for (const { grund, vorbereiten, abgelehnt } of [
  {
    grund: "er seine Nummer schon hat",
    vorbereiten: (db) => db.nummerAnlegen(KUNDE, "num_anmeldung_eigen"),
    abgelehnt: { status: 409, error: "tenant_cap" },
  },
  {
    grund: "Server B ihn geschlossen hat",
    vorbereiten: (db) => db.alsMandant(KUNDE, "UPDATE tenant SET status = 'closed' WHERE id = $1"),
    abgelehnt: { status: 403, error: "tenant_inactive" },
  },
]) {
  test(`Wird ein Kunde abgelehnt, weil ${grund}, ändert die Anmeldung nichts an ihm`, async (t) => {
    const db = await datenbank(t);
    await db.kundeAnlegen(KUNDE, BESTEHENDER_KUNDE);
    const a = await db.server();
    await vorbereiten(db);
    const vorher = await db.kundenzeile(KUNDE);
    const nummernVorher = await db.nummern(KUNDE);

    assert.deepEqual(await a.anmelden(), abgelehnt);
    await a.store.schreibvorgaengeAbwarten();

    assert.deepEqual(await db.kundenzeile(KUNDE), vorher);
    assert.deepEqual(await db.nummern(KUNDE), nummernVorher);
  });
}

test("Hat Server B den Kunden schon mit einem Login verknüpft, überschreibt eine Anmeldung auf Server A diese Verknüpfung nicht", async (t) => {
  const db = await datenbank(t);
  await db.kundeAnlegen(KUNDE);
  const a = await db.server();
  await db.alsMandant(KUNDE, "UPDATE tenant SET idp_subject = 'sub-von-b' WHERE id = $1");

  assert.equal((await a.anmelden()).status, 200);
  await a.store.schreibvorgaengeAbwarten();

  assert.equal((await db.kundenzeile(KUNDE)).idp_subject, "sub-von-b");
});
