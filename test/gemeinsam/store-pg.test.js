import { test } from "node:test";
import assert from "node:assert/strict";
import { neuePglite } from "../pglite-helfer.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { seedDefaults } from "../../src/db/migrate.js";
import { config } from "../../src/config.ts";
import { defaultSettings, demoCalendar } from "../../src/store.js";
import { PROVIDER, GLOBAL_CAP_REASON } from "../../src/begriffe/nummern-vergabe.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import {
  transitionNumber,
  registerTenant,
  requestNumber,
} from "../../src/store/state-ops.js";
import { bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";
import { PRICES, tokensOf } from "../_prices.js";

async function profilMandanten(db) {
  const { rows } = await db.query(`SELECT tenant_id FROM profile ORDER BY tenant_id`);
  return rows.map((zeile) => zeile.tenant_id);
}

async function reopen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

test("frischer pg-Zustand == frischer json-Zustand (Defaults)", async () => {
  const { store, db } = await makePgTestStore();
  const s = store.load();
  const kunde = await store.kunde(BOOTSTRAP_TENANT_ID);
  assert.deepEqual(kunde.settings, defaultSettings());
  assert.equal(s.calls.length, 0);
  assert.equal(s.actionItems, undefined);
  assert.equal(s.notifications, undefined);
  assert.deepEqual(await profilMandanten(db), []);
  assert.deepEqual(await store.usageOf(BOOTSTRAP_TENANT_ID), {
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    costMicroCentsRem: 0,
    costCorrectionMicroCentsRem: 0,
    ttsCharacters: 0,
    calls: 0,
    spendMonthKey: null,
    spendMonthCostCents: 0,
    budgetPeriodBaselineCents: 0,
  });
  assert.deepEqual(await store.getCalendar(BOOTSTRAP_TENANT_ID), demoCalendar());
});

test("createCall + leseCall: Shape inkl. streamToken, leeres transcript/actionItemIds", async () => {
  const { store } = await makePgTestStore();
  const call = store.createCall({
    direction: "outbound",
    from: "+49111",
    to: "+49222",
    goal: "Test",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  assert.match(call.id, /^call_/);
  assert.equal(typeof call.streamToken, "string");
  assert.equal(call.streamToken.length, 32);
  assert.equal(call.status, "active");
  assert.deepEqual(call.transcript, []);
  assert.deepEqual(call.actionItemIds, []);
  await store.persistCall(call.id);
  assert.equal((await store.usageOf(BOOTSTRAP_TENANT_ID)).calls, 1, "der angelegte Anruf zaehlt im Verbrauch des Kunden");
  assert.equal((await store.leseCall(call.id)).id, call.id);
});

test("createCall persistiert ueber Re-Hydrierung (inkl. usage.calls)", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({
    direction: "inbound",
    from: "+49333",
    to: "+49444",
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  await store.persistCall(call.id);
  await store.save();
  const reopened = await reopen(db);
  const got = await reopened.leseCall(call.id);
  assert.ok(got, "Call ueberlebt die Re-Hydrierung");
  assert.equal(got.streamToken, call.streamToken);
  assert.equal(got.direction, "inbound");
  assert.equal((await reopened.usageOf(BOOTSTRAP_TENANT_ID)).calls, 1);
});

test("createCall: provider ueberlebt die Re-Hydrierung (call.provider, P6a)", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({
    direction: "inbound",
    from: "+49333",
    to: "+49444",
    provider: PROVIDER.TELNYX,
    tenantId: BOOTSTRAP_TENANT_ID,
  });
  await store.persistCall(call.id);
  await store.save();
  const reopened = await reopen(db);
  assert.equal((await reopened.leseCall(call.id)).provider, PROVIDER.TELNYX);
});

test("addTranscript rekonstruiert transcript[] in Reihenfolge", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  store.addTranscript(call.id, "agent", "erste");
  store.addTranscript(call.id, "caller", "zweite");
  await store.save();
  const reopened = await reopen(db);
  const got = await reopened.leseCall(call.id);
  assert.deepEqual(
    got.transcript.map((t) => [t.role, t.text]),
    [
      ["agent", "erste"],
      ["caller", "zweite"],
    ],
  );
});

test("addActionItem haengt id an call.actionItemIds + persistiert", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  const { item } = await store.addActionItem(call.id, "Rueckruf", "todo");
  assert.deepEqual((await store.callActionItems(call.id)).map((punkt) => punkt.id), [item.id]);
  await store.save();
  const reopened = await reopen(db);
  assert.deepEqual((await reopened.leseCall(call.id)).actionItemIds, [item.id]);
  assert.equal((await reopened.callActionItems(call.id))[0].id, item.id);
});

test("toggleActionItem kippt done und persistiert", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  const { item } = await store.addActionItem(call.id, "x");
  assert.equal(item.done, false);
  assert.equal((await store.toggleActionItem(BOOTSTRAP_TENANT_ID, item.id)).done, true);
  const reopened = await reopen(db);
  assert.equal((await reopened.callActionItems(call.id))[0].done, true);
});

