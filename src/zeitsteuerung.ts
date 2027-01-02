import { ANRUFKOSTEN_TAKT_MS } from "./billing/anrufkosten-lauf.ts";
import { meldeMinutenverbrauchFehler } from "./billing/eingang.ts";
import { PREISLISTE_TAKT_MS } from "./billing/preisliste-lauf.ts";
import { NACHBUCHEN_LOG } from "./billing/sprachminute-nachbuchen.ts";
import { starteFristenTakt as starteFristenTaktMitUhr } from "./anrufe/fristen-lauf.ts";
import { fehlerText, imHintergrund, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE, zaehleTranskriptUeberfaellig, loescheTakt, stelleLauftakt, type Lauf, type Zeitplaner } from "./utils/eingang.ts";

type FristenTeile = Parameters<typeof starteFristenTaktMitUhr>[0];
type MinutenTeile = NonNullable<FristenTeile["minuten"]>;

interface FristenTakt extends Required<Pick<FristenTeile, "store" | "abfrage" | "uebergabe" | "vorspann" | "auflegen" | "nachfragen" | "nachholen">> {
  lifecycle: {
    terminateExpiredCall: FristenTeile["beende"];
    abgelaufeneAktive: NonNullable<FristenTeile["abgelaufeneHier"]>;
    minutenErschoepft: MinutenTeile["erschoepft"];
    terminateOverBudgetExpired: MinutenTeile["beende"];
    beendeNichtAbgehoben: NonNullable<FristenTeile["beginn"]>["beende"];
  };
  fristen: { fristenLimitJeMandant: number; fristenTaktMs: number };
}

interface PreislisteLauf {
  pruefen: () => Promise<unknown>;
}

interface Waechter {
  provisioning: { settleDueNumberMonthMeters: () => Promise<unknown> };
  outageWatch: {
    runRecoverySweep: () => Promise<unknown>;
    runAlertChannelSelfTest: () => Promise<unknown>;
    runHoldEscalationSweep: () => Promise<unknown>;
  };
  priceDriftWatch: { runPriceDriftSweep: () => Promise<unknown> };
  vorspannZustand: { raeumeAbgelaufene: () => Promise<unknown> };
  nachbuchlauf: { nachbuchen: () => Promise<unknown> };
}

interface Teillauf {
  name: string;
  logTag: string;
  lauf: (wachen: Waechter) => Promise<unknown>;
}

const MINUTES_PER_HOUR = 60;
const RETENTION_SWEEP_INTERVAL_HOURS = 6;
const RETENTION_SWEEP_NAME = "aufbewahrung";
const FRISTEN_LAUF_NAME = "fristen";
const RETENTION_SWEEP_INTERVAL_MS = RETENTION_SWEEP_INTERVAL_HOURS * MINUTES_PER_HOUR * MS_PER_MINUTE;

export async function starteAufbewahrung(aufraeumen: Lauf, zeitplan: Zeitplaner): Promise<void> {
  await zeitplan.plane(RETENTION_SWEEP_NAME, RETENTION_SWEEP_INTERVAL_MS, aufraeumen);
}

export async function starteTranskriptLauf(
  transkripteAufraeumen: () => Promise<{ ueberfaellig: number }>,
  zeitplan: Zeitplaner,
): Promise<void> {
  await zeitplan.plane("transkript", MS_PER_MINUTE, {
    lauf: async () => {
      const { ueberfaellig } = await transkripteAufraeumen();
      if (ueberfaellig > 0) zaehleTranskriptUeberfaellig(ueberfaellig);
    },
    beiFehler: (err) => {
      console.error("[transkript]", fehlerText(err));
    },
  });
}

export async function starteAnrufkosten(anrufkostenLauf: { sammeln: Lauf }, zeitplan: Zeitplaner): Promise<void> {
  await zeitplan.plane("anrufkosten", ANRUFKOSTEN_TAKT_MS, {
    lauf: () => anrufkostenLauf.sammeln(),
    beiFehler: (err) => {
      console.error("[anrufkosten]", fehlerText(err));
    },
  });
}

export async function starteKundenkennzahlen(festhalten: Lauf, zeitplan: Zeitplaner): Promise<void> {
  await zeitplan.plane("kundenkennzahlen", MS_PER_HOUR, {
    lauf: festhalten,
    beiFehler: (err) => {
      console.error("[kundenkennzahlen]", fehlerText(err));
    },
  });
}

