import { fehlercode } from "./fehlercode.mjs";
import { abbruch, STAGING_DIENST } from "./ziel.mjs";

const ABFRAGE_FRIST_MS = 10_000;
const HTTP_OK = 200;
const MS_JE_S = 1000;
const MIN_FENSTER_S = 180;
const FENSTER_LUFT_S = 30;
const ENDWERT_FENSTER_S = 120;
export const SCHRITT_S = 60;
export const EVENTLOOP_METRIK = "hermes_eventloop_delay_p99_milliseconds";
export const OHNE_REIHE = "staging_meldet_keinen_wert";

export const METRIK_STAGING = Object.freeze({ name: "Staging", dienst: STAGING_DIENST });

const nurVersion = (version) => (version === undefined ? "" : `,service_version="${version}"`);
const vonQuelle = ({ dienst, version }, name) => `${name}{instance=~"${dienst}-.+"${nurVersion(version)}}`;
const vonStaging = (name) => vonQuelle(METRIK_STAGING, name);

export function fensterSeit(beginnMs, jetztMs) {
  return Math.max(MIN_FENSTER_S, Math.ceil((jetztMs - beginnMs) / MS_JE_S) + FENSTER_LUFT_S);
}

const unlesbar = ({ name }) =>
  abbruch("metrik_unlesbar", `Die Servermesswerte liefern keinen Wert für ${name}. STAGING_METRIK_URL und STAGING_METRIK_TOKEN prüfen und ob ${name} Messwerte sendet.`);

const nichtErreichbar = ({ name }, fehler) =>
  abbruch(`metrik_nicht_erreichbar (${fehlercode(fehler)})`, `Die Servermesswerte antworten nicht auf die Abfrage für ${name}. Prüfen, ob STAGING_METRIK_URL stimmt und der Dienst läuft.`);

function abfrageAdresse({ adresse, quelle, zeitpunktS }, ausdruck) {
  const text = `${adresse}/api/v1/query`;
  const url = URL.canParse(text) ? new URL(text) : unlesbar(quelle);
  url.searchParams.set("query", ausdruck);
  if (zeitpunktS !== undefined) url.searchParams.set("time", String(zeitpunktS));
  return url.href;
}

async function frageReihen({ abfrage, adresse, token, quelle = METRIK_STAGING, zeitpunktS }, ausdruck) {
  const url = abfrageAdresse({ adresse, quelle, zeitpunktS }, ausdruck);
  const optionen = { headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(ABFRAGE_FRIST_MS) };
  const antwort = await abfrage(url, optionen).catch((fehler) => nichtErreichbar(quelle, fehler));
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => ({})) : {};
  const ergebnis = koerper?.data?.result;
  if (!Array.isArray(ergebnis)) return unlesbar(quelle);
  const reihen = ergebnis.map((reihe) => ({ labels: reihe?.metric ?? {}, werte: (reihe?.values ?? [reihe?.value]).map((punkt) => Number(punkt?.[1])) }));
  return reihen.every(({ werte }) => werte.every(Number.isFinite)) ? reihen : unlesbar(quelle);
}

async function frage(zugang, ausdruck) {
  const [reihe] = await frageReihen(zugang, ausdruck);
  return reihe?.werte[0];
}

export function leseHoechstwert(zugang, name, fensterS) {
  return frage(zugang, `max_over_time(max(${vonStaging(name)})[${fensterS}s:])`);
}

export async function leseHoechstwerteJeAnbieter(zugang, name, fensterS) {
  const reihen = await frageReihen(zugang, `max_over_time(max by (anbieter) (${vonStaging(name)})[${fensterS}s:])`);
  return new Map(reihen.map(({ labels, werte: [wert] }) => [labels.anbieter, wert]));
}

export async function probeMesswerte(zugang) {
  return (await leseHoechstwert(zugang, EVENTLOOP_METRIK, MIN_FENSTER_S)) ?? unlesbar(METRIK_STAGING);
}

export function leseEndwert(zugang, name, fensterS = ENDWERT_FENSTER_S) {
  return frage(zugang, `max(last_over_time(${vonQuelle(zugang.quelle ?? METRIK_STAGING, name)}[${fensterS}s]))`);
}

function kennung(labels) {
  const paare = Object.entries(labels).map((paar) => JSON.stringify(paar));
  return paare.toSorted().join();
}

function summeDerZuwaechse(werte, anfangswert) {
  let vorher = anfangswert;
  let summe = 0;
  for (const wert of werte) {
    const neuGestartet = wert < vorher;
    summe += neuGestartet ? wert : wert - vorher;
    vorher = wert;
  }
  return summe;
}

export async function leseZunahme(zugang, name, fensterS) {
  const zaehler = vonStaging(name);
  const [reihen, davor] = await Promise.all([frageReihen(zugang, `${zaehler}[${fensterS}s]`), frageReihen(zugang, `${zaehler} offset ${fensterS}s`)]);
  if (reihen.length === 0) return undefined;
  const anfangswerte = new Map(davor.map(({ labels, werte: [wert] }) => [kennung(labels), wert]));
  return reihen.reduce((summe, { labels, werte }) => summe + summeDerZuwaechse(werte, anfangswerte.get(kennung(labels)) ?? 0), 0);
}

export async function leseZuwachsJe(zugang, { name, nach, fensterS, zeitpunktS }) {
  const zaehler = vonQuelle(zugang.quelle, name);
  const standDavor = `(${zaehler} offset ${SCHRITT_S}s <= ${zaehler} or ${zaehler} * 0)`;
  const reihen = await frageReihen({ ...zugang, zeitpunktS }, `sum by (${nach.join(", ")}) (sum_over_time((${zaehler} - ${standDavor})[${fensterS}s:${SCHRITT_S}s]))`);
  if (reihen.length === 0) return unlesbar(zugang.quelle);
  return reihen.map(({ labels, werte: [wert] }) => ({ labels, wert }));
}
