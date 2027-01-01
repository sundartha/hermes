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

const ENDEZEIT_LAUT_TELNYX = "Thu, 31 Dec 2026 09:15:30 +0000";
const ENDEZEIT = "2026-12-31T09:15:30.000Z";

for (const { antwort, json, erwartet } of [
  ...["completed", "failed", "busy", "no-answer", "canceled"].map((status) => ({
    antwort: `${status} mit Endezeit`,
    json: { status, end_time: ENDEZEIT_LAUT_TELNYX },
    erwartet: { stand: "beendet", endeUm: ENDEZEIT, status },
  })),
  { antwort: "ringing", json: { status: "ringing" }, erwartet: { stand: "lebt" } },
  { antwort: "in-progress", json: { status: "in-progress" }, erwartet: { stand: "lebt" } },
  { antwort: "completed ohne Endezeit", json: { status: "completed" }, erwartet: { stand: "unbekannt", status: "completed" } },
  { antwort: "completed mit unlesbarer Endezeit", json: { status: "completed", end_time: "gestern" }, erwartet: { stand: "unbekannt", status: "completed" } },
])
  test(`Nachfrage nach einer TeXML-Leitung: Telnyx antwortet ${antwort}, die Leitung gilt als ${erwartet.stand}`, async () => {
    stubFetch({ json });
    assert.deepEqual(await voice.texmlStand("CA_1"), erwartet);
  });

test("Nachfrage nach einer TeXML-Leitung: kennt Telnyx sie nicht (404), gilt sie als unbekannt, ohne Status", async () => {
  stubFetch({ ok: false, status: 404, json: { errors: [{ detail: "Resource not found" }] } });
  assert.deepEqual(await voice.texmlStand("CA_1"), { stand: "unbekannt" });
});

for (const status of [401, 403, 429, 500, 503])
  test(`Nachfrage nach einer TeXML-Leitung: HTTP ${status} ist ein Fehler mit diesem Status, keine Aussage zur Leitung`, async () => {
    stubFetch({ ok: false, status, json: { errors: [{ code: "10000", title: "Fehler" }] } });
    await assert.rejects(() => voice.texmlStand("CA_1"), { providerStatus: status });
  });

for (const { antwort, json } of [
  { antwort: "ohne Status", json: {} },
  { antwort: "mit dem unbekannten Status paused", json: { status: "paused", end_time: ENDEZEIT_LAUT_TELNYX } },
])
  test(`Nachfrage nach einer TeXML-Leitung: eine Antwort ${antwort} ist ein Fehler, keine Aussage zur Leitung`, async () => {
    stubFetch({ json });
    await assert.rejects(() => voice.texmlStand("CA_1"), { message: "Telnyx texmlStand: Antwort ohne bekannten Status" });
  });

test("Nachfrage nach einer TeXML-Leitung: eine Antwort, die kein JSON ist, ist ein Fehler, keine Aussage zur Leitung", async () => {
  global.fetch = async () => new Response("<html>Wartung</html>", { status: 200 });
  await assert.rejects(() => voice.texmlStand("CA_1"));
});

for (const { antwort, json, erwartet } of [
  { antwort: "is_alive true", json: { data: { is_alive: true } }, erwartet: { stand: "lebt" } },
  {
    antwort: "is_alive false mit Endezeit",
    json: { data: { is_alive: false, end_time: "2026-12-31T09:15:30Z" } },
    erwartet: { stand: "beendet", endeUm: "2026-12-31T09:15:30.000Z" },
  },
  { antwort: "is_alive false ohne Endezeit", json: { data: { is_alive: false } }, erwartet: { stand: "unbekannt" } },
  { antwort: "is_alive false mit unlesbarer Endezeit", json: { data: { is_alive: false, end_time: "gestern" } }, erwartet: { stand: "unbekannt" } },
])
  test(`Nachfrage nach einer Call-Control-Leitung: Telnyx antwortet ${antwort}, die Leitung gilt als ${erwartet.stand}`, async () => {
    stubFetch({ json });
    assert.deepEqual(await voice.leitungsstand("v3:leitung"), erwartet);
  });

for (const [bedeutung, code] of [["kennt Telnyx sie nicht", "90015"], ["ist sie laut Telnyx schon beendet", "90018"]])
  test(`Nachfrage nach einer Call-Control-Leitung: ${bedeutung} (422 mit ${code}), gilt sie als unbekannt`, async () => {
    stubFetch({ ok: false, status: 422, json: { errors: [{ code, title: "Fehler" }] } });
    assert.deepEqual(await voice.leitungsstand("v3:leitung"), { stand: "unbekannt" });
  });

