import { test } from "node:test";
import assert from "node:assert/strict";
import { makeConfigOverrides, makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { dialSip, say, redirect } from "../../src/begriffe/directives.ts";
import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const API_BASE = "https://telnyx.adapter.test";
const API_KEY = TELNYX_RESERVIERUNG_SCHLUESSEL;
const CONNECTION_ID = "conn_adapter_1";
const ACCOUNT_SID = "acct_adapter_1";
process.env.TELNYX_API_BASE = API_BASE;
process.env.TELNYX_API_KEY = API_KEY;
process.env.TELNYX_CONNECTION_ID = CONNECTION_ID;
process.env.TELNYX_ACCOUNT_SID = ACCOUNT_SID;

const { config } = await import("../../src/config.ts");
const registry = await import("../../src/telephony/registry.ts");

const { withConfig, withBlankedConfig } = makeConfigOverrides(config);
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

const NOW_S = 1_700_000_000;
const REPLAY_WINDOW_S = 300;

function verify(signer, { ts, body, headerTs = ts, signedTs = ts }) {
  const rawBody = Buffer.from(body);
  return registry.inboundSignatureVerifier().verifyInboundSignature({
    headers: {
      "telnyx-signature-ed25519": signer.sign(signedTs, rawBody),
      "telnyx-timestamp": String(headerTs),
    },
    rawBody,
  });
}

test("Signatur: das Replay-Fenster gilt auf den Punkt, in beide Richtungen", async (t) => {
  t.mock.method(Date, "now", () => NOW_S * 1000);
  const signer = makeTelnyxSigner();
  await withConfig("telnyxPublicKey", signer.publicKeyBase64, () => {
    const faelle = [
      [NOW_S - REPLAY_WINDOW_S, true],
      [NOW_S - REPLAY_WINDOW_S - 1, false],
      [NOW_S + REPLAY_WINDOW_S, true],
      [NOW_S + REPLAY_WINDOW_S + 1, false],
      [NOW_S, true],
    ];
    for (const [ts, erwartet] of faelle) {
      assert.equal(verify(signer, { ts: String(ts), body: "{}" }), erwartet, `ts=${ts - NOW_S}`);
    }
  });
});

test("Signatur: ein nicht numerischer Zeitstempel wird auch mit gueltiger Signatur abgelehnt", async () => {
  const signer = makeTelnyxSigner();
  await withConfig("telnyxPublicKey", signer.publicKeyBase64, () => {
    assert.equal(verify(signer, { ts: "abc", body: "{}" }), false);
  });
});

test("Signatur: Schluessel mit falscher Laenge oder kaputtes PEM lehnt ab statt zu werfen", async () => {
  const signer = makeTelnyxSigner();
  const kurzerSchluessel = Buffer.alloc(16, 7).toString("base64");
  const langerSchluessel = Buffer.alloc(33, 7).toString("base64");
  const ts = String(Math.floor(Date.now() / 1000));
  for (const key of [kurzerSchluessel, langerSchluessel, "-----BEGIN PUBLIC KEY-----\nkaputt\n-----END PUBLIC KEY-----"]) {
    await withConfig("telnyxPublicKey", key, () => {
      assert.equal(verify(signer, { ts, body: "{}" }), false, key.slice(0, 12));
    });
  }
});

test("Signatur: Signatur ueber anderen Zeitstempel oder fremden Schluessel gilt nicht", async () => {
  const signer = makeTelnyxSigner();
  const ts = String(Math.floor(Date.now() / 1000));
  await withConfig("telnyxPublicKey", signer.publicKeyBase64, () => {
    assert.equal(verify(signer, { ts, body: "{}", signedTs: String(Number(ts) - 1) }), false);
    assert.equal(verify(signer, { ts, body: "{}" }), true);
  });
  await withConfig("telnyxPublicKey", makeTelnyxSigner().publicKeyBase64, () => {
    assert.equal(verify(signer, { ts, body: "{}" }), false);
  });
});

test("Signatur: ein Body, der kein Buffer ist, wirft nicht, sondern lehnt ab", async () => {
  const signer = makeTelnyxSigner();
  const ts = String(Math.floor(Date.now() / 1000));
  await withConfig("telnyxPublicKey", signer.publicKeyBase64, () => {
    const ergebnis = registry.inboundSignatureVerifier().verifyInboundSignature({
      headers: { "telnyx-signature-ed25519": signer.sign(ts, "{}"), "telnyx-timestamp": ts },
      rawBody: "{}",
    });
    assert.equal(ergebnis, false);
  });
});

test("Signatur: mit einem gueltigen PEM-Schluessel gilt eine echte Signatur", async () => {
  const signer = makeTelnyxSigner();
  await withConfig("telnyxPublicKey", signer.publicKeyPem, () => {
    assert.equal(verify(signer, { ts: String(nowSeconds()), body: "{}" }), true);
  });
});

test("Signatur: veraenderter Inhalt, fehlender Inhalt sowie fehlende oder leere Signatur werden abgelehnt", async () => {
  const signer = makeTelnyxSigner();
  const ts = String(nowSeconds());
  const rawBody = Buffer.from("original");
  const signatur = signer.sign(ts, rawBody);
  const faelle = [
    ["unveraendert", { signatur, rawBody }, true],
    ["veraenderter Inhalt", { signatur, rawBody: Buffer.from("manipuliert") }, false],
    ["fehlender Inhalt", { signatur, rawBody: undefined }, false],
    ["fehlende Signatur", { signatur: undefined, rawBody }, false],
    ["leere Signatur", { signatur: "", rawBody }, false],
  ];
  await withConfig("telnyxPublicKey", signer.publicKeyBase64, () => {
    const pruefer = registry.inboundSignatureVerifier();
    for (const [name, fall, erwartet] of faelle) {
      const headers = { "telnyx-timestamp": ts };
      if (fall.signatur !== undefined) headers["telnyx-signature-ed25519"] = fall.signatur;
      assert.equal(pruefer.verifyInboundSignature({ headers, rawBody: fall.rawBody }), erwartet, name);
    }
    assert.equal(pruefer.verifyInboundSignature({ headers: {}, rawBody }), false, "ganz ohne Kopfzeilen");
  });
});

test("Signatur: ohne hinterlegten Schluessel wird jede Signatur abgelehnt", async () => {
  const signer = makeTelnyxSigner();
  const ts = String(nowSeconds());
  for (const key of ["", undefined, null, 5, {}]) {
    await withConfig("telnyxPublicKey", key, () => {
      assert.equal(verify(signer, { ts, body: "{}" }), false, JSON.stringify(key));
    });
  }
});

test("Call-Steuerung: playbackStart und bridge senden Bearer, JSON und den genauen Aktionskoerper", async () => {
  const calls = stubFetch();
  await voice.playbackStart("cc_1", { audioUrl: "https://audio.test/a.mp3" });
  await voice.bridge("cc_1", { zielId: "cc_2" });
  assert.deepEqual(
    calls.map((c) => [c.url, c.opts.method, c.body]),
    [
      [`${API_BASE}/v2/calls/cc_1/actions/playback_start`, "POST", '{"audio_url":"https://audio.test/a.mp3"}'],
      [`${API_BASE}/v2/calls/cc_1/actions/bridge`, "POST", '{"call_control_id":"cc_2"}'],
    ],
  );
  for (const c of calls) {
    assert.equal(c.opts.headers.Authorization, `Bearer ${API_KEY}`);
    assert.equal(c.opts.headers["Content-Type"], "application/json");
    assert.ok(c.opts.signal, "jede Anfrage hat eine Frist");
  }
});

test("Call-Steuerung: Ein Fehler von Telnyx nennt Status und Code", async () => {
  stubFetch({ ok: false, status: 422, json: { errors: [{ code: "90041", title: "Anruf beendet" }] } });
  await assert.rejects(
    () => voice.playbackStart("cc_1", { audioUrl: "https://audio.test/a.mp3" }),
    (err) => {
      assert.equal(err.message, "Telnyx playbackStart fehlgeschlagen: HTTP 422 (90041 Anruf beendet)");
      assert.equal(err.providerStatus, 422);
      assert.equal(err.providerCode, "90041");
      return true;
    },
  );
});

test("Auflegen per Call Control: genau eine Anfrage an die Hangup-Aktion der Leitung", async () => {
  const calls = stubFetch();
  await voice.endCallViaCallControl("cc_1");
  assert.deepEqual(
    calls.map((c) => [c.url, c.opts.method, c.opts.headers["Content-Type"]]),
    [[`${API_BASE}/v2/calls/cc_1/actions/hangup`, "POST", "application/json"]],
  );
});

test("Auflegen per Call Control: ein HTTP-Fehler wird gemeldet, ohne dass der Schluessel in der Meldung steht", async () => {
  stubFetch({ ok: false, status: 404 });
  await assert.rejects(
    () => voice.endCallViaCallControl("cc_1"),
    (err) => {
      assert.match(err.message, /HTTP 404/);
      assert.ok(!err.message.includes(API_KEY));
      return true;
    },
  );
});

test("Auflegen per Call Control: ohne Schluessel oder ohne Leitungs-ID geht nichts hinaus", async () => {
  const calls = stubFetch();
  await withBlankedConfig("telnyxApiKey", () => assert.rejects(() => voice.endCallViaCallControl("cc_1")));
  await assert.rejects(() => voice.endCallViaCallControl(""));
  assert.deepEqual(calls, []);
});

const ohneFehler = () => "kein Fehler";
const fehlerText = (fehler) => fehler.message;

for (const fehlend of [null, undefined, ""])
  for (const { befehl, sende, fehler } of [
    { befehl: "Wiedergabe ohne Leitungs-ID", sende: () => voice.playbackStart(fehlend, { audioUrl: "https://audio.test/a.mp3" }), fehler: "Telnyx playbackStart: callControlId fehlt" },
    { befehl: "Verbinden ohne Leitungs-ID", sende: () => voice.bridge(fehlend, { zielId: "cc_2" }), fehler: "Telnyx bridge: callControlId fehlt" },
    { befehl: "Verbinden ohne Ziel", sende: () => voice.bridge("cc_1", { zielId: fehlend }), fehler: "Telnyx bridge: zielId fehlt" },
  ])
    test(`Call-Steuerung: ${befehl} (${JSON.stringify(fehlend)}) scheitert, und an Telnyx geht nichts hinaus`, async () => {
      const anfragen = stubFetch();
      const ausgang = await sende().then(ohneFehler, fehlerText);
      assert.deepEqual({ ausgang, anfragen: anfragen.map(({ url }) => url) }, { ausgang: fehler, anfragen: [] });
    });

test("dialCallControl: bildet jedes Feld auf den Telnyx-Koerper ab und liefert die Leitungs-ID", async () => {
  const calls = stubFetch({ json: { data: { call_control_id: "cc_neu" } } });
  const gewaehlt = await voice.dialCallControl({
    connectionId: "conn_x",
    to: "sip:ziel@sip.test",
    from: "+4930123456",
    webhookUrl: "https://agent.test/hook",
    timeLimitS: 120,
    commandId: "cmd_1",
    timeoutS: 30,
    linkTo: "cc_alt",
    customHeaders: [{ name: "X-A", value: "1" }],
    sipAuthUsername: "sip-user",
    sipAuthPassword: "sip-pass",
    sipTransportProtocol: "TLS",
  });
  assert.deepEqual(gewaehlt, { callControlId: "cc_neu" });
  const [anfrage] = calls;
  assert.equal(anfrage.url, `${API_BASE}/v2/calls`);
  assert.equal(anfrage.opts.method, "POST");
  assert.equal(anfrage.opts.headers.Authorization, `Bearer ${API_KEY}`);
  assert.equal(anfrage.opts.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(anfrage.body), {
    connection_id: "conn_x",
    to: "sip:ziel@sip.test",
    from: "+4930123456",
    webhook_url: "https://agent.test/hook",
    time_limit_secs: 120,
    command_id: "cmd_1",
    timeout_secs: 30,
    link_to: "cc_alt",
    custom_headers: [{ name: "X-A", value: "1" }],
    sip_auth_username: "sip-user",
    sip_auth_password: "sip-pass",
    sip_transport_protocol: "TLS",
  });
  stubFetch({ json: { data: {} } });
  assert.deepEqual(await voice.dialCallControl({ to: "x", from: "y" }), { callControlId: undefined }, "ohne Leitungs-ID in der Antwort erfindet Hermes keine");
});

const antworteMit = (text) => {
  global.fetch = async () => new Response(text, { status: 200 });
};

for (const { antwort, leitungsId } of [
  { antwort: "<html>Wartung</html>", leitungsId: undefined },
  { antwort: "{}", leitungsId: undefined },
  { antwort: '"x"', leitungsId: undefined },
  { antwort: '{"call_control_id":"cc"}', leitungsId: "cc" },
  { antwort: '{"data":null,"call_control_id":"cc"}', leitungsId: "cc" },
  { antwort: '{"data":"","call_control_id":"cc"}', leitungsId: "cc" },
  { antwort: '{"data":"x","call_control_id":"cc"}', leitungsId: undefined },
  { antwort: '{"data":[],"call_control_id":"cc"}', leitungsId: undefined },
  { antwort: '{"data":{"call_control_id":null}}', leitungsId: undefined },
  { antwort: '{"data":{"call_control_id":5}}', leitungsId: undefined },
])
  test(`Wählen: antwortet Telnyx mit ${antwort}, ist die Leitungs-ID ${leitungsId}`, async () => {
    antworteMit(antwort);
    assert.deepEqual(await voice.dialCallControl({ to: "x", from: "y" }), { callControlId: leitungsId });
  });

test("Wählen: antwortet Telnyx mit JSON null, scheitert das Wählen mit einem Fehler", async () => {
  antworteMit("null");
  await assert.rejects(() => voice.dialCallControl({ to: "x", from: "y" }));
});

test("dialCallControl: HTTP-Fehler wirft, ohne dass der Schluessel in der Meldung steht", async () => {
  stubFetch({ ok: false, status: 403 });
  await assert.rejects(
    () => voice.dialCallControl({ to: "x", from: "y" }),
    (err) => {
      assert.equal(err.message, "Telnyx dialCallControl fehlgeschlagen: HTTP 403");
      assert.equal(err.providerStatus, 403);
      return true;
    },
  );
});

const renderer = registry.voiceRenderer("telnyx");
const SIP = {
  uri: "sip:ziel@sip.test?a=1&b=2",
  username: "sip-user",
  password: "sip-pass",
  callerId: "+4930123456",
  timeoutS: 30,
  timeLimitS: 3600,
  statusCallbackUrl: "https://agent.test/status",
};
const dial = (felder) => renderer.renderDirectives([dialSip({ ...SIP, ...felder })]);

test("Render: Dial-SIP gibt Rufnummer, Fristen und maskierte SIP-Adresse genau aus", () => {
  assert.equal(
    dial({}),
    '<?xml version="1.0" encoding="UTF-8"?><Response><Dial callerId="+4930123456" timeout="30" timeLimit="3600">' +
      '<Sip username="sip-user" password="sip-pass" statusCallback="https://agent.test/status" statusCallbackEvent="answered">' +
      "sip:ziel@sip.test?a=1&amp;b=2</Sip></Dial></Response>",
  );
  const mitOptionen = dial({ answerOnBridge: true, ringbackAudioUrl: "https://audio.test/r.mp3" });
  assert.match(mitOptionen, /<Dial answerOnBridge="true" audioUrl="https:\/\/audio\.test\/r\.mp3" callerId=/);
  assert.doesNotMatch(dial({ answerOnBridge: false, ringbackAudioUrl: "" }), /answerOnBridge|audioUrl/);
  assert.doesNotMatch(dial({ answerOnBridge: "true" }), /answerOnBridge/);
});

test("Render: Dial-SIP begrenzt Klingel- und Gespraechsdauer auf die Grenzen", () => {
  const faelle = [
    [{ timeoutS: 4, timeLimitS: 59 }, 'timeout="5" timeLimit="60"'],
    [{ timeoutS: 5, timeLimitS: 60 }, 'timeout="5" timeLimit="60"'],
    [{ timeoutS: 600, timeLimitS: 14400 }, 'timeout="600" timeLimit="14400"'],
    [{ timeoutS: 601, timeLimitS: 14401 }, 'timeout="600" timeLimit="14400"'],
  ];
  for (const [felder, erwartet] of faelle) assert.ok(dial(felder).includes(erwartet), erwartet);
});

test("Render: Dial-SIP ohne Pflichtfeld oder mit unbrauchbarer Frist wirft", () => {
  for (const feld of ["uri", "username", "password", "callerId", "statusCallbackUrl"]) {
    assert.throws(() => dial({ [feld]: "" }), new RegExp(`Dial-Direktive: ${feld} fehlt oder ist kein nichtleerer String`));
    assert.throws(() => dial({ [feld]: 5 }), new RegExp(`${feld} fehlt`));
  }
  assert.throws(() => dial({ timeoutS: "30" }), /Dial-Direktive: timeoutS ist keine Zahl/);
  assert.throws(() => dial({ timeLimitS: NaN }), /Dial-Direktive: timeLimitS ist keine Zahl/);
  assert.throws(() => renderer.renderDirectives([{ kind: "unbekannt" }]), /unbekannte Direktive: unbekannt/);
});

test("Render: Weiterleitung und Ansage mit Audio", () => {
  const xml = renderer.renderDirectives([redirect("https://agent.test/r?a=1&b=2"), say("Hallo", undefined, "https://audio.test/h.mp3")]);
  assert.ok(xml.endsWith('<Redirect method="POST">https://agent.test/r?a=1&amp;b=2</Redirect><Play>https://audio.test/h.mp3</Play></Response>'));
});

