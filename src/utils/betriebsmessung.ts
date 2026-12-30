import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Observable } from "@opentelemetry/api";
import { addiereZeitanteil } from "./anfrage-zeitanteile.ts";
import { MS_PER_SECOND } from "./timer.ts";
import { wartezeitS, type Wartespanne } from "./wartezeit.ts";
import { monotonMs } from "./zeitquelle.ts";

type Attribute = Readonly<Record<string, string>>;
type Messgroesse = Observable;
type Beenden = () => void;

interface Zaehler {
  add: (wert: number, attribute?: Attribute) => void;
}

interface Histogramm {
  record: (wert: number, attribute?: Attribute) => void;
}

interface Beobachtungsergebnis {
  observe: (messgroesse: Messgroesse, wert: number, attribute?: Attribute) => void;
}

interface HistogrammOptionen {
  unit?: string;
  advice?: { explicitBucketBoundaries: number[] };
}

interface Meter {
  createObservableGauge: (name: string, optionen?: { unit?: string }) => Messgroesse;
  addBatchObservableCallback: (
    rueckruf: (ergebnis: Beobachtungsergebnis) => void | Promise<void>,
    messgroessen: Messgroesse[],
  ) => void;
  createCounter: (name: string) => Zaehler;
  createHistogram: (name: string, optionen?: HistogrammOptionen) => Histogramm;
}

interface PoolZustand {
  offen: number;
  wartend: number;
}

interface WarteschlangeZeile {
  art: string;
  laenge: number;
  aeltesteSekunden: number;
}

interface LeitungsZeile {
  anbieter: string;
  belegt: number;
  kapazitaet: number;
}

interface Tagessummen {
  anrufe: { richtung: string; ergebnis: string; anzahl: number }[];
  richtungen: { richtung: string; gespraechSekunden: number; kostenUsd: number }[];
  rueckfragen: number;
  anmeldungen: number;
  abos: { tarif: string; anzahl: number }[];
}

interface Kundenkennzahl {
  zeitraum: string;
  kennzahl: string;
  merkmal: string;
  auspraegung: string;
  zaehler: number;
  nenner: number;
}

interface Datenbankzustand {
  belegt: number;
  grenze: number;
  aeltesteTransaktionS: number;
  toteZeilen: { tabelle: string; anteil: number; tot: number; zeilen: number }[];
}

interface AnrufZaehler {
  gestartet: Zaehler;
  abgelehnt: Zaehler;
  beendet: Zaehler;
  dauer: Histogramm;
  annahmezeit: Histogramm;
  fristVersaeumt: Zaehler;
  kostenFehlen: Zaehler;
  transkriptUeberfaellig: Zaehler;
  aboKonflikt: Zaehler;
  nummernkaufAufgegeben: Zaehler;
}

interface SpeichernZaehler {
  dauer: Histogramm;
  fehlgeschlagen: Zaehler;
}

interface Wartezeit extends Wartespanne {
  strecke: (typeof WARTESTRECKE)[keyof typeof WARTESTRECKE];
}

export interface Werkzeugaufruf {
  werkzeug: string;
  ergebnis: "ok" | "fehler";
  assistent: "chatgpt" | "andere";
}

interface AnrufEnde {
  richtung: string;
  ergebnis: string;
  grund: string;
  dauerS: number | null;
  annahmeS: number | null;
}

interface Quellen {
  meter: Meter;
  poolZustand: () => PoolZustand | null;
  warteschlangeZustand: () => Promise<WarteschlangeZeile[] | null>;
  leitungsplaetzeBelegung?: (() => Promise<LeitungsZeile[]>) | undefined;
  tagessummen?: (() => Promise<Tagessummen>) | undefined;
  kundenkennzahlen?: (() => Promise<Kundenkennzahl[]>) | undefined;
  datenbankzustand?: (() => Promise<Datenbankzustand>) | undefined;
}