test("markAnswered + endCallRecord: Statusuebergaenge + Idempotenz", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  assert.equal((await store.markAnswered(call.id)).answeredAt !== null, true);
  const firstAnswered = (await store.leseCall(call.id)).answeredAt;
  await store.markAnswered(call.id);
  assert.equal((await store.leseCall(call.id)).answeredAt, firstAnswered);
  await store.endCallRecord(call.id, "completed");
  assert.equal((await store.leseCall(call.id)).status, "completed");
  await store.endCallRecord(call.id, "failed");
  assert.equal((await store.leseCall(call.id)).status, "completed");
  await store.save();
  const reopened = await reopen(db);
  assert.equal((await reopened.leseCall(call.id)).status, "completed");
  assert.ok((await reopened.leseCall(call.id)).endedAt);
});

test("countOutboundCallsSince mit und ohne requestedBy", async () => {
  const { store } = await makePgTestStore();
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const t = BOOTSTRAP_TENANT_ID;
  const a = store.createCall({ direction: "outbound", from: "+49", to: "+49", requestedBy: "a@x", tenantId: t });
  await store.persistCall(a.id);
  const b = store.createCall({ direction: "outbound", from: "+49", to: "+49", requestedBy: "b@x", tenantId: t });
  await store.persistCall(b.id);
  const c = store.createCall({ direction: "inbound", from: "+49", to: "+49", tenantId: t });
  await store.persistCall(c.id);
  assert.equal(await store.countOutboundCallsSince(since, { tenantId: t }), 2);
  assert.equal(await store.countOutboundCallsSince(since, { tenantId: t, requestedBy: "a@x" }), 1);
});

test("trackUsage Kostenformel", async () => {
  const { store } = await makePgTestStore();
  await store.trackUsage(BOOTSTRAP_TENANT_ID, tokensOf(1_000_000, 1_000_000), PRICES);
  const usage = await store.usageOf(BOOTSTRAP_TENANT_ID);
  assert.equal(usage.inputTokens, 1_000_000);
  assert.equal(usage.outputTokens, 1_000_000);
  assert.equal(usage.costCents, 558);
  assert.equal(usage.costMicroCentsRem, 0);
});

test("getCalendar sortiert + addCalendarEvent + findConflict (tenantId-Signatur, I2)", async () => {
  const { store, db } = await makePgTestStore();
  await store.addCalendarEvent({
    tenantId: BOOTSTRAP_TENANT_ID,
    title: "Termin",
    startIso: "2030-01-01T10:00:00.000Z",
    endIso: "2030-01-01T11:00:00.000Z",
  });
  const cal = await store.getCalendar(BOOTSTRAP_TENANT_ID);
  for (let i = 1; i < cal.length; i++) assert.ok(cal[i - 1].start <= cal[i].start);
  assert.ok(
    await store.findConflict(BOOTSTRAP_TENANT_ID, "2030-01-01T10:30:00.000Z", "2030-01-01T10:45:00.000Z"),
  );
  assert.equal(
    await store.findConflict(BOOTSTRAP_TENANT_ID, "2030-01-01T12:00:00.000Z", "2030-01-01T13:00:00.000Z"),
    null,
  );
  await store.save();
  const reopened = await reopen(db);
  assert.ok(
    await reopened.findConflict(BOOTSTRAP_TENANT_ID, "2030-01-01T10:30:00.000Z", "2030-01-01T10:45:00.000Z"),
  );
});

