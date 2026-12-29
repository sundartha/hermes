import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { ersatzEinstellungen, hermesEinstellungen } from "../../scripts/last/nachbau-einstellungen.mjs";
import { dateienDerSeite } from "../../scripts/last/website-dateien.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { BASE_ENV } from "../helpers.js";
import { ZAHLUNGSSTATUS, ZUSTAND } from "../helpers/rueckkehr-nach-kauf.js";
import { starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import { starteDurchleitung, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { erfundeneWebsite, SEITEN_UND_DATEIEN } from "./erfundene-website.js";
import { KASSE_OEFFNEN } from "./kasse-attrappe.mjs";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_UNVERAENDERT = 304;
const HTTP_ZU_VIELE = 429;
const BEZAHLTE_KASSEN = "/v1/checkout/sessions?status=complete&limit=100";
const STRIPE_MELDUNG_PFAD = "/webhooks/stripe";
const TREIBER = fileURLToPath(new URL("./k6-gegen-hermes.mjs", import.meta.url));
const AUFRUFKENNUNG = "1800000000000-0";
const KAEUFER = 30;
const FUENF_SERVER = "5";
const KASSEN_JE_ADRESSE = 4;
const FREMDE_ADRESSE = "203.0.113.9";

const emailVon = (nummer) => `k6-${AUFRUFKENNUNG}-kaeufer-${nummer}@last.invalid`;

async function starteNachbauAufPglite(t, { zusatz = {}, ...auswahl }) {
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, ersatzEinstellungen({ hermes: durchleitung.url }));
  const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
  const website = erfundeneWebsite();
  const werte = hermesEinstellungen({ webOrdner: website, hermes: BASE_ENV.PUBLIC_URL, ersatz: ersatz.url, telnyxSchluessel, ...auswahl });
  const vomTestserver = new Set(["PORT", "DATABASE_URL"]);
  const gesetzt = Object.entries(werte).filter(([name, wert]) => wert !== undefined && !vomTestserver.has(name));
  const env = { ...Object.fromEntries(gesetzt), RATE_LIMIT_PER_MIN: werte.RATE_LIMIT_PER_MIN, LOGIN_RATE_LIMIT_PER_MIN: werte.LOGIN_RATE_LIMIT_PER_MIN, ...zusatz };
  const srv = await starteHermesAufPglite({ env });
  t.after(() => srv.stop());
  durchleitung.zeigeAuf(srv.localUrl);
  return { srv, ersatz, durchleitung, website };
}

async function kaufeMitDemLasttreiber({ srv, ersatz, website: ordner }, { anzahl, nurBisAnkunft }) {
  const website = Object.fromEntries(["/", "/app/bezahlen", "/app"].map((seite) => [seite, [...dateienDerSeite(ordner, seite)]]));
  const konfig = { website, art: "ansturm", kundenweg: true, kaeufer: anzahl, ziele: [BASE_ENV.PUBLIC_URL], ersatz: ersatz.url, ersatzZugang: ERSATZ_ZUGANG_TESTWERT, aufrufkennung: AUFRUFKENNUNG };
  const auftrag = { konfig, hermes: srv.localUrl, szenario: "kaeufer", anzahl, nurBisAnkunft };
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [TREIBER, JSON.stringify(auftrag)], { env: kindUmgebung(), timeout: ZEITGRENZE_MS });
  return { kaeufer: JSON.parse(stdout.trim().split("\n").at(-1)), fehlerzeilen: stderr };
}

async function lies(srv, pfad, sitzung) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: { cookie: sitzung } });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `${pfad} mit der Sitzung des Käufers: ${text}`);
  return JSON.parse(text);
}

async function oeffneKasseVonEinerAdresse(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${KASSE_OEFFNEN}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": FREMDE_ADRESSE },
    body: JSON.stringify({ plan: "starter", sprache: "de" }),
  });
  await antwort.arrayBuffer();
  return antwort.status;
}

