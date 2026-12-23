import { starteMailAttrappe } from "../anrufe/mail-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const WIDERRUF_PFAD = "/api/widerruf";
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

async function sende(srv, { typ, rumpf }, { von = neuerAnschluss(), origin } = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${WIDERRUF_PFAD}`, {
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
