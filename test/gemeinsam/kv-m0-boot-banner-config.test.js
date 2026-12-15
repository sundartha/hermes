import { after, test } from "node:test";
import assert from "node:assert/strict";
import { costConfigBannerLines, UNSET_LABEL } from "../../src/boot.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const offeneServer = new Set();

async function starteHermes(...args) {
  const server = await starteHermesAufPglite(...args);
  offeneServer.add(server);
  return server;
}

after(async () => {
  for (const server of offeneServer) await server.stop();
});

function bannerConfig({ billing = {}, llm = {}, voice = {} } = {}) {
  return {
    billing: {
      paymentEnabled: false,
      costTruingRequiredRecordTypes: [],
      ...billing,
    },
    llm: { claudeModel: "claude-haiku-4-5", briefingModel: "claude-sonnet-5", ...llm },
    voice: { elevenLabsPlayTts: { enabled: false, ...voice.elevenLabsPlayTts } },
  };
}

test("KV-M0-1: costConfigBannerLines folgt der aufgeloesten Config, NICHT process.env (Muster AL-P16-7)", () => {
  const opposite = {
    PAYMENT_ENABLED: "false",
    CLAUDE_MODEL: "opposite-claude-model",
    PRECALL_BRIEFING_MODEL: "opposite-briefing-model",
    ELEVENLABS_PLAY_TTS_ENABLED: "false",
    BILLING_FLUSH_EPOCH: "2099-01-01T00:00:00.000Z",
    COST_TRUING_REQUIRED_RECORD_TYPES: "opposite-record-type",
  };
  const savedEnv = Object.fromEntries(Object.keys(opposite).map((k) => [k, process.env[k]]));
  Object.assign(process.env, opposite);
  try {
    const config = bannerConfig({
      billing: {
        paymentEnabled: true,
        costTruingRequiredRecordTypes: [],
      },
      voice: { elevenLabsPlayTts: { enabled: true } },
    });
    const lines = costConfigBannerLines(config).join("\n");

    assert.match(lines, /AKTIV \(PAYMENT_ENABLED=true\)/);
    assert.match(lines, /CLAUDE_MODEL=claude-haiku-4-5/);
    assert.match(lines, /PRECALL_BRIEFING_MODEL=claude-sonnet-5/);
    assert.match(lines, /AKTIV \(ELEVENLABS_PLAY_TTS_ENABLED=true\)/);

    assert.doesNotMatch(lines, /opposite-claude-model/);
    assert.doesNotMatch(lines, /opposite-briefing-model/);
    assert.doesNotMatch(lines, /opposite-record-type/);
    assert.doesNotMatch(lines, /2099-01-01/);
    assert.doesNotMatch(lines, /aus \(PAYMENT_ENABLED=false\)/);
    assert.doesNotMatch(lines, /aus \(ELEVENLABS_PLAY_TTS_ENABLED=false\)/);
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("KV-M0-2: COST_TRUING_REQUIRED_RECORD_TYPES zeigt bei leer den Literal-String, die Zahlungszeile nennt keinen BILLING_FLUSH_EPOCH", () => {
  const config = bannerConfig({ billing: { costTruingRequiredRecordTypes: [] } });
  const [paymentLine, costTruingLine] = costConfigBannerLines(config);
  assert.equal(paymentLine, "Zahlungsabwicklung: aus (PAYMENT_ENABLED=false)", "die Zahlungszeile nennt nur noch den Schalter");
  assert.equal(costTruingLine, `Cost-Truing-Typen: COST_TRUING_REQUIRED_RECORD_TYPES=${UNSET_LABEL}`);
});

test("KV-M0-3: die fuenf nicht-nullbaren Felder zeigen NIE UNSET_LABEL, auch auf ihrem Fallback-Wert (Gegenprobe zu KV-M0-2)", () => {
  const config = bannerConfig({
    billing: {
      paymentEnabled: false,
      costTruingRequiredRecordTypes: ["sip-trunking"],
    },
    voice: { elevenLabsPlayTts: { enabled: false } },
  });
  const lines = costConfigBannerLines(config);
  for (const line of lines) {
    assert.doesNotMatch(line, new RegExp(UNSET_LABEL), `Zeile darf "${UNSET_LABEL}" nicht zeigen: ${line}`);
  }
});

const ALL_SIX_SET_ENV = {
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test_x",
  NUMBER_SETUP_FEE_CENTS: "500",
  COST_TRUING_REQUIRED_RECORD_TYPES:
    "sip-trunking,call-control,speech-to-text,text-to-speech,recording,ai-voice-assistant",
  ELEVENLABS_PLAY_TTS_ENABLED: "true",
  ...PLAN_PRICE_BOOT_ENV,
};

async function startAllSixSetServer() {
  const srv = await starteHermes({
    env: {
      ...ALL_SIX_SET_ENV,
      ANTHROPIC_API_KEY: "sk-ant-kv-m0-secret-darf-nirgends-auftauchen",
      TELNYX_API_KEY: "kv-m0-telnyx-key-darf-nirgends-auftauchen",
    },
  });
  const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
  assert.equal(res.status, 200);
  return srv;
}

test("KV-M0-4: der echte Boot druckt alle drei Zeilen genau einmal (BASE_ENV-Defaults, Muster AL-P16-8)", async () => {
  const srv = await starteHermes({});
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    for (const label of ["Zahlungsabwicklung", "Cost-Truing-Typen", "Modelle"]) {
      const hits = srv.stdout.match(new RegExp(`${label}: `, "g"));
      assert.equal(hits ? hits.length : 0, 1, `erwartet genau eine ${label}-Zeile:\n${srv.stdout}`);
    }
    assert.match(
      srv.stdout,
      /Zahlungsabwicklung: aus \(PAYMENT_ENABLED=false\)/,
    );
    assert.doesNotMatch(srv.stdout, /BILLING_FLUSH_EPOCH/, "das Banner nennt keinen BILLING_FLUSH_EPOCH mehr");
    assert.match(
      srv.stdout,
      /Cost-Truing-Typen: COST_TRUING_REQUIRED_RECORD_TYPES=sip-trunking,call-control/,
    );
    assert.match(
      srv.stdout,
      /Modelle: CLAUDE_MODEL=claude-haiku-4-5 \| PRECALL_BRIEFING_MODEL=claude-sonnet-5 \| aus \(ELEVENLABS_PLAY_TTS_ENABLED=false\)/,
    );
  } finally {
    await srv.stop();
  }
});

test("KV-M0-5: alle sechs Werte gesetzt - das Banner zeigt sie und leakt keines der STRIPE-Secrets", async () => {
  const srv = await startAllSixSetServer();
  try {
    const stdout = srv.stdout;
    assert.match(stdout, /AKTIV \(PAYMENT_ENABLED=true\)/);
    assert.match(
      stdout,
      /COST_TRUING_REQUIRED_RECORD_TYPES=sip-trunking,call-control,speech-to-text,text-to-speech,recording,ai-voice-assistant/,
    );
    assert.match(stdout, /AKTIV \(ELEVENLABS_PLAY_TTS_ENABLED=true\)/);
    assert.doesNotMatch(stdout, /sk_test_x/);
    assert.doesNotMatch(stdout, /whsec_test_x/);
  } finally {
    await srv.stop();
  }
});

const SECRET_LEAK_PATTERNS = [
  { name: "sk_-Praefix", pattern: /sk_/ },
  { name: "sk--Praefix", pattern: /sk-/ },
  { name: "Bearer-Header", pattern: /Bearer /i },
  { name: "KEY=-Zuweisung", pattern: /KEY=/ },
  { name: "SECRET=-Zuweisung", pattern: /SECRET=/ },
  { name: "TOKEN=-Zuweisung", pattern: /TOKEN=/ },
  { name: "PASSWORD=-Zuweisung", pattern: /PASSWORD=/i },
  { name: "lange Hex-Zeichenkette (>64)", pattern: /[0-9a-f]{65,}/i },
  { name: "lange Base64-Zeichenkette (>=40)", pattern: /[A-Za-z0-9+/]{40,}={0,2}/ },
];

function bannerSectionFrom(stdout) {
  const start = stdout.indexOf("Hermes Gateway laeuft auf");
  assert.ok(start >= 0, "Banner-Startmarke 'Hermes Gateway laeuft auf' nicht im Boot-Log gefunden");
  return stdout.slice(start);
}

test("KV-M0-6: kein Secret-Muster in der GESAMTEN Boot-Banner-Ausgabe (bleibender Wert der Phase)", async () => {
  const srv = await startAllSixSetServer();
  try {
    const bannerSection = bannerSectionFrom(srv.stdout);
    for (const { name, pattern } of SECRET_LEAK_PATTERNS) {
      assert.doesNotMatch(bannerSection, pattern, `Secret-Muster "${name}" im Boot-Banner gefunden`);
    }
  } finally {
    await srv.stop();
  }
});
