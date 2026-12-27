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
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const TO = "+49999";

function makeMessagingStub(sendSms = async () => {}) {
  const calls = [];
  const messaging = (provider) => {
    calls.push({ provider });
    return { sendSms: (args) => { calls[calls.length - 1].args = args; return sendSms(args); } };
  };
  return { messaging, calls };
}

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
  const store = makeStoreStub([
    { tenantId: "kunde-x", status: NUMBER_STATUS.ACTIVE, provider: "telnyx", e164: "+49222" },
    { tenantId: BOOTSTRAP_TENANT_ID, status: NUMBER_STATUS.PROVISIONING, provider: "telnyx", e164: "+49333" },
  ]);
  assert.equal(await resolveBootstrapAlertSender(store), null);
});

test("resolveBootstrapAlertSender: leeres Ergebnis ist null, nicht undefined", async () => {
  assert.strictEqual(await resolveBootstrapAlertSender(makeStoreStub([])), null);
});

test("resolveBootstrapAlertSender: liest die Bootstrap-Nummer frisch, nicht aus der Kopie", async () => {
  const store = {
    load: () => ({ numbers: [BOOTSTRAP_SENDER_KOPIE] }),
    aktiveNummerVon: async () => null,
  };
  const { wert } = await melde("warn", () => resolveBootstrapAlertSender(store));
  assert.equal(wert, null, "eine nur in der Kopie aktive Nummer ist kein Absender");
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


async function meldeUndWarte(t, { platformAlertSmsTo, numbers, prefix, detail, logTag }) {
  const attrappe = await starteBetterStackAttrappe();
  const { messaging, calls } = makeMessagingStub();
  const config = { billing: { platformAlertSmsTo, betterstackAlertUrl: attrappe.url } };
  try {
    sendBootstrapAlertSms({ messaging, config, store: makeStoreStub(numbers), prefix, detail, logTag, jetzt: () => new Date() });
    const meldungen = await warteBis(t, { quellen: [attrappe.ereignisse] }, () => attrappe.meldungen.length >= 1 && attrappe.meldungen);
    return { meldungen, smsCalls: calls };
  } finally {
    await attrappe.close();
  }
}

test("sendBootstrapAlertSms: Body = prefix+detail, Empfaenger aus config, Bootstrap-Nummer als Absender", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { meldungen, smsCalls } = await meldeUndWarte(t, {
    platformAlertSmsTo: TO,
    numbers: [BOOTSTRAP_SENDER],
    prefix: "[Hermes] Warnung: ",
    detail: "zeichen=800/1000",
    logTag: "betriebsmeldung",
  });
  assert.equal(meldungen.length, 1);
  assert.equal(meldungen[0].text, "[Hermes] Warnung: zeichen=800/1000");
  assert.equal(meldungen[0].status, "alert");
  assert.match(meldungen[0].id, /^betriebsmeldung:/);
  assert.equal(smsCalls.length, 0, "keine SMS mehr");
});

test("sendBootstrapAlertSms: ohne konfigurierten Empfaenger KEIN Versand", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { meldungen, smsCalls } = await meldeUndWarte(t, {
    platformAlertSmsTo: "",
    numbers: [BOOTSTRAP_SENDER],
    prefix: "[Hermes] ",
    detail: "x",
    logTag: "cost-truing",
  });
  assert.equal(meldungen.length, 1, "die Meldung geht trotzdem an den Eingang");
  assert.equal(smsCalls.length, 0);
});

test("sendBootstrapAlertSms: ohne aktive Bootstrap-Nummer KEIN Versand", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { meldungen, smsCalls } = await meldeUndWarte(t, {
    platformAlertSmsTo: TO,
    numbers: [],
    prefix: "[Hermes] ",
    detail: "x",
    logTag: "cost-truing",
  });
  assert.equal(meldungen.length, 1, "die Meldung geht trotzdem an den Eingang");
  assert.equal(smsCalls.length, 0);
});

function melde(ereignis, aufruf) {
  const zeilen = [];
  const stumm = mock.method(console, ereignis, (...teile) => zeilen.push(teile.join(" ")));
  return Promise.resolve(aufruf()).then(
    (wert) => {
      stumm.mock.restore();
      return { wert, zeilen };
    },
    (fehler) => {
      stumm.mock.restore();
      throw fehler;
    },
  );
}

function makeStoreStubMitZustand(zustand) {
  return { load: () => zustand, aktiveNummerVon: async (tenantId) => aktiveVon(zustand.numbers ?? [], tenantId) };
}

test("alert-sms: Bootstrap-Absender ist die Nummer selbst, ohne Treffer null mit Warnung", async () => {
  const { wert, zeilen } = await melde("warn", async () => [
    await resolveBootstrapAlertSender(makeStoreStubMitZustand({ numbers: [BOOTSTRAP_SENDER] })),
    await resolveBootstrapAlertSender(makeStoreStubMitZustand({ numbers: [] })),
  ]);
  assert.deepEqual(wert[0], BOOTSTRAP_SENDER);
  assert.equal(wert[1], null);
  assert.deepEqual(zeilen, ["[alert-sms] Plattform-Alarm: keine aktive Bootstrap-Nummer, KEINE SMS"]);
});

const VORFALL_FEHLER_TABELLE = [
  [{ name: "TimeoutError" }, "TimeoutError"],
  [null, "undefined"],
  [undefined, "undefined"],
  ["Text", "undefined"],
];

for (const [geworfen, name] of VORFALL_FEHLER_TABELLE) {
  test(`alert-sms: sendeVorfall loggt bei geworfen ${JSON.stringify(geworfen)} den Namen ${name}`, async () => {
    const abruf = mock.method(globalThis, "fetch", async () => {
      throw geworfen;
    });
    const { wert, zeilen } = await melde("error", () =>
      sendeVorfall({ adresse: "http://127.0.0.1:9/x", anlass: "t", schluessel: "s1", status: "alert", meldezeile: "m" }),
    );
    abruf.mock.restore();
    assert.equal(wert, false);
    assert.deepEqual(zeilen, [`[t] Better-Stack-Meldung s1 nicht zugestellt: ${name}`]);
  });
}

test("alert-sms: sendeVorfall loggt den HTTP-Status einer Ablehnung", async () => {
  const attrappe = await starteBetterStackAttrappe({ antwortStatus: 500 });
  try {
    const { wert, zeilen } = await melde("error", () =>
      sendeVorfall({ adresse: attrappe.url, anlass: "t", schluessel: "s2", status: "alert", meldezeile: "m" }),
    );
    assert.equal(wert, false);
    assert.deepEqual(zeilen, ["[t] Better-Stack-Meldung s2 nicht zugestellt: HTTP 500"]);
  } finally {
    await attrappe.close();
  }
});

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

test("alert-sms: sendBootstrapAlertSms ohne billing in der Konfiguration wirft", () => {
  assert.throws(() => sendBootstrapAlertSms({ config: {}, prefix: "p", detail: "d", logTag: "t", jetzt: () => new Date() }));
});
