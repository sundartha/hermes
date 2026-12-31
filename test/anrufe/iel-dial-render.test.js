import { test } from "node:test";
import assert from "node:assert/strict";

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const API_BASE = "https://telnyx.test";
const API_KEY = "KEYtest-secret-do-not-leak";
const ACCOUNT_SID = "acct_xyz789";
const DID = "+4930123456789";
const TOKEN = "0123456789abcdef0123456789abcdef";
const STUB_DEFAULT_STATUS = 200;
const HTTP_UNPROCESSABLE = 422;
const DIAL_TIME_LIMIT_MIN_S = 60;
const DIAL_TIME_LIMIT_MAX_S = 14400;
const FAR_ABOVE_DIAL_TIME_LIMIT_MAX_S = 86400;
const DEFAULT_TIME_LIMIT_S = 7200;
const DIAL_TIMEOUT_MIN_S = 5;
const DIAL_TIMEOUT_MAX_S = 600;
const FAR_ABOVE_DIAL_TIMEOUT_MAX_S = 3600;
const BEGRUESSUNGSLAUT_URL = "https://agent.test/brand/hermes-begruessungslaut.wav";
const EINMAL = 1;
const KEIN_STRING_ZAHL = 123;

process.env.TELNYX_API_BASE = API_BASE;
process.env.TELNYX_API_KEY = API_KEY;
process.env.TELNYX_ACCOUNT_SID = ACCOUNT_SID;

const { telnyxVoice } = await import("../../src/telephony/adapters/telnyx/voice.js");
const { renderDirectives } = await import("../../src/telephony/adapters/telnyx/render.ts");
const { dialSip } = await import("../../src/begriffe/directives.ts");
const { elSipUri, EL_CALL_BINDING_SIP_HEADER } = await import("../../src/elevenlabs/inbound-sip-uri.ts");
const { callBindingTokenOf } = await import("../../src/elevenlabs/registry.ts");

function stubFetch(response) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts, body: opts?.body?.toString() });
    return {
      ok: response.ok ?? true,
      status: response.status ?? STUB_DEFAULT_STATUS,
      json: async () => response.json ?? {},
      text: async () => response.text ?? JSON.stringify(response.json ?? {}),
    };
  };
  return calls;
}

function baueDialSip(overrides = {}) {
  return dialSip({
    uri: elSipUri({ did: DID, token: TOKEN }),
    username: "hermes-sip",
    password: "pw-geheim",
    callerId: DID,
    timeoutS: 20,
    timeLimitS: DEFAULT_TIME_LIMIT_S,
    statusCallbackUrl: "https://agent.test/voice/el-bein?callId=call_1",
    ...overrides,
  });
}

function renderEinzeln(directives) {
  return renderDirectives(directives).slice((XML + "<Response>").length, -"</Response>".length);
}

test("IEL-B7-1: Abnahme-Form exakt", () => {
  const inner = renderEinzeln([baueDialSip()]);
  assert.equal(
    inner,
    '<Dial callerId="+4930123456789" timeout="20" timeLimit="7200">' +
      '<Sip username="hermes-sip" password="pw-geheim" statusCallback="https://agent.test/voice/el-bein?callId=call_1" statusCallbackEvent="answered">' +
      "sip:+4930123456789@sip.rtc.elevenlabs.io:5060;transport=tcp?X-Hermes-Call-Binding=0123456789abcdef0123456789abcdef" +
      "</Sip></Dial>",
  );
});

test("IEL-B7-2: Escape aller Attribute und der URI", () => {
  const inner = renderEinzeln([
    baueDialSip({
      username: "u&<",
      password: 'p&w<o"r\'d>',
      callerId: '+49"1',
      statusCallbackUrl: "https://a.test/x?callId=c&quelle=q",
      uri: "sip:a&b<c>@h",
    }),
  ]);
  assert.match(inner, /password="p&amp;w&lt;o&quot;r&apos;d&gt;"/);
  assert.match(inner, /username="u&amp;&lt;"/);
  assert.match(inner, /callerId="\+49&quot;1"/);
  assert.match(inner, /statusCallback="https:\/\/a\.test\/x\?callId=c&amp;quelle=q"/);
  assert.match(inner, /sip:a&amp;b&lt;c&gt;@h/);
  assert.ok(!inner.includes(`<o"r`), "Rohfolge <o\" darf nicht auftauchen");
});

