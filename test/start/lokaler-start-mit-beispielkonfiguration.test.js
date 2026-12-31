import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { BASE_ENV, EL_INBOUND_ACCESS_BOOT_ENV, PLAN_PRICE_BOOT_ENV, ROOT } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const BEISPIEL = join(ROOT, ".env.example");
const ECHTE_STRIPE_PRAEFIXE = ["sk_live_", "rk_live_", "sk_test_", "rk_test_"];
const DATENBANK_DER_TESTHILFE = "DATABASE_URL";
const STARTNUMMER_DER_TESTHILFE = ["BOOTSTRAP_E164", "BOOTSTRAP_PROVIDER"];
const DATENORDNER_DER_TESTHILFE = "DATA_DIR";
const EINRICHTUNGSGEBUEHR_CENT = "500";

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

function startUmgebung() {
  const beispiel = beispielWerte();
  const { [DATENBANK_DER_TESTHILFE]: beispielDatenbank, ...ohneDatenbank } = { ...beispiel, ...UEBERSCHREIBUNGEN };
  assert.equal(typeof beispielDatenbank, "string", ".env.example hat eine Zeile DATABASE_URL=");
  const gesetzt = new Set([...Object.keys(beispiel), ...Object.keys(UEBERSCHREIBUNGEN), DATENBANK_DER_TESTHILFE, DATENORDNER_DER_TESTHILFE]);
  const fremd = [...Object.keys(BASE_ENV), ...STARTNUMMER_DER_TESTHILFE].filter((name) => !gesetzt.has(name));
  return { ...Object.fromEntries(fremd.map((name) => [name, undefined])), ...ohneDatenbank };
}

test("in .env.example steht kein echter Stripe-Schlüssel", () => {
  const namenMitEchtemSchluessel = Object.entries(beispielWerte())
    .filter(([, wert]) => ECHTE_STRIPE_PRAEFIXE.some((praefix) => wert.startsWith(praefix)))
    .map(([name]) => name);
  assert.deepEqual(namenMitEchtemSchluessel, [], "Diese Namen haben in .env.example einen echten Stripe-Schlüssel. Er gehört nur in .env und muss bei Stripe gesperrt werden; gitleaks prüft .env.example nicht");
});

test("lokaler Start auf der Testdatenbank mit .env.example und nur den genannten Überschreibungen meldet sich bereit", async (t) => {
  const ergebnis = await starteHermesAufTestdatenbank({ env: startUmgebung() }).then(
    (srv) => ({ srv }),
    (fehler) => ({ fehler }),
  );
  if (ergebnis.srv) t.after(() => ergebnis.srv.stop());
  assert.equal(ergebnis.fehler?.message, undefined, "Erwartet: der lokale Start mit den Werten aus .env.example gelingt ohne echten Schlüssel");
});