test("addNotification kappt auf 50 (neueste zuerst)", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  for (let i = 0; i < 55; i++) await store.addNotification(`t${i}`, `b${i}`, call.id);
  const reopened = await reopen(db);
  const { notifications } = await reopened.exportTenantDataGelesen(BOOTSTRAP_TENANT_ID);
  assert.equal(notifications.length, 50);
  assert.equal(notifications[0].title, "t54");
});

test("updateSettings Whitelist (unbekannte Keys/Typen ignoriert) + persistiert (tenantId-Signatur, I2)", async () => {
  const { store, db } = await makePgTestStore();
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, {
    agentName: "Neu",
    allowBooking: false,
    fremd: "x",
    allowCalendar: "kein-bool",
  });
  assert.deepEqual(changed.sort(), ["agentName", "allowBooking"]);
  const { settings } = await store.kunde(BOOTSTRAP_TENANT_ID);
  assert.equal(settings.agentName, "Neu");
  assert.equal(settings.allowBooking, false);
  assert.equal("fremd" in settings, false);
  await store.save();
  const reopened = await reopen(db);
  const nachReopen = (await reopened.kunde(BOOTSTRAP_TENANT_ID)).settings;
  assert.equal(nachReopen.agentName, "Neu");
  assert.equal(nachReopen.allowBooking, false);
});

test("Profile: resolveProfile Owner/Default + setProfile/deleteProfile, Profilzeilen in der Datenbank", async () => {
  const { store, db } = await makePgTestStore();
  assert.equal((await store.resolveProfile(BOOTSTRAP_TENANT_ID)).allowCalendar, true);
  assert.equal((await store.resolveProfile("unbekannt@x")).allowCalendar, false);
  await store.setProfile("a@x", { unrestricted: true, maxCallsPerHour: 6, fremd: 1 });
  assert.equal((await store.resolveProfile("a@x")).unrestricted, true);
  assert.equal((await store.resolveProfile("a@x")).maxCallsPerHour, 6);
  assert.deepEqual(await profilMandanten(db), ["a@x"]);
  await store.save();
  const reopened = await reopen(db);
  assert.equal((await reopened.resolveProfile("a@x")).unrestricted, true);
  assert.equal(await store.deleteProfile("a@x"), true);
  assert.equal(await store.deleteProfile("a@x"), false);
  await store.save();
  assert.deepEqual(await profilMandanten(db), []);
});

test("pruneOldData: Keep-Praedikate (aktiver Anruf und frisches Item bleiben, Altes und Beendetes weg)", async () => {
  const { store, db } = await makePgTestStore();
  const old = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
  const active = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  const doneOld = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.setCallEndedAt(doneOld.id, "completed", old);
  await store.persistCall(doneOld.id);
  const { item: openItem } = await store.addActionItem(doneOld.id, "offen");
  const { item: doneItem } = await store.addActionItem(doneOld.id, "erledigt");
  await store.toggleActionItem(BOOTSTRAP_TENANT_ID, doneItem.id);
  await db.query("UPDATE action_item SET created_at = $1 WHERE id = $2", [old, doneItem.id]);
  await db.query("INSERT INTO notification (id, tenant_id, title, body, call_id, at) VALUES ('nt_alt', $1, 'alt', '', NULL, $2)", [
    BOOTSTRAP_TENANT_ID,
    old,
  ]);

  const removed = await store.pruneOldData(30);
  assert.deepEqual(removed, {
    calls: 1,
    notifications: 1,
    actionItems: 1,
    diagnosticTranscripts: 0,
    resultEvidence: 0,
  });
  assert.ok(await store.leseCall(active.id), "aktiver Call bleibt");
  assert.equal(await store.leseCall(doneOld.id), null, "alter beendeter Call weg");
  assert.deepEqual(
    (await db.query("SELECT id FROM action_item ORDER BY seq")).rows.map((a) => a.id),
    [openItem.id],
    "frisches Item bleibt",
  );
  await store.save();
  const reopened = await reopen(db);
  assert.ok(!await reopened.leseCall(doneOld.id), "Loeschung persistiert (samt Transkript per Cascade)");
});

