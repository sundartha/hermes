import assert from "node:assert/strict";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BREVO_ABO_MESSUNG_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { liesHtml } from "../helpers/mail-html.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const WIDERRUF_PFAD = "/api/widerruf";
export const RUECKGAENGIG_PFAD = "/api/widerruf/rueckgaengig";
export const UNSERE_ADRESSE = "kontakt@sundartha.com";
const LINK_ZEILE = /^https:\/\/sundartha\.com\/widerruf\/rueckgaengig#schluessel=(\d+\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/m;
export const EINGANG_ISO = "2026-12-23T14:10:00Z";
export const LOGIN_UMGEBUNG = Object.freeze({
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
});
const ADRESSEN_JE_NETZ = 250;

let anschluesse = 0;

export function neuerAnschluss() {
  anschluesse += 1;
  return `10.20.${Math.floor(anschluesse / ADRESSEN_JE_NETZ)}.${(anschluesse % ADRESSEN_JE_NETZ) + 1}`;
}

export const angaben = (abweichend = {}) => ({
  name: "Erika Beispiel",
  vertrag: "Hermes Starter vom 20.12.2026",
  email: "erika@kunde.example",
  sprache: "de",
  ...abweichend,
});

export async function starteHermesMitUhr(env, vorStart = []) {
  const srv = await starteHermesAufTestdatenbank({ vorStart, env: { ...LOGIN_UMGEBUNG, ...env } });
  try {
    await srv.uhr.stellen(EINGANG_ISO);
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
  return srv;
}

const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });

export async function starteHermesAmNachbau(t, vorStart = [], env = {}) {
  const nachbau = await starteNachbau(t);
  const { BREVO_API_BASE, STRIPE_API_BASE, STRIPE_SECRET_KEY } = nachbau.umgebungFuerHermes;
  const srv = await starteHermesMitUhr({ BREVO_API_BASE, STRIPE_API_BASE, STRIPE_SECRET_KEY, BREVO_API_KEY: BREVO_ABO_MESSUNG_SCHLUESSEL, MAIL_FROM: "absender@widerruf.invalid", ...env }, vorStart);
  t.after(() => srv.stop());

  const alsMails = (anfragen) => anfragen.map(({ inhalt }) => JSON.parse(inhalt)).map(({ to, subject, textContent, htmlContent }) => ({ an: to[0].email, betreff: subject, text: textContent, html: htmlContent }));
  const mails = async () => alsMails(await nachbau.anfragen(MAILVERSAND));
  const stoere = (adresse, stoerung) => nachbau.bestelle({ ...MAILVERSAND, ...stoerung, enthaelt: `"to":${JSON.stringify([{ email: adresse }])}` });

  async function mailAnUns(test, was, passt) {
    const passende = (alle) => alle.filter((mail) => mail.an === UNSERE_ADRESSE && passt(mail));
    const suche = async (signal) => {
      let alle = await mails();
      while (passende(alle).length === 0) alle = alsMails(await nachbau.warteAufAnfragen({ signal }, MAILVERSAND, alle.length + 1));
      return passende(alle);
    };
    const gefunden = await warteAuf(() => `Mail an ${UNSERE_ADRESSE} ${was}`, suche, test.signal);
    assert.equal(gefunden.length, 1, `genau eine Mail an uns ${was}`);
    return gefunden[0];
  }

  const mailsAn = async (adresse) => (await mails()).filter(({ an }) => an === adresse);
  const mailRueckgaengig = (test, nummer) => mailAnUns(test, `„rückgängig gemacht“ zu Widerruf ${nummer}`, ({ betreff }) => betreff === betreffRueckgaengig(nummer));

  async function gehtEin(test, abweichend) {
    const erklaerung = angaben(abweichend);
    assert.equal((await widerrufe(srv, erklaerung)).status, 200, "Testaufbau: der Widerruf ist eingegangen");
    const bestaetigung = (await mailsAn(erklaerung.email)).at(-1);
    const schluessel = schluesselAus(bestaetigung);
    const [nummer, uuid] = schluessel.split(".");
    await mailAnUns(test, `zum Eingang von Widerruf ${nummer}`, ({ betreff }) => betreff.startsWith(`Widerruf ${nummer} eingegangen`));
    return { ...erklaerung, bestaetigung, schluessel, nummer, uuid };
  }

  return {
    srv,
    nachbau,
    mails,
    mailsAn,
    meldungZu: (test, email) => mailAnUns(test, `zum Widerruf von ${email}`, ({ text }) => text.includes(email)),
    mailRueckgaengig,
    gehtEin,
    lehneMailAb: (adresse) => stoere(adresse, { status: 500 }),
    async halteMailAn(adresse) {
      const bestellung = await stoere(adresse, { ausbleibt: true });
      return () => nachbau.nimmZurueck(bestellung);
    },
  };
}

function alsJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function sende(srv, { pfad = WIDERRUF_PFAD, typ, rumpf }, { von = neuerAnschluss(), origin } = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": typ, "x-forwarded-for": von, ...(origin ? { origin } : {}) },
    body: rumpf,
  });
  return { status: antwort.status, koerper: alsJson(await antwort.text()), kopf: (name) => antwort.headers.get(name) };
}

export const widerrufe = (srv, erklaerung, absender) =>
  sende(srv, { typ: "application/json", rumpf: JSON.stringify(erklaerung) }, absender);

export const widerrufeAlsFormular = (srv, felder, absender) =>
  sende(srv, { typ: "application/x-www-form-urlencoded", rumpf: new URLSearchParams(felder).toString() }, absender);

export const macheRueckgaengig = (srv, felder, absender) =>
  sende(srv, { pfad: RUECKGAENGIG_PFAD, typ: "application/json", rumpf: JSON.stringify(felder) }, absender);

export const macheRueckgaengigAlsFormular = (srv, felder, absender) =>
  sende(srv, { pfad: RUECKGAENGIG_PFAD, typ: "application/x-www-form-urlencoded", rumpf: new URLSearchParams(felder).toString() }, absender);

export function schluesselAus(bestaetigung) {
  const treffer = LINK_ZEILE.exec(bestaetigung.text);
  assert.ok(treffer, `die Eingangsbestätigung enthält keine Zeile mit dem Link zum Rückgängigmachen:\n${bestaetigung.text}`);
  return treffer[1];
}

export function pruefeKnopf(bestaetigung, beschriftung) {
  const ziel = `https://sundartha.com/widerruf/rueckgaengig#schluessel=${schluesselAus(bestaetigung)}`;
  const knoepfe = liesHtml(bestaetigung)
    .links.filter((link) => link.ziel.includes("/widerruf/rueckgaengig"))
    .map(({ ziel: gefunden, beschriftung: gelesen }) => ({ ziel: gefunden, beschriftung: gelesen }));
  assert.deepEqual(knoepfe, [{ ziel, beschriftung }], "die HTML-Fassung hat genau einen Knopf, er führt zur selben Adresse wie der Link in der Textfassung");
}

export const betreffRueckgaengig = (nummer) => `Widerruf ${nummer} rückgängig gemacht, Abo nicht beenden, nichts erstatten`;

export const rueckgaengigMails = (mail, nummer) => mail.an(UNSERE_ADRESSE).filter(({ betreff }) => betreff === betreffRueckgaengig(nummer));

export async function warteAufMail({ srv, mail }, t, { bedingung, fehlt }) {
  const bisErfuellt = (signal) =>
    srv.warteBis({ signal }, bedingung, [mail.ereignisse]).catch((ursache) => {
      throw new Error(fehlt, { cause: ursache });
    });
  await warteAuf(() => fehlt, bisErfuellt, t.signal);
}
