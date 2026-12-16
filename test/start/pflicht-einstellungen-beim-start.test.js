import assert from "node:assert/strict";
import { test } from "node:test";

import { STRIPE_START_LIVE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { PFLICHT_IN_JEDER_UMGEBUNG, PFLICHT_NUR_STAGING, PFLICHT_PRODUKTION_UND_STAGING, PFLICHT_SCHLUESSEL_GESETZT } from "../helpers/pflicht-umgebung.js";
import { starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const KOPFZEILE = "[Konfiguration fatal] Boot wird verweigert:";
const KUERZESTER_VERRATENER_TEIL = 8;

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

const DATENBANK_DER_TESTHILFE = "DATABASE_URL";
const PFLICHT_OHNE_DATENBANK = PFLICHT_IN_JEDER_UMGEBUNG.filter((name) => name !== DATENBANK_DER_TESTHILFE);

const PFLICHT_JE_UMGEBUNG = {
  staging: [...PFLICHT_OHNE_DATENBANK, ...PFLICHT_NUR_STAGING, ...PFLICHT_PRODUKTION_UND_STAGING],
  produktion: [...PFLICHT_OHNE_DATENBANK, ...PFLICHT_PRODUKTION_UND_STAGING],
  lokal: PFLICHT_OHNE_DATENBANK,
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

async function startetUnd(env) {
  const srv = await starteHermesAufPglite({ env });
  try {
    return srv.stdout;
  } finally {
    await srv.stop();
  }
}

for (const [umgebungName, pflichtnamen] of Object.entries(PFLICHT_JE_UMGEBUNG)) {
  for (const name of pflichtnamen) {
    test(`Start ${umgebungName} mit leerem ${name}: Boot verweigert mit Exit 1, nennt nur den Namen`, { timeout: ZEITGRENZE_MS }, async () => {
      const env = { ...UMGEBUNGEN[umgebungName], [name]: "" };
      const { code, output } = await starteHermesAufPgliteBisAbbruch({ env });
      assert.equal(code, 1, `erwartet: ohne ${name} endet der Start in ${umgebungName} mit Exit 1, Ausgabe:\n${output}`);
      const zeilen = output.split("\n");
      assert.ok(zeilen.includes(KOPFZEILE), `erwartet: Kopfzeile genau "${KOPFZEILE}", Ausgabe:\n${output}`);
      assert.ok(zeilen.includes(`  - fehlt/ungueltig: ${name}`), `erwartet: Zeile "  - fehlt/ungueltig: ${name}", Ausgabe:\n${output}`);
      const uebrigeWerte = Object.entries(env)
        .filter(([schluessel]) => schluessel !== name && pflichtnamen.includes(schluessel))
        .map(([, wert]) => wert);
      assert.deepEqual(verrateneTeile(output, uebrigeWerte), [], "kein Pflichtwert und kein Teil davon steht in der Ausgabe");
    });
  }
}

for (const umgebungName of Object.keys(UMGEBUNGEN)) {
  test(`Start ${umgebungName} mit allen Pflichtwerten: der Server meldet sich bereit`, { timeout: ZEITGRENZE_MS }, async () => {
    const ausgabe = await startetUnd(UMGEBUNGEN[umgebungName]);
    assert.doesNotMatch(ausgabe, /Boot wird verweigert/);
  });
}

for (const umgebungName of ["produktion", "lokal"]) {
  test(`Start ${umgebungName} mit leerem TELNYX_API_KEY: der Server startet wie bisher mit Warnung`, { timeout: ZEITGRENZE_MS }, async () => {
    const ausgabe = await startetUnd({ ...UMGEBUNGEN[umgebungName], TELNYX_API_KEY: "" });
    assert.doesNotMatch(ausgabe, /Boot wird verweigert/);
    assert.match(ausgabe, /TELNYX_API_KEY/, "die bestehende Warnung zum leeren Telnyx-Schluessel bleibt");
  });

  test(`Start ${umgebungName} ohne jeden reinen Staging-Pflichtwert: der Server startet wie bisher`, { timeout: ZEITGRENZE_MS }, async () => {
    const ohneStagingWerte = Object.fromEntries(PFLICHT_NUR_STAGING.map((name) => [name, ""]));
    const ausgabe = await startetUnd({ ...UMGEBUNGEN[umgebungName], ...ohneStagingWerte });
    assert.doesNotMatch(ausgabe, /Boot wird verweigert/);
  });
}
