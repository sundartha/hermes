import { renderKonto } from "../../tools/deploy-weg/netz.mjs";
import { fasseAblesungenZusammen, istZahl, nichtGemessen } from "./messwert.mjs";
import { STAGING_DIENST } from "./ziel.mjs";

const HTTP_OK = 200;
const KEINE_ANTWORT = 0;
const PROZENT = 100;
const DATENBANK_ID = /^dpg-[a-z0-9]+(?:-[a-z0-9]+)*$/;

const GRUND = Object.freeze({
  nichtErreichbar: "render_nicht_erreichbar",
  unlesbar: "render_antwort_unlesbar",
  ohneMesspunkte: "render_meldet_keinen_wert",
  fremdeDatenbank: "datenbank_nicht_bei_render",
});

function datenbankId(adresse) {
  const [name] = URL.canParse(adresse) ? new URL(adresse).hostname.split(".") : [];
  return DATENBANK_ID.test(name) ? name : undefined;
}

async function lies(konto, groesse, fenster) {
  const { status, daten } = await konto.messwerte(groesse, fenster);
  if (status === KEINE_ANTWORT) return nichtGemessen(GRUND.nichtErreichbar);
  if (status !== HTTP_OK) return nichtGemessen(`render_http_${status}`);
  if (!Array.isArray(daten)) return nichtGemessen(GRUND.unlesbar);
  const punkte = daten.flatMap((reihe) => (Array.isArray(reihe?.values) ? reihe.values : []));
  const { durchschnitt, hoechst, nichtGemessen: grund } = fasseAblesungenZusammen(punkte.map((punkt) => punkt?.value), GRUND.ohneMesspunkte);
  return grund === undefined ? { durchschnitt, hoechst, einheit: String(daten.find((reihe) => reihe?.unit)?.unit ?? "") } : nichtGemessen(grund);
}

async function messe(konto, groesse, fenster) {
  const [verbrauch, grenze] = await Promise.all([lies(konto, groesse, fenster), lies(konto, `${groesse}-limit`, fenster)]);
  const vergleichbar = istZahl(verbrauch.hoechst) && grenze.hoechst > 0 && grenze.einheit === verbrauch.einheit;
  if (!vergleichbar) return verbrauch;
  const anteil = (wert) => (wert * PROZENT) / grenze.hoechst;
  return { ...verbrauch, durchschnittProzent: anteil(verbrauch.durchschnitt), hoechstProzent: anteil(verbrauch.hoechst) };
}

function sammleVonRender({ zugang, jetztMs }, resource) {
  const konto = renderKonto(zugang);
  let beginnMs;
  return {
    beginn: () => {
      beginnMs = jetztMs();
    },
    takt: () => {},
    ende: async () => {
      if (resource === undefined) return { cpu: nichtGemessen(GRUND.fremdeDatenbank), speicher: nichtGemessen(GRUND.fremdeDatenbank) };
      const fenster = { resource, startTime: new Date(beginnMs).toISOString(), endTime: new Date(jetztMs()).toISOString() };
      const [cpu, speicher] = await Promise.all([messe(konto, "cpu", fenster), messe(konto, "memory", fenster)]);
      return { cpu, speicher };
    },
  };
}

export const sammleServerBeiRender = (render) => sammleVonRender(render, STAGING_DIENST);
export const sammleDatenbankBeiRender = (render, adresse) => sammleVonRender(render, datenbankId(adresse));
