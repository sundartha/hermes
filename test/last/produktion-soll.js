import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { DATENBANK_ID } from "./render-metriken.js";
import { gestellt, STAGING_STAND } from "./staging-soll.js";
import { COMMIT, ZUGAENGE } from "./staging-zugaenge.js";

const RENDER = "https://api.render.com";
const NICHT_GEFUNDEN = { status: 404, koerper: { message: "not found" } };
const DATENBANK_NAME = "hermes-db";
export const PRODUKTION_DIENST = "srv-d8m0fhflk1mc73bno570";
export const PRODUKTION_HEALTHZ = "https://app.sundartha.com/healthz";
export const PRODUKTION_DATENBANK_ID = "dpg-erfundenproduktion12-a";
export const STAGING_INZWISCHEN = Object.freeze({ plan: "16c-32gb", numInstances: 7, datenbankPlan: "pro-512gb" });

export const produktionsDienst = (details = {}) => ({ id: PRODUKTION_DIENST, name: "hermes", serviceDetails: { url: "https://vodafone-agent.onrender.com", plan: STAGING_STAND.serverPlan, numInstances: 1, ...details } });
export const produktionsDatenbank = (felder = {}) => ({ id: PRODUKTION_DATENBANK_ID, name: DATENBANK_NAME, plan: STAGING_STAND.datenbankPlan, ...felder });
export const PRODUKTION_IN_RENDER_GROESSE = Object.freeze({
  produktion: { dienst: { status: 200, koerper: produktionsDienst({ plan: "0.5c-512mb", numInstances: 2 }) }, datenbanken: [produktionsDatenbank({ plan: "basic_256mb" })] },
});
const stagingDatenbank = { id: DATENBANK_ID, name: "hermes-staging-db", plan: STAGING_INZWISCHEN.datenbankPlan };
const stagingDienst = { id: STAGING_DIENST, name: "hermes-staging", serviceDetails: STAGING_INZWISCHEN };

function datenbankAntwort({ pathname, searchParams }, { datenbanken = [produktionsDatenbank()], datenbank }) {
  const [, kennung] = /\/postgres\/([^/]+)$/.exec(pathname) ?? [];
  const alle = [stagingDatenbank, ...datenbanken];
  if (kennung !== undefined) {
    const einzelne = alle.find(({ id }) => id === kennung);
    return gestellt(datenbank ?? (einzelne ? undefined : NICHT_GEFUNDEN), einzelne);
  }
  const namen = searchParams.getAll("name");
  const treffer = alle.filter(({ name }) => namen.length === 0 || namen.includes(name));
  return gestellt(datenbank, treffer.map((postgres) => ({ postgres, cursor: "weiter" })));
}

export function produktionAntwort(ziel, { headers, faelle }) {
  const { origin, pathname } = ziel;
  if (origin + pathname === PRODUKTION_HEALTHZ) return gestellt(faelle.healthz, { ok: true, commit: COMMIT, instanz: "srv-produktion-a" });
  if (origin !== RENDER) return gestellt(NICHT_GEFUNDEN);
  if (new Headers(headers).get("authorization") !== `Bearer ${ZUGAENGE.RENDER_API_KEY}`) return gestellt({ status: 401, koerper: { message: "unauthorized" } });
  if (pathname === `/v1/services/${PRODUKTION_DIENST}`) return gestellt(faelle.dienst, produktionsDienst());
  if (pathname === `/v1/services/${STAGING_DIENST}`) return gestellt(undefined, stagingDienst);
  if (/^\/v1\/postgres(\/|$)/.test(pathname)) return datenbankAntwort(ziel, faelle);
  return gestellt(NICHT_GEFUNDEN);
}
