import assert from "node:assert/strict";
import { after, test } from "node:test";

import { EINRICHTUNG_PREIS, mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { STARTER } from "../gemeinsam/stripe-bestand.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { LAENDER_MIT_EIGENER_NUMMER } from "../helpers/laender-mit-eigener-nummer.js";
import { festgehalteneZustimmung } from "./abo-zustimmung-erwartet.js";
import { KASSE_OEFFNEN, zustimmungenAn } from "./bezahlseite-ablauf.js";
import { BEREIT, kurz, starteKaufOhneAnmeldung } from "./kauf-ohne-anmeldung-ablauf.js";

const EIN_TAG_S = 86_400;

const {
  adresse, angemeldeterBesucher, browserBei, hermesMitAnmeldung, kasseBeiStripe, kassenZahl, kauftUndKehrtZurueck, kontenZu, kundenbereich,
  liesBeiStripe, mailsAn, nachbau, neuerBrowser, nummerBestelltFuer, sql, workos,
} = await starteKaufOhneAnmeldung({ after });

const VERBOTEN = Object.freeze({ status: 403, koerper: { error: "forbidden" } });
const mandanten = async () => (await sql("SELECT id FROM tenant ORDER BY id")).rows;
const neueStripeKunden = async () => (await nachbau.anfragen({ methode: "POST", pfad: "/v1/customers" })).length;

test("Ein Besucher ohne Konto kauft Pro auf der englischen Seite: Nach dem Bezahlen ist er angemeldet, hat Konto, Abo, bestellte Nummer und eine englische Willkommensmail, und ein zweites Abo verkauft Hermes ihm nicht", async () => {
  const { browser, sitzung } = await kauftUndKehrtZurueck("ganzer_kauf", { plan: "business", sprache: "en" });

  const { accountEmail, subscription } = await kundenbereich(sitzung);
  assert.deepEqual({ accountEmail, tarif: subscription.planSlug, zustand: subscription.zustand }, { accountEmail: mailadresseVon("ganzer_kauf"), tarif: "business", zustand: "aktiv" });
  const [{ mandant }, ...weitere] = await kontenZu(mailadresseVon("ganzer_kauf"));
  assert.deepEqual(weitere, [], "genau ein Konto");
  assert.deepEqual([...new Set(nummerBestelltFuer)], [mandant], "die Nummer ist für sein Konto bestellt");
  const betreffe = (await mailsAn("ganzer_kauf")).map(({ betreff }) => betreff);
  assert.deepEqual(betreffe.filter((betreff) => /welcome|willkommen/i.test(betreff)), ["Welcome to Hermes"]);
  browser.setze(sitzung);
  assert.deepEqual(kurz(await browser.oeffne("business")), { status: 409, koerper: { error: "subscription_exists", zustand: "aktiv" } });
});

test("Ein Besucher öffnet die Kasse und drückt den Knopf: Er kann bezahlen, seine Zustimmung steht an der Kasse, und vor der Zahlung entsteht nirgends etwas über ihn", async () => {
  const email = mailadresseVon("noch_nicht_bezahlt");
  const vorher = { mandanten: await mandanten(), stripeKunden: await neueStripeKunden() };
  const browser = neuerBrowser();

  const { koerper, setCookie } = await browser.oeffneKasse("starter");
  const { nummernlaender, ...zahlungsfelder } = koerper;
  const geoeffnet = await kasseBeiStripe(koerper.kasse);
  assert.deepEqual(zahlungsfelder, { kasse: koerper.kasse, clientSecret: geoeffnet.client_secret, publishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH, email: null, zustimmung: koerper.zustimmung });
  assert.deepEqual(nummernlaender.toSorted(), LAENDER_MIT_EIGENER_NUMMER, "er erfährt vor dem Bezahlen, in welchen Ländern es eine eigene Landesnummer gibt");
  assert.deepEqual(zustimmungenAn(geoeffnet), {}, "beim Öffnen hat er noch nicht zugestimmt");
  const [, ...schutz] = setCookie.find((zeile) => zeile.startsWith("__Host-kauf=")).split("; ");
  assert.deepEqual(schutz.sort(), ["HttpOnly", `Max-Age=${EIN_TAG_S}`, "Path=/", "SameSite=Lax", "Secure"], "die Kasse ist an diesen Browser gebunden");

  assert.deepEqual(kurz(await browser.drueckeKnopf({ email })), BEREIT);
  const freigegeben = await kasseBeiStripe(koerper.kasse);
  assert.deepEqual(Object.values(zustimmungenAn(freigegeben)), [festgehalteneZustimmung("de")]);
  assert.equal(freigegeben.customer, null, "die Kasse hat noch keinen Stripe-Kunden");
  assert.deepEqual({ mandanten: await mandanten(), stripeKunden: await neueStripeKunden() }, vorher);
  assert.deepEqual(await kontenZu(email), []);
  assert.deepEqual((await workos(`?${new URLSearchParams({ email })}`)).data, []);
});

test("Die Bank lehnt die Karte ab, und der Besucher drückt den Knopf mit derselben E-Mail noch einmal: Er darf es sofort wieder versuchen", async () => {
  const browser = neuerBrowser();
  await browser.oeffneKasse();
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);

  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
});

