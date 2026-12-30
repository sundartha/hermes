import { test } from "node:test";
import assert from "node:assert/strict";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const TENANT = "t_sperre_lesen";
const NEUER_MANDANT = "t_sperre_lesen_neu";
const KYC_ZIEL = "card";
const KOPIE_OFFEN = "zahlung_offen";
const KOPIE_AKTIV = "aktiv";
const KOPIE_BEENDET = "beendet";
const SUSPENDIERT = "2026-01-01T00:00:00.000Z";
const EINE_MINUTE_MS = 60_000;
const SPERRE_ZEILE_SQL = `SELECT status, kyc_level, suspended_at, abo_zustand FROM tenant WHERE id = $1`;
const SPERRE_SETZEN_SQL = `UPDATE tenant SET abo_zustand = $2 WHERE id = $1`;
const SUSPENDIEREN_SQL = `UPDATE tenant SET status = 'suspended', suspended_at = $2 WHERE id = $1`;
const SPERRE_LESEN = /^SELECT status, kyc_level/;
const SPERRE_SCHREIBEN = /^UPDATE tenant SET abo_zustand = /;
const SUSPENDIERUNG_SCHREIBEN = /^UPDATE tenant SET suspended_at = /;
const SPERRE_LESEN_ZEILE = /FROM tenant WHERE id = \$1/;

function runnerFuer(db, vorQuery = () => {}, nachQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      const ergebnis = await db.query(text, params);
      await nachQuery(text);
      return ergebnis;
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await (async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  return db;
})();
let laufendeNummer = 0;

async function zweiInstanzen({ kyc = KYC_ZIEL, nachQuery } = {}, vorQuery) {
  const db = gemeinsam;
  laufendeNummer += 1;
  const tenant = `${TENANT}_${laufendeNummer}`;
  await db.query(
    `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level)
     VALUES ($1, 'active', 'Mandant Test', 'Mandant', $2)`,
    [tenant, kyc],
  );
  const runner = runnerFuer(db);
  const a = await instanz(runner);
  const b = await instanz(vorQuery || nachQuery ? runnerFuer(db, vorQuery, nachQuery) : runner);
  return { db, a, b, tenant };
}

const sperreVon = (speicher, tenantId) => speicher.mandantSperreGelesen(tenantId);
const sperreZeile = async (db, tenantId) => (await db.query(SPERRE_ZEILE_SQL, [tenantId])).rows[0];

const kopieSetzen = (speicher, tenantId, zustand) => speicher.setTenantSubscription(tenantId, { zustand });

const kopieVon = async (speicher, tenantId) => (await speicher.tenantSubscription(tenantId)).zustand;

function angehalten(muster, nummer) {
  const zustand = { gesehen: 0 };
  let freigeben;
  const halt = new Promise((weiter) => {
    freigeben = weiter;
  });
  const haken = (text) => {
    if (!muster.test(text)) return undefined;
    zustand.gesehen += 1;
    return zustand.gesehen === nummer ? halt : undefined;
  };
  return { haken, freigeben: () => freigeben() };
}

test("Kriterium 15: eine Kopie zahlung_offen, die A setzt, sieht B sofort in der Datenbank", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  assert.equal((await sperreVon(b, tenant)).aboZustand(), null, "Ausgangslage: keine Sperre");

  await kopieSetzen(a, tenant, KOPIE_OFFEN);

  assert.equal((await sperreVon(b, tenant)).aboZustand(), KOPIE_OFFEN);
  assert.equal(await kopieVon(b, tenant), KOPIE_OFFEN, "die Kopie von B zieht nach");
});

test("Kriterium 15: A sieht die eigene Kopie zahlung_offen, sobald das Schreiben zurueckkehrt", async () => {
  const { a, tenant } = await zweiInstanzen();

  await kopieSetzen(a, tenant, KOPIE_OFFEN);

  assert.equal((await sperreVon(a, tenant)).aboZustand(), KOPIE_OFFEN);
});

test("Kriterium 15: liest B die Sperre, zieht die Kopie von B Status und KYC-Stufe nach", async () => {
  const { db, b, tenant } = await zweiInstanzen();
  assert.equal(await b.tenantActiveSubscriber(tenant, KYC_ZIEL), true, "Ausgangslage: aktiver Abonnent");

  await db.query(SUSPENDIEREN_SQL, [tenant, SUSPENDIERT]);
  await sperreVon(b, tenant);

  assert.equal(await b.tenantInactive(tenant), true);
  assert.equal(await b.tenantActiveSubscriber(tenant, KYC_ZIEL), false);
});

