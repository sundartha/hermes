import assert from "node:assert/strict";
import { test } from "node:test";

import { assertConfig, config } from "../../src/config.ts";
import { STRIPE_START_LIVE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { fehlerausgabeVon } from "../gemeinsam/fehlerausgabe.js";
import { OPENAI_KOMPATIBEL } from "../gemeinsam/openai-anbieter.js";
import { CONFIG_REQUIRED_OK, makeConfigOverrides } from "../helpers.js";
import {
  mitUmgebung,
  PFLICHT_IN_JEDER_UMGEBUNG,
  PFLICHT_NUR_STAGING,
  PFLICHT_PRODUKTION_UND_STAGING,
  PFLICHT_SCHLUESSEL_GESETZT,
  PFLICHT_UMGEBUNG_GESETZT,
} from "../helpers/pflicht-umgebung.js";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const KUERZESTER_VERRATENER_TEIL = 8;
const FEHLT_ZEILE = /^\s+- fehlt\/ungueltig: (.+)$/gm;

const ATTRAPPEN = {
  TELNYX_API_BASE: "http://127.0.0.1:9",
  ELEVENLABS_API_BASE: "http://127.0.0.1:9",
};

const HOSTING = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  BETTERSTACK_ALERT_URL: "https://in.logs.betterstack.com/erfundener-eingang",
};

const UMGEBUNGEN = {
  staging: { ...HOSTING, ...ATTRAPPEN, ...PFLICHT_SCHLUESSEL_GESETZT, ELEVENLABS_ENVIRONMENT: "staging" },
  produktion: {
    ...HOSTING,
    ...ATTRAPPEN,
    ...PFLICHT_SCHLUESSEL_GESETZT,
    STRIPE_SECRET_KEY: STRIPE_START_LIVE_SCHLUESSEL,
    ELEVENLABS_ENVIRONMENT: "production",
  },
  lokal: { ...ATTRAPPEN, ...PFLICHT_SCHLUESSEL_GESETZT },
};

const PFLICHT_JE_UMGEBUNG = {
  staging: [...PFLICHT_IN_JEDER_UMGEBUNG, ...PFLICHT_NUR_STAGING, ...PFLICHT_PRODUKTION_UND_STAGING],
  produktion: [...PFLICHT_IN_JEDER_UMGEBUNG, ...PFLICHT_PRODUKTION_UND_STAGING],
  lokal: PFLICHT_IN_JEDER_UMGEBUNG,
};

const ALLE_PFLICHTNAMEN = PFLICHT_JE_UMGEBUNG.staging;

const { withConfigOverrides } = makeConfigOverrides(config);

function pruefeStart(umgebungName, { geaendert = {}, sprachmodell = {} }) {
  const { RENDER_EXTERNAL_URL, ELEVENLABS_ENVIRONMENT } = UMGEBUNGEN[umgebungName];
  const umgebung = { ...PFLICHT_UMGEBUNG_GESETZT, RENDER_EXTERNAL_URL, ELEVENLABS_ENVIRONMENT, ...geaendert };
  const uebrigeKonfiguration = {
    ...CONFIG_REQUIRED_OK,
    dashboardPassword: HOSTING.DASHBOARD_PASSWORD,
    skipTwilioSignatureCheck: false,
    publicUrlExplicit: true,
    betterstackAlertUrl: HOSTING.BETTERSTACK_ALERT_URL,
    stripeSecretKey: UMGEBUNGEN[umgebungName].STRIPE_SECRET_KEY,
    elevenLabsOutbound: { ...config.voice.elevenLabsOutbound, environment: ELEVENLABS_ENVIRONMENT },
    ...sprachmodell,
  };
  let erlaubt;
  const ausgabe = fehlerausgabeVon(() => {
    erlaubt = mitUmgebung(umgebung, () => withConfigOverrides(uebrigeKonfiguration, assertConfig));
  }).join("\n");
  return { erlaubt, ausgabe };
}

function startpruefung(umgebungName, geaendert = {}) {
  const { erlaubt, ausgabe } = pruefeStart(umgebungName, { geaendert });
  return { erlaubt, genannt: ALLE_PFLICHTNAMEN.filter((name) => ausgabe.includes(name)) };
}

function startpruefungOhneClaudeSchluessel(umgebungName, sprachmodell) {
  const { erlaubt, ausgabe } = pruefeStart(umgebungName, {
    geaendert: { ANTHROPIC_API_KEY: "" },
    sprachmodell: { ...sprachmodell, anthropicApiKey: "" },
  });
  return { erlaubt, fehlt: [...ausgabe.matchAll(FEHLT_ZEILE)].map(([, eintrag]) => eintrag) };
}

