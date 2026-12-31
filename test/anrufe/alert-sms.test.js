import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveBootstrapAlertSender,
  sendBootstrapAlertSms,
  sendeVorfall,
} from "../../src/anrufe/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { mock } from "node:test";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { speicherMitNummern, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;

const aktiveVon = (numbers, tenantId) =>
  numbers.find((nummer) => nummer.tenantId === tenantId && nummer.status === NUMBER_STATUS.ACTIVE) ?? null;

const BOOTSTRAP_SENDER = { tenantId: BOOTSTRAP_TENANT_ID, status: NUMBER_STATUS.ACTIVE, provider: "telnyx", e164: "+49111" };
const BOOTSTRAP_SENDER_KOPIE = { ...BOOTSTRAP_SENDER, e164: "+49112" };

function makeStoreStub(numbers) {
  return { load: () => ({ numbers }), aktiveNummerVon: async (tenantId) => aktiveVon(numbers, tenantId) };
}

test("resolveBootstrapAlertSender: liefert die aktive Nummer des BOOTSTRAP-Tenants", async () => {
  const store = makeStoreStub([
    { tenantId: BOOTSTRAP_TENANT_ID, status: NUMBER_STATUS.ACTIVE, provider: "telnyx", e164: "+49111" },
  ]);
  assert.deepEqual(await resolveBootstrapAlertSender(store), {
    tenantId: BOOTSTRAP_TENANT_ID,
    status: NUMBER_STATUS.ACTIVE,
    provider: "telnyx",
    e164: "+49111",
  });
});

test("resolveBootstrapAlertSender: keine aktive Bootstrap-Nummer -> null (kein Fremd-Tenant)", async () => {
  const { store } = await speicherMitNummern({
    numbers: [
      { id: "num_kunde", tenantId: "kunde-x", status: "active", e164: "+4930111222333" },
      { id: "num_betreiber", tenantId: BOOTSTRAP_TENANT_ID, status: "provisioning", e164: "+4930111222444" },
    ],
  });
  assert.equal(await resolveBootstrapAlertSender(store), null);
});

test("resolveBootstrapAlertSender: liest die Bootstrap-Nummer frisch, nicht aus der Kopie", async () => {
  const store = {
    load: () => ({ numbers: [BOOTSTRAP_SENDER_KOPIE] }),
    aktiveNummerVon: async () => null,
  };
  assert.equal(await resolveBootstrapAlertSender(store), null, "eine nur in der Kopie aktive Nummer ist kein Absender");
});

test("resolveBootstrapAlertSender: ist die Nummer nicht lesbar, wirft der Start statt die Plattform-Bindungen ohne Absender abzuleiten", async () => {
  const store = {
    load: () => ({ numbers: [BOOTSTRAP_SENDER_KOPIE] }),
    aktiveNummerVon: async () => {
      throw new Error("number nicht lesbar");
    },
  };
  await assert.rejects(resolveBootstrapAlertSender(store), /number nicht lesbar/);
});

const GEWORFENES = [
  { fall: "einem Fehler", geworfen: new Error("nicht erreichbar") },
  { fall: "einem Wert, der kein Objekt ist", geworfen: null },
];

for (const { fall, geworfen } of GEWORFENES) {
  test(`Bricht die Meldung an Better Stack mit ${fall} ab, gilt der Vorfall als nicht zugestellt`, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(globalThis, "fetch", async () => {
      throw geworfen;
    });
    const zugestellt = await sendeVorfall({ adresse: "http://127.0.0.1:9/x", anlass: "t", schluessel: "s1", status: "alert", meldezeile: "m" });
    assert.equal(zugestellt, false);
  });
}

test("alert-sms: sendBootstrapAlertSms meldet an die Adresse der Konfiguration", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await starteBetterStackAttrappe();
  try {
    sendBootstrapAlertSms({ config: { billing: { betterstackAlertUrl: attrappe.url } }, prefix: "p ", detail: "d", logTag: "tag", jetzt: () => new Date() });
    const meldungen = await warteBis(t, { quellen: [attrappe.ereignisse] }, () => attrappe.meldungen.length >= 1 && attrappe.meldungen);
    assert.equal(meldungen[0].text, "p d");
    assert.match(meldungen[0].id, /^tag:/);
  } finally {
    await attrappe.close();
  }
});

const ADRESSEN_TABELLE = [{ betterstackAlertUrl: "" }, { betterstackAlertUrl: null }, {}];

for (const billing of ADRESSEN_TABELLE) {
  test(`alert-sms: sendBootstrapAlertSms ohne gueltige Adresse ${JSON.stringify(billing)} sendet nichts und wirft nicht`, () => {
    const abruf = mock.method(globalThis, "fetch", async () => {
      throw new Error("darf nicht gerufen werden");
    });
    assert.doesNotThrow(() => sendBootstrapAlertSms({ config: { billing }, prefix: "p", detail: "d", logTag: "t", jetzt: () => new Date() }));
    assert.equal(abruf.mock.callCount(), 0);
    abruf.mock.restore();
  });
}