test("Kriterium 15: B sieht die Sperre eines Mandanten, den A nach dem Start von B angelegt hat", async () => {
  const { db, b } = await zweiInstanzen();
  await db.query(
    `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, abo_zustand)
     VALUES ($1, 'active', 'Mandant Neu', 'Mandant', $2, $3)`,
    [NEUER_MANDANT, KYC_ZIEL, KOPIE_OFFEN],
  );

  assert.equal((await sperreVon(b, NEUER_MANDANT)).aboZustand(), KOPIE_OFFEN);
});

test("Kriterium 16: Kopie zahlung_offen und Suspendierung von A bleiben in der Zeile, und B liest sie", async () => {
  const { db, a, b, tenant } = await zweiInstanzen();
  await kopieSetzen(a, tenant, KOPIE_OFFEN);
  await a.setSuspendedAtIfAbsent(tenant);
  await db.query(`UPDATE tenant SET status = 'suspended' WHERE id = $1`, [tenant]);

  const vonB = await sperreVon(b, tenant);
  assert.equal(vonB.inactive(), true);
  assert.equal(vonB.aboZustand(), KOPIE_OFFEN);

  const zeile = await sperreZeile(db, tenant);
  assert.equal(zeile.status, "suspended");
  assert.equal(zeile.abo_zustand, KOPIE_OFFEN);
  assert.ok(zeile.suspended_at, "suspended_at bleibt gesetzt");
  const frisch = await sperreVon(await instanz(runnerFuer(db)), tenant);
  assert.equal(frisch.inactive(), true);
  assert.equal(frisch.aboZustand(), KOPIE_OFFEN);
});

test("Kriterium 16: die KYC-Stufe von A steht in der Zeile, und B sieht sie sofort", async () => {
  const { db, a, b, tenant } = await zweiInstanzen({ kyc: null });
  assert.equal((await sperreVon(b, tenant)).kycReached(KYC_ZIEL), false, "Ausgangslage: ohne Stufe");

  await a.setKycLevel(tenant, KYC_ZIEL);

  assert.equal((await sperreZeile(db, tenant)).kyc_level, KYC_ZIEL);
  assert.equal((await sperreVon(b, tenant)).kycReached(KYC_ZIEL), true);
  assert.equal(await b.kycReached(tenant, KYC_ZIEL), true, "B liest die KYC-Stufe von A");
});

test("sperrt B, nachdem A die Suspendierung aufgehoben hat, die B noch gelesen hatte, ist der Kunde in der Datenbank wieder gesperrt", async () => {
  const { db, a, b, tenant } = await zweiInstanzen();
  await a.setSuspendedAtIfAbsent(tenant);
  await sperreVon(b, tenant);

  await a.clearSuspendedAt(tenant);
  await b.setSuspendedAtIfAbsent(tenant);

  assert.ok((await sperreZeile(db, tenant)).suspended_at, "suspended_at ist gesetzt");
  assert.ok(await a.tenantSuspendedAt(tenant), "auch A liest die neue Sperre");
});

test("hat A nach dem Start von B gesperrt, behaelt die Sperre den Zeitpunkt von A, wenn B sie spaeter noch einmal setzt", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(SUSPENDIERT) });
  const { db, a, b, tenant } = await zweiInstanzen();
  await a.setSuspendedAtIfAbsent(tenant);
  t.mock.timers.tick(EINE_MINUTE_MS);

  await b.setSuspendedAtIfAbsent(tenant);

  assert.equal((await sperreZeile(db, tenant)).suspended_at, SUSPENDIERT);
});

test("Kriterium 17: setzt A die Kopie wieder auf aktiv, sieht B, dieselbe Instanz, das sofort", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await kopieSetzen(a, tenant, KOPIE_OFFEN);
  assert.equal((await sperreVon(b, tenant)).aboZustand(), KOPIE_OFFEN);

  await kopieSetzen(a, tenant, KOPIE_AKTIV);

  assert.equal((await sperreVon(b, tenant)).aboZustand(), KOPIE_AKTIV);
  assert.equal(await kopieVon(b, tenant), KOPIE_AKTIV, "die Kopie von B zieht nach");
});