const ABBRUCH_JE_UMGEBUNG = {
  staging: "ELEVENLABS_API_KEY",
  produktion: "MINUTEN_PRO",
  lokal: "STRIPE_WEBHOOK_SECRET",
};

function verrateneTeile(ausgabe, werte) {
  const verraten = [];
  for (const wert of werte) {
    for (let anfang = 0; anfang + KUERZESTER_VERRATENER_TEIL <= wert.length; anfang += 1) {
      const teil = wert.slice(anfang, anfang + KUERZESTER_VERRATENER_TEIL);
      if (ausgabe.includes(teil)) verraten.push(teil);
    }
  }
  return verraten;
}

for (const [umgebungName, pflichtnamen] of Object.entries(PFLICHT_JE_UMGEBUNG)) {
  for (const name of pflichtnamen) {
    test(`Startprüfung ${umgebungName}: ist nur ${name} leer, wird der Start verweigert und genau dieser Name genannt`, () => {
      assert.deepEqual(startpruefung(umgebungName, { [name]: "" }), { erlaubt: false, genannt: [name] });
    });
  }

  test(`Startprüfung ${umgebungName}: ist alles gesetzt, ist der Start erlaubt und kein Name wird genannt`, () => {
    assert.deepEqual(startpruefung(umgebungName), { erlaubt: true, genannt: [] });
  });

  test(`Startprüfung ${umgebungName}: mit dem Anbieter anthropic und leerem ANTHROPIC_API_KEY wird der Start verweigert`, () => {
    assert.deepEqual(startpruefungOhneClaudeSchluessel(umgebungName, { llmProvider: "anthropic" }), {
      erlaubt: false,
      fehlt: ["ANTHROPIC_API_KEY (weil LLM_PROVIDER=anthropic)"],
    });
  });

  test(`Startprüfung ${umgebungName}: mit dem Anbieter openai-kompatibel ist der Start ohne ANTHROPIC_API_KEY erlaubt`, () => {
    assert.deepEqual(startpruefungOhneClaudeSchluessel(umgebungName, OPENAI_KOMPATIBEL), { erlaubt: true, fehlt: [] });
  });
}

for (const [umgebungName, name] of Object.entries(ABBRUCH_JE_UMGEBUNG)) {
  test(`Start ${umgebungName} mit leerem ${name}: Hermes endet mit Exit 1, nennt den Namen und verrät keinen Wert`, { timeout: ZEITGRENZE_MS }, async () => {
    const env = { ...UMGEBUNGEN[umgebungName], [name]: "" };
    const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({ env });
    assert.equal(code, 1, `erwartet: ohne ${name} endet der Start in ${umgebungName} mit Exit 1, Ausgabe:\n${output}`);
    assert.ok(output.includes(name), `erwartet: die Ausgabe nennt ${name}, Ausgabe:\n${output}`);
    const uebrigeWerte = Object.keys(PFLICHT_SCHLUESSEL_GESETZT).map((schluessel) => env[schluessel]);
    assert.deepEqual(verrateneTeile(output, uebrigeWerte), [], "kein Pflichtwert und kein Teil davon steht in der Ausgabe");
  });
}

for (const umgebungName of Object.keys(UMGEBUNGEN)) {
  test(`Start ${umgebungName} mit allen Pflichtwerten: der Server meldet sich bereit`, { timeout: ZEITGRENZE_MS }, async () => {
    const srv = await starteHermesAufTestdatenbank({ env: UMGEBUNGEN[umgebungName] });
    await srv.stop();
  });
}

const OHNE_STAGING_WERTE = Object.fromEntries(PFLICHT_NUR_STAGING.map((name) => [name, ""]));

for (const umgebungName of ["produktion", "lokal"]) {
  test(`Startprüfung ${umgebungName}: ohne jeden reinen Staging-Pflichtwert ist der Start erlaubt`, () => {
    assert.deepEqual(startpruefung(umgebungName, OHNE_STAGING_WERTE), { erlaubt: true, genannt: [] });
  });
}

test("Start produktion ohne jeden reinen Staging-Pflichtwert: der Server startet und warnt vor dem leeren TELNYX_API_KEY", { timeout: ZEITGRENZE_MS }, async () => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...UMGEBUNGEN.produktion, ...OHNE_STAGING_WERTE } });
  await srv.stop();
  assert.match(srv.stdout, /TELNYX_API_KEY ist leer/);
});
