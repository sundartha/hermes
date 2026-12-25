import { ANRUFKOSTEN_TAKT_MS } from "./billing/anrufkosten-lauf.ts";
import { NACHBUCHEN_LOG } from "./billing/sprachminute-nachbuchen.ts";
import { starteFristenTakt as starteFristenTaktMitUhr } from "./anrufe/fristen-lauf.ts";
import { MS_PER_MINUTE } from "./utils/timer.ts";
import { zaehleTranskriptUeberfaellig } from "./utils/betriebsmessung.ts";
import { loescheTakt, stelleTakt } from "./utils/zeitquelle.ts";

const MINUTES_PER_HOUR = 60;
const RETENTION_SWEEP_INTERVAL_HOURS = 6;
const RETENTION_SWEEP_NAME = "aufbewahrung";
const RETENTION_SWEEP_INTERVAL_MS = RETENTION_SWEEP_INTERVAL_HOURS * MINUTES_PER_HOUR * MS_PER_MINUTE;

export async function starteAufbewahrung(aufraeumen, zeitplan) {
  await aufraeumen();
  await zeitplan.plane(RETENTION_SWEEP_NAME, RETENTION_SWEEP_INTERVAL_MS, aufraeumen);
}

export async function starteTranskriptLauf(transkripteAufraeumen, zeitplan, abschlussNachholen) {
  await zeitplan.plane("transkript", MS_PER_MINUTE, {
    lauf: async () => {
      const { ueberfaellig, nachzuholen } = await transkripteAufraeumen();
      if (ueberfaellig > 0) zaehleTranskriptUeberfaellig(ueberfaellig);
      for (const callId of nachzuholen) {
        await abschlussNachholen(callId).catch((err) => console.error(`[transkript] Abschluss nachholen fehlgeschlagen call=${callId}:`, err.message));
      }
    },
    beiFehler: (err) => console.error("[transkript]", err.message),
  });
}

export async function starteAnrufkosten(anrufkostenLauf, zeitplan) {
  await zeitplan.plane("anrufkosten", ANRUFKOSTEN_TAKT_MS, {
    lauf: () => anrufkostenLauf.sammeln(),
    beiFehler: (err) => console.error("[anrufkosten]", err.message),
  });
}

const TEILLAEUFE = [
  { name: "number-month", logTag: "[number-month]", lauf: (wachen) => wachen.provisioning.settleDueNumberMonthMeters() },
  { name: "outage-recovery", logTag: "[outage-watch]", lauf: (wachen) => wachen.outageWatch.runRecoverySweep() },
  { name: "outage-selftest", logTag: "[outage-watch]", lauf: (wachen) => wachen.outageWatch.runAlertChannelSelfTest() },
  { name: "outage-hold-escalation", logTag: "[outage-watch]", lauf: (wachen) => wachen.outageWatch.runHoldEscalationSweep() },
  { name: "price-drift", logTag: "[price-drift]", lauf: (wachen) => wachen.priceDriftWatch.runPriceDriftSweep() },
  { name: "vorspann-aufraeumen", logTag: "[vorspann-aufraeumen]", lauf: async (wachen) => wachen.vorspannZustand.raeumeAbgelaufene() },
  { name: "sprachminute-nachbuchen", logTag: NACHBUCHEN_LOG, lauf: async (wachen) => wachen.nachbuchlauf.nachbuchen() },
];

export async function starteSweepTakt(config, waechter, zeitplan) {
  for (const { name, logTag, lauf } of TEILLAEUFE)
    await zeitplan.plane(name, config.billing.costTruingSweepIntervalMs, {
      lauf: async () => lauf(waechter),
      beiFehler: (err) => console.error(logTag, err.message),
    });
}

export function runSweepTick(waechter) {
  for (const { logTag, lauf } of TEILLAEUFE) void lauf(waechter).catch((err) => console.error(logTag, err.message));
}

export function starteFristenTakt({ store, lifecycle, fristen, abfrage, uebergabe, vorspann, auflegen, nachholen }) {
  return starteFristenTaktMitUhr({
    store,
    beende: lifecycle.terminateExpiredCall,
    abgelaufeneHier: lifecycle.abgelaufeneAktive,
    minuten: { erschoepft: lifecycle.minutenErschoepft, beende: lifecycle.terminateOverBudgetExpired },
    abfrage,
    uebergabe,
    vorspann,
    beginn: { beende: lifecycle.beendeNichtAbgehoben },
    obergrenze: { beende: lifecycle.beendeUeberObergrenze },
    auflegen,
    nachholen,
    limitJeMandant: fristen.fristenLimitJeMandant,
    leaseMs: fristen.fristenTaktMs,
    taktMs: fristen.fristenTaktMs,
    uhr: { setzeTakt: stelleTakt, loescheTakt },
  });
}
