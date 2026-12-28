import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format } from "node:util";

import { EINRICHTUNG_PREIS, mailadresseVon, mandantVon, OEFFENTLICHE_ADRESSE } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { ERSATZ_ZUGANG_TESTWERT, STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { halteBisZurFrist } from "../gemeinsam/nachbau.js";
import { PRO, STARTER, kennungenVon } from "../gemeinsam/stripe-bestand.js";
import { LAENDER_MIT_EIGENER_NUMMER } from "../helpers/laender-mit-eigener-nummer.js";
import { BEREIT, FEHLER_VON_STRIPE, KASSEN_AUFLISTEN, KASSE_ABGELAUFEN, KASSE_OEFFNEN, NICHT_VERFUEGBAR, starteBezahlseite } from "./bezahlseite-ablauf.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const STRIPE_SCHREIBFRIST_MS = 15_000;
const EIN_TAG_S = 86_400;

const { nachbau, beiStripe, drueckt, hermesOhneOeffentlicheAdresse, kasseBeiStripe, kassenVon, klicktKaufen, kundeOhneAbo, oeffnet, offeneKasse, protokoll, weiteresHermes } = await starteBezahlseite({ after });

async function auftraegeAnStripe(weg, mandant) {
  const felder = (await nachbau.anfragen(weg)).map(({ inhalt }) => Object.fromEntries(new URLSearchParams(inhalt)));
  return felder.filter((eines) => eines["metadata[tenant_ref]"] === mandant);
}

test("Kunde ohne Abo öffnet Starter: er bekommt die Zahlungsfelder seiner Kasse, seine E-Mail, den Zustimmungstext und die Länder mit eigener Nummer", async () => {
  const kunde = await kundeOhneAbo("oeffnen");

  const { status, body } = await oeffnet(kunde, { plan: "starter", sprache: "de" });

  assert.equal(status, 200, JSON.stringify(body));
  const { zustimmung, nummernlaender, ...zahlungsfelder } = body;
  const { client_secret: clientSecret, status: kasse } = await kasseBeiStripe(body.kasse);
  assert.equal(kasse, "open");
  assert.deepEqual(zahlungsfelder, { kasse: body.kasse, clientSecret, publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH, email: mailadresseVon("oeffnen") });
  assert.match(zustimmung.text, /^Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt\./);
  assert.match(zustimmung.fassung, /^[0-9a-f]{16}$/);
  assert.deepEqual(nummernlaender.toSorted(), LAENDER_MIT_EIGENER_NUMMER);
});

test("Die Kasse verlangt genau Tarif und Einrichtung der Rufnummer mit Steuer, zeigt sich in der Sprache der Seite und führt nach einer Bankfreigabe zurück zu Hermes", async () => {
  const kunde = await kundeOhneAbo("auftrag");

  await offeneKasse(kunde, { plan: "starter", sprache: "de" });

  const mandant = mandantVon("auftrag");
  assert.deepEqual(await auftraegeAnStripe(KASSE_OEFFNEN, mandant), [
    {
      mode: "subscription",
      ui_mode: "elements",
      customer: kennungenVon("auftrag").kunde,
      "customer_update[address]": "auto",
      "customer_update[name]": "auto",
      "line_items[0][price]": STARTER.id,
      "line_items[0][quantity]": "1",
      "line_items[1][price]": EINRICHTUNG_PREIS,
      "line_items[1][quantity]": "1",
      "automatic_tax[enabled]": "true",
      billing_address_collection: "auto",
      "tax_id_collection[enabled]": "true",
      "name_collection[individual][enabled]": "true",
      "name_collection[individual][optional]": "true",
      payment_method_collection: "always",
      allow_promotion_codes: "true",
      locale: "de",
      return_url: `${OEFFENTLICHE_ADRESSE}/api/self-service/billing/return?session_id={CHECKOUT_SESSION_ID}&plan=starter`,
      "metadata[tenant_ref]": mandant,
      "subscription_data[metadata][tenant_ref]": mandant,
      "subscription_data[metadata][plan_slug]": "starter",
      "subscription_data[metadata][sprache]": "de",
    },
  ]);
});

test("Der Browser merkt sich die Kasse 24 Stunden in einem Cookie, das Skripte und fremde Seiten nicht nutzen können", async () => {
  const { gesetzt } = await klicktKaufen(await kundeOhneAbo("cookie"));

  const [, ...eigenschaften] = gesetzt.split("; ");
  assert.deepEqual(eigenschaften.sort(), ["HttpOnly", `Max-Age=${EIN_TAG_S}`, "Path=/", "SameSite=Lax", "Secure"]);
});

const gekauft = ({ items: { data: posten }, metadata }) => ({ preise: posten.map(({ price }) => price.id), tarif: metadata.plan_slug, sprache: metadata.sprache });

test("Kunde öffnet erst Starter, dann auf der englischen Seite Pro: nur Pro lässt sich noch bezahlen, und er hat danach genau ein Abo, Pro mit englischen Mails", async () => {
  const kunde = await kundeOhneAbo("umentschieden");
  const starter = await offeneKasse(kunde, { plan: "starter", sprache: "de" });
  const pro = await offeneKasse(kunde, { plan: "business", sprache: "en", kauf: starter.kauf });

  assert.deepEqual(await kassenVon("umentschieden"), ["expired", "open"]);
  assert.deepEqual(await drueckt(kunde, starter, "de"), KASSE_ABGELAUFEN);
  assert.deepEqual(await drueckt(kunde, pro, "en"), BEREIT);
  await nachbau.bezahleKasse({ kasse: pro.kasse });

  const { abos } = await beiStripe("umentschieden");
  assert.deepEqual(abos.map(gekauft), [{ preise: [PRO.id], tarif: "business", sprache: "en" }]);
});

test("Kunde öffnet die Kasse in einem zweiten Browser: die Kasse im ersten lässt sich nicht mehr bezahlen", async () => {
  const kunde = await kundeOhneAbo("zweiter_browser");
  await offeneKasse(kunde);
  await offeneKasse(kunde);

  assert.deepEqual(await kassenVon("zweiter_browser"), ["expired", "open"]);
});

test("Stripe scheitert beim Öffnen: 502 billing_unavailable und keine Kasse, der nächste Klick öffnet sie", async () => {
  const kunde = await kundeOhneAbo("ausfall");
  await nachbau.bestelle({ ...KASSE_OEFFNEN, ...FEHLER_VON_STRIPE });

  assert.deepEqual(await oeffnet(kunde), NICHT_VERFUEGBAR);
  assert.deepEqual(await kassenVon("ausfall"), []);
  await offeneKasse(kunde);
  assert.deepEqual(await kassenVon("ausfall"), ["open"]);
});

test("Stripe öffnet die Kasse, aber die Antwort geht verloren: nach 15 Sekunden 502 billing_unavailable, und nach dem nächsten Klick lässt sich nur eine Kasse bezahlen", ZEITGRENZE, async (t) => {
  const kunde = await kundeOhneAbo("antwort_verloren");

  const { antwort } = await halteBisZurFrist(t, nachbau, {
    weg: KASSE_OEFFNEN,
    stoerung: { wirkt: "sofort" },
    fristMs: STRIPE_SCHREIBFRIST_MS,
    anfrage: () => oeffnet(kunde),
  });

  assert.deepEqual(antwort, NICHT_VERFUEGBAR);
  assert.deepEqual(await kassenVon("antwort_verloren"), ["open"], "Stripe hat die Kasse schon geöffnet");
  await offeneKasse(kunde);
  assert.deepEqual(await kassenVon("antwort_verloren"), ["expired", "open"]);
});

test("Stripe kennt den gespeicherten Kunden nicht mehr: die Kasse öffnet für einen neuen Stripe-Kunden, und beim nächsten Klick bleibt es bei diesem", async () => {
  const kunde = await kundeOhneAbo("vergessen");
  await nachbau.bestelle({
    ...KASSEN_AUFLISTEN,
    status: 400,
    inhalt: JSON.stringify({ error: { type: "invalid_request_error", code: "resource_missing", param: "customer", message: "No such customer" } }),
  });

  const erste = await kasseBeiStripe((await offeneKasse(kunde)).kasse);
  const zweite = await kasseBeiStripe((await offeneKasse(kunde)).kasse);

  assert.notEqual(erste.customer, kennungenVon("vergessen").kunde);
  assert.match(erste.customer, /^cus_/);
  assert.equal(zweite.customer, erste.customer);
  const mandant = mandantVon("vergessen");
  assert.deepEqual(await auftraegeAnStripe({ methode: "POST", pfad: "/v1/customers" }, mandant), [{ "metadata[tenant_ref]": mandant }], "genau ein neuer Kunde, ohne Sprache oder andere Angaben");
});

test("Kasse mit einem Tarif, den es nicht gibt: 400 plan_required, und bei Stripe entsteht keine Kasse", async () => {
  const kunde = await kundeOhneAbo("ohne_tarif");

  assert.deepEqual(await oeffnet(kunde, { plan: "gold" }), { status: 400, body: { error: "plan_required" } });
  assert.deepEqual(await kassenVon("ohne_tarif"), []);
});

test("Ohne veröffentlichbaren Schlüssel könnte niemand bezahlen: 503 publishable_key_unconfigured, und bei Stripe entsteht keine Kasse", async () => {
  const kunde = await kundeOhneAbo("ohne_schluessel");

  const bei = await weiteresHermes({ stripePublishableKey: "" });

  assert.deepEqual(await oeffnet(kunde, { bei }), { status: 503, body: { error: "publishable_key_unconfigured" } });
  assert.deepEqual(await kassenVon("ohne_schluessel"), []);
});

test("Ohne öffentliche Adresse käme der Kunde nach dem Bezahlen nicht zurück: 500 server_unconfigured, keine Kasse bei Stripe und kein Cookie", async () => {
  const kunde = await kundeOhneAbo("ohne_adresse");

  const { antwort, gesetzt } = await klicktKaufen(kunde, { bei: await hermesOhneOeffentlicheAdresse() });

  assert.deepEqual(antwort, { status: 500, body: { error: "server_unconfigured" } });
  assert.equal(gesetzt, undefined);
  assert.deepEqual(await kassenVon("ohne_adresse"), []);
});

function schreibeProtokollMit(t) {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));
  const bisher = protokoll.length;
  return () => [...zeilen, ...protokoll.slice(bisher)];
}