export const NANOSEKUNDEN_JE_MS = 1_000_000;
const P99 = 99;
const SPEICHERN_GRENZEN_S = Object.freeze({
  g1: 0.005,
  g2: 0.01,
  g3: 0.025,
  g4: 0.05,
  g5: 0.1,
  g6: 0.25,
  g7: 0.5,
  g8: 1,
  g9: 2.5,
  g10: 5,
});
const WARTEZEIT_GRENZEN_S = Object.freeze({ g1: 0.25, g2: 0.5, g3: 1, g4: 2, g5: 4, g6: 8, g7: 15, g8: 30, g9: 60 });
const ANNAHMEZEIT_GRENZEN_S = Object.freeze({ g1: 5, g2: 10, g3: 25, g4: 50, g5: 75, g6: 100 });
const GESPRAECH_GRENZEN_S = Object.freeze({ ...ANNAHMEZEIT_GRENZEN_S, g7: 250, g8: 500, g9: 750, g10: 1000, g11: 2500, g12: 5000 });
const NAMEN = Object.freeze({
  eventloopP99: "hermes.eventloop.delay.p99",
  eventloopMax: "hermes.eventloop.delay.max",
  poolOffen: "hermes.db.pool.open",
  poolWartend: "hermes.db.pool.waiting",
  verbindungenBelegt: "hermes.db.connections.used",
  verbindungenGrenze: "hermes.db.connections.limit",
  aeltesteTransaktion: "hermes.db.transaction.oldest_age",
  toteZeilenAnteil: "hermes.db.rows.dead_share",
  toteZeilen: "hermes.db.rows.dead",
  gezaehlteZeilen: "hermes.db.rows.counted",
  warteschlangeLaenge: "hermes.queue.length",
  warteschlangeAlter: "hermes.queue.oldest_age",
  leitungenBelegt: "hermes.lines.occupied",
  leitungenKapazitaet: "hermes.lines.capacity",
  anrufeHeute: "hermes.today.calls",
  gespraechsdauerHeute: "hermes.today.talk_time",
  rueckfragenHeute: "hermes.today.consults",
  kostenHeute: "hermes.today.cost_usd",
  anmeldungenHeute: "hermes.today.signups",
  abos: "hermes.subscriptions",
  kundenZaehler: "hermes.customers.part",
  kundenNenner: "hermes.customers.base",
  anrufGestartet: "hermes.call.started",
  anrufAbgelehnt: "hermes.call.denied",
  anrufBeendet: "hermes.call.ended",
  anrufDauer: "hermes.call.duration",
  anrufAnnahmezeit: "hermes.call.answer_time",
  anrufFristVersaeumt: "hermes.call.deadline_missed",
  anrufkostenFehlen: "hermes.cost.collect_failed",
  transkriptUeberfaellig: "hermes.transcript.overdue",
  speichernDauer: "hermes.store.save.duration",
  speichernFehler: "hermes.store.save.failed",
  stripeAboKonflikt: "hermes.stripe.subscription_conflict",
  nummernkaufAufgegeben: "hermes.number_order.given_up",
  fristenRundeMax: "hermes.deadline.round.max",
  wartezeit: "hermes.wartezeit",
  werkzeugAufrufe: "hermes.werkzeug.aufrufe",
  datenbankanweisungen: "hermes.db.statements",
});

export const WARTESTRECKE = Object.freeze({
  auftragBisGewaehlt: "auftrag_bis_gewaehlt",
  abhebenBisErstesWort: "abheben_bis_erstes_wort",
  auflegenBisErgebnis: "auflegen_bis_ergebnis",
});

export const KOSTEN_QUELLE = Object.freeze({ elevenlabs: "elevenlabs", telnyx: "telnyx", ki: "ki", speicher: "speicher", suche: "suche" });

export const VERSAEUMTE_FRIST = Object.freeze({ annahme: "el_angenommen", abschluss: "abschluss" });