test("pruneOldData() ohne Argument nutzt config.privacy.retentionDays (Produktions-Caller server.js:583)", async () => {
  const { store } = await makePgTestStore();
  config.privacy.retentionDays = 30;
  const old = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
  const doneOld = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(doneOld.id);
  await store.setCallEndedAt(doneOld.id, "completed", old);
  const freshDone = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(freshDone.id);
  await store.endCallRecord(freshDone.id, "completed");
  await store.save();

  const removed = await store.pruneOldData();
  assert.equal(removed.calls, 1, "alter beendeter Call wird ueber den Default-Pfad geprunt");
  assert.equal(await store.leseCall(doneOld.id), null, "alter beendeter Call weg");
  assert.ok(await store.leseCall(freshDone.id), "frischer beendeter Call bleibt");
});

test("Anbieter-Kennung in der Zeile und bestaetigte Schreiber ueberleben save und Re-Hydrierung", async () => {
  const { store, db } = await makePgTestStore();
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.save();
  await store.persistCall(call.id);
  await db.query("UPDATE call SET twilio_sid = $2 WHERE id = $1", [call.id, "CA-test-sid"]);
  await store.recordProviderCallResult(call.id, { summary: "Gespraech zusammengefasst", objectiveAchieved: true });
  await store.recordFailureReason(call.id, "no-answer");
  store.save();
  await store.save();
  const reopened = await reopen(db);
  const got = await reopened.leseCall(call.id);
  assert.equal(got.twilioSid, "CA-test-sid");
  assert.equal(got.summary, "Gespraech zusammengefasst");
  assert.equal(got.objectiveAchieved, true);
  assert.equal(got.failureReason, "no-answer");
  assert.equal((await reopened.leseCall("CA-test-sid")).id, call.id);
});

test("Re-init ist idempotent: keine Default-Duplikate (Kalender bleibt 3)", async () => {
  const db = await neuePglite();
  await reopen(db);
  const second = await reopen(db);
  assert.equal((await second.getCalendar(BOOTSTRAP_TENANT_ID)).length, demoCalendar().length);
});

