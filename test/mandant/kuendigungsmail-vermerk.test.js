import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgTestStore } from "../pg-helpers.js";

const TENANT = "t_vermerk";
const ANDERER = "t_vermerk_anderer";
const UNBEKANNT = "t_unbekannt";
const EINGANG = "2026-08-14T10:00:00.000Z";
const SPAETERER_EINGANG = "2026-08-15T10:00:00.000Z";
const OHNE_VERMERK = { pending: false, receivedAt: null, sprache: null };

async function speicherMitKunden() {
  const { store, runner } = await makePgTestStore();
  await runner.withClient((c) =>
    c.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', 'sub-123'), ($2, 'active', NULL)", [TENANT, ANDERER]),
  );
  await store.init();
  return store;
}

async function vermerk(store, tenantId = TENANT) {
  const { pending, receivedAt, sprache } = await store.cancellationMailPending(tenantId);
  return { pending, receivedAt: receivedAt && new Date(receivedAt).toISOString(), sprache };
}

test("Anmeldekonto zum Kunden: der gespeicherte Wert, ohne Konto und bei unbekanntem Kunden null", async () => {
  const store = await speicherMitKunden();
  assert.equal(store.tenantIdpSubject(TENANT), "sub-123");
  assert.equal(store.tenantIdpSubject(ANDERER), null);
  assert.equal(store.tenantIdpSubject(UNBEKANNT), null);
});

test("Vermerk zur Kündigungsmail: eine Teiländerung lässt die übrigen Angaben stehen, für einen unbekannten Kunden geht er nicht still verloren", async () => {
  const store = await speicherMitKunden();
  await assert.rejects(store.setCancellationMailPending(UNBEKANNT, { pending: true }), /Mandant nicht in der Datenbank/);

  await store.setCancellationMailPending(TENANT, { pending: true, receivedAt: EINGANG });
  assert.deepEqual(await vermerk(store), { pending: true, receivedAt: EINGANG, sprache: null });

  await store.setCancellationMailPending(TENANT, { pending: false });
  assert.deepEqual(await vermerk(store), { pending: false, receivedAt: EINGANG, sprache: null }, "der Eingang bleibt");

  await store.setCancellationMailPending(TENANT, { receivedAt: SPAETERER_EINGANG });
  assert.deepEqual(await vermerk(store), { pending: false, receivedAt: SPAETERER_EINGANG, sprache: null }, "erledigt bleibt erledigt");

  await store.setCancellationMailPending(TENANT);
  assert.deepEqual(await vermerk(store), { pending: false, receivedAt: SPAETERER_EINGANG, sprache: null });
});

test("Vermerk zur Kündigungsmail: ohne Eintrag leer, die Sprache gilt bis zum Versand und verfällt danach", async () => {
  const store = await speicherMitKunden();
  assert.deepEqual(await vermerk(store, UNBEKANNT), OHNE_VERMERK);
  assert.deepEqual(await vermerk(store), OHNE_VERMERK);

  for (const sprache of ["de", "en"]) {
    await store.setCancellationMailPending(TENANT, { pending: true, receivedAt: EINGANG, sprache });
    assert.deepEqual(await vermerk(store), { pending: true, receivedAt: EINGANG, sprache });
  }

  await store.setCancellationMailPending(TENANT, { pending: false });
  assert.deepEqual(await vermerk(store), { pending: false, receivedAt: EINGANG, sprache: null });
});

test("Offene Kündigungsmails: nur Kunden, deren Bestätigung noch aussteht", async () => {
  const store = await speicherMitKunden();
  assert.deepEqual(await store.tenantsPendingCancellationMail(), []);

  await store.setCancellationMailPending(TENANT, { pending: true });
  assert.deepEqual((await store.tenantsPendingCancellationMail()).map(({ id }) => id), [TENANT]);

  await store.setCancellationMailPending(TENANT, { pending: false });
  assert.deepEqual(await store.tenantsPendingCancellationMail(), []);
});
