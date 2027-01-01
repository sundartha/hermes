import assert from "node:assert/strict";

import { SESSION_COOKIE_NAME } from "../../src/kundenkonto/web-auth.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { cookiesNach, KAUF_COOKIE, rueckkehrAufrufen } from "./rueckkehr-nach-kauf.js";

const HTTP_OK = 200;
const OEFFNEN = "/api/self-service/billing/checkout-session";
const KNOPF = "/api/self-service/billing/checkout-bereit";
const VORPRUEFUNG = "/api/self-service/billing/checkout-pruefung";

const NEUE_EMAIL = "neu@kunde.de";

export function neuerBrowser({ basis, publicUrl, danachRuhig }, { von } = {}) {
  let cookies = [];
  let gezeigt = null;

  async function sende(pfad, body, origin) {
    const antwort = await danachRuhig(() => request("POST", `${basis}${pfad}`, { cookie: cookies.join("; "), body, origin, von }));
    assert.match(antwort.headers["content-type"] ?? "", /json/, `POST ${pfad} antwortet mit JSON, bekam Status ${antwort.status}`);
    cookies = cookiesNach(antwort, cookies);
    return { status: antwort.status, koerper: JSON.parse(antwort.body), roh: antwort.body, setCookie: antwort.cookies ?? [] };
  }

  const oeffne = (plan = "starter", { sprache = "de", origin, ...weiteres } = {}) => sende(OEFFNEN, { plan, sprache, ...weiteres }, origin);

  const entferne = (name) => {
    cookies = cookies.filter((cookie) => !cookie.startsWith(`${name}=`));
  };

  const setze = (cookie) => {
    entferne(cookie.split("=")[0]);
    cookies.push(cookie);
  };

  const sendeAngaben = (pfad, { origin, ...angaben } = {}) => sende(pfad, { email: NEUE_EMAIL, ...gezeigt, ...angaben }, origin);

  return {
    oeffne,

    async oeffneKasse(plan, angaben = {}) {
      const antwort = await oeffne(plan, angaben);
      assert.equal(antwort.status, HTTP_OK, `die Kasse öffnet: ${antwort.roh}`);
      gezeigt = { sprache: angaben.sprache ?? "de", kasse: antwort.koerper.kasse, zustimmung: { fassung: antwort.koerper.zustimmung.fassung } };
      return antwort;
    },

    drueckeKnopf: (angaben) => sendeAngaben(KNOPF, angaben),
    pruefeVorab: (angaben) => sendeAngaben(VORPRUEFUNG, angaben),

    folge: (adresse) => {
      const ziel = new URL(adresse, publicUrl);
      assert.equal(ziel.origin, publicUrl, "die Adresse führt zu Hermes");
      return danachRuhig(() => rueckkehrAufrufen(basis, `${ziel.pathname}${ziel.search}`, cookies));
    },

    setze,
    verliertAnmeldung: () => entferne(SESSION_COOKIE_NAME),
    kaufCookie: () => cookies.find((cookie) => cookie.startsWith(`${KAUF_COOKIE}=`)),
  };
}
