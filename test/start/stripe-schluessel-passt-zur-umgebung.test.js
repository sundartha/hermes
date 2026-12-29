import assert from "node:assert/strict";
import { test } from "node:test";

import { assertConfig, config } from "../../src/config.ts";
import {
  STRIPE_START_LIVE_SCHLUESSEL,
  STRIPE_START_LIVE_SCHLUESSEL_EINGESCHRAENKT,
  STRIPE_START_LIVE_SCHLUESSEL_OEFFENTLICH,
  STRIPE_START_SCHLUESSEL_OHNE_ART,
  STRIPE_START_SCHLUESSEL_OHNE_MODUS,
  STRIPE_START_TEST_SCHLUESSEL,
  STRIPE_START_TEST_SCHLUESSEL_EINGESCHRAENKT,
  STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { fehlerausgabeVon } from "../gemeinsam/fehlerausgabe.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { CONFIG_REQUIRED_OK, makeConfigOverrides } from "../helpers.js";
import { mitPflichtwertenInDerUmgebung } from "../helpers/pflicht-umgebung.js";
import { starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";

const HOSTING_ADRESSE = "https://agent.onrender.com";
const ALARM_ADRESSE = "https://in.logs.betterstack.com/erfundener-eingang";
const ERFUNDENER_TEIL = "erfunden_startpruefung";
const BOOT_VERWEIGERT = /Boot wird verweigert/;
const TESTMODUS_BEFUND = /^(?=.*STRIPE_SECRET_KEY)(?=.*Testmodus).*$/m;
const FEHLT_BEFUND = /fehlt\/ungueltig: STRIPE_SECRET_KEY/;
const LIVE_BEFUND = /^(?=.*STRIPE_SECRET_KEY)(?=.*Live-Schlüssel)(?=.*Staging).*$/m;
const OEFFENTLICHER_SCHLUESSEL_BEFUND = /STRIPE_PUBLISHABLE_KEY/;
const OEFFENTLICHER_STAGING_BEFUND = /^(?=.*STRIPE_PUBLISHABLE_KEY)(?=.*Staging).*$/m;

const HOSTING_UMGEBUNG = {
  RENDER_EXTERNAL_URL: HOSTING_ADRESSE,
  MINUTEN_BESTAND_STARTER: "30",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  BETTERSTACK_ALERT_URL: ALARM_ADRESSE,
};

const withConfigOverrides = mitPflichtwertenInDerUmgebung(makeConfigOverrides(config).withConfigOverrides);

async function startversuch(env) {
  try {
    return await starteHermesAufPgliteBisAbbruch({ env: { ...HOSTING_UMGEBUNG, ...env } });
  } catch (fehler) {
    return { code: null, output: fehler.message };
  }
}

function pruefeStart({ hosting, elevenLabsUmgebung, stripeSecretKey, stripePublishableKey = "" }) {
  const vorher = process.env.RENDER_EXTERNAL_URL;
  process.env.RENDER_EXTERNAL_URL = hosting ? HOSTING_ADRESSE : "";
  let erlaubt;
  try {
    const zeilen = fehlerausgabeVon(() => {
      erlaubt = withConfigOverrides(
        {
          ...CONFIG_REQUIRED_OK,
          ...pgSpeicherKonfiguration("postgres://x"),
          dashboardPassword: "prod-geheim",
          skipTwilioSignatureCheck: false,
          publicUrlExplicit: true,
          betterstackAlertUrl: ALARM_ADRESSE,
          stripeSecretKey,
          stripePublishableKey,
          elevenLabsOutbound: { ...config.voice.elevenLabsOutbound, environment: elevenLabsUmgebung },
        },
        () => assertConfig(),
      );
    });
    return { erlaubt, ausgabe: zeilen.join("\n") };
  } finally {
    if (vorher === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = vorher;
  }
}

const STARTABBRUCH = [
  ["Live-Hosting mit Testschlüssel", { STRIPE_SECRET_KEY: STRIPE_START_TEST_SCHLUESSEL }, TESTMODUS_BEFUND],
  [
    "Staging mit Live-Schlüssel",
    { ELEVENLABS_ENVIRONMENT: "staging", STRIPE_SECRET_KEY: STRIPE_START_LIVE_SCHLUESSEL },
    LIVE_BEFUND,
  ],
  [
    "Live-Hosting mit veröffentlichbarem Testschlüssel",
    { STRIPE_SECRET_KEY: STRIPE_START_LIVE_SCHLUESSEL, STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH },
    OEFFENTLICHER_SCHLUESSEL_BEFUND,
  ],
  [
    "Staging mit veröffentlichbarem Live-Schlüssel",
    {
      ELEVENLABS_ENVIRONMENT: "staging",
      STRIPE_SECRET_KEY: STRIPE_START_TEST_SCHLUESSEL,
      STRIPE_PUBLISHABLE_KEY: STRIPE_START_LIVE_SCHLUESSEL_OEFFENTLICH,
    },
    OEFFENTLICHER_STAGING_BEFUND,
  ],
];

for (const [name, env, befund] of STARTABBRUCH) {
  test(`${name}: der Dienst startet nicht und nennt den Grund ohne den Schlüssel`, async () => {
    const { code, output } = await startversuch(env);
    assert.ok(code !== null && code !== 0, `erwartet: Hermes beendet sich mit Exit ungleich 0, erhalten Exit ${code}:\n${output}`);
    assert.match(output, BOOT_VERWEIGERT);
    assert.match(output, befund);
    assert.ok(!output.includes(ERFUNDENER_TEIL), "der Schlüssel steht nie in der Ausgabe");
  });
}

const VERWEIGERT = [
  ["production", STRIPE_START_TEST_SCHLUESSEL, "sk_test_", TESTMODUS_BEFUND],
  ["production", STRIPE_START_TEST_SCHLUESSEL_EINGESCHRAENKT, "rk_test_", TESTMODUS_BEFUND],
  ["staging", STRIPE_START_LIVE_SCHLUESSEL, "sk_live_", LIVE_BEFUND],
  ["staging", STRIPE_START_LIVE_SCHLUESSEL_EINGESCHRAENKT, "rk_live_", LIVE_BEFUND],
];

for (const [elevenLabsUmgebung, stripeSecretKey, muster, befund] of VERWEIGERT) {
  test(`Hosting (${elevenLabsUmgebung}) mit ${muster}…: Startprüfung verweigert`, () => {
    const { erlaubt, ausgabe } = pruefeStart({ hosting: true, elevenLabsUmgebung, stripeSecretKey });
    assert.equal(erlaubt, false, `erwartet: ein Schlüssel ${muster}… verhindert den Start in ${elevenLabsUmgebung}`);
    assert.match(ausgabe, BOOT_VERWEIGERT);
    assert.match(ausgabe, befund);
    assert.ok(!ausgabe.includes(ERFUNDENER_TEIL), "der Schlüssel steht nie in der Ausgabe");
  });
}

const ERLAUBT = [
  ["Hosting live mit sk_live_…", true, "production", STRIPE_START_LIVE_SCHLUESSEL],
  ["Hosting live mit rk_live_…", true, "production", STRIPE_START_LIVE_SCHLUESSEL_EINGESCHRAENKT],
  [
    "Hosting live mit sk_live_…, das sk_test_ im Inneren trägt",
    true,
    "production",
    `${STRIPE_START_LIVE_SCHLUESSEL}_sk_test_innen`,
  ],
  [
    "Staging mit sk_test_…, das rk_live_ im Inneren trägt",
    true,
    "staging",
    `${STRIPE_START_TEST_SCHLUESSEL}_rk_live_innen`,
  ],
  ["Staging mit sk_test_…", true, "staging", STRIPE_START_TEST_SCHLUESSEL],
  ["Staging mit rk_test_…", true, "staging", STRIPE_START_TEST_SCHLUESSEL_EINGESCHRAENKT],
  ["lokal mit sk_test_…", false, "production", STRIPE_START_TEST_SCHLUESSEL],
  ["lokal in der Staging-Umgebung mit sk_live_…", false, "staging", STRIPE_START_LIVE_SCHLUESSEL],
];

for (const [name, hosting, elevenLabsUmgebung, stripeSecretKey] of ERLAUBT) {
  test(`${name}: Startprüfung ohne Befund zum Stripe-Schlüssel`, () => {
    const { erlaubt, ausgabe } = pruefeStart({ hosting, elevenLabsUmgebung, stripeSecretKey });
    assert.equal(erlaubt, true, ausgabe);
    assert.doesNotMatch(ausgabe, /STRIPE_SECRET_KEY/);
  });
}

const LEERER_SCHLUESSEL = [
  ["Hosting live mit leerem Schlüssel", true, "production"],
  ["Staging mit leerem Schlüssel", true, "staging"],
  ["lokal mit leerem Schlüssel", false, "production"],
];

for (const [name, hosting, elevenLabsUmgebung] of LEERER_SCHLUESSEL) {
  test(`${name}: Startprüfung verweigert, weil der Schlüssel fehlt, nicht wegen des Modus`, () => {
    const { erlaubt, ausgabe } = pruefeStart({ hosting, elevenLabsUmgebung, stripeSecretKey: "" });
    assert.equal(erlaubt, false, "ohne STRIPE_SECRET_KEY kein Start");
    assert.match(ausgabe, BOOT_VERWEIGERT);
    assert.match(ausgabe, FEHLT_BEFUND);
    assert.doesNotMatch(ausgabe, TESTMODUS_BEFUND);
    assert.doesNotMatch(ausgabe, LIVE_BEFUND);
  });
}

const PASSENDER_GEHEIMER_SCHLUESSEL = {
  production: STRIPE_START_LIVE_SCHLUESSEL,
  staging: STRIPE_START_TEST_SCHLUESSEL,
};

const OEFFENTLICHER_SCHLUESSEL_VERWEIGERT = [
  ["production", "dem Testschlüssel pk_test_…", STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH, OEFFENTLICHER_SCHLUESSEL_BEFUND],
  ["staging", "dem Live-Schlüssel pk_live_…", STRIPE_START_LIVE_SCHLUESSEL_OEFFENTLICH, OEFFENTLICHER_STAGING_BEFUND],
  ["production", "dem geheimen Schlüssel sk_live_…", STRIPE_START_LIVE_SCHLUESSEL, OEFFENTLICHER_SCHLUESSEL_BEFUND],
  ["production", "dem geheimen Schlüssel rk_live_…", STRIPE_START_LIVE_SCHLUESSEL_EINGESCHRAENKT, OEFFENTLICHER_SCHLUESSEL_BEFUND],
  ["staging", "dem geheimen Schlüssel sk_test_…", STRIPE_START_TEST_SCHLUESSEL, OEFFENTLICHER_STAGING_BEFUND],
  ["staging", "dem geheimen Schlüssel rk_test_…", STRIPE_START_TEST_SCHLUESSEL_EINGESCHRAENKT, OEFFENTLICHER_STAGING_BEFUND],
  ["production", "einem Wert ohne Modus (pk_…)", STRIPE_START_SCHLUESSEL_OHNE_MODUS, OEFFENTLICHER_SCHLUESSEL_BEFUND],
  ["staging", "einem Wert ohne Modus (pk_…)", STRIPE_START_SCHLUESSEL_OHNE_MODUS, OEFFENTLICHER_STAGING_BEFUND],
  ["production", "einem Wert, der kein Stripe-Schlüssel ist", STRIPE_START_SCHLUESSEL_OHNE_ART, OEFFENTLICHER_SCHLUESSEL_BEFUND],
  ["staging", "einem Wert, der kein Stripe-Schlüssel ist", STRIPE_START_SCHLUESSEL_OHNE_ART, OEFFENTLICHER_STAGING_BEFUND],
  [
    "production",
    "dem geheimen Schlüssel sk_live_…, der pk_live_ im Inneren trägt",
    `${STRIPE_START_LIVE_SCHLUESSEL}_pk_live_innen`,
    OEFFENTLICHER_SCHLUESSEL_BEFUND,
  ],
];

for (const [elevenLabsUmgebung, wert, stripePublishableKey, befund] of OEFFENTLICHER_SCHLUESSEL_VERWEIGERT) {
  test(`Hosting (${elevenLabsUmgebung}) mit ${wert} als veröffentlichbarem Schlüssel: Startprüfung verweigert`, () => {
    const { erlaubt, ausgabe } = pruefeStart({
      hosting: true,
      elevenLabsUmgebung,
      stripeSecretKey: PASSENDER_GEHEIMER_SCHLUESSEL[elevenLabsUmgebung],
      stripePublishableKey,
    });
    assert.equal(erlaubt, false, `erwartet: ${wert} in STRIPE_PUBLISHABLE_KEY verhindert den Start in ${elevenLabsUmgebung}`);
    assert.match(ausgabe, BOOT_VERWEIGERT);
    assert.match(ausgabe, befund);
    assert.ok(!ausgabe.includes(ERFUNDENER_TEIL), "der Schlüssel steht nie in der Ausgabe");
  });
}

test("Hosting live mit zwei Testschlüsseln: Startprüfung nennt beide Einstellungen auf einmal", () => {
  const { erlaubt, ausgabe } = pruefeStart({
    hosting: true,
    elevenLabsUmgebung: "production",
    stripeSecretKey: STRIPE_START_TEST_SCHLUESSEL,
    stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  });
  assert.equal(erlaubt, false);
  assert.match(ausgabe, TESTMODUS_BEFUND);
  assert.match(ausgabe, OEFFENTLICHER_SCHLUESSEL_BEFUND);
  assert.ok(!ausgabe.includes(ERFUNDENER_TEIL), "der Schlüssel steht nie in der Ausgabe");
});

const OEFFENTLICHER_SCHLUESSEL_ERLAUBT = [
  ["Hosting live mit pk_live_…", true, "production", STRIPE_START_LIVE_SCHLUESSEL_OEFFENTLICH],
  ["Staging mit pk_test_…", true, "staging", STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH],
  [
    "Hosting live mit pk_live_…, das pk_test_ im Inneren trägt",
    true,
    "production",
    `${STRIPE_START_LIVE_SCHLUESSEL_OEFFENTLICH}_pk_test_innen`,
  ],
  ["Hosting live ohne veröffentlichbaren Schlüssel", true, "production", ""],
  ["Staging ohne veröffentlichbaren Schlüssel", true, "staging", ""],
  ["lokal mit pk_test_…", false, "production", STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH],
  ["lokal in der Staging-Umgebung mit pk_live_…", false, "staging", STRIPE_START_LIVE_SCHLUESSEL_OEFFENTLICH],
  ["lokal mit einem Wert, der kein Stripe-Schlüssel ist", false, "production", STRIPE_START_SCHLUESSEL_OHNE_ART],
];

for (const [name, hosting, elevenLabsUmgebung, stripePublishableKey] of OEFFENTLICHER_SCHLUESSEL_ERLAUBT) {
  test(`${name}: Startprüfung ohne Befund zum veröffentlichbaren Schlüssel`, () => {
    const { erlaubt, ausgabe } = pruefeStart({
      hosting,
      elevenLabsUmgebung,
      stripeSecretKey: PASSENDER_GEHEIMER_SCHLUESSEL[elevenLabsUmgebung],
      stripePublishableKey,
    });
    assert.equal(erlaubt, true, ausgabe);
    assert.doesNotMatch(ausgabe, OEFFENTLICHER_SCHLUESSEL_BEFUND);
  });
}