let anrufZaehler: AnrufZaehler | null = null;
let speichernZaehler: SpeichernZaehler | null = null;
let wartezeitHistogramm: Histogramm | null = null;
let werkzeugZaehler: Zaehler | null = null;
let anweisungsZaehler: Zaehler | null = null;
let fristenRundeSeitMs: number | null = null;
let laengsteFristenRundeMs: number | null = null;

function keineAktion(): void {
  return undefined;
}

function fangeFehler<T>(messpunkt: string, arbeit: () => T): T | undefined {
  try {
    return arbeit();
  } catch (fehler) {
    console.warn(`[betriebsmessung] ${messpunkt} fehlgeschlagen: ${String(Reflect.get(Object(fehler), "message"))}`);
    return undefined;
  }
}

async function fangeFehlerAsync(messpunkt: string, arbeit: () => Promise<void>): Promise<void> {
  try {
    await arbeit();
  } catch (fehler) {
    console.warn(`[betriebsmessung] ${messpunkt} fehlgeschlagen: ${String(Reflect.get(Object(fehler), "message"))}`);
  }
}

function eventloopMessung(meter: Meter): Beenden {
  const histogramm = monitorEventLoopDelay();
  histogramm.enable();
  const p99 = meter.createObservableGauge(NAMEN.eventloopP99, { unit: "ms" });
  const hoechst = meter.createObservableGauge(NAMEN.eventloopMax, { unit: "ms" });
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehler("eventloop", () => {
        if (histogramm.count === 0) return;
        ergebnis.observe(p99, histogramm.percentile(P99) / NANOSEKUNDEN_JE_MS);
        ergebnis.observe(hoechst, histogramm.max / NANOSEKUNDEN_JE_MS);
        histogramm.reset();
      }),
    [p99, hoechst],
  );
  return () => histogramm.disable();
}

export async function messeFristenRunde(arbeit: () => Promise<void>): Promise<void> {
  const beginn = monotonMs();
  fristenRundeSeitMs = beginn;
  try {
    await arbeit();
  } finally {
    fristenRundeSeitMs = null;
    laengsteFristenRundeMs = Math.max(laengsteFristenRundeMs ?? 0, monotonMs() - beginn);
  }
}

function fristenRundeMessung(meter: Meter): void {
  const hoechst = meter.createObservableGauge(NAMEN.fristenRundeMax, { unit: "ms" });
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehler("fristen_runde", () => {
        const laufendeMs = fristenRundeSeitMs === null ? null : monotonMs() - fristenRundeSeitMs;
        const dauern = [laengsteFristenRundeMs, laufendeMs].filter((dauerMs) => dauerMs !== null);
        if (dauern.length === 0) return;
        ergebnis.observe(hoechst, Math.max(...dauern));
        laengsteFristenRundeMs = null;
      }),
    [hoechst],
  );
}

function poolMessung(meter: Meter, poolZustand: Quellen["poolZustand"]): void {
  if (poolZustand() === null) return;
  const offen = meter.createObservableGauge(NAMEN.poolOffen);
  const wartend = meter.createObservableGauge(NAMEN.poolWartend);
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehler("pool", () => {
        const zustand = poolZustand();
        if (zustand === null) return;
        ergebnis.observe(offen, zustand.offen);
        ergebnis.observe(wartend, zustand.wartend);
      }),
    [offen, wartend],
  );
}

function warteschlangeMessung(meter: Meter, warteschlangeZustand: Quellen["warteschlangeZustand"]): void {
  const laenge = meter.createObservableGauge(NAMEN.warteschlangeLaenge);
  const alter = meter.createObservableGauge(NAMEN.warteschlangeAlter, { unit: "s" });
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehlerAsync("warteschlange", async () => {
        for (const zustand of (await warteschlangeZustand()) ?? []) {
          ergebnis.observe(laenge, zustand.laenge, { art: zustand.art });
          ergebnis.observe(alter, zustand.aeltesteSekunden, { art: zustand.art });
        }
      }),
    [laenge, alter],
  );
}

