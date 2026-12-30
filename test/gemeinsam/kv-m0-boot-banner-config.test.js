import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import {
  ANTHROPIC_STARTBANNER_SCHLUESSEL,
  STRIPE_STARTBANNER_GEHEIMNIS,
  STRIPE_STARTBANNER_SCHLUESSEL,
  TELNYX_STARTBANNER_SCHLUESSEL,
} from "./erfundene-geheimnisse.js";

const GEHEIME_WERTE = {
  STRIPE_SECRET_KEY: STRIPE_STARTBANNER_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_STARTBANNER_GEHEIMNIS,
  ANTHROPIC_API_KEY: ANTHROPIC_STARTBANNER_SCHLUESSEL,
  TELNYX_API_KEY: TELNYX_STARTBANNER_SCHLUESSEL,
};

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

test("Start mit allen Stripe-Schlüsseln: kein geheimer Wert steht im Log, das Startbanner zeigt nichts, was wie ein Geheimnis aussieht", async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...PLAN_PRICE_BOOT_ENV, NUMBER_SETUP_FEE_CENTS: "500", ELEVENLABS_PLAY_TTS_ENABLED: "true", ...GEHEIME_WERTE },
  });
  t.after(() => srv.stop());
  assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
  for (const [name, wert] of Object.entries(GEHEIME_WERTE)) {
    assert.equal(srv.stdout.includes(wert), false, `der Wert von ${name} steht im Startlog`);
  }
  const banner = bannerSectionFrom(srv.stdout);
  for (const { name, pattern } of SECRET_LEAK_PATTERNS) {
    assert.doesNotMatch(banner, pattern, `Geheimnis-Muster "${name}" im Startbanner gefunden`);
  }
});
