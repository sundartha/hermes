import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { ersatzEinstellungen, hermesEinstellungen } from "../../scripts/last/nachbau-einstellungen.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { BASE_ENV } from "../helpers.js";
import { ZAHLUNGSSTATUS } from "../helpers/rueckkehr-nach-kauf.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteDurchleitung, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { meldeBeiHermesAn } from "./kundenweg-gegen-ersatz.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const BEZAHLTE_KASSEN = "/v1/checkout/sessions?status=complete&limit=100";
const TREIBER = fileURLToPath(new URL("./k6-gegen-hermes.mjs", import.meta.url));
const AUFRUFKENNUNG = "1800000000000-0";
const EMAIL = `k6-${AUFRUFKENNUNG}-neukunden-0@last.invalid`;

function umgebungWieImNachbau({ ersatz, telnyxSchluessel }) {
  const werte = hermesEinstellungen({ hermes: BASE_ENV.PUBLIC_URL, ersatz: ersatz.url, telnyxSchluessel });
  const vomTestserver = new Set(["PORT", "DATABASE_URL"]);
  return Object.fromEntries(Object.entries(werte).filter(([name, wert]) => wert !== undefined && !vomTestserver.has(name)));
}

async function kaufeMitDemLasttreiber({ srv, ersatz }) {
  const konfig = { art: "spitze", kundenweg: true, ziele: [BASE_ENV.PUBLIC_URL], ersatz: ersatz.url, ersatzZugang: ERSATZ_ZUGANG_TESTWERT, aufrufkennung: AUFRUFKENNUNG };
  const { stderr } = await promisify(execFile)(process.execPath, [TREIBER, JSON.stringify({ konfig, hermes: srv.localUrl })], { env: kindUmgebung(), timeout: ZEITGRENZE_MS });
  return stderr;
}

test("Kauft ein neuer Lasttest-Kunde im Nachbau über die Kasse auf unserer Seite, ist er danach bei Hermes aktiv mit Tarif starter und Karte, und Hermes ruft beim Ersatz nichts Unbekanntes auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, ersatzEinstellungen({ hermes: durchleitung.url }));
  const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
  const srv = await starteHermesAufTestdatenbank({ env: umgebungWieImNachbau({ ersatz, telnyxSchluessel }) });
  try {
    durchleitung.zeigeAuf(srv.localUrl);

    const fehlerzeilen = await kaufeMitDemLasttreiber({ srv, ersatz });
    assert.equal(fehlerzeilen, "", "der Lasttreiber kommt ohne Fehlerzeile vom Login über den Kauf bis zur Nummer");

    const hermes = (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });
    const antwort = await hermes(ZAHLUNGSSTATUS, { headers: { cookie: await meldeBeiHermesAn(hermes, ersatz, EMAIL) } });
    assert.equal(antwort.status, HTTP_OK);
    const { status, planSlug, hasCard } = await antwort.json();
    assert.deepEqual({ status, planSlug, hasCard }, { status: "active", planSlug: "starter", hasCard: true });
    const kassen = await (await ersatz.hole(BEZAHLTE_KASSEN, { headers: ZUGANGS_KOPF })).json();
    assert.deepEqual(kassen.data.map((kasse) => kasse.ui_mode), ["elements"], "bei Stripe liegt genau ein Kauf, und er kam über die Kasse auf unserer Seite");
    assert.deepEqual((await ersatz.status()).unbekanntePfade, []);
  } finally {
    await srv.stop();
  }
});
