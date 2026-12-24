import { ersterEngpass, GRENZEN } from "./engpass.mjs";
import { fensterSeit, leseHoechstwert } from "./metrik.mjs";
import { bewerteLauf } from "./schwellen.mjs";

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

async function leseServerwerte(zugang, fensterS) {
  const werte = await Promise.all(METRIKEN.map(([, name]) => leseHoechstwert(zugang, name, fensterS)));
  return Object.fromEntries(METRIKEN.map(([schluessel], stelle) => [schluessel, werte[stelle]]));
}

function hoechsteRoute(routen) {
  const bewertet = (routen ?? []).filter((route) => route.budgetMs !== null);
  return Math.max(...bewertet.map((route) => route.istMs));
}

async function messeStufe({ rate, fuehreAus, k6Befehl, konfiguration, jetztMs, zugang }) {
  const beginn = jetztMs();
  const ergebnis = await fuehreAus(k6Befehl, { ...konfiguration, rate, aufrufkennung: `${beginn}-${rate}` });
  const fensterS = fensterSeit(beginn, jetztMs());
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