test("Der geheime Stripe-Schlüssel steht in keiner Antwort und keinem Protokoll, ob der Kauf gelingt, abgelehnt wird oder Stripe scheitert", async (t) => {
  const kunde = await kundeOhneAbo("geheim");
  const protokollzeilen = schreibeProtokollMit(t);

  const { antwort: geoeffnet } = await klicktKaufen(kunde);
  const abgelehnt = await oeffnet(kunde, { plan: "gold" });
  await nachbau.bestelle({ ...KASSE_OEFFNEN, ...FEHLER_VON_STRIPE });
  const gescheitert = await oeffnet(kunde);

  assert.deepEqual([geoeffnet.status, abgelehnt.status, gescheitert.status], [200, 400, 502]);
  const zeilen = [geoeffnet, abgelehnt, gescheitert].map((antwort) => JSON.stringify(antwort)).concat(protokollzeilen());
  assert.deepEqual(zeilen.filter((zeile) => zeile.includes(ERSATZ_ZUGANG_TESTWERT)), []);
});

test("Stripe lehnt das Öffnen mit einem Kartenfehler ab: 502 billing_unavailable, und die Freigabekennung aus dem Fehler steht in keinem Protokoll", async (t) => {
  const freigabe = "pi_im_fehler_secret_erfunden";
  const kunde = await kundeOhneAbo("kartenfehler");
  const protokollzeilen = schreibeProtokollMit(t);
  await nachbau.bestelle({
    ...KASSE_OEFFNEN,
    status: 402,
    inhalt: JSON.stringify({ error: { type: "card_error", code: "card_declined", message: "Your card was declined.", payment_intent: { id: "pi_im_fehler", client_secret: freigabe } } }),
  });

  assert.deepEqual(await oeffnet(kunde), NICHT_VERFUEGBAR);
  assert.deepEqual(protokollzeilen().filter((zeile) => zeile.includes(freigabe)), []);
});
