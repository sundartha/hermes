import { ANBIETER } from "../../src/anrufe/leitungsplaetze.ts";
import { istZahl, nichtGemessen } from "./messwert.mjs";
import { EVENTLOOP_METRIK, fensterSeit, leseEndwert, leseHoechstwert, leseHoechstwerteJeAnbieter, leseZunahme, OHNE_REIHE } from "./metrik.mjs";
import { LastlaufAbbruch } from "./ziel.mjs";

const POOL_METRIK = "hermes_db_pool_waiting";
const ALTER_METRIK = "hermes_queue_oldest_age_seconds";
const VERSAEUMT_METRIK = "hermes_call_deadline_missed_total";
const ABGELEHNT_METRIK = "hermes_call_denied_total";
const BELEGT_METRIK = "hermes_lines_occupied";
const MOEGLICH_METRIK = "hermes_lines_capacity";

const alsHoechstwert = (hoechst) => ({ hoechst });
const alsWert = (wert) => ({ wert });

async function messe(abfrage, forme) {
  try {
    const wert = await abfrage;
    return istZahl(wert) ? forme(wert) : nichtGemessen(OHNE_REIHE);
  } catch (fehler) {
    if (fehler instanceof LastlaufAbbruch) return nichtGemessen(fehler.grund);
    throw fehler;
  }
}

export function messeHoechstwert(zugang, name, fensterS) {
  return messe(leseHoechstwert(zugang, name, fensterS), alsHoechstwert);
}

const messeZunahme = (zugang, name, fensterS) => messe(leseZunahme(zugang, name, fensterS), alsWert);

async function messeAbgelehnte(zugang, fensterS) {
  const gemessen = await messeZunahme(zugang, ABGELEHNT_METRIK, fensterS);
  if (gemessen.nichtGemessen !== OHNE_REIHE) return gemessen;
  return messe(leseEndwert(zugang, EVENTLOOP_METRIK, fensterS), () => alsWert(0));
}

async function warteAufAlle(messungen) {
  return Object.fromEntries(await Promise.all(Object.entries(messungen).map(async ([name, messung]) => [name, await messung])));
}

function messeServer(zugang, fensterS) {
  return warteAufAlle({
    eventloopP99Ms: messeHoechstwert(zugang, EVENTLOOP_METRIK, fensterS),
    dbPoolWartend: messeHoechstwert(zugang, POOL_METRIK, fensterS),
    dbPoolWartendAmEnde: messe(leseEndwert(zugang, POOL_METRIK), alsWert),
    warteschlangeAlterS: messeHoechstwert(zugang, ALTER_METRIK, fensterS),
    warteschlangeAlterSAmEnde: messe(leseEndwert(zugang, ALTER_METRIK), alsWert),
    versaeumteFristen: messeZunahme(zugang, VERSAEUMT_METRIK, fensterS),
    abgelehnteAnrufe: messeAbgelehnte(zugang, fensterS),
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
