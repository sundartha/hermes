import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDurableAudit } from "../../src/store/eingang.js";
import { kostenAlarmFindings } from "../../src/konfiguration/boot-guard.ts";

test("KV2-1 (a1): durableAudit ruft die Konsolen-Audit-Funktion UND den durablen Sink", async () => {
  const auditCalls = [];
  const recordCalls = [];
  const sink = { record: (row) => { recordCalls.push(row); return Promise.resolve(); } };
  const durableAudit = makeDurableAudit({
    audit: (action, req, detail) => auditCalls.push({ action, req, detail }),
    auditStoreRef: { current: sink },
  });

  durableAudit("x", null, "y");
  assert.deepEqual(auditCalls, [{ action: "x", req: null, detail: "y" }]);
  await Promise.resolve().then(() => {});
  assert.deepEqual(recordCalls, [{ action: "x", tenantId: null, detail: "y" }]);
});

test("KV2-1 (a2): fail-soft - null-Sink, synchroner Wurf, rejectete Promise brechen NIE", async () => {
  const auditCalls = [];
  const audit = (action, req, detail) => auditCalls.push({ action, req, detail });
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.map(String).join(" "));
  try {
    const auditStoreRef1 = { current: null };
    assert.doesNotThrow(() => makeDurableAudit({ audit, auditStoreRef: auditStoreRef1 })("a", null, "1"));

    const auditStoreRef2 = { current: { record: () => { throw new Error("sync-boom"); } } };
    assert.doesNotThrow(() => makeDurableAudit({ audit, auditStoreRef: auditStoreRef2 })("b", null, "2"));

    const auditStoreRef3 = { current: { record: () => Promise.reject(new Error("async-boom")) } };
    assert.doesNotThrow(() => makeDurableAudit({ audit, auditStoreRef: auditStoreRef3 })("c", null, "3"));
    await Promise.resolve().then(() => {}).then(() => {});

    const WERFENDE_SINKS = 2;
    assert.deepEqual(auditCalls.map((entry) => entry.action), ["a", "b", "c"], "audit lief in JEDEM Fall");
    assert.equal(errors.filter((zeile) => zeile.includes("durabler Eintrag fehlgeschlagen")).length, WERFENDE_SINKS,
      "genau die zwei werfenden Sinks hinterlassen eine Fehlerzeile - der null-Sink keine");
  } finally {
    console.error = originalError;
  }
});

test("KV2-1 (d1): kostenAlarmFindings - beide Ziele leer meldet, ein vollstaendiger Kanal nicht", () => {
  const leer = kostenAlarmFindings({ billing: { platformAlertSmsTo: "" }, mail: { platformAlertMailTo: "" } });
  assert.equal(leer.length, 1);
  assert.equal(leer[0].code, "kosten_alarm_ohne_ziel");
  assert.equal(leer[0].fatal, false);

  assert.deepEqual(
    kostenAlarmFindings({ billing: { platformAlertSmsTo: "+12025550143" }, mail: { platformAlertMailTo: "" } }),
    [],
    "SMS allein reicht",
  );

  assert.deepEqual(
    kostenAlarmFindings({ billing: { platformAlertSmsTo: "", betterstackAlertUrl: "https://eingang.example.test/hook" }, mail: { platformAlertMailTo: "" } }),
    [],
    "der Alarm-Eingang allein reicht",
  );

  assert.equal(
    kostenAlarmFindings({
      billing: { platformAlertSmsTo: "" },
      mail: { platformAlertMailTo: "ops@example.test" },
    }).length,
    1,
    "eine Mail-Adresse OHNE konstruierbaren Mailer zaehlt NICHT als Kanal (G26)",
  );

  assert.deepEqual(
    kostenAlarmFindings({
      billing: { platformAlertSmsTo: "" },
      mail: { platformAlertMailTo: "ops@example.test", smtpHost: "smtp.example.test" },
    }),
    [],
    "Mail-Adresse MIT smtpHost zaehlt als Kanal",
  );
});