test("Ohne WorkOS-Schlüssel könnte nach der Zahlung kein Konto entstehen: Besucher bekommen 503 ohne Kasse bei Stripe, angemeldete Kunden kaufen weiter", async () => {
  const ohneSchluessel = await hermesMitAnmeldung({ workosManagementApiKey: "" });
  const bisher = await kassenZahl();

  assert.deepEqual(kurz(await browserBei(ohneSchluessel).oeffne()), { status: 503, koerper: { error: "account_check_unavailable" } });
  assert.equal(await kassenZahl(), bisher);

  const kunde = browserBei(ohneSchluessel);
  kunde.setze((await angemeldeterBesucher("ohne_workos_schluessel")).cookie);
  await kunde.oeffneKasse();
  assert.deepEqual(kurz(await kunde.drueckeKnopf({ email: undefined })), BEREIT);
});

test("Der Besucher schickt eigenen Preis, Betrag, Stripe-Kunden und eigene Merkmale mit: Er bezahlt Starter und Einrichtung zum Preis des Servers, und nichts davon steht an Kasse oder Abo", async () => {
  const untergeschoben = { price: "price_geschenkt", priceId: "price_geschenkt", amount: 1, betrag: 1, customer: "cus_geschenkt", metadata: { geschenkt: "1" } };
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse("starter", untergeschoben);
  assert.deepEqual(kurz(await browser.drueckeKnopf(untergeschoben)), BEREIT);
  const auftrag = new URLSearchParams((await nachbau.anfragen(KASSE_OEFFNEN)).at(-1).inhalt);
  const kasse = await nachbau.bezahleKasse({ kasse: koerper.kasse, email: mailadresseVon("untergeschoben") });

  const abo = await liesBeiStripe(`/v1/subscriptions/${kasse.subscription}`);
  assert.deepEqual([0, 1, 2].map((posten) => auftrag.get(`line_items[${posten}][price]`)), [STARTER.id, EINRICHTUNG_PREIS, null], "Tarif und Einrichtung der Rufnummer, sonst nichts");
  assert.deepEqual(abo.items.data.map(({ price }) => price.id), [STARTER.id]);
  assert.doesNotMatch(JSON.stringify([[...auftrag], kasse, abo]), /geschenkt/);
});

test("Das Konto eines Angemeldeten ist geschlossen: Öffnen und Knopf antworten 403, statt ihn wie einen neuen Besucher kaufen zu lassen", async () => {
  const kunde = neuerBrowser();
  await kunde.oeffneKasse();
  kunde.setze((await angemeldeterBesucher("geschlossen")).cookie);
  await sql("UPDATE tenant SET status = 'closed' WHERE id = $1", [mandantVon("geschlossen")]);
  const bisher = await kassenZahl();

  assert.deepEqual(kurz(await kunde.oeffne()), VERBOTEN);
  assert.deepEqual(kurz(await kunde.drueckeKnopf()), VERBOTEN);
  assert.equal(await kassenZahl(), bisher);
});

test("Wer nur noch das Cookie einer beendeten Sitzung im Browser hat, kauft wie ein Besucher ohne Konto", async () => {
  const { cookie } = await angemeldeterBesucher("sitzung_beendet");
  assert.equal((await request("POST", `${adresse}/auth/logout`, { cookie })).status, 204, "er meldet sich ab");
  const browser = neuerBrowser();
  browser.setze(cookie);

  const { koerper } = await browser.oeffneKasse();
  assert.equal(koerper.email, null);
  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
});