for (const [status, code] of [[401, "10009"], [403, "10010"], [404, "10005"], [429, "10011"], [500, "10000"], [503, "10000"]])
  test(`Nachfrage nach einer Call-Control-Leitung: HTTP ${status} ist ein Fehler mit diesem Status, keine Aussage zur Leitung`, async () => {
    stubFetch({ ok: false, status, json: { errors: [{ code, title: "Fehler" }] } });
    await assert.rejects(() => voice.leitungsstand("v3:leitung"), { providerStatus: status });
  });

for (const { antwort, json } of [
  { antwort: "ohne is_alive", json: { data: {} } },
  { antwort: "mit is_alive als Text", json: { data: { is_alive: "false" } } },
])
  test(`Nachfrage nach einer Call-Control-Leitung: eine Antwort ${antwort} ist ein Fehler, keine Aussage zur Leitung`, async () => {
    stubFetch({ json });
    await assert.rejects(() => voice.leitungsstand("v3:leitung"), { message: "Telnyx leitungsstand: Antwort ohne is_alive" });
  });

test("Nachfrage nach einer Call-Control-Leitung: eine Antwort, die kein JSON ist, ist ein Fehler, keine Aussage zur Leitung", async () => {
  global.fetch = async () => new Response("<html>Wartung</html>", { status: 200 });
  await assert.rejects(() => voice.leitungsstand("v3:leitung"));
});

const antworteMit = (text) => {
  global.fetch = async () => new Response(text, { status: 200 });
};

for (const { antwort, erwartet } of [
  { antwort: '{"data":null,"is_alive":true}', erwartet: { stand: "lebt" } },
  { antwort: '{"data":{"is_alive":false,"end_time":null}}', erwartet: { stand: "unbekannt" } },
  { antwort: '{"data":{"is_alive":false,"end_time":2026}}', erwartet: { stand: "beendet", endeUm: "2026-01-01T00:00:00.000Z" } },
  {
    antwort: '{"data":{"is_alive":false,"end_time":["2026-12-31T09:15:30Z"]}}',
    erwartet: { stand: "beendet", endeUm: "2026-12-31T09:15:30.000Z" },
  },
])
  test(`Nachfrage nach einer Call-Control-Leitung: auf die ungewöhnliche Antwort ${antwort} gilt die Leitung als ${erwartet.stand}`, async () => {
    antworteMit(antwort);
    assert.deepEqual(await voice.leitungsstand("v3:leitung"), erwartet);
  });

for (const antwort of ['"x"', '{"data":"x","is_alive":true}'])
  test(`Nachfrage nach einer Call-Control-Leitung: auf die kaputte Antwort ${antwort} gilt die Leitung nicht als lebend, sondern die Nachfrage scheitert`, async () => {
    antworteMit(antwort);
    await assert.rejects(() => voice.leitungsstand("v3:leitung"), { message: "Telnyx leitungsstand: Antwort ohne is_alive" });
  });

test("Nachfrage nach einer Call-Control-Leitung: JSON null ist ein Fehler, keine Aussage zur Leitung", async () => {
  antworteMit("null");
  await assert.rejects(() => voice.leitungsstand("v3:leitung"));
});

for (const { antwort, erwartet } of [
  { antwort: '{"data":null,"status":"ringing"}', erwartet: { stand: "lebt" } },
  { antwort: '{"status":"completed","end_time":null}', erwartet: { stand: "unbekannt", status: "completed" } },
  {
    antwort: '{"status":"completed","end_time":2026}',
    erwartet: { stand: "beendet", endeUm: "2026-01-01T00:00:00.000Z", status: "completed" },
  },
])
  test(`Nachfrage nach einer TeXML-Leitung: auf die ungewöhnliche Antwort ${antwort} gilt die Leitung als ${erwartet.stand}`, async () => {
    antworteMit(antwort);
    assert.deepEqual(await voice.texmlStand("CA_1"), erwartet);
  });

for (const antwort of ['{"data":"x","status":"ringing"}', '{"status":5}'])
  test(`Nachfrage nach einer TeXML-Leitung: auf die kaputte Antwort ${antwort} gilt die Leitung nicht als lebend, sondern die Nachfrage scheitert`, async () => {
    antworteMit(antwort);
    await assert.rejects(() => voice.texmlStand("CA_1"), { message: "Telnyx texmlStand: Antwort ohne bekannten Status" });
  });

test("Nachfrage nach einer TeXML-Leitung: JSON null ist ein Fehler, keine Aussage zur Leitung", async () => {
  antworteMit("null");
  await assert.rejects(() => voice.texmlStand("CA_1"));
});