export async function starteNummernpruefung(sweep: { pruefeNummern: Lauf }, zeitplan: Zeitplaner): Promise<void> {
  await zeitplan.plane("nummern-elevenlabs", MS_PER_HOUR, {
    lauf: sweep.pruefeNummern,
    beiFehler: () => {
      console.error("[el-trunk] sweep fehler");
    },
  });
}

export async function starteNummerntausch(tauschen: Lauf, zeitplan: Zeitplaner): Promise<void> {
  await zeitplan.plane("nummerntausch", MS_PER_DAY, {
    lauf: tauschen,
    beiFehler: (err) => {
      console.error("[nummerntausch] Lauf abgebrochen:", fehlerText(err));
    },
  });
}

const meldePreislisteFehler = (err: unknown): void => {
  console.error("[preisliste] Prüfung gescheitert:", fehlerText(err));
};

export async function startePreisliste(preislisteLauf: PreislisteLauf, zeitplan: Zeitplaner): Promise<void> {
  await zeitplan.plane("preisliste", PREISLISTE_TAKT_MS, { lauf: preislisteLauf.pruefen, beiFehler: meldePreislisteFehler });
}

export function pruefePreislisteBeimStart(preislisteLauf: PreislisteLauf, minutenverbrauch: { lies: () => Promise<unknown> }): void {
  imHintergrund(async () => {
    try {
      await preislisteLauf.pruefen();
    } finally {
      imHintergrund(minutenverbrauch.lies, meldeMinutenverbrauchFehler);
    }
  }, meldePreislisteFehler);
}

const TEILLAEUFE: readonly Teillauf[] = [
  { name: "number-month", logTag: "[number-month]", lauf: (wachen) => wachen.provisioning.settleDueNumberMonthMeters() },
  { name: "outage-recovery", logTag: "[outage-watch]", lauf: (wachen) => wachen.outageWatch.runRecoverySweep() },
  { name: "outage-selftest", logTag: "[outage-watch]", lauf: (wachen) => wachen.outageWatch.runAlertChannelSelfTest() },
  { name: "outage-hold-escalation", logTag: "[outage-watch]", lauf: (wachen) => wachen.outageWatch.runHoldEscalationSweep() },
  { name: "price-drift", logTag: "[price-drift]", lauf: (wachen) => wachen.priceDriftWatch.runPriceDriftSweep() },
  { name: "vorspann-aufraeumen", logTag: "[vorspann-aufraeumen]", lauf: async (wachen) => wachen.vorspannZustand.raeumeAbgelaufene() },
  { name: "sprachminute-nachbuchen", logTag: NACHBUCHEN_LOG, lauf: async (wachen) => wachen.nachbuchlauf.nachbuchen() },
];

export async function starteSweepTakt(
  config: { billing: { costTruingSweepIntervalMs: number } },
  waechter: Waechter,
  zeitplan: Zeitplaner,
): Promise<void> {
  for (const { name, logTag, lauf } of TEILLAEUFE)
    await zeitplan.plane(name, config.billing.costTruingSweepIntervalMs, {
      lauf: async () => lauf(waechter),
      beiFehler: (err) => {
        console.error(logTag, fehlerText(err));
      },
    });
}

export function starteFristenTakt({ store, lifecycle, fristen, abfrage, uebergabe, vorspann, auflegen, nachfragen, nachholen }: FristenTakt): { stoppen: () => void } {
  return starteFristenTaktMitUhr({
    store,
    beende: lifecycle.terminateExpiredCall,
    abgelaufeneHier: lifecycle.abgelaufeneAktive,
    minuten: { erschoepft: lifecycle.minutenErschoepft, beende: lifecycle.terminateOverBudgetExpired },
    abfrage,
    uebergabe,
    vorspann,
    beginn: { beende: lifecycle.beendeNichtAbgehoben },
    auflegen,
    nachfragen,
    nachholen,
    limitJeMandant: fristen.fristenLimitJeMandant,
    leaseMs: fristen.fristenTaktMs,
    taktMs: fristen.fristenTaktMs,
    uhr: { setzeTakt: (aufgabe, ms) => stelleLauftakt(FRISTEN_LAUF_NAME, aufgabe, ms), loescheTakt },
  });
}
