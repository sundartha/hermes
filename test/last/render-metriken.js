import { RENDER_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE, DATENBANK_KENNWORT } from "./bestand-adressen.js";
import { RENDER_LOKAL } from "./staging-zugaenge.js";

const BEGINN_MS = 1_800_000_000_000;
const MS_JE_SEKUNDE = 1000;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_UNBEKANNT = 404;
const AUFLOESUNG_STANDARD_S = 60;
const AUFLOESUNG_MINDESTENS_S = 30;
const AUSSERHALB = 99;
const ISO_ZEIT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
const PARAMETER = new Set(["startTime", "endTime", "resolutionSeconds", "resource"]);

export const DATENBANK_ID = "dpg-erfunden0123456789ab-a";
export const DATENBANK_BEI_RENDER = DATENBANK_ADRESSE.replace(new URL(DATENBANK_ADRESSE).hostname, `${DATENBANK_ID}.frankfurt-postgres.render.com`);
export const RENDER_GEHEIM = Object.freeze([RENDER_SCHLUESSEL_BEISPIEL, DATENBANK_BEI_RENDER, DATENBANK_KENNWORT, DATENBANK_ID, "postgres.render.com"]);

export const imLauf = (dauerS, werte) => [[-20, AUSSERHALB], ...werte.map((wert, stelle) => [10 + stelle * AUFLOESUNG_MINDESTENS_S, wert]), [dauerS + 10, AUSSERHALB]];

const fehler = (status, message) => Response.json({ message }, { status });
const mittel = (werte) => werte.reduce((summe, wert) => summe + wert, 0) / werte.length;

function zusammengefasst(punkte, { ab, bis, aufloesungMs }) {
  const imFenster = punkte.map(([sekunde, wert]) => ({ um: BEGINN_MS + sekunde * MS_JE_SEKUNDE, wert })).filter(({ um }) => um >= ab && um <= bis);
  const abschnitte = Map.groupBy(imFenster, ({ um }) => Math.floor((um - ab) / aufloesungMs));
  return [...abschnitte].map(([nummer, eintraege]) => ({
    timestamp: new Date(ab + nummer * aufloesungMs).toISOString(),
    value: eintraege.length === 1 ? eintraege[0].wert : mittel(eintraege.map(({ wert }) => wert)),
  }));
}

function leseFenster(suche) {
  const zeiten = ["startTime", "endTime"].map((name) => suche.get(name) ?? "");
  const aufloesungS = Number(suche.get("resolutionSeconds") ?? AUFLOESUNG_STANDARD_S);
  const gueltig = [zeiten.every((zeit) => ISO_ZEIT.test(zeit)), aufloesungS >= AUFLOESUNG_MINDESTENS_S, [...suche.keys()].every((name) => PARAMETER.has(name))];
  const [ab, bis] = zeiten.map((zeit) => Date.parse(zeit));
  return gueltig.every(Boolean) ? { ab, bis, aufloesungMs: aufloesungS * MS_JE_SEKUNDE } : undefined;
}

const alsReihen = (id, { einheit, instanzen, hoechstens }, { grenze, fenster }) =>
  instanzen.map((punkte, nummer) => ({
    labels: [
      { field: "resource", value: id },
      { field: "instance", value: `${id}-instanz-${nummer}` },
    ],
    values: zusammengefasst(grenze ? punkte.map(([sekunde]) => [sekunde, hoechstens]) : punkte, fenster),
    unit: einheit,
  }));

export function renderMetriken(ressourcen) {
  return (adresse, { method = "GET", headers } = {}) => {
    const { pathname, searchParams } = new URL(adresse);
    if (new Headers(headers).get("authorization") !== `Bearer ${RENDER_SCHLUESSEL_BEISPIEL}`) return fehler(HTTP_NICHT_ANGEMELDET, "unauthorized");
    const [, groesse, grenze] = /\/metrics\/(cpu|memory)(-limit)?$/.exec(pathname) ?? [];
    if (method !== "GET" || groesse === undefined) return fehler(HTTP_UNBEKANNT, "not found");
    const fenster = leseFenster(searchParams);
    if (fenster === undefined) return fehler(HTTP_UNGUELTIG, "invalid request");
    const gefragt = searchParams.getAll("resource");
    if (gefragt.length === 0 || gefragt.some((id) => ressourcen[id] === undefined)) return fehler(HTTP_UNBEKANNT, `not found: ${gefragt.join()}`);
    return Response.json(gefragt.flatMap((id) => alsReihen(id, ressourcen[id][groesse], { grenze: grenze !== undefined, fenster })));
  };
}

export function stelleRender(t, antwort) {
  const echtesFetch = globalThis.fetch;
  const anfragen = [];
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    const url = new URL(adresse);
    if (url.origin !== RENDER_LOKAL) return echtesFetch(adresse, optionen);
    anfragen.push({ methode: optionen.method ?? "GET", pfad: url.pathname, ressourcen: url.searchParams.getAll("resource") });
    return antwort(url, optionen);
  });
  return anfragen;
}