function leitungenMessung(meter: Meter, leitungsplaetzeBelegung: Quellen["leitungsplaetzeBelegung"]): void {
  if (!leitungsplaetzeBelegung) return;
  const belegt = meter.createObservableGauge(NAMEN.leitungenBelegt);
  const kapazitaet = meter.createObservableGauge(NAMEN.leitungenKapazitaet);
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehlerAsync("leitungen", async () => {
        for (const zeile of await leitungsplaetzeBelegung()) {
          ergebnis.observe(belegt, zeile.belegt, { anbieter: zeile.anbieter });
          ergebnis.observe(kapazitaet, zeile.kapazitaet, { anbieter: zeile.anbieter });
        }
      }),
    [belegt, kapazitaet],
  );
}

function tagessummenMessung(meter: Meter, tagessummen: Quellen["tagessummen"]): void {
  if (!tagessummen) return;
  const anrufe = meter.createObservableGauge(NAMEN.anrufeHeute);
  const gespraechsdauer = meter.createObservableGauge(NAMEN.gespraechsdauerHeute, { unit: "s" });
  const rueckfragen = meter.createObservableGauge(NAMEN.rueckfragenHeute);
  const kosten = meter.createObservableGauge(NAMEN.kostenHeute);
  const anmeldungen = meter.createObservableGauge(NAMEN.anmeldungenHeute);
  const abos = meter.createObservableGauge(NAMEN.abos);
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehlerAsync("tagessummen", async () => {
        const summen = await tagessummen();
        for (const zeile of summen.anrufe) {
          ergebnis.observe(anrufe, zeile.anzahl, { direction: zeile.richtung, ergebnis: zeile.ergebnis });
        }
        for (const { richtung, gespraechSekunden, kostenUsd } of summen.richtungen) {
          ergebnis.observe(gespraechsdauer, gespraechSekunden, { direction: richtung });
          ergebnis.observe(kosten, kostenUsd, { direction: richtung });
        }
        ergebnis.observe(rueckfragen, summen.rueckfragen);
        ergebnis.observe(anmeldungen, summen.anmeldungen);
        for (const { tarif, anzahl } of summen.abos) ergebnis.observe(abos, anzahl, { plan: tarif });
      }),
    [anrufe, gespraechsdauer, rueckfragen, kosten, anmeldungen, abos],
  );
}

function kundenkennzahlenMessung(meter: Meter, kundenkennzahlen: Quellen["kundenkennzahlen"]): void {
  if (!kundenkennzahlen) return;
  const zaehlerwert = meter.createObservableGauge(NAMEN.kundenZaehler);
  const nennerwert = meter.createObservableGauge(NAMEN.kundenNenner);
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehlerAsync("kundenkennzahlen", async () => {
        for (const { zaehler, nenner, kennzahl, zeitraum, merkmal, auspraegung } of await kundenkennzahlen()) {
          const merkmale = { kennzahl, zeitraum, merkmal, auspraegung };
          ergebnis.observe(zaehlerwert, zaehler, merkmale);
          ergebnis.observe(nennerwert, nenner, merkmale);
        }
      }),
    [zaehlerwert, nennerwert],
  );
}

function datenbankzustandMessung(meter: Meter, datenbankzustand: Quellen["datenbankzustand"]): void {
  if (!datenbankzustand) return;
  const belegt = meter.createObservableGauge(NAMEN.verbindungenBelegt);
  const grenze = meter.createObservableGauge(NAMEN.verbindungenGrenze);
  const aeltesteTransaktion = meter.createObservableGauge(NAMEN.aeltesteTransaktion, { unit: "s" });
  const anteilTot = meter.createObservableGauge(NAMEN.toteZeilenAnteil);
  const tot = meter.createObservableGauge(NAMEN.toteZeilen);
  const zeilen = meter.createObservableGauge(NAMEN.gezaehlteZeilen);
  meter.addBatchObservableCallback(
    (ergebnis) =>
      fangeFehlerAsync("datenbankzustand", async () => {
        const zustand = await datenbankzustand();
        ergebnis.observe(belegt, zustand.belegt);
        ergebnis.observe(grenze, zustand.grenze);
        ergebnis.observe(aeltesteTransaktion, zustand.aeltesteTransaktionS);
        for (const eintrag of zustand.toteZeilen) {
          const merkmale = { tabelle: eintrag.tabelle };
          ergebnis.observe(anteilTot, eintrag.anteil, merkmale);
          ergebnis.observe(tot, eintrag.tot, merkmale);
          ergebnis.observe(zeilen, eintrag.zeilen, merkmale);
        }
      }),
    [belegt, grenze, aeltesteTransaktion, anteilTot, tot, zeilen],
  );
}

