import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDurableAudit } from "../../src/kundenkonto/eingang.ts";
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

const GESTOERTE_ABLAGEN = [
  ["fehlt die dauerhafte Ablage", null],
  ["wirft die dauerhafte Ablage sofort", { record: () => { throw new Error("sofort gescheitert"); } }],
  ["lehnt die dauerhafte Ablage später ab", { record: () => Promise.reject(new Error("später gescheitert")) }],
];

for (const [stoerung, ablage] of GESTOERTE_ABLAGEN) {
  test(`KV2-1 (a2): ${stoerung}, läuft das normale Audit trotzdem, und der Aufrufer bekommt keinen Fehler`, async (t) => {
    t.mock.method(console, "error", () => {});
    const eintraege = [];
    const durableAudit = makeDurableAudit({
      audit: (action, req, detail) => eintraege.push({ action, req, detail }),
      auditStoreRef: { current: ablage },
    });

    await durableAudit("vorgang", null, "angabe");
    await new Promise((weiter) => setImmediate(weiter));

    assert.deepEqual(eintraege, [{ action: "vorgang", req: null, detail: "angabe" }]);
  });
}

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
