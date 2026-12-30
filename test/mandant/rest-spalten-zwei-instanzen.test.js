import { test } from "node:test";
import assert from "node:assert/strict";

import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const SPALTEN_SQL = `SELECT number_release_pending,
  cancellation_mail_pending, cancellation_mail_received_at FROM tenant WHERE id = $1`;
const EINGANG = "2026-11-18T10:00:00.000Z";

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await testdatenbankAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

async function zweiInstanzen(vorQuery, zeilenSpalten = "") {
  laufendeNummer += 1;
  const tenant = tenantIdForSubject(`sub-rest-${laufendeNummer}`);
  await gemeinsam.query(`INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'DE')`, [tenant]);
  if (zeilenSpalten) await gemeinsam.query(`UPDATE tenant SET ${zeilenSpalten} WHERE id = $1`, [tenant]);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQuery));
  return { a, b, tenant };
}

const gespeichert = async (tenantId) => (await gemeinsam.query(SPALTEN_SQL, [tenantId])).rows[0];

test("Kriterium 1+2: der Freigabe-Vermerk von A steht in der Zeile, und B liest ihn", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setContractEndCleanupPending(tenant, { numberReleasePending: true });

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.deepEqual(await b.contractEndCleanupPending(tenant), { numberReleasePending: true });
});

test("Kriterium 2: eine Instanz, die vor den Vermerken gestartet ist, liest sie aus der Zeile und setzt sie nicht auf NULL oder false zurueck", async () => {
  const { b, tenant } = await zweiInstanzen();
  await gemeinsam.query(
    `UPDATE tenant SET number_release_pending = true, cancellation_mail_pending = true,
       cancellation_mail_received_at = $2 WHERE id = $1`,
    [tenant, EINGANG],
  );

  assert.deepEqual(await b.contractEndCleanupPending(tenant), { numberReleasePending: true });

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(zeile.cancellation_mail_pending, true);
  assert.equal(new Date(zeile.cancellation_mail_received_at).toISOString(), EINGANG);
});

test("Kriterium 3: scheitert das gezielte Schreiben der Vermerke, bekommt der Aufrufer den Fehler und die Zeile bleibt unveraendert", async (t) => {
  const zustand = { kaputt: false };
  const { b, tenant } = await zweiInstanzen((text) => {
    if (zustand.kaputt && /^UPDATE tenant SET (number_release_pending|cancellation_mail_pending)/.test(text))
      throw new Error("Datenbank weg");
  });
  t.mock.method(console, "error", () => {});

  zustand.kaputt = true;
  await assert.rejects(b.setContractEndCleanupPending(tenant, { numberReleasePending: true }), /Datenbank weg/);
  zustand.kaputt = false;

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, null);
});

test("Kriterium 3: nur die gesetzten Vermerke eines Teil-Patches werden geschrieben", async () => {
  const abfragen = [];
  const { b, tenant } = await zweiInstanzen((text) => abfragen.push(text));
  abfragen.length = 0;

  await b.setContractEndCleanupPending(tenant, { workosDeletePending: true });
  await b.schreibvorgaengeAbwarten();

  const gezielt = abfragen.filter((text) => /^UPDATE tenant SET/.test(text));
  assert.equal(gezielt.length, 0, "ein Vermerk zur Login-Löschung wird nicht mehr geschrieben");
});

test("Kriterium 3: ein Aufruf ohne Patch wirft nicht und laesst die Zeile unveraendert", async () => {
  const abfragen = [];
  const { b, tenant } = await zweiInstanzen(
    (text) => abfragen.push(text),
    "number_release_pending = true, cancellation_mail_pending = true",
  );
  abfragen.length = 0;

  await b.setContractEndCleanupPending(tenant, undefined);
  await b.schreibvorgaengeAbwarten();

  assert.equal(abfragen.filter((text) => /^UPDATE tenant SET/.test(text)).length, 0);
  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(zeile.cancellation_mail_pending, true);
});

test("Kriterium 3: ein Patch ohne bekanntes Feld loest keinen Schreibzugriff auf die Mandantenzeile aus", async (t) => {
  const abfragen = [];
  const { b, tenant } = await zweiInstanzen(
    (text) => abfragen.push(text),
    "number_release_pending = true, cancellation_mail_received_at = '2026-11-18T10:00:00.000Z'",
  );
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  abfragen.length = 0;

  await b.setContractEndCleanupPending(tenant, {});
  await b.setContractEndCleanupPending(tenant, { unbekannt: true });
  await b.schreibvorgaengeAbwarten();

  assert.equal(abfragen.filter((text) => /^UPDATE tenant SET/.test(text)).length, 0);
  assert.equal(fehlerausgabe.mock.calls.length, 0);
  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(new Date(zeile.cancellation_mail_received_at).toISOString(), EINGANG);
});
