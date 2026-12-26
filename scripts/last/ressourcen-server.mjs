import { ANBIETER } from "../../src/store/leitungsplaetze.js";
import { istZahl, nichtGemessen } from "./messwert.mjs";
import { EVENTLOOP_METRIK, fensterSeit, leseEndwert, leseHoechstwert, leseHoechstwerteJeAnbieter, leseZunahme, leseZunahmeAbErstemWert, OHNE_REIHE } from "./metrik.mjs";
import { LastlaufAbbruch } from "./ziel.mjs";

const POOL_METRIK = "hermes_db_pool_waiting";
const ALTER_METRIK = "hermes_queue_oldest_age_seconds";
const VERSAEUMT_METRIK = "hermes_call_deadline_missed_total";
const ABGELEHNT_METRIK = "hermes_call_denied_total";
const BELEGT_METRIK = "hermes_lines_occupied";
const MOEGLICH_METRIK = "hermes_lines_capacity";

const alsHoechstwert = (hoechst) => ({ hoechst });
const alsAnzahl = (wert) => ({ wert: Math.round(wert) });
const alsEndwert = (wert) => ({ wert });

async function messe(abfrage, alsWert) {
  try {
    const wert = await abfrage;
    return istZahl(wert) ? alsWert(wert) : nichtGemessen(OHNE_REIHE);
  } catch (fehler) {
    if (fehler instanceof LastlaufAbbruch) return nichtGemessen(fehler.grund);
    throw fehler;
  }
}

export function messeHoechstwert(zugang, name, fensterS) {
  return messe(leseHoechstwert(zugang, name, fensterS), alsHoechstwert);
}

async function messeAbgelehnte(zugang, fensterS, lebenszeichen) {
  const gemessen = await messe(leseZunahmeAbErstemWert(zugang, ABGELEHNT_METRIK, fensterS), alsAnzahl);
  if (gemessen.nichtGemessen !== OHNE_REIHE) return gemessen;
  const { nichtGemessen: ohneLebenszeichen } = await lebenszeichen;
  return ohneLebenszeichen === undefined ? { wert: 0 } : nichtGemessen(ohneLebenszeichen);
}

async function warteAufAlle(messungen) {
  return Object.fromEntries(await Promise.all(Object.entries(messungen).map(async ([name, messung]) => [name, await messung])));
}

function messeServer(zugang, fensterS) {
  const eventloopP99Ms = messeHoechstwert(zugang, EVENTLOOP_METRIK, fensterS);
  return warteAufAlle({
    eventloopP99Ms,
    dbPoolWartend: messeHoechstwert(zugang, POOL_METRIK, fensterS),
    dbPoolWartendAmEnde: messe(leseEndwert(zugang, POOL_METRIK), alsEndwert),
    warteschlangeAlterS: messeHoechstwert(zugang, ALTER_METRIK, fensterS),
    warteschlangeAlterSAmEnde: messe(leseEndwert(zugang, ALTER_METRIK), alsEndwert),
    versaeumteFristen: messe(leseZunahme(zugang, VERSAEUMT_METRIK, fensterS), alsAnzahl),
    abgelehnteAnrufe: messeAbgelehnte(zugang, fensterS, eventloopP99Ms),
  });
}

function messeLeitungsplaetze(zugang, fensterS) {
  const belegt = leseHoechstwerteJeAnbieter(zugang, BELEGT_METRIK, fensterS);
  const moeglich = leseHoechstwerteJeAnbieter(zugang, MOEGLICH_METRIK, fensterS);
  const vonAnbieter = (abfrage, anbieter) => messe(abfrage.then((werte) => werte.get(anbieter)), alsHoechstwert);
  return warteAufAlle(
    Object.fromEntries(
      Object.values(ANBIETER).map((anbieter) => [anbieter, warteAufAlle({ belegt: vonAnbieter(belegt, anbieter), moeglich: vonAnbieter(moeglich, anbieter) })]),
    ),
  );
}

function sammleAusGrafana({ zugang, jetztMs }, messeAlle) {
  let beginnMs;
  return {
    beginn: () => {
      beginnMs = jetztMs();
    },
    takt: () => {},
    ende: () => messeAlle(zugang, fensterSeit(beginnMs, jetztMs())),
  };
}

export const sammleServer = (metrik) => sammleAusGrafana(metrik, messeServer);
export const sammleLeitungsplaetze = (metrik) => sammleAusGrafana(metrik, messeLeitungsplaetze);
