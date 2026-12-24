import assert from "node:assert/strict";

import { starteMailAttrappe } from "../anrufe/mail-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const WIDERRUF_PFAD = "/api/widerruf";
export const RUECKGAENGIG_PFAD = "/api/widerruf/rueckgaengig";
export const UNSERE_ADRESSE = "kontakt@sundartha.com";
export const LINK_ZEILE = /^https:\/\/sundartha\.com\/widerruf\/rueckgaengig#schluessel=(\d+\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/m;
const LINK = /<a\b[^>]*\bhref=["']([^"']*)["'][^>]*>(.*?)<\/a>/gis;
const STIL = /\bstyle=["']([^"']*)["']/i;
const SPRACHE = /<html\b[^>]*\blang=["']([^"']*)["']/i;
const ZEILENWECHSEL = /<\/?(?:address|article|body|br|center|div|footer|h[1-6]|head|header|hr|html|li|main|p|section|table|tbody|td|th|title|tr|ul)\b[^>]*>/gi;
const ELEMENT = /<[a-z!/][^>]*>/gi;
const MASKIERT = /&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi;
const ZEICHEN = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const MELDUNG_EINGANG = /^Widerruf (\d+) eingegangen/;
const MAIL_FRIST_MS = 10_000;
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
  const srv = await starteHermesAufPglite({ vorStart, env: { ...LOGIN_UMGEBUNG, ...env } });
  try {
    await srv.uhr.stellen(EINGANG_ISO);
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
  return srv;
}

export async function starteHermesMitMail({ env = {}, vorStart = [] } = {}) {
  const mail = await starteMailAttrappe();
  try {
    const srv = await starteHermesMitUhr({ ...mail.umgebung, ...env }, vorStart);
    return {
      srv,
      mail,
      beenden: async () => {
        await srv.stop();
        await mail.schliessen();
      },
    };
  } catch (fehler) {
    await mail.schliessen();
    throw fehler;
  }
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

const entmaskiert = (text) =>
  text.replaceAll(MASKIERT, (_, name) => ZEICHEN[name.toLowerCase()] ?? String.fromCodePoint(Number(name.slice(1).replace(/^x/i, "0x"))));

const sichtbar = (html) => entmaskiert(html.replaceAll(ELEMENT, "")).replaceAll(/\s+/g, " ").trim();

export function liesHtml({ html }) {
  assert.equal(typeof html, "string", "die Eingangsbestätigung hat keine HTML-Fassung");
  const umbrochen = html.replaceAll(/\s+/g, " ").replaceAll(ZEILENWECHSEL, "\n");
  const zeilen = umbrochen.split("\n").map(sichtbar);
  return {
    zeilen: zeilen.filter(Boolean),
    sprache: SPRACHE.exec(html)?.[1],
    links: [...html.matchAll(LINK)].map(([ganz, ziel, beschriftung]) => ({
      ziel: entmaskiert(ziel),
      beschriftung: sichtbar(beschriftung),
      stil: entmaskiert(STIL.exec(ganz.slice(0, ganz.indexOf(">") + 1))?.[1] ?? ""),
    })),
    elemente: (html.match(ELEMENT) ?? []).map((element) => element.split(/[\s>]/, 1)[0].toLowerCase()),
  };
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
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(MAIL_FRIST_MS)]);
  await srv.warteBis({ signal }, bedingung, [mail.ereignisse]).catch((ursache) => {
    throw new Error(`${fehlt} (gewartet: ${MAIL_FRIST_MS} ms)`, { cause: ursache });
  });
}

export async function gehtEin(hermes, t, abweichend) {
  const { srv, mail } = hermes;
  const erklaerung = angaben(abweichend);
  const meldungen = () => mail.an(UNSERE_ADRESSE).filter(({ betreff, text }) => MELDUNG_EINGANG.test(betreff) && text.includes(erklaerung.email));
  const vorher = meldungen().length;
  assert.equal((await widerrufe(srv, erklaerung)).status, 200, "Testaufbau: der Widerruf ist eingegangen");
  await warteAufMail(hermes, t, { bedingung: () => meldungen().length > vorher, fehlt: `keine Meldung an uns über den Widerruf von ${erklaerung.email}` });
  const meldung = meldungen().at(-1);
  const bestaetigung = mail.an(erklaerung.email).at(-1);
  return { ...erklaerung, meldung, nummer: MELDUNG_EINGANG.exec(meldung.betreff)[1], schluessel: schluesselAus(bestaetigung) };
}
