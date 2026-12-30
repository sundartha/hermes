import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { BASE_ENV, EL_INBOUND_ACCESS_BOOT_ENV, PLAN_PRICE_BOOT_ENV, ROOT } from "../helpers.js";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";

const BEISPIEL = join(ROOT, ".env.example");
const LOKALE_PFLICHTNAMEN = ["ANTHROPIC_API_KEY", "DATABASE_URL", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"];
const ECHTE_STRIPE_PRAEFIXE = ["sk_live_", "rk_live_", "sk_test_", "rk_test_"];
const NIE_UEBERSCHRIEBEN = ["ANTHROPIC_API_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "TELNYX_API_KEY", "ELEVENLABS_API_KEY"];
const DATENBANK_DER_TESTHILFE = "DATABASE_URL";
const STARTNUMMER_DER_TESTHILFE = ["BOOTSTRAP_E164", "BOOTSTRAP_PROVIDER"];
const DATENORDNER_DER_TESTHILFE = "DATA_DIR";
const EINRICHTUNGSGEBUEHR_CENT = "500";
const FEHLT_ZEILE = /^\s+- fehlt\/ungueltig: (\S+)$/gm;

const UEBERSCHREIBUNGEN = Object.freeze({
  PORT: "0",
  PUBLIC_URL: "http://localhost:3000",
  NUMBER_SETUP_FEE_CENTS: EINRICHTUNGSGEBUEHR_CENT,
  OUTAGE_ALERT_WINDOW_MS: "0",
  ELEVENLABS_INBOUND_BEGRUESSUNGSLAUT_ENABLED: "false",
  PLATFORM_SPEND_WARN_PERCENT: "0",
  ...PLAN_PRICE_BOOT_ENV,
  COST_TRUING_REQUIRED_RECORD_TYPES: BASE_ENV.COST_TRUING_REQUIRED_RECORD_TYPES,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
});

function beispielWerte() {
  const werte = {};
  for (const zeile of readFileSync(BEISPIEL, "utf8").split("\n")) {
    const treffer = zeile.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (!treffer) continue;
    const [, name, rest] = treffer;
    werte[name] = rest.split("#")[0].trim();
  }
  return werte;
}

function startUmgebung(abweichung = {}) {
  const beispiel = beispielWerte();
  const { [DATENBANK_DER_TESTHILFE]: beispielDatenbank, ...ohneDatenbank } = { ...beispiel, ...UEBERSCHREIBUNGEN, ...abweichung };
  assert.equal(typeof beispielDatenbank, "string", ".env.example hat eine Zeile DATABASE_URL=");
  const gesetzt = new Set([...Object.keys(beispiel), ...Object.keys(UEBERSCHREIBUNGEN), DATENBANK_DER_TESTHILFE, DATENORDNER_DER_TESTHILFE]);
  const fremd = [...Object.keys(BASE_ENV), ...STARTNUMMER_DER_TESTHILFE].filter((name) => !gesetzt.has(name));
  return { ...Object.fromEntries(fremd.map((name) => [name, undefined])), ...ohneDatenbank };
}

test("für jeden lokalen Pflichtnamen steht in .env.example ein Platzhalter, der kein echter Stripe-Schlüssel ist", () => {
  const beispiel = beispielWerte();
  for (const name of LOKALE_PFLICHTNAMEN) {
    assert.ok(beispiel[name], `Erwartet: .env.example hat für ${name} einen Platzhalter, damit der lokale Start ohne echten Schlüssel gelingt`);
    assert.ok(!ECHTE_STRIPE_PRAEFIXE.some((praefix) => beispiel[name].startsWith(praefix)), `Erwartet: der Platzhalter für ${name} beginnt nicht wie ein echter Stripe-Schlüssel`);
  }
});

test("die Überschreibungen des lokalen Starts enthalten keinen Schlüssel für Anthropic, Stripe, Telnyx oder ElevenLabs", () => {
  for (const name of NIE_UEBERSCHRIEBEN) assert.ok(!Object.hasOwn(UEBERSCHREIBUNGEN, name), `${name} kommt aus .env.example, nicht aus den Überschreibungen`);
});

test("lokaler Start auf der Testdatenbank mit .env.example und nur den genannten Überschreibungen meldet sich bereit", async (t) => {
  const ergebnis = await starteHermesAufTestdatenbank({ env: startUmgebung() }).then(
    (srv) => ({ srv }),
    (fehler) => ({ fehler }),
  );
  if (ergebnis.srv) t.after(() => ergebnis.srv.stop());
  assert.equal(ergebnis.fehler?.message, undefined, "Erwartet: der lokale Start mit den Werten aus .env.example gelingt ohne echten Schlüssel");
});

test("fehlt im selben Aufbau der Platzhalter für STRIPE_WEBHOOK_SECRET, bricht der Start genau mit diesem Namen ab", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({ env: startUmgebung({ STRIPE_WEBHOOK_SECRET: "" }) });
  assert.notEqual(code, 0, output);
  assert.match(output, /Boot wird verweigert/, output);
  const fehlend = [...output.matchAll(FEHLT_ZEILE)].map(([, name]) => name);
  assert.deepEqual(fehlend, ["STRIPE_WEBHOOK_SECRET"], `Erwartet: nur STRIPE_WEBHOOK_SECRET fehlt, alle übrigen Pflichtwerte kommen aus .env.example. Ausgabe:\n${output}`);
});