test("Kauft ein Besucher im Ansturm ohne Anmeldung, ist er nach dem Bezahlen in seinem Konto angemeldet, hat Tarif starter mit Karte, und Hermes ruft beim Ersatz nichts Unbekanntes auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const nachbau = await starteNachbauAufPglite(t, {});

  const { kaeufer, fehlerzeilen } = await kaufeMitDemLasttreiber(nachbau, { anzahl: 1 });

  assert.equal(fehlerzeilen, "", "der Lasttreiber kommt ohne Fehlerzeile vom Öffnen der Kasse bis zur Nummer");
  const [{ sitzung, antworten }] = kaeufer;
  const vonDerWebsite = (gesucht) => antworten.filter(({ pfad, status }) => status === gesucht && !pfad.startsWith("/api/")).map(({ pfad }) => pfad.replace(/(?<=\w)\/$/, ""));
  assert.deepEqual(vonDerWebsite(HTTP_OK).sort(), [...SEITEN_UND_DATEIEN].sort(), "Hermes liefert ihm die drei Seiten und jede ihrer Dateien genau einmal aus");
  assert.deepEqual(vonDerWebsite(HTTP_UNVERAENDERT).sort(), ["/assets/schrift.woff2", "/assets/schrift.woff2", "/favicon.svg", "/favicon.svg"], "Schrift und Symbol fragt er auf der zweiten und dritten Seite nach, und Hermes meldet sie als unverändert");
  assert.ok(sitzung, "die Rückkehr vom Bezahlen meldet den Käufer an");
  const { status, planSlug, hasCard } = await lies(nachbau.srv, ZAHLUNGSSTATUS, sitzung);
  assert.deepEqual({ status, planSlug, hasCard }, { status: "active", planSlug: "starter", hasCard: true });
  assert.equal((await lies(nachbau.srv, ZUSTAND, sitzung)).accountEmail, emailVon(0), "das Konto trägt die E-Mail, mit der er bezahlt hat");
  assert.deepEqual((await nachbau.ersatz.status()).unbekanntePfade, []);
});

test("Kaufen 30 Käufer kurz nacheinander bei eingeschalteten Bremsen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const nachbau = await starteNachbauAufPglite(t, { bremsenWieProduktion: true, zusatz: { SERVER_INSTANCES: FUENF_SERVER } });
  const vonEinerAdresse = [];
  for (let versuch = 0; versuch <= KASSEN_JE_ADRESSE; versuch += 1) vonEinerAdresse.push(await oeffneKasseVonEinerAdresse(nachbau.srv));
  assert.deepEqual(vonEinerAdresse, [HTTP_OK, HTTP_OK, HTTP_OK, HTTP_OK, HTTP_ZU_VIELE], "die Bremse der Kasse ist an und lässt je Adresse 4 Aufrufe zu");

  const { kaeufer } = await kaufeMitDemLasttreiber(nachbau, { anzahl: KAEUFER, nurBisAnkunft: true });

  await t.test("wird keiner mit 429 abgewiesen, und jeder kommt in seinem eigenen Konto an", () => {
    assert.deepEqual(kaeufer.flatMap(({ antworten }) => antworten.filter(({ status }) => status === HTTP_ZU_VIELE)), []);
    assert.deepEqual(kaeufer.map(({ konto }) => konto), Array.from({ length: KAEUFER }, (_, nummer) => emailVon(nummer)));
  });

  await t.test("kommt jede Anfrage eines Käufers von seiner eigenen Adresse, damit keine als interner Aufruf an den Bremsen vorbeigeht", () => {
    const adressen = kaeufer.map(({ antworten }) => [...new Set(antworten.map(({ absender }) => absender))]);
    assert.deepEqual(adressen, Array.from({ length: KAEUFER }, (_, nummer) => [`198.18.0.${nummer}`]));
  });

  await t.test("nimmt Hermes alle 30 Stripe-Meldungen an", async (unter) => {
    const kassen = await (await nachbau.ersatz.hole(BEZAHLTE_KASSEN, { headers: ZUGANGS_KOPF })).json();
    assert.equal(kassen.data.length, KAEUFER, "alle Käufer haben beim Ersatz bezahlt, also gehen 30 Meldungen hinaus");
    const zugestellt = await warteBis(unter, { quellen: [nachbau.durchleitung.quelle] }, () => {
      const beantwortet = nachbau.durchleitung.meldungen().filter(({ pfad, status }) => pfad === STRIPE_MELDUNG_PFAD && status !== null);
      return beantwortet.length >= KAEUFER ? beantwortet : null;
    });
    assert.deepEqual(zugestellt.map(({ status }) => status), Array.from({ length: KAEUFER }, () => HTTP_OK));
  });
});
