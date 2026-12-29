import assert from "node:assert/strict";

import { mailadresseVon, OEFFENTLICHE_ADRESSE, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { meldeAnUeberNachbau } from "../gemeinsam/anmeldung-am-nachbau.js";
import { STARTER } from "../gemeinsam/stripe-bestand.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { ZIEL } from "../helpers/rueckkehr-ziel.js";
import { zustimmungenAn } from "./bezahlseite-ablauf.js";

const KASSEN = "/v1/checkout/sessions";
export const WORKOS_NUTZER = "/user_management/users";
const ANSCHLUESSE_JE_NETZ = 250;

export const BEREIT = Object.freeze({ status: 200, koerper: { bereit: true } });
export const ABGELAUFEN = Object.freeze({ status: 409, koerper: { error: "checkout_expired" } });
export const KONTO_VORHANDEN = Object.freeze({ status: 409, koerper: { error: "account_exists" } });
export const EMAIL_UNGUELTIG = Object.freeze({ status: 400, koerper: { error: "email_invalid" } });
export const STRIPE_GESTOERT = Object.freeze({ status: 502, koerper: { error: "billing_unavailable" } });
export const SUCHE_BEI_WORKOS = Object.freeze({ methode: "GET", pfad: WORKOS_NUTZER });
export const FEHLER_VON_WORKOS = Object.freeze({ status: 500, inhalt: JSON.stringify({ message: "Internal Server Error" }) });

export const KEINE_ABOS = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions", status: 200, inhalt: JSON.stringify({ object: "list", data: [], has_more: false }) });
export const MERKMAL_OHNE_KONTO = Object.freeze({ "metadata[kauf_ohne_konto]": "1" });

export const kurz = ({ status, koerper }) => ({ status, koerper });

export async function starteKaufOhneAnmeldung(t, { abrechnung } = {}) {
  const nummerBestelltFuer = [];
  const provision = async (mandant) => {
    nummerBestelltFuer.push(mandant);
    return { ok: true, wert: { reason: "queued" } };
  };
  const hermes = await starteHermesMitNachbau(t, { provision, abrechnung });
  const { neuerBrowser } = await import("../helpers/kasse-im-browser.js");
  const { kaufCookie, meldetAn, meldetNichtAn, ZUSTAND } = await import("../helpers/rueckkehr-nach-kauf.js");
  const { adresse, liesBeiStripe, nachbau, sql, stelleZu, stripeEreignis } = hermes;
  let anschluesse = 0;

  const browserBei = (basis) => {
    anschluesse += 1;
    assert.ok(anschluesse <= ANSCHLUESSE_JE_NETZ, "Testaufbau: jeder Browser hat einen eigenen Anschluss");
    return neuerBrowser({ basis, publicUrl: OEFFENTLICHE_ADRESSE, danachRuhig: (arbeit) => arbeit() }, { von: `10.16.0.${anschluesse}` });
  };

  async function workos(pfad, { methode = "GET", angaben } = {}) {
    const mitInhalt = angaben && { headers: { "content-type": "application/json" }, body: JSON.stringify(angaben) };
    const antwort = await nachbau.hole(`${WORKOS_NUTZER}${pfad}`, { method: methode, ...mitInhalt });
    const text = await antwort.text();
    assert.ok(antwort.ok, `WorkOS nimmt ${methode} ${pfad} an, bekam: ${text}`);
    return JSON.parse(text);
  }

  const kasseBeiStripe = (kasse) => liesBeiStripe(`${KASSEN}/${kasse}`);

  async function kauft(name, { bei = adresse, plan = "starter", sprache = "de", ...zahlung } = {}) {
    const browser = browserBei(bei);
    const { koerper } = await browser.oeffneKasse(plan, { sprache });
    assert.deepEqual(kurz(await browser.drueckeKnopf({ email: mailadresseVon(name) })), BEREIT);
    const kasse = await nachbau.bezahleKasse({ kasse: koerper.kasse, email: mailadresseVon(name), name: "Max Muster", ...zahlung });
    return { browser, kasse };
  }

  const kehrtZurueck = ({ browser, kasse }) => browser.folge(kasse.return_url.replace("{CHECKOUT_SESSION_ID}", kasse.id));

  async function aboWird({ subscription }, felder) {
    const { items, ...abo } = await liesBeiStripe(`/v1/subscriptions/${subscription}`);
    const posten = items.data.map(({ price, ...einer }) => ({ ...einer, price: price.id }));
    await nachbau.legeStripeBestandAn({ abos: [{ ...abo, items: { data: posten }, ...felder }] });
  }

  return {
    ...hermes,
    nummerBestelltFuer,
    neuerBrowser: () => browserBei(adresse),
    browserBei,
    workos,
    kasseBeiStripe,
    kauft,
    kehrtZurueck,
    meldetAn,
    meldetNichtAn,
    aboWird,

    stripeMeldetKauf: async (kasse) => (await stelleZu(stripeEreignis("checkout.session.completed", kasse))).status,
    stripeMeldetAbo: async ({ subscription, customer }, art = "created") =>
      (await stelleZu(stripeEreignis(`customer.subscription.${art}`, { object: "subscription", id: subscription, customer }))).status,

    kaufCookieFuer: (kasse) => kaufCookie({ sitzung: { id: kasse } }, WEB_SITZUNGS_GEHEIMNIS),

    legeStripeKundenAn: async () => (await nachbau.beauftrageStripe("/v1/customers")).id,
    legeKasseAn: (stripeKunde, merkmale = {}) =>
      nachbau.beauftrageStripe(KASSEN, { mode: "subscription", ui_mode: "elements", customer: stripeKunde, "line_items[0][price]": STARTER.id, ...merkmale }),

    async mandantenZu(stripeKunde) {
      const { rows } = await sql("SELECT * FROM tenant WHERE stripe_customer_id = $1", [stripeKunde]);
      return rows.map((zeile) => ({ ...zeile }));
    },

    async kauftUndKehrtZurueck(name, { zahlungOffen = false, ...angaben } = {}) {
      const kauf = await kauft(name, angaben);
      if (zahlungOffen) await aboWird(kauf.kasse, { status: "past_due" });
      return { ...kauf, sitzung: meldetAn(await kehrtZurueck(kauf), zahlungOffen ? ZIEL.GLEICH : ZIEL.FERTIG) };
    },

    kassenZahl: async () => (await liesBeiStripe(KASSEN)).data.length,

    async zugestimmt(kasse) {
      return Object.keys(zustimmungenAn(await kasseBeiStripe(kasse))).length > 0;
    },

    legeWorkosNutzerAn: (email, weiteres) => workos("", { methode: "POST", angaben: { email, ...weiteres } }),

    async kontenZu(email) {
      const { rows } = await sql("SELECT sub, tenant_id AS mandant FROM account WHERE email = $1 ORDER BY sub", [email]);
      return rows.map((zeile) => ({ ...zeile }));
    },

    meldetSichAn: (email, bei = adresse) => meldeAnUeberNachbau(bei, email),

    async kundenbereich(sitzung, bei = adresse) {
      const { status, body } = await request("GET", `${bei}${ZUSTAND}`, { cookie: sitzung });
      assert.equal(status, 200, `der Kundenbereich öffnet sich: ${body}`);
      return JSON.parse(body);
    },
  };
}
