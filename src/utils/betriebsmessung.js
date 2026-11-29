import { monitorEventLoopDelay } from "node:perf_hooks";
import { MS_PER_SECOND } from "./timer.ts";

export const NANOSEKUNDEN_JE_MS = 1_000_000;
const P99 = 99;
const EINHEIT_MS = "ms";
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
const NAMEN = Object.freeze({
  eventloopP99: "hermes.eventloop.delay.p99",
  eventloopMax: "hermes.eventloop.delay.max",
  poolOffen: "hermes.db.pool.open",
  poolWartend: "hermes.db.pool.waiting",
  warteschlangeLaenge: "hermes.queue.length",
  warteschlangeAlter: "hermes.queue.oldest_age",
  leitungenBelegt: "hermes.lines.occupied",
  leitungenKapazitaet: "hermes.lines.capacity",
  anrufGestartet: "hermes.call.started",
  anrufAbgelehnt: "hermes.call.denied",
  anrufBeendet: "hermes.call.ended",
  anrufDauer: "hermes.call.duration",
  anrufAnnahmezeit: "hermes.call.answer_time",
  anrufFristVersaeumt: "hermes.call.deadline_missed",
  speichernDauer: "hermes.store.save.duration",
  speichernFehler: "hermes.store.save.failed",
});

export const VERSAEUMTE_FRIST = Object.freeze({ annahme: "el_angenommen", abschluss: "abschluss" });

let anrufZaehler = null;
let speichernZaehler = null;

function keineAktion() {
  return undefined;
}

function fangeFehler(messpunkt, arbeit) {
  try {
    return arbeit();
  } catch (fehler) {
    console.warn(`[betriebsmessung] ${messpunkt} fehlgeschlagen: ${String(Reflect.get(Object(fehler), "message"))}`);
    return undefined;
  }
}

async function fangeFehlerAsync(messpunkt, arbeit) {
  try {
    await arbeit();
  } catch (fehler) {
    console.warn(`[betriebsmessung] ${messpunkt} fehlgeschlagen: ${String(Reflect.get(Object(fehler), "message"))}`);
  }
}

function eventloopMessung(meter) {
  const histogramm = monitorEventLoopDelay();
  histogramm.enable();
  const p99 = meter.createObservableGauge(NAMEN.eventloopP99, { unit: EINHEIT_MS });
  const hoechst = meter.createObservableGauge(NAMEN.eventloopMax, { unit: EINHEIT_MS });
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

function poolMessung(meter, poolZustand) {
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

function warteschlangeMessung(meter, warteschlangeZustand) {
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

function leitungenMessung(meter, leitungsplaetzeBelegung) {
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

function anrufMessung(meter) {
  anrufZaehler = {
    gestartet: meter.createCounter(NAMEN.anrufGestartet),
    abgelehnt: meter.createCounter(NAMEN.anrufAbgelehnt),
    beendet: meter.createCounter(NAMEN.anrufBeendet),
    dauer: meter.createHistogram(NAMEN.anrufDauer, { unit: "s" }),
    annahmezeit: meter.createHistogram(NAMEN.anrufAnnahmezeit, { unit: "s" }),
    fristVersaeumt: meter.createCounter(NAMEN.anrufFristVersaeumt),
  };
  for (const frist of Object.values(VERSAEUMTE_FRIST)) zaehleFristVersaeumt(frist, 0);
  return () => {
    anrufZaehler = null;
  };
}

function speichernMessung(meter) {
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

export async function messeSpeichern(arbeit) {
  const beginn = performance.now();
  let fehlgeschlagen = true;
  try {
    const ergebnis = await arbeit();
    fehlgeschlagen = false;
    return ergebnis;
  } finally {
    fangeFehler("speichern", () => {
      speichernZaehler?.dauer.record((performance.now() - beginn) / MS_PER_SECOND);
      if (fehlgeschlagen) speichernZaehler?.fehlgeschlagen.add(1);
    });
  }
}

export function zaehleAnrufGestartet(richtung) {
  fangeFehler("anruf_gestartet", () => anrufZaehler?.gestartet.add(1, { direction: richtung }));
}

export function zaehleAnrufAbgelehnt(grund) {
  fangeFehler("anruf_abgelehnt", () => anrufZaehler?.abgelehnt.add(1, { grund }));
}

export function zaehleFristVersaeumt(frist, anzahl = 1) {
  fangeFehler("anruf_frist_versaeumt", () => anrufZaehler?.fristVersaeumt.add(anzahl, { frist }));
}

export function messeAnrufEnde({ richtung, ergebnis, grund, dauerS, annahmeS }) {
  fangeFehler("anruf_ende", () => {
    anrufZaehler?.beendet.add(1, { direction: richtung, ergebnis, grund });
    if (dauerS !== null) anrufZaehler?.dauer.record(dauerS, { direction: richtung });
    if (annahmeS !== null) anrufZaehler?.annahmezeit.record(annahmeS, { direction: richtung });
  });
}

export function schalteScharf({ meter, poolZustand, warteschlangeZustand, leitungsplaetzeBelegung }) {
  const beende = fangeFehler("scharfschalten", () => {
    const beendeAnrufe = anrufMessung(meter);
    const beendeSpeichern = speichernMessung(meter);
    const beendeEventloop = eventloopMessung(meter);
    poolMessung(meter, poolZustand);
    warteschlangeMessung(meter, warteschlangeZustand);
    leitungenMessung(meter, leitungsplaetzeBelegung);
    return () => {
      beendeAnrufe();
      beendeSpeichern();
      beendeEventloop();
    };
  });
  return beende ?? keineAktion;
}
