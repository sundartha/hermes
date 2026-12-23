import { STAGING_DIENST } from "./ziel.mjs";
import { ersterEngpass, GRENZEN } from "./engpass.mjs";
import { bewerteLauf } from "./schwellen.mjs";

const ABFRAGE_FRIST_MS = 10_000;
const HTTP_OK = 200;
const MS_JE_S = 1000;
const MIN_FENSTER_S = 180;
const FENSTER_LUFT_S = 30;
const STUFE_KLEIN = 5;
const STUFE_ZWEITE = 10;
const STUFE_START = 20;
const STUFE_SCHRITT = 10;
const STUFE_ENDE = 100;
const GROSSE_STUFEN = Array.from({ length: (STUFE_ENDE - STUFE_START) / STUFE_SCHRITT + 1 }, (leer, nummer) => STUFE_START + nummer * STUFE_SCHRITT);
const STUFEN = Object.freeze([STUFE_KLEIN, STUFE_ZWEITE, ...GROSSE_STUFEN]);
const METRIKEN = Object.freeze([
  ["eventloopP99Ms", "hermes_eventloop_delay_p99_milliseconds"],
  ["dbPoolWartend", "hermes_db_pool_waiting"],
  ["warteschlangeAlterS", "hermes_queue_oldest_age_seconds"],
]);

export function abbruch(grund) {
  throw new Error(`Staging-Lastlauf abgebrochen: ${grund}`);
}

async function leseMetrik({ abfrage, adresse, token }, name, fensterS) {
  const url = new URL(`${adresse}/api/v1/query`);
  url.searchParams.set("query", `max_over_time(max(${name}{instance=~"${STAGING_DIENST}-.+"})[${fensterS}s:])`);
  const optionen = { headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(ABFRAGE_FRIST_MS) };
  const antwort = await abfrage(url.href, optionen).catch(() => abbruch("metrik_nicht_erreichbar"));
  const koerper = antwort.status === HTTP_OK ? await antwort.json().catch(() => ({})) : {};
  const [reihe] = koerper?.data?.result ?? [];
  const wert = Number(reihe?.value?.[1]);
  return Number.isFinite(wert) ? wert : abbruch("metrik_unlesbar");
}

async function leseServerwerte(zugang, fensterS) {
  const werte = await Promise.all(METRIKEN.map(([, name]) => leseMetrik(zugang, name, fensterS)));
  return Object.fromEntries(METRIKEN.map(([schluessel], stelle) => [schluessel, werte[stelle]]));
}

function hoechsteRoute(routen) {
  const bewertet = (routen ?? []).filter((route) => route.budgetMs !== null);
  return Math.max(...bewertet.map((route) => route.istMs));
}

async function messeStufe({ rate, fuehreAus, k6Befehl, konfiguration, jetztMs, zugang }) {
  const beginn = jetztMs();
  const ergebnis = await fuehreAus(k6Befehl, { ...konfiguration, rate, aufrufkennung: `${beginn}-${rate}` });
  const fensterS = Math.max(MIN_FENSTER_S, Math.ceil((jetztMs() - beginn) / MS_JE_S) + FENSTER_LUFT_S);
  const urteil = bewerteLauf(ergebnis);
  const punkt = {
    anrufeJeMinute: rate,
    fehlerquoteProzent: ergebnis.fehlerquoteProzent,
    httpP95Ms: hoechsteRoute(ergebnis.routen),
    ...(await leseServerwerte(zugang, fensterS)),
    ersatzCpuHoechstProzent: ergebnis.ersatzCpu?.hoechstProzent ?? null,
    schwellen: urteil.gruende,
  };
  return { ergebnis, urteil, punkt };
}

export async function laufeStufen(umgebung) {
  const kurve = [];
  let erste;
  for (const rate of STUFEN) {
    const stufe = await messeStufe({ ...umgebung, rate });
    erste ??= stufe;
    kurve.push(stufe.punkt);
    const engpass = ersterEngpass(kurve, GRENZEN);
    if (engpass !== undefined || !stufe.urteil.gruen) return { ergebnis: erste.ergebnis, urteil: erste.urteil, kurve, engpass };
  }
  return { ergebnis: erste.ergebnis, urteil: erste.urteil, kurve, engpass: undefined };
}

export function fasseZusammen(kurve, engpass) {
  const letzte = kurve.at(-1);
  if (engpass !== undefined) {
    return `Erster Engpass: ${engpass.groesse} bei ${engpass.stufe} Anrufen je Minute (Wert ${engpass.wert}, Grenze ${engpass.grenze})`;
  }
  if (letzte.schwellen.length > 0) return `Schwelle gerissen bei ${letzte.anrufeJeMinute} Anrufen je Minute: ${letzte.schwellen.join(", ")}`;
  return `Kein Engpass bis ${letzte.anrufeJeMinute} Anrufe je Minute`;
}