test("Kriterium 17: nach zwei eigenen Schreiben liest B den neueren Wert, danach zieht die Kopie wieder aus der Datenbank nach", async () => {
  const zweites = angehalten(SPERRE_SCHREIBEN, 2);
  const { db, b, tenant } = await zweiInstanzen(undefined, zweites.haken);

  const erst = kopieSetzen(b, tenant, KOPIE_OFFEN);
  const dann = kopieSetzen(b, tenant, KOPIE_AKTIV);
  await erst;
  zweites.freigeben();
  await dann;

  assert.equal((await sperreVon(b, tenant)).aboZustand(), KOPIE_AKTIV);
  assert.equal(await kopieVon(b, tenant), KOPIE_AKTIV);

  await db.query(SPERRE_SETZEN_SQL, [tenant, KOPIE_BEENDET]);
  await sperreVon(b, tenant);
  assert.equal(await kopieVon(b, tenant), KOPIE_BEENDET);
});

test("Kriterium 17: ein spaet ankommendes aelteres Lesen setzt die Kopie von B nicht zurueck", async () => {
  const erstesLesen = angehalten(SPERRE_LESEN, 1);
  const { a, b, tenant } = await zweiInstanzen({ nachQuery: erstesLesen.haken });

  const alt = sperreVon(b, tenant);
  await kopieSetzen(a, tenant, KOPIE_OFFEN);
  assert.equal((await sperreVon(b, tenant)).aboZustand(), KOPIE_OFFEN);
  erstesLesen.freigeben();
  await alt;

  assert.equal(await kopieVon(b, tenant), KOPIE_OFFEN);
});

test("Kriterium 18: sind die Sperr-Spalten nicht lesbar, wirft das Lesen statt zu erlauben", async () => {
  let lesenKaputt = false;
  const { b, tenant } = await zweiInstanzen(undefined, (text) => {
    if (lesenKaputt && SPERRE_LESEN_ZEILE.test(text)) throw new Error("Datenbank weg");
  });

  lesenKaputt = true;
  await assert.rejects(sperreVon(b, tenant), /Datenbank weg/);
  lesenKaputt = false;

  assert.equal((await sperreVon(b, tenant)).aboZustand(), null, "wieder lesbar");
});

test("Kriterium 18: einen Mandanten, den die Datenbank nicht kennt, liest B als gesperrt und ohne KYC-Stufe", async () => {
  const { db, b, tenant } = await zweiInstanzen();
  await db.query(`DELETE FROM tenant WHERE id = $1`, [tenant]);

  const sperre = await sperreVon(b, tenant);

  assert.equal(sperre.inactive(), true);
  assert.equal(sperre.kycReached(KYC_ZIEL), false);
  assert.equal(sperre.activeSubscriber(KYC_ZIEL), false);
});

test("Kriterium 16: eine gescheiterte Kopie zahlung_offen steht weder in der Datenbank noch in der Kopie von B", async () => {
  let schreibenKaputt = false;
  const { b, tenant } = await zweiInstanzen(undefined, (text) => {
    if (schreibenKaputt && SPERRE_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
  });
  await sperreVon(b, tenant);

  schreibenKaputt = true;
  await assert.rejects(kopieSetzen(b, tenant, KOPIE_OFFEN), /Datenbank weg/);
  schreibenKaputt = false;

  assert.equal((await sperreVon(b, tenant)).aboZustand(), null);
  assert.equal(await kopieVon(b, tenant), null);
});

test("Kriterium 16: eine gescheiterte Suspendierung liest B nicht als Sperre und schreibt sie beim naechsten Setzen erneut", async () => {
  let schreibenKaputt = false;
  const { db, b, tenant } = await zweiInstanzen(undefined, (text) => {
    if (schreibenKaputt && SUSPENDIERUNG_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
  });

  schreibenKaputt = true;
  await assert.rejects(b.setSuspendedAtIfAbsent(tenant));
  schreibenKaputt = false;
  assert.equal(await b.tenantSuspendedAt(tenant), null, "B liest keine Sperre, die nicht in der Datenbank steht");
  await b.setSuspendedAtIfAbsent(tenant);

  assert.ok((await sperreZeile(db, tenant)).suspended_at, "suspended_at steht in der Datenbank");
});
