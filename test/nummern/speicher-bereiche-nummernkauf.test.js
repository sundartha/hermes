import assert from "node:assert/strict";
import { test } from "node:test";

import { makeMetering } from "../../src/billing/eingang.ts";
import { makeAuditStore, makeDurableAudit } from "../../src/kundenkonto/eingang.ts";
import { classifyQueuedProvisioningJobs, speicherBereiche } from "../../src/store/eingang.js";
import { handleProvisionJob, makeMemoryQueue, makeProvisioningOrchestrator, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { legeMandantAn, makePgTestStore, nummernIn } from "../pg-helpers.js";

const JETZT_MS = Date.parse("2026-11-14T08:00:00.000Z");
const JETZT_ISO = "2026-11-14T08:00:00.000Z";
const CODE = "provision-retry:t_nk";
const TENANT = "t_nk";

async function aufbau() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT, { status: "active", firstName: "Kunde", ownerName: "Kunde Nk" });
  return { store, db, bereiche: speicherBereiche(store) };
}

async function markerVon(db) {
  const { rows } = await db.query(
    `SELECT last_seen_at, closed_at FROM outage_alert WHERE code = $1 ORDER BY first_seen_at`,
    [CODE],
  );
  return rows.map((zeile) => ({
    lastSeenAt: zeile.last_seen_at.toISOString(),
    closedAt: zeile.closed_at ? zeile.closed_at.toISOString() : null,
  }));
}

test("ausfall: beanspruchMarker laesst den offenen Marker unveraendert, wenn nicht faellig", async () => {
  const { db, bereiche } = await aufbau();
  await bereiche.ausfall.beanspruchMarker({ code: CODE, nowMs: JETZT_MS - 60_000, istFaellig: () => true });
  const offen = await bereiche.ausfall.offenerMarker({ code: CODE });
  const gesehen = [];
  const ergebnis = await bereiche.ausfall.beanspruchMarker({
    code: CODE,
    nowMs: JETZT_MS,
    istFaellig: (marker) => {
      gesehen.push(marker);
      return false;
    },
  });
  assert.equal(ergebnis, false);
  assert.deepEqual(gesehen, [offen]);
  assert.notEqual(offen.lastSeenAt, JETZT_ISO);
  assert.deepEqual(await markerVon(db), [{ lastSeenAt: offen.lastSeenAt, closedAt: null }]);
});

test("ausfall: beanspruchMarker uebergibt keinen geschlossenen Marker als offen", async () => {
  const { db, bereiche } = await aufbau();
  await bereiche.ausfall.beanspruchMarker({ code: CODE, nowMs: JETZT_MS - 60_000, istFaellig: () => true });
  await db.query(`UPDATE outage_alert SET closed_at = $2 WHERE code = $1`, [CODE, "2026-11-14T07:30:00.000Z"]);
  const gesehen = [];
  await bereiche.ausfall.beanspruchMarker({
    code: CODE,
    nowMs: JETZT_MS,
    istFaellig: (marker) => {
      gesehen.push(marker);
      return false;
    },
  });
  assert.deepEqual(gesehen, [undefined]);
});

test("ausfall: ein Wurf in der Pruefung wird zur Ablehnung, ohne eine Zeile zu schreiben", async (t) => {
  t.mock.method(console, "error", () => {});
  const { db, bereiche } = await aufbau();
  await assert.rejects(
    bereiche.ausfall.beanspruchMarker({
      code: CODE,
      nowMs: JETZT_MS,
      istFaellig: () => {
        throw new Error("kaputt");
      },
    }),
    /kaputt/,
  );
  assert.deepEqual(await markerVon(db), []);
});

test("Ein gesperrter Kunde bekommt keine Nummer: der Anstoß meldet tenant_inactive, und der Grund steht im Prüfprotokoll", async () => {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, TENANT, { status: "suspended" });
  const eintraege = [];
  const auditStore = makeAuditStore(runner);
  const auditStoreRef = {
    current: {
      record(eintrag) {
        const geschrieben = auditStore.record(eintrag);
        eintraege.push(geschrieben);
        return geschrieben;
      },
    },
  };
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ paymentEnabled: false, provisioningEnabled: false, maxNumbersPerTenant: 1 }),
    queue: makeMemoryQueue(),
    billing: {},
    metering: makeMetering({ store }),
    numberProvisioning: () => ({}),
    handleProvisionJob,
    resolveProvisionRetry,
    audit: makeDurableAudit({ audit: () => {}, auditStoreRef }),
    classifyQueuedProvisioningJobs,
  });

  const ergebnis = await orchestrator.triggerTenantProvisioning(TENANT);
  await Promise.all(eintraege);

  assert.deepEqual(ergebnis, { ok: false, fehler: "tenant_inactive" });
  assert.deepEqual(await nummernIn(db), []);
  const { rows } = await db.query("SELECT action, detail FROM audit_log");
  assert.deepEqual(rows.map((zeile) => ({ ...zeile })), [{ action: "webhook_provision_skipped", detail: `tenant=${TENANT} grund=tenant_inactive` }]);
});