function anrufMessung(meter: Meter): Beenden {
  anrufZaehler = {
    gestartet: meter.createCounter(NAMEN.anrufGestartet),
    abgelehnt: meter.createCounter(NAMEN.anrufAbgelehnt),
    beendet: meter.createCounter(NAMEN.anrufBeendet),
    dauer: meter.createHistogram(NAMEN.anrufDauer, {
      unit: "s",
      advice: { explicitBucketBoundaries: Object.values(GESPRAECH_GRENZEN_S) },
    }),
    annahmezeit: meter.createHistogram(NAMEN.anrufAnnahmezeit, {
      unit: "s",
      advice: { explicitBucketBoundaries: Object.values(ANNAHMEZEIT_GRENZEN_S) },
    }),
    fristVersaeumt: meter.createCounter(NAMEN.anrufFristVersaeumt),
    kostenFehlen: meter.createCounter(NAMEN.anrufkostenFehlen),
    transkriptUeberfaellig: meter.createCounter(NAMEN.transkriptUeberfaellig),
    aboKonflikt: meter.createCounter(NAMEN.stripeAboKonflikt),
    nummernkaufAufgegeben: meter.createCounter(NAMEN.nummernkaufAufgegeben),
  };
  for (const frist of Object.values(VERSAEUMTE_FRIST)) zaehleFristVersaeumt(frist, 0);
  for (const quelle of Object.values(KOSTEN_QUELLE)) zaehleKostenFehlend(quelle, 0);
  zaehleTranskriptUeberfaellig(0);
  return () => {
    anrufZaehler = null;
  };
}

function speichernMessung(meter: Meter): Beenden {
  speichernZaehler = {
    dauer: meter.createHistogram(NAMEN.speichernDauer, {
      unit: "s",
      advice: { explicitBucketBoundaries: Object.values(SPEICHERN_GRENZEN_S) },
    }),
    fehlgeschlagen: meter.createCounter(NAMEN.speichernFehler),
  };
  return () => {
    speichernZaehler = null;
  };
}

function wartezeitMessung(meter: Meter): Beenden {
  wartezeitHistogramm = meter.createHistogram(NAMEN.wartezeit, {
    unit: "s",
    advice: { explicitBucketBoundaries: Object.values(WARTEZEIT_GRENZEN_S) },
  });
  return () => {
    wartezeitHistogramm = null;
  };
}

export function messeWartezeit({ strecke, von, bis }: Wartezeit): void {
  fangeFehler("wartezeit", () => {
    const sekunden = wartezeitS({ von, bis });
    if (sekunden !== null) wartezeitHistogramm?.record(sekunden, { strecke });
  });
}

function werkzeugMessung(meter: Meter): Beenden {
  werkzeugZaehler = meter.createCounter(NAMEN.werkzeugAufrufe);
  return () => {
    werkzeugZaehler = null;
  };
}

export function zaehleWerkzeugaufruf({ werkzeug, ergebnis, assistent }: Werkzeugaufruf): void {
  fangeFehler("werkzeugaufruf", () => werkzeugZaehler?.add(1, { werkzeug, ergebnis, assistent }));
}

function anweisungsMessung(meter: Meter): Beenden {
  anweisungsZaehler = meter.createCounter(NAMEN.datenbankanweisungen);
  return () => {
    anweisungsZaehler = null;
  };
}