test("numberRecordByE164: number ueberlebt Re-Hydrierung, unbekannte To -> null", async () => {
  const { db } = await makePgTestStore();
  const seededE164 = "+15005550006";
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider) VALUES ($1, $2, $1, 'telnyx')`,
    [seededE164, BOOTSTRAP_TENANT_ID],
  );
  const reopened = await reopen(db);
  assert.equal((await reopened.numberRecordByE164(seededE164))?.tenantId ?? null, BOOTSTRAP_TENANT_ID);
  assert.equal(
    (await reopened.numberRecordByE164("+490000"))?.tenantId ?? null,
    null,
    "unbekannte Nummer -> null (kein Default-Tenant)",
  );
});

test("number-Lifecycle (status/provider_number_id/e164=null) ueberlebt Flush+Re-Hydrierung; nur active routet", async () => {
  {
    const { store, db } = await makePgTestStore();
    const s = store.load();
    s.numbers.push({
      id: "num_req",
      e164: null,
      tenantId: BOOTSTRAP_TENANT_ID,
      provider: PROVIDER.TELNYX,
      status: "provisioning",
      providerNumberId: null,
    });
    s.numbers.push({
      id: "num_act",
      e164: "+4915700000001",
      tenantId: BOOTSTRAP_TENANT_ID,
      provider: PROVIDER.TELNYX,
      status: "active",
      providerNumberId: "ext_1",
      paymentIntentId: "pi_test_1",
    });
    await store.save();

    const r1 = await reopen(db);
    const nums = r1.load().numbers;
    const req = nums.find((n) => n.id === "num_req");
    const act = nums.find((n) => n.id === "num_act");
    assert.equal(req.status, "provisioning");
    assert.equal(req.e164, null, "provisioning: e164 bleibt null (kein Kauf)");
    assert.equal(req.paymentIntentId, null, "provisioning ohne PI -> null (kein undefined-Drift)");
    assert.equal(act.status, "active");
    assert.equal(act.providerNumberId, "ext_1", "provider_number_id ueberlebt");
    assert.equal(act.paymentIntentId, "pi_test_1", "payment_intent_id ueberlebt Flush+Hydrate");
    assert.equal((await r1.numberRecordByE164("+4915700000001"))?.tenantId ?? null, BOOTSTRAP_TENANT_ID, "active routet");

    transitionNumber({ ...r1.load(), platformNumberUse: await r1.plattformBindungenLesen() }, "num_act", NUMBER_STATUS.RELEASED);
    await r1.save();
    const r2 = await reopen(db);
    assert.equal(r2.load().numbers.find((n) => n.id === "num_act").status, "released");
    assert.equal(
      (await r2.numberRecordByE164("+4915700000001"))?.tenantId ?? null,
      null,
      "released -> fail-closed, kein Routing",
    );
  }
});

test("numberProvisionSkipReason/-At ueberleben store.save() + Re-Hydrierung (Fix B, pg)", async () => {
  const { store, runner } = await makePgTestStore();
  const s = store.load();
  registerTenant(s, "t_cap_skip", {});
  const r = requestNumber(s, {
    tenantId: "t_cap_skip",
    maxNumbers: 0,
    maxNumbersPerTenant: 1,
  });
  assert.equal(r.fehler, GLOBAL_CAP_REASON);
  await store.save();

  const store2 = makePgStore(runner);
  await store2.init();
  const tenant = store2.load().tenants.find((t) => t.id === "t_cap_skip");
  assert.equal(
    tenant.numberProvisionSkipReason,
    GLOBAL_CAP_REASON,
    "Skip-Grund persistiert (flushTenants + rowToTenant)",
  );
  assert.ok(tenant.numberProvisionSkipAt, "Zeitstempel persistiert");
});

test("provisioning_job ueberlebt Flush+Re-Hydrierung; ein erledigter Auftrag persistiert (P6b2)", async () => {
  const { store, db } = await makePgTestStore();
  const s = store.load();
  s.numbers.push({
    id: "num_job1",
    e164: null,
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: PROVIDER.TELNYX,
    status: "provisioning",
    providerNumberId: null,
  });
  const job = {
    id: "job_p6b2",
    numberId: "num_job1",
    tenantId: BOOTSTRAP_TENANT_ID,
    kind: "provision_number",
    status: PROVISIONING_JOB_STATUS.QUEUED,
    idempotencyKey: "provision_num_job1",
    attempts: 0,
    lastError: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  s.provisioningJobs.push(job);
  await store.save();

  const r1 = await reopen(db);
  const persisted = r1.load().provisioningJobs.find((j) => j.id === job.id);
  assert.ok(persisted, "Job ueberlebt Re-Hydrierung");
  assert.equal(persisted.status, PROVISIONING_JOB_STATUS.QUEUED);
  assert.equal(persisted.idempotencyKey, "provision_num_job1");
  assert.equal(persisted.numberId, "num_job1");
  assert.equal(persisted.kind, "provision_number");
  assert.equal(persisted.attempts, 0);
  assert.equal(persisted.lastError, null, "ohne Fehler -> null (kein undefined-Drift)");

  Object.assign(r1.load().provisioningJobs.find((j) => j.id === job.id), { status: PROVISIONING_JOB_STATUS.DONE, attempts: 1 });
  await r1.save();
  const r2 = await reopen(db);
  const after = r2.load().provisioningJobs.find((j) => j.id === job.id);
  assert.equal(after.status, PROVISIONING_JOB_STATUS.DONE, "Endstatus persistiert");
  assert.equal(after.attempts, 1, "attempts hochgezaehlt + persistiert");
});

test("purgeTranscript loescht NUR die Segmente des Ziel-Calls; Summary + anderer Call bleiben (#7)", async () => {
  const { store, db } = await makePgTestStore();
  const c1 = store.createCall({ direction: "outbound", from: "+49", to: "+49", goal: "Ziel 1", tenantId: BOOTSTRAP_TENANT_ID });
  const c2 = store.createCall({ direction: "outbound", from: "+49", to: "+49", goal: "Ziel 2", tenantId: BOOTSTRAP_TENANT_ID });
  store.addTranscript(c1.id, "agent", "Hallo");
  store.addTranscript(c1.id, "caller", "Geheim");
  store.addTranscript(c2.id, "caller", "Bleibt");
  await store.persistCall(c1.id);
  await store.recordProviderCallResult(c1.id, { summary: "Zusammenfassung 1", objectiveAchieved: true });
  await store.save();

  const r1 = await reopen(db);
  assert.equal((await r1.leseCall(c1.id)).transcript.length, 2);
  assert.equal((await r1.leseCall(c2.id)).transcript.length, 1);

  r1.purgeTranscript(c1.id);
  await r1.save();
  const r2 = await reopen(db);

  const segCount = async (callId) =>
    Number(
      (await db.query(`SELECT count(*) AS n FROM transcript_segment WHERE call_id=$1`, [callId]))
        .rows[0].n,
    );
  assert.equal(await segCount(c1.id), 0, "Ziel-Call: Segmente in der DB geloescht");
  assert.equal(
    await segCount(c2.id),
    1,
    "anderer Call: Segmente unberuehrt (Cross-Call-Dichtheit)",
  );
  assert.deepEqual(
    (await r2.leseCall(c1.id)).transcript,
    [],
    "Spiegel: Ziel-Transkript leer nach Re-Hydrierung",
  );
  assert.equal(
    (await r2.leseCall(c1.id)).summary,
    "Zusammenfassung 1",
    "Summary-Spalte ueberlebt den Purge",
  );
  assert.equal((await r2.leseCall(c2.id)).transcript.length, 1, "anderer Call: Transkript bleibt");
});

const nutzungsereignisZeile = async (db, id) =>
  (await db.query("SELECT * FROM usage_event WHERE id = $1", [id])).rows[0];

test("usage_event steht nach dem Buchen in der Tabelle (P6b3)", async () => {
  const { store, db, runner } = await makePgTestStore();
  const ev = { id: "ue_pg_monat" };
  const voiceEv = { id: "ue_pg_minute" };
  await store.recordUsageEventBestaetigt({
    id: ev.id,
    tenantId: BOOTSTRAP_TENANT_ID,
    callId: null,
    numberId: "num_pg",
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: 500,
  });
  await store.recordUsageEventBestaetigt({
    id: voiceEv.id,
    tenantId: BOOTSTRAP_TENANT_ID,
    callId: null,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: 10,
  });
  await bisDatenbankRuhig(runner);

  const persisted = await nutzungsereignisZeile(db, ev.id);
  assert.ok(persisted, "usage_event steht in der Tabelle");
  assert.equal(persisted.kind, USAGE_EVENT_KIND.NUMBER_MONTH);
  assert.equal(persisted.call_id, null, "number_month ohne Call -> null (kein undefined-Drift)");
  assert.equal(persisted.number_id, "num_pg", "numberId steht in der Tabelle");
  assert.equal(Number(persisted.quantity), 1);
  assert.equal(Number(persisted.cost_cents), 500);
  assert.equal(persisted.stripe_meter_sent, false, "frisch ungesendet");
  assert.equal(
    (await nutzungsereignisZeile(db, voiceEv.id)).number_id,
    null,
    "Event ohne Nummer -> null (kein undefined-Drift)",
  );
});

test("KV-P6-5 (pg): cost_micro_cents steht in der Tabelle; NULL bei fehlendem Wert; BIGINT traegt einen Betrag jenseits des INT4-Bereichs", async () => {
  const { store, db, runner } = await makePgTestStore();
  const GROSS_BETRAG = 3_000_000_000;
  const mitMicro = { id: "ue_pg_mit_micro" };
  const ohneMicro = { id: "ue_pg_ohne_micro" };
  await store.recordUsageEventBestaetigt({
    id: mitMicro.id,
    tenantId: BOOTSTRAP_TENANT_ID,
    kind: USAGE_EVENT_KIND.AI_TOKEN,
    quantity: 10,
    costCents: 0,
    costMicroCents: GROSS_BETRAG,
  });
  await store.recordUsageEventBestaetigt({
    id: ohneMicro.id,
    tenantId: BOOTSTRAP_TENANT_ID,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: 10,
  });
  await bisDatenbankRuhig(runner);

  const persistedMicro = await nutzungsereignisZeile(db, mitMicro.id);
  const persistedOhne = await nutzungsereignisZeile(db, ohneMicro.id);
  assert.equal(Number(persistedMicro.cost_micro_cents), GROSS_BETRAG, "BIGINT ueberlebt einen Betrag jenseits INT4");
  assert.equal(persistedOhne.cost_micro_cents, null, "fehlender Wert bleibt NULL, nie 0 (additiv-nullable)");
});

test("ensureTenant: abwesender DB-Tenant wird mit REALEM (suspended) Status nachgezogen", async () => {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'suspended', $2)`, [
    "t_signup",
    "sub-signup",
  ]);
  assert.equal(
    store.load().tenants.find((t) => t.id === "t_signup"),
    undefined,
    "vor dem Nachzug nicht im Spiegel",
  );
  const ok = await store.ensureTenant("t_signup");
  assert.equal(ok, true);
  const tenant = store.load().tenants.find((t) => t.id === "t_signup");
  assert.ok(tenant, "jetzt im Spiegel");
  assert.equal(
    tenant.status,
    TENANT_STATUS.SUSPENDED,
    "REALER DB-Status hydriert, NICHT hardcodiert active (Regel 1)",
  );
  assert.equal(tenant.idpSubject, "sub-signup", "voller Row hydriert (rowToTenant)");
});