test("IEL-B7-3: timeLimit-Grenzen, tabellengetrieben", () => {
  const min = DIAL_TIME_LIMIT_MIN_S;
  const max = DIAL_TIME_LIMIT_MAX_S;
  const faelle = [
    [1, min],
    [min - 1, min],
    [min, min],
    [DEFAULT_TIME_LIMIT_S, DEFAULT_TIME_LIMIT_S],
    [max, max],
    [max + 1, max],
    [FAR_ABOVE_DIAL_TIME_LIMIT_MAX_S, max],
  ];
  for (const [eingabe, erwartet] of faelle) {
    const inner = renderEinzeln([baueDialSip({ timeLimitS: eingabe })]);
    assert.match(inner, new RegExp(`timeLimit="${erwartet}"`), `timeLimitS=${eingabe}`);
  }
});

test("IEL-B7-4: timeLimit keine Zahl -> wirft ohne Wert", () => {
  for (const kaputt of [undefined, NaN, "7200"]) {
    assert.throws(
      () => renderDirectives([baueDialSip({ timeLimitS: kaputt })]),
      (err) => {
        assert.ok(!err.message.includes("pw-geheim"));
        assert.ok(!err.message.includes("hermes-sip"));
        assert.ok(!err.message.includes(DID));
        return true;
      },
    );
  }
});

test("IEL-B7-14: timeout-Grenzen, tabellengetrieben", () => {
  const min = DIAL_TIMEOUT_MIN_S;
  const max = DIAL_TIMEOUT_MAX_S;
  const faelle = [
    [1, min],
    [min - 1, min],
    [min, min],
    [max, max],
    [max + 1, max],
    [FAR_ABOVE_DIAL_TIMEOUT_MAX_S, max],
  ];
  for (const [eingabe, erwartet] of faelle) {
    const inner = renderEinzeln([baueDialSip({ timeoutS: eingabe })]);
    assert.match(inner, new RegExp(`timeout="${erwartet}"`), `timeoutS=${eingabe}`);
  }
});

test("IEL-B7-15: fehlendes/kaputtes timeoutS -> wirft statt timeout=\"undefined\" zu rendern", () => {
  for (const kaputt of [undefined, NaN, "20"]) {
    assert.throws(
      () => renderDirectives([baueDialSip({ timeoutS: kaputt })]),
      (err) => {
        assert.match(err.message, /timeoutS/);
        assert.ok(!err.message.includes("pw-geheim"));
        assert.ok(!err.message.includes("hermes-sip"));
        assert.ok(!err.message.includes(DID));
        return true;
      },
      `timeoutS=${kaputt}`,
    );
  }
});

test("IEP-P2-6: ringbackAudioUrl gesetzt -> audioUrl am Dial, Sip unveraendert", () => {
  const inner = renderEinzeln([baueDialSip({ ringbackAudioUrl: BEGRUESSUNGSLAUT_URL })]);
  assert.equal(
    inner,
    `<Dial audioUrl="${BEGRUESSUNGSLAUT_URL}" callerId="+4930123456789" timeout="20" timeLimit="7200">` +
      '<Sip username="hermes-sip" password="pw-geheim" statusCallback="https://agent.test/voice/el-bein?callId=call_1" statusCallbackEvent="answered">' +
      "sip:+4930123456789@sip.rtc.elevenlabs.io:5060;transport=tcp?X-Hermes-Call-Binding=0123456789abcdef0123456789abcdef" +
      "</Sip></Dial>",
  );
});

