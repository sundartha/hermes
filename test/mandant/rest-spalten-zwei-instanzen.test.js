import { test } from "node:test";
import assert from "node:assert/strict";

import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const SPALTEN_SQL = `SELECT number_release_pending,
  cancellation_mail_pending, cancellation_mail_received_at FROM tenant WHERE id = $1`;
const EINGANG = "2026-11-18T10:00:00.000Z";

const runnerFuer = (db) => ({ withClient: (arbeit) => arbeit(db) });

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await testdatenbankAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

async function zweiInstanzen() {
  laufendeNummer += 1;
  const tenant = tenantIdForSubject(`sub-rest-${laufendeNummer}`);
  await gemeinsam.query(`INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'DE')`, [tenant]);
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  return { a, b, tenant };
}

const gespeichert = async (tenantId) => (await gemeinsam.query(SPALTEN_SQL, [tenantId])).rows[0];
const freigabeOffen = async (speicher, tenantId) => (await speicher.tenantsPendingContractEndCleanup()).some(({ id }) => id === tenantId);

test("Kriterium 1+2: der Freigabe-Vermerk von A steht in der Zeile, und B liest ihn", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setContractEndCleanupPending(tenant, { numberReleasePending: true });

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(await freigabeOffen(b, tenant), true, "B führt den Kunden unter den offenen Nummern-Freigaben");
});

test("Kriterium 2: eine Instanz, die vor den Vermerken gestartet ist, liest sie aus der Zeile und setzt sie nicht auf NULL oder false zurueck", async () => {
  const { b, tenant } = await zweiInstanzen();
  await gemeinsam.query(
    `UPDATE tenant SET number_release_pending = true, cancellation_mail_pending = true,
       cancellation_mail_received_at = $2 WHERE id = $1`,
    [tenant, EINGANG],
  );

  assert.equal(await freigabeOffen(b, tenant), true, "B führt den Kunden unter den offenen Nummern-Freigaben");

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(zeile.cancellation_mail_pending, true);
  assert.equal(new Date(zeile.cancellation_mail_received_at).toISOString(), EINGANG);
});

test("Kriterium 3: scheitert das gezielte Schreiben der Vermerke, bekommt der Aufrufer den Fehler und die Zeile bleibt unveraendert", async (t) => {
  const { b, tenant } = await zweiInstanzen();
  t.mock.method(console, "error", () => {});
  const stoerung = await stoereDatenbank(t, (text) => gemeinsam.query(text), { tabelle: "tenant", bei: "UPDATE", wenn: `NEW.id = '${tenant}'` });

  await assert.rejects(b.setContractEndCleanupPending(tenant, { numberReleasePending: true }), { message: stoerung.meldung });

  await stoerung.beheben();

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, null);
});

test("Kriterium 3: ein Aufruf ohne Vermerk oder nur mit einem unbekannten laesst die Zeile unveraendert", async () => {
  const { b, tenant } = await zweiInstanzen();
  await gemeinsam.query(
    `UPDATE tenant SET number_release_pending = true, cancellation_mail_pending = true,
       cancellation_mail_received_at = $2 WHERE id = $1`,
    [tenant, EINGANG],
  );

  await b.setContractEndCleanupPending(tenant, undefined);
  await b.setContractEndCleanupPending(tenant, {});
  await b.setContractEndCleanupPending(tenant, { unbekannt: true });
  await b.schreibvorgaengeAbwarten();

  const zeile = await gespeichert(tenant);
  assert.equal(zeile.number_release_pending, true);
  assert.equal(zeile.cancellation_mail_pending, true);
  assert.equal(new Date(zeile.cancellation_mail_received_at).toISOString(), EINGANG);
});
