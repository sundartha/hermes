import { test } from "node:test";
import assert from "node:assert/strict";

const { assertTelnyxOk } = await import("../../src/telephony/adapters/telnyx/errors.ts");

function fakeRes({ ok = false, status = 500, text = "" }) {
  return { ok, status, text: async () => text };
}

test("assertTelnyxOk default: nur code+title, detail wird NICHT durchgereicht (voice-Pfad)", async () => {
  const body = JSON.stringify({
    errors: [{ code: "10015", title: "Caller ID not allowed", detail: "from=+18643028341 secret" }],
  });
  await assert.rejects(
    () => assertTelnyxOk(fakeRes({ status: 403, text: body }), "originateCall"),
    (err) => {
      assert.match(err.message, /HTTP 403/);
      assert.match(err.message, /10015/);
      assert.match(err.message, /Caller ID not allowed/);
      assert.ok(!err.message.includes("secret"), "detail-Fragment darf nicht leaken");
      assert.ok(!err.message.includes("+18643028341"), "Nummer (PII) darf nicht leaken");
      assert.equal(err.providerStatus, undefined, "ohne attachStatus kein providerStatus");
      return true;
    },
  );
});

test("assertTelnyxOk: unbekannte Felder/Roh-Body werden NIE durchgereicht (Allowlist)", async () => {
  const body = JSON.stringify({
    secret_key: "KEYsuper-secret",
    errors: [{ code: "1", title: "t", meta: { token: "leak-me" } }],
  });
  await assert.rejects(
    () => assertTelnyxOk(fakeRes({ status: 500, text: body }), "op", { includeDetail: true }),
    (err) => {
      assert.ok(!err.message.includes("KEYsuper-secret"), "top-level Feld leakt nicht");
      assert.ok(!err.message.includes("leak-me"), "unbekanntes errors-Feld leakt nicht");
      return true;
    },
  );
});

function antwort({ ok = false, status = 500, text = "" } = {}) {
  return { ok, status, text: async () => text };
}

async function fehlerVon(res, op, optionen) {
  try {
    await assertTelnyxOk(res, op, optionen);
  } catch (err) {
    return err;
  }
  return null;
}

test("3400-telnyx: Fehlertext je Antwortkoerper, unlesbare Koerper ergeben nur den Status", async () => {
  const tabelle = [
    ["null", "Telnyx op fehlgeschlagen: HTTP 500"],
    ["[]", "Telnyx op fehlgeschlagen: HTTP 500"],
    ["{}", "Telnyx op fehlgeschlagen: HTTP 500"],
    ['{"errors":"x"}', "Telnyx op fehlgeschlagen: HTTP 500"],
    ["kein json", "Telnyx op fehlgeschlagen: HTTP 500"],
    ["", "Telnyx op fehlgeschlagen: HTTP 500"],
    ['{"errors":[null,{"code":0,"title":"Null"}]}', "Telnyx op fehlgeschlagen: HTTP 500 (0 Null)"],
    ['{"errors":[{"code":null,"title":"T"},{"title":"U"}]}', "Telnyx op fehlgeschlagen: HTTP 500 (T; U)"],
    ['{"errors":[{"code":"1","title":"A"},{"code":2,"title":"B"}]}', "Telnyx op fehlgeschlagen: HTTP 500 (1 A; 2 B)"],
  ];
  for (const [text, erwartet] of tabelle) {
    const err = await fehlerVon(antwort({ text }), "op");
    assert.equal(err.message, erwartet, text);
  }
});

test("3400-telnyx: Detail nur auf Wunsch und auf 200 Zeichen gekuerzt, Status und Code nur auf Wunsch", async () => {
  const koerper = JSON.stringify({ errors: [{ code: 7, title: "T", detail: "d".repeat(250) }, { code: 0, detail: 0 }] });
  const ohne = await fehlerVon(antwort({ status: 402, text: koerper }), "op");
  assert.equal(ohne.message, "Telnyx op fehlgeschlagen: HTTP 402 (7 T; 0)");
  assert.equal(ohne.providerStatus, undefined);
  assert.equal(ohne.providerCode, "7");
  const mit = await fehlerVon(antwort({ status: 402, text: koerper }), "op", { includeDetail: true, attachStatus: true });
  assert.equal(mit.message, `Telnyx op fehlgeschlagen: HTTP 402 (7 T: ${"d".repeat(200)}; 0)`);
  assert.equal(mit.providerStatus, 402);
  assert.equal(mit.providerCode, "7");
  const ohneCode = await fehlerVon(antwort({ text: '{"errors":[{"title":"T"}]}' }), "op", { attachStatus: true });
  assert.equal(ohneCode.providerCode, undefined);
  assert.equal(ohneCode.providerStatus, 500);
  assert.equal(await fehlerVon(antwort({ ok: true }), "op"), null);
});

test("3400-telnyx: nicht lesbarer Antwortkoerper ergibt nur den Status", async () => {
  const res = { ok: false, status: 503, text: async () => Promise.reject(new Error("kaputt")) };
  assert.equal((await fehlerVon(res, "op")).message, "Telnyx op fehlgeschlagen: HTTP 503");
});