test("IEP-P2-7: ringbackAudioUrl fehlend, leer oder kein String -> byte-gleich zur Bestandsform", () => {
  const bestand = renderEinzeln([baueDialSip()]);
  for (const wert of [undefined, "", false, KEIN_STRING_ZAHL, null]) {
    const inner = renderEinzeln([baueDialSip({ ringbackAudioUrl: wert })]);
    assert.equal(inner, bestand, `ringbackAudioUrl=${JSON.stringify(wert)}`);
    assert.ok(!inner.includes("audioUrl"), `ringbackAudioUrl=${JSON.stringify(wert)}`);
  }
});

test("IEP-P2-8: die Ringback-URL wird escaped und sitzt genau einmal, nie am Sip", () => {
  const inner = renderEinzeln([baueDialSip({ ringbackAudioUrl: 'https://a.test/x?a=1&b=2"<' })]);
  assert.match(inner, /audioUrl="https:\/\/a\.test\/x\?a=1&amp;b=2&quot;&lt;"/);
  assert.equal(inner.split("audioUrl=").length - 1, EINMAL);
  assert.ok(!/<Sip[^>]*audioUrl/.test(inner));
});

test("IEL-B7-4b: fehlendes oder leeres Pflichtfeld -> wirft und nennt das Feld, aber keine Zugangsdaten", () => {
  for (const feld of ["uri", "username", "password", "callerId", "statusCallbackUrl"]) {
    for (const wert of [undefined, ""]) {
      assert.throws(
        () => renderDirectives([baueDialSip({ [feld]: wert })]),
        (err) => {
          assert.match(err.message, new RegExp(feld));
          assert.ok(!err.message.includes("pw-geheim"));
          assert.ok(!err.message.includes("hermes-sip"));
          assert.ok(!err.message.includes(DID));
          return true;
        },
        `Feld ${feld} ist ${JSON.stringify(wert)}`,
      );
    }
  }
});

test("IEL-B7-7: elSipUri fail-closed", () => {
  const didFaelle = ["+49@evil.example", "4930123456789", "+4930123456789;x", "", undefined];
  for (const did of didFaelle) {
    assert.throws(
      () => elSipUri({ did, token: TOKEN }),
      (err) => {
        assert.ok(!String(did).length || !err.message.includes(String(did)));
        return true;
      },
    );
  }
  for (const token of ["", undefined]) {
    assert.throws(() => elSipUri({ did: DID, token }));
  }
});

test("IEL-B7-8: Token wird kodiert und aendert die URI nicht", () => {
  const uri = elSipUri({ did: DID, token: "a b;c@d?e" });
  assert.ok(uri.endsWith("?X-Hermes-Call-Binding=a%20b%3Bc%40d%3Fe"));
  const host = "@sip.rtc.elevenlabs.io:5060;transport=tcp?";
  assert.equal(uri.split(host).length - 1, 1);
});

test("IEL-B7-9: die Kopfzeile aus der gewaehlten SIP-Adresse liest der Init-Webhook als Bindungs-Token", () => {
  assert.equal(EL_CALL_BINDING_SIP_HEADER, "X-Hermes-Call-Binding");
  const kopfzeilen = Object.fromEntries(new URLSearchParams(elSipUri({ did: DID, token: TOKEN }).split("?")[1]));
  assert.equal(callBindingTokenOf({ sip_headers: kopfzeilen }), TOKEN);
});

test("IEL-B7-11: redirectCall-Fehler ohne Secrets", async () => {
  stubFetch({
    ok: false,
    status: HTTP_UNPROCESSABLE,
    json: {
      errors: [{ code: "90018", title: "Call not active", detail: "secret-fragment " + API_KEY }],
    },
  });
  await assert.rejects(
    () => telnyxVoice.redirectCall("tnx_call_1", "https://agent.test/voice/x"),
    (err) => {
      assert.match(err.message, new RegExp(`HTTP ${HTTP_UNPROCESSABLE}`));
      assert.match(err.message, /90018/);
      assert.equal(err.providerStatus, HTTP_UNPROCESSABLE);
      assert.ok(!err.message.includes(API_KEY));
      assert.ok(!err.message.includes("secret-fragment"));
      assert.ok(!err.message.includes("detail"));
      return true;
    },
  );
});