test("ensureTenant: vorhandener Spiegel-Tenant -> NUR status-Refresh (suspended -> active), Felder bleiben", async () => {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'suspended')`, ["t_refresh"]);
  await store.ensureTenant("t_refresh");
  await store.setTenantStripe("t_refresh", { customerId: "cus_keep" });
  assert.equal(
    store.load().tenants.find((t) => t.id === "t_refresh").status,
    TENANT_STATUS.SUSPENDED,
  );
  await db.query(`UPDATE tenant SET status = 'active' WHERE id = $1`, ["t_refresh"]);
  const ok = await store.ensureTenant("t_refresh");
  assert.equal(ok, true);
  const t = store.load().tenants.find((x) => x.id === "t_refresh");
  assert.equal(t.status, TENANT_STATUS.ACTIVE, "status auf den DB-Wert nachgezogen");
  assert.equal(
    t.stripeCustomerId,
    "cus_keep",
    "Spiegel-eigenes Feld nicht geclobbert (refresh ONLY status)",
  );
});

test("ensureTenant: unbekannte Id -> false, fabriziert keinen Tenant", async () => {
  const { store } = await makePgTestStore();
  const before = store.load().tenants.length;
  const ok = await store.ensureTenant("t_nonexistent");
  assert.equal(ok, false);
  assert.equal(store.load().tenants.length, before, "kein Tenant aus dem Nichts");
});

test("S1-12: zweiter Tenant-Seed kollidiert nicht am globalen calendar_event-PK (ON CONFLICT DO NOTHING)", async () => {
  const { db } = await makePgTestStore();
  const TENANT_B = "t_seed_collision";
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_B]);
  await assert.doesNotReject(
    seedDefaults(db, TENANT_B),
    "zweiter Tenant-Seed darf am globalen calendar_event-PK NICHT kollidieren",
  );
  await assert.doesNotReject(seedDefaults(db, TENANT_B), "wiederholter Seed bleibt kollisionsfrei");
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM calendar_event`);
  assert.equal(rows[0].n, 3, "genau die 3 Owner-Demo-Events, keine Duplikate/Neuzeilen");
});
