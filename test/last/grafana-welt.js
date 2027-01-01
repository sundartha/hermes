import { once } from "node:events";
import { createServer } from "node:http";

import { STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { PRODUKTION_DIENST } from "./produktion-soll.js";
import { prometheus, reiheSeit } from "./prometheus-nachbau.js";
import { ZUGAENGE } from "./staging-zugaenge.js";

const MS_JE_S = 1000;
const STEHENDE_UHR = Object.freeze({ jetzt: () => JETZT_MS });
const LEBT_DANACH_MS = 3_600_000;
const PFAD = "/erfundener-mandant";
const ANBIETER_AUFRUFE = "hermes_anbieter_aufrufe_total";
export const ANBIETER_DAUER = "hermes_anbieter_dauer_milliseconds";
const WARTEZEIT = "hermes_wartezeit_seconds";
const WERKZEUG_AUFRUFE = "hermes_werkzeug_aufrufe_total";
const DATENBANK_ANWEISUNGEN = "hermes_db_statements_total";
const ANRUFE_GESTARTET = "hermes_call_started_total";
const LEITUNGEN_BELEGT = "hermes_lines_occupied";
const LEITUNGEN_KAPAZITAET = "hermes_lines_capacity";
export const ROUTEN_DAUER = "hermes_http_server_duration_milliseconds";
const GRENZEN_MS = [10, 50, 100, 250, 500, 1000, 2500, 10_000];
const WARTEZEIT_GRENZEN_S = [0.25, 0.5, 1, 2, 4, 8, 15, 30, 60];
const ROUTEN_GRENZEN_MS = [10, 20, 30, ...GRENZEN_MS.slice(1)];
const FREMDER_DIENST = "srv-fremd0123456789abcdef";
export const JETZT_MS = 1_800_000_000_000;
export const DIENSTE = Object.freeze({ test: STAGING_DIENST, produktion: PRODUKTION_DIENST, fremd: FREMDER_DIENST });
export const UNERREICHBAR = "keine Antwort";

const serverVon = (dienst, instanz) => ({ instance: `${dienst}-68f8bd56b6-${instanz}`, job: "hermes" });

function zaehlerJeServer({ labels: eigene, dienst, instanz = "a", aufrufe, neustartMs, lebtBisMs, sendepause }) {
  const labels = { ...serverVon(dienst, instanz), ...eigene };
  const zeiten = aufrufe.map(({ umMs }) => umMs);
  const [ersterMs, endeMs] = [Math.min(...zeiten), lebtBisMs ?? Math.max(...zeiten) + LEBT_DANACH_MS];
  const zaehler = (wertVon) => (vorS) => {
    const umMs = JETZT_MS - vorS * MS_JE_S;
    if (umMs < ersterMs || umMs > endeMs) return undefined;
    if (umMs >= sendepause?.vonMs && umMs < sendepause.bisMs) return undefined;
    const abMs = umMs >= neustartMs ? neustartMs : ersterMs;
    return aufrufe.reduce((summe, aufruf) => (aufruf.umMs >= abMs && aufruf.umMs <= umMs ? summe + aufruf.anzahl * wertVon(aufruf) : summe), 0);
  };
  return (name, weitere, wertVon) => reiheSeit((JETZT_MS - ersterMs) / MS_JE_S, { name, labels: { ...labels, ...weitere }, wertVor: zaehler(wertVon) });
}

function dauerReihen({ metrik, grenzen, ...angaben }) {
  const zaehler = zaehlerJeServer(angaben);
  const neu = (name, weitere, wertVon) => zaehler(`${metrik}_${name}`, weitere, wertVon);
  return [
    neu("sum", {}, ({ dauer }) => dauer),
    neu("count", {}, () => 1),
    ...[...grenzen, Infinity].map((grenze) => neu("bucket", { le: grenze === Infinity ? "+Inf" : String(grenze) }, ({ dauer }) => (dauer <= grenze ? 1 : 0))),
  ];
}

const inMs = (aufrufe) => aufrufe.map(({ ms, ...aufruf }) => ({ ...aufruf, dauer: ms }));
const inS = (aufrufe) => aufrufe.map(({ s, ...aufruf }) => ({ ...aufruf, dauer: s }));

export function anbieterReihen({ anbieter = "telnyx", vorgang, aufrufe, ...angaben }) {
  return dauerReihen({ ...angaben, aufrufe: inMs(aufrufe), metrik: ANBIETER_DAUER, grenzen: GRENZEN_MS, labels: { anbieter, vorgang } });
}

export function aufrufReihen({ anbieter, vorgang, ergebnis = "ok", ...angaben }) {
  return [zaehlerJeServer({ ...angaben, labels: { anbieter, vorgang, ergebnis } })(ANBIETER_AUFRUFE, {}, () => 1)];
}

export function werkzeugReihen({ werkzeug, assistent, ergebnis = "ok", ...angaben }) {
  return [zaehlerJeServer({ ...angaben, labels: { werkzeug, assistent, ergebnis } })(WERKZEUG_AUFRUFE, {}, () => 1)];
}

export function anweisungsReihen(angaben) {
  return [zaehlerJeServer({ ...angaben, labels: {} })(DATENBANK_ANWEISUNGEN, {}, () => 1)];
}

export function anrufstartReihen({ richtung, ...angaben }) {
  return [zaehlerJeServer({ ...angaben, labels: { direction: richtung } })(ANRUFE_GESTARTET, {}, () => 1)];
}

export function leitungsReihen({ dienst, instanz = "a", anbieter = "telnyx", belegt, kapazitaet }) {
  const labels = { ...serverVon(dienst, instanz), anbieter };
  const stand = (name, staende) =>
    reiheSeit((JETZT_MS - staende[0].abMs) / MS_JE_S, { name, labels, wertVor: (vorS) => staende.findLast(({ abMs }) => abMs <= JETZT_MS - vorS * MS_JE_S)?.anzahl });
  return [stand(LEITUNGEN_BELEGT, belegt), stand(LEITUNGEN_KAPAZITAET, kapazitaet)];
}

export function routenReihen({ aufruf, statusklasse = "2xx", version, aufrufe, ...angaben }) {
  const [method, route] = aufruf.split(" ");
  const ausgeliefert = version === undefined ? {} : { service_version: version };
  return dauerReihen({ ...angaben, aufrufe: inMs(aufrufe), metrik: ROUTEN_DAUER, grenzen: ROUTEN_GRENZEN_MS, labels: { method, route, status_class: statusklasse, ...ausgeliefert } });
}

export function wartezeitReihen({ strecke, aufrufe, ...angaben }) {
  return dauerReihen({ ...angaben, aufrufe: inS(aufrufe), metrik: WARTEZEIT, grenzen: WARTEZEIT_GRENZEN_S, labels: { strecke } });
}

function bisJetztGesendet(reihen, jetztMs) {
  const kuenftigS = (JETZT_MS - jetztMs) / MS_JE_S;
  return reihen.map((reihe) => ({ ...reihe, punkte: reihe.punkte.filter(({ vorS }) => vorS >= kuenftigS) }));
}

export function starteGrafana(t, reihen, stoerung) {
  return starteGrafanaMitUhr(t, reihen, { stoerung, uhr: STEHENDE_UHR });
}

export async function starteGrafanaMitUhr(t, reihen, { stoerung = () => undefined, uhr }) {
  const anfragen = [];
  const beantworte = async (anfrage) => {
    const { pathname, searchParams } = new URL(anfrage.url, "http://grafana.example.invalid");
    const frage = searchParams.get("query") ?? "";
    anfragen.push({ methode: anfrage.method, frage });
    if (anfrage.headers.authorization !== `Bearer ${ZUGAENGE.STAGING_METRIK_TOKEN}`) return { status: 401, text: "unauthorized" };
    if (pathname !== `${PFAD}/api/v1/query`) return { status: 404, text: "not found" };
    const gestoert = stoerung(frage);
    if (gestoert !== undefined) return gestoert;
    const zeit = searchParams.get("time");
    const zeitpunktS = zeit === null ? uhr.jetzt() / MS_JE_S : Number(zeit) || Date.parse(zeit) / MS_JE_S;
    const antwort = prometheus(bisJetztGesendet(reihen, uhr.jetzt()))(frage, { jetztS: JETZT_MS / MS_JE_S, zeitpunktS });
    return { status: antwort.status, text: await antwort.text() };
  };
  const server = createServer(async (anfrage, antwort) => {
    const inhalt = await beantworte(anfrage);
    if (inhalt === UNERREICHBAR) return anfrage.socket.destroy();
    antwort.writeHead(inhalt.status, { "content-type": "application/json" });
    return antwort.end(inhalt.text);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  t.after?.(() => server.close());
  const { port } = server.address();
  return { adresse: `http://127.0.0.1:${port}${PFAD}`, jetztMs: JETZT_MS, anfragen, geheim: [`127.0.0.1:${port}`, PFAD, ZUGAENGE.STAGING_METRIK_TOKEN] };
}