export function zaehleDatenbankanweisung(): void {
  fangeFehler("datenbankanweisung", () => anweisungsZaehler?.add(1));
}

export async function messeSpeichern<T>(arbeit: () => Promise<T>): Promise<T> {
  const beginn = monotonMs();
  let fehlgeschlagen = true;
  try {
    const ergebnis = await arbeit();
    fehlgeschlagen = false;
    return ergebnis;
  } finally {
    const dauerMs = monotonMs() - beginn;
    addiereZeitanteil("datenbankMs", dauerMs);
    fangeFehler("speichern", () => {
      speichernZaehler?.dauer.record(dauerMs / MS_PER_SECOND);
      if (fehlgeschlagen) speichernZaehler?.fehlgeschlagen.add(1);
    });
  }
}

export function zaehleAnrufGestartet(richtung: string): void {
  fangeFehler("anruf_gestartet", () => anrufZaehler?.gestartet.add(1, { direction: richtung }));
}

export function zaehleAnrufAbgelehnt(grund: string): void {
  fangeFehler("anruf_abgelehnt", () => anrufZaehler?.abgelehnt.add(1, { grund }));
}

export function zaehleFristVersaeumt(frist: string, anzahl = 1): void {
  fangeFehler("anruf_frist_versaeumt", () => anrufZaehler?.fristVersaeumt.add(anzahl, { frist }));
}

export function zaehleAboKonflikt(): void {
  fangeFehler("stripe_abo_konflikt", () => anrufZaehler?.aboKonflikt.add(1));
}

export function zaehleNummernkaufAufgegeben(): void {
  fangeFehler("nummernkauf_aufgegeben", () => anrufZaehler?.nummernkaufAufgegeben.add(1));
}

export function zaehleKostenFehlend(quelle: string, anzahl = 1): void {
  fangeFehler("anrufkosten_fehlen", () => anrufZaehler?.kostenFehlen.add(anzahl, { quelle }));
}

export function zaehleTranskriptUeberfaellig(anzahl: number): void {
  fangeFehler("transkript_ueberfaellig", () => anrufZaehler?.transkriptUeberfaellig.add(anzahl));
}

export function messeAnrufEnde({ richtung, ergebnis, grund, dauerS, annahmeS }: AnrufEnde): void {
  fangeFehler("anruf_ende", () => {
    anrufZaehler?.beendet.add(1, { direction: richtung, ergebnis, grund });
    if (dauerS !== null) anrufZaehler?.dauer.record(dauerS, { direction: richtung });
    if (annahmeS !== null) anrufZaehler?.annahmezeit.record(annahmeS, { direction: richtung });
  });
}

export function schalteScharf({ meter, poolZustand, warteschlangeZustand, leitungsplaetzeBelegung, tagessummen, kundenkennzahlen, datenbankzustand }: Quellen): Beenden {
  const beende = fangeFehler("scharfschalten", () => {
    const beendeAnrufe = anrufMessung(meter);
    const beendeSpeichern = speichernMessung(meter);
    const beendeWartezeit = wartezeitMessung(meter);
    const beendeWerkzeuge = werkzeugMessung(meter);
    const beendeAnweisungen = anweisungsMessung(meter);
    const beendeEventloop = eventloopMessung(meter);
    fristenRundeMessung(meter);
    poolMessung(meter, poolZustand);
    warteschlangeMessung(meter, warteschlangeZustand);
    leitungenMessung(meter, leitungsplaetzeBelegung);
    tagessummenMessung(meter, tagessummen);
    kundenkennzahlenMessung(meter, kundenkennzahlen);
    datenbankzustandMessung(meter, datenbankzustand);
    return () => {
      beendeAnrufe();
      beendeSpeichern();
      beendeWartezeit();
      beendeWerkzeuge();
      beendeAnweisungen();
      beendeEventloop();
    };
  });
  return beende ?? keineAktion;
}
