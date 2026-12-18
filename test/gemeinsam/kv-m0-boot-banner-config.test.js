import { after, test } from "node:test";
import assert from "node:assert/strict";
import { costConfigBannerLines } from "../../src/boot.js";
import { config as gebauteKonfiguration } from "../../src/config.ts";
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
    billing: { ...gebauteKonfiguration.billing, ...billing },
    llm: { claudeModel: "claude-haiku-4-5", briefingModel: "claude-sonnet-5", ...llm },
    voice: { elevenLabsPlayTts: { enabled: false, ...voice.elevenLabsPlayTts } },
  };
}

test("KV-M0-1: costConfigBannerLines folgt der aufgeloesten Config, NICHT process.env (Muster AL-P16-7)", () => {
  const opposite = {
    CLAUDE_MODEL: "opposite-claude-model",
    PRECALL_BRIEFING_MODEL: "opposite-briefing-model",
    ELEVENLABS_PLAY_TTS_ENABLED: "false",
    BILLING_FLUSH_EPOCH: "2099-01-01T00:00:00.000Z",
  };
  const savedEnv = Object.fromEntries(Object.keys(opposite).map((k) => [k, process.env[k]]));
  Object.assign(process.env, opposite);
  try {
    const config = bannerConfig({
      voice: { elevenLabsPlayTts: { enabled: true } },
    });
    const lines = costConfigBannerLines(config).join("\n");

    assert.match(lines, /CLAUDE_MODEL=claude-haiku-4-5/);
    assert.match(lines, /PRECALL_BRIEFING_MODEL=claude-sonnet-5/);
    assert.match(lines, /AKTIV \(ELEVENLABS_PLAY_TTS_ENABLED=true\)/);

    assert.doesNotMatch(lines, /opposite-claude-model/);
    assert.doesNotMatch(lines, /opposite-briefing-model/);
    assert.doesNotMatch(lines, /2099-01-01/);
    assert.doesNotMatch(lines, /aus \(ELEVENLABS_PLAY_TTS_ENABLED=false\)/);
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("KV-M0-2: das Banner hat weder eine Zahlungszeile noch eine Zeile der gestrichenen Kostenkorrektur", () => {
  const zeilen = costConfigBannerLines(bannerConfig());
  assert.doesNotMatch(zeilen.join("\n"), /Zahlungsabwicklung|PAYMENT_ENABLED/, "das Banner nennt keinen Zahlungsschalter mehr");
  assert.doesNotMatch(
    zeilen.join("\n"),
    /Cost-Truing-Typen|COST_TRUING_REQUIRED_RECORD_TYPES/,
    "die Kostenkorrektur ist gestrichen, das Banner nennt ihre Belegtypen nicht mehr",
  );
});

const ALLE_WERTE_GESETZT_ENV = {
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test_x",
  NUMBER_SETUP_FEE_CENTS: "500",
  ELEVENLABS_PLAY_TTS_ENABLED: "true",
  ...PLAN_PRICE_BOOT_ENV,
};

async function starteServerMitAllenWerten() {
  const srv = await starteHermes({
    env: {
      ...ALLE_WERTE_GESETZT_ENV,
      ANTHROPIC_API_KEY: "sk-ant-kv-m0-secret-darf-nirgends-auftauchen",
      TELNYX_API_KEY: "kv-m0-telnyx-key-darf-nirgends-auftauchen",
    },
  });
  const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
  assert.equal(res.status, 200);
  return srv;
}

test("KV-M0-4: der echte Boot druckt die Modellzeile genau einmal, keine Zahlungszeile und keine Zeile der Kostenkorrektur (BASE_ENV-Defaults, Muster AL-P16-8)", async () => {
  const srv = await starteHermes({});
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    const modellZeilen = srv.stdout.match(/Modelle: /g);
    assert.equal(modellZeilen ? modellZeilen.length : 0, 1, `erwartet genau eine Modelle-Zeile:\n${srv.stdout}`);
    assert.doesNotMatch(srv.stdout, /Zahlungsabwicklung|PAYMENT_ENABLED/, "das Banner nennt keinen Zahlungsschalter mehr");
    assert.doesNotMatch(srv.stdout, /BILLING_FLUSH_EPOCH/, "das Banner nennt keinen BILLING_FLUSH_EPOCH mehr");
    assert.doesNotMatch(srv.stdout, /Cost-Truing-Typen/, "die Kostenkorrektur ist gestrichen, das Banner nennt sie nicht mehr");
    assert.match(
      srv.stdout,
      /Modelle: CLAUDE_MODEL=claude-haiku-4-5 \| PRECALL_BRIEFING_MODEL=claude-sonnet-5 \| aus \(ELEVENLABS_PLAY_TTS_ENABLED=false\)/,
    );
  } finally {
    await srv.stop();
  }
});

test("KV-M0-5: alle Werte gesetzt - das Banner zeigt sie und leakt keines der STRIPE-Secrets", async () => {
  const srv = await starteServerMitAllenWerten();
  try {
    const stdout = srv.stdout;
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
  const srv = await starteServerMitAllenWerten();
  try {
    const bannerSection = bannerSectionFrom(srv.stdout);
    for (const { name, pattern } of SECRET_LEAK_PATTERNS) {
      assert.doesNotMatch(bannerSection, pattern, `Secret-Muster "${name}" im Boot-Banner gefunden`);
    }
  } finally {
    await srv.stop();
  }
});
