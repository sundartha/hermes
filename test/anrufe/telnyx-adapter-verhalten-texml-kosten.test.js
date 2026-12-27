import { test } from "node:test";
import assert from "node:assert/strict";
import { makeConfigOverrides } from "../helpers.js";
import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const API_BASE = "https://telnyx.texml.test";
const API_KEY = TELNYX_RESERVIERUNG_SCHLUESSEL;
const CONNECTION_ID = "conn_texml_1";
const ACCOUNT_SID = "acct_texml_1";
process.env.TELNYX_API_BASE = API_BASE;
process.env.TELNYX_API_KEY = API_KEY;
process.env.TELNYX_CONNECTION_ID = CONNECTION_ID;
process.env.TELNYX_ACCOUNT_SID = ACCOUNT_SID;

const { config } = await import("../../src/config.ts");
const registry = await import("../../src/telephony/registry.ts");

const { withConfig } = makeConfigOverrides(config);
const voice = registry.voiceControl("telnyx");

function stubFetch(response = {}) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts, body: opts?.body?.toString() });
    return {
      ok: response.ok ?? true,
      status: response.status ?? 200,
      json: async () => response.json ?? {},
      text: async () => response.text ?? JSON.stringify(response.json ?? {}),
    };
  };
  return calls;
}

const FORM = "application/x-www-form-urlencoded";

test("endCall und redirectCall: aendern den TeXML-Anruf mit genauem Formular und Frist", async () => {
  const calls = stubFetch();
  await voice.endCall("CA_1");
  await voice.redirectCall("CA_2", "https://agent.test/neu?a=1");
  const ziel = (sid) => `${API_BASE}/v2/texml/Accounts/${ACCOUNT_SID}/Calls/${sid}`;
  assert.deepEqual(
    calls.map((c) => [c.url, c.opts.method, c.body, c.opts.headers["Content-Type"], c.opts.headers.Authorization]),
    [
      [ziel("CA_1"), "POST", "Status=completed", FORM, `Bearer ${API_KEY}`],
      [ziel("CA_2"), "POST", "Url=https%3A%2F%2Fagent.test%2Fneu%3Fa%3D1&Method=POST", FORM, `Bearer ${API_KEY}`],
    ],
  );
  for (const c of calls) assert.ok(c.opts.signal, "jede Anfrage hat eine Frist");
});

test("endCall und redirectCall: ohne Schluessel, Konto oder Sid wird nichts gesendet", async () => {
  const calls = stubFetch();
  await withConfig("telnyxApiKey", "", async () => {
    await assert.rejects(() => voice.endCall("CA_1"), { message: "Telnyx endCall: TELNYX_API_KEY fehlt" });
    await assert.rejects(() => voice.redirectCall("CA_1", "https://a.test"), {
      message: "Telnyx redirectCall: TELNYX_API_KEY fehlt",
    });
  });
  await withConfig("telnyxAccountSid", "", async () => {
    await assert.rejects(() => voice.endCall("CA_1"), { message: "Telnyx endCall: TELNYX_ACCOUNT_SID fehlt" });
  });
  await assert.rejects(() => voice.redirectCall("", "https://a.test"), { message: "Telnyx redirectCall: callSid fehlt" });
  assert.equal(calls.length, 0);
});

test("endCall und redirectCall: HTTP-Fehler wirft mit Operation und Status", async () => {
  stubFetch({ ok: false, status: 422, json: { errors: [{ code: "10032", title: "Ungueltig" }] } });
  await assert.rejects(() => voice.endCall("CA_1"), (err) => {
    assert.equal(err.message, "Telnyx endCall fehlgeschlagen: HTTP 422 (10032 Ungueltig)");
    assert.equal(err.providerStatus, 422);
    return true;
  });
  stubFetch({ ok: false, status: 404, json: { errors: [{ code: "20404", title: "Unbekannt" }] } });
  await assert.rejects(() => voice.redirectCall("CA_1", "https://a.test"), { message: /^Telnyx redirectCall fehlgeschlagen: HTTP 404/ });
});

test("Auflegen per TeXML: nimmt Telnyx an, gilt der Anruf als angenommen, kennt Telnyx ihn nicht (404), als unbekannt", async () => {
  stubFetch();
  assert.equal(await voice.endCall("CA_1"), "angenommen");
  stubFetch({ ok: false, status: 404, json: { errors: [{ code: "20404", title: "Unbekannt" }] } });
  assert.equal(await voice.endCall("CA_1"), "unbekannt");
});

test("Auflegen per TeXML: ein HTTP-Fehler wird gemeldet, ohne dass der Schluessel in der Meldung steht", async () => {
  stubFetch({ ok: false, status: 500 });
  await assert.rejects(
    () => voice.endCall("CA_1"),
    (err) => {
      assert.match(err.message, /HTTP 500/);
      assert.ok(!err.message.includes(API_KEY));
      return true;
    },
  );
});
