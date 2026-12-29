import assert from "node:assert/strict";

import { mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { starterBestand } from "../gemeinsam/stripe-bestand.js";
import request from "../gemeinsam/testserver-anfrage.mjs";

const OEFFNEN = "/api/self-service/billing/checkout-session";
const KNOPF = "/api/self-service/billing/checkout-bereit";
const RUECKKEHR = "/api/self-service/billing/return";
const ZAHLUNGSSTATUS = "/api/self-service/billing/status";
const KAUF_COOKIE = "__Host-kauf";

export const KASSE_OEFFNEN = Object.freeze({ methode: "POST", pfad: "/v1/checkout/sessions" });
export const KASSEN_AUFLISTEN = Object.freeze({ methode: "GET", pfad: "/v1/checkout/sessions" });
export const ABOS_AUFLISTEN = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions" });
export const BEREIT = Object.freeze({ status: 200, body: { bereit: true } });
export const KASSE_ABGELAUFEN = Object.freeze({ status: 409, body: { error: "checkout_expired" } });
export const NICHT_VERFUEGBAR = Object.freeze({ status: 502, body: { error: "billing_unavailable" } });
export const FEHLER_VON_STRIPE = Object.freeze({ status: 500, inhalt: JSON.stringify({ error: { type: "api_error", message: "interner Text von Stripe" } }) });

export const ohneAbo = (name) => starterBestand(name, { abos: [], rechnungen: [] });

export const kaufCookieMit = (wert) => `${KAUF_COOKIE}=${encodeURIComponent(wert)}`;

export const zustimmungenAn = ({ metadata }) => Object.fromEntries(Object.entries(metadata).filter(([name]) => name.startsWith("zustimmung_")));

export async function starteBezahlseite(t) {
  const hermes = await starteHermesMitNachbau(t);
  const { adresse, gesperrterKunde, liesBeiStripe } = hermes;

  async function sende(kunde, pfad, { body, kauf, bei = adresse }) {
    const antwort = await request("POST", `${bei}${pfad}`, { cookie: [kunde.cookie, kauf].filter(Boolean).join("; "), body });
    const gesetzt = (antwort.cookies ?? []).find((zeile) => zeile.startsWith(`${KAUF_COOKIE}=`));
    return { antwort: { status: antwort.status, body: JSON.parse(antwort.body) }, gesetzt };
  }

  const klicktKaufen = (kunde, { plan = "starter", sprache = "de", ...weiteres } = {}) => sende(kunde, OEFFNEN, { body: { plan, sprache }, ...weiteres });

  return {
    ...hermes,
    klicktKaufen,
    kundeOhneAbo: (name) => gesperrterKunde(name, ohneAbo(name)),

    oeffnet: async (...angaben) => (await klicktKaufen(...angaben)).antwort,

    async offeneKasse(kunde, angaben) {
      const { antwort, gesetzt } = await klicktKaufen(kunde, angaben);
      assert.equal(antwort.status, 200, `die Kasse öffnet, Antwort: ${JSON.stringify(antwort.body)}`);
      assert.ok(gesetzt, "der Browser merkt sich die Kasse im Cookie __Host-kauf");
      const { kasse, zustimmung } = antwort.body;
      return { kasse, zustimmung, kauf: gesetzt.split(";")[0] };
    },

    async drueckt(kunde, { kasse, zustimmung, kauf }, sprache = "de") {
      const body = { sprache, kasse, zustimmung: zustimmung && { fassung: zustimmung.fassung } };
      return (await sende(kunde, KNOPF, { body, kauf })).antwort;
    },

    async kehrtZurueck(kunde, kasse) {
      const antwort = await request("GET", `${adresse}${RUECKKEHR}?${new URLSearchParams({ session_id: kasse, plan: "starter" })}`, { cookie: kunde.cookie });
      return { status: antwort.status, ziel: antwort.location };
    },

    kasseBeiStripe: (kasse) => liesBeiStripe(`/v1/checkout/sessions/${kasse}`),

    async kassenVon(name) {
      const { data } = await liesBeiStripe("/v1/checkout/sessions");
      return data.filter(({ metadata }) => metadata.tenant_ref === mandantVon(name)).map(({ status }) => status);
    },

    async aboLautHermes(kunde) {
      const { status, body } = await kunde.hole(ZAHLUNGSSTATUS);
      assert.equal(status, 200, `der Zahlungsstatus lädt, Antwort: ${JSON.stringify(body)}`);
      return { planSlug: body.planSlug, zustand: body.zustand };
    },
  };
}
