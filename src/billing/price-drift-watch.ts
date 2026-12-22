import { PLAN_CATALOG } from "../begriffe/plans.ts";
import { speicherBereiche } from "../store.js";
import { priceIdForPlan } from "./subscribe.ts";
import { jetztMs } from "../utils/zeitquelle.ts";

interface Alert {
  code: string;
  closedAt: string | null;
  lastSeenAt?: string | null;
}

interface Store {
  load: () => { outageAlerts: Alert[] };
  save: () => unknown;
  withStoreLock: <Result>(fn: () => Result) => Promise<Result>;
}

type Audit = (event: string, actor: null, detail: string) => unknown;

interface Config {
  billing: {
    priceDriftMinIntervalMs: number;
    priceDriftUnknownEscalateAfter: number;
    stripeStarterPriceId: string;
    stripeBusinessPriceId: string;
  };
}

interface Bereiche {
  ausfall: {
    beanspruchMarker: (auftrag: {
      code: string;
      nowMs: number;
      istFaellig: (marker: Alert | null | undefined) => boolean;
    }) => Promise<boolean>;
    offeneMarkerListe: () => Promise<Alert[]>;
    offeneMarkerSchliessen: (auftrag: {
      istZuSchliessen: (code: string) => boolean;
      nowMs: number;
    }) => Promise<number>;
  };
}

interface Plan {
  slug: string;
  amountCents: number;
  currency: string;
}

interface Messung {
  unitAmountCents?: unknown;
  currency?: unknown;
}

type LesePreis = (priceId: string) => Promise<Messung | null | undefined>;

interface Befund {
  slug: string;
  detail: string;
}

interface Urteil {
  urteil: string;
  detail: string;
}

interface Sweep {
  store: Store;
  config: Config;
  audit: Audit;
  messaging: unknown;
  mailer: unknown;
}

interface NotizArgs {
  store: Store;
  audit: Audit;
  bucket: string;
  aktion: string;
  zeile: string;
  nowMs: number;
}

type BefundArgs = NotizArgs & Omit<Sweep, "audit" | "store">;

interface Melder {
  meldeBetreiberNotiz: (args: NotizArgs) => Promise<void>;
  meldeVollBefund: (args: BefundArgs) => Promise<void>;
}

const bereicheVon: (store: Store) => Bereiche = speicherBereiche;

const LOG_PREFIX = "[price-drift]";
const BEFUND_PREFIX = "price-drift:";
const LAUF_MARKER = "price-drift:lauf";
const UNBEKANNT_PREFIX = "price-drift:unbekannt:";
const BEFUND_EVENT = "price_drift";
const BEHOBEN_EVENT = "price_drift_recovered";
const UNBEKANNT_EVENT = "price_drift_unknown";
const UNBEKANNT_ESKALIERT_EVENT = "price_drift_unknown_escalated";
const ERSTER_SLOT = 1;

export const priceDriftBucket = (slug: string): string => `${BEFUND_PREFIX}${slug}`;

const unbekanntSlot = (nummer: number): string => `${UNBEKANNT_PREFIX}${String(nummer)}`;
const istUnbekanntSlot = (code: string): boolean => code.startsWith(UNBEKANNT_PREFIX);
const istPreisBefund = (code: string): boolean =>
  code.startsWith(BEFUND_PREFIX) && code !== LAUF_MARKER && !istUnbekanntSlot(code);

export const PREIS_URTEIL = Object.freeze({ OK: "ok", ABWEICHUNG: "abweichung", UNBEKANNT: "unbekannt" });

const currencyGleich = (links: string, rechts: string): boolean => links.toLowerCase() === rechts.toLowerCase();

const messungsDetail = (plan: Plan, unitAmountCents: unknown, currency: string): string =>
  `slug=${plan.slug} katalog=${String(plan.amountCents)}${plan.currency} ` +
  `anbieter=${String(unitAmountCents)}${currency}`;

export function beurteilePreis(plan: Plan, messung: Messung | null | undefined): Urteil {
  if (!messung || !Number.isInteger(messung.unitAmountCents) || typeof messung.currency !== "string")
    return { urteil: PREIS_URTEIL.UNBEKANNT, detail: `slug=${plan.slug} anbieter=unlesbar` };
  const detail = messungsDetail(plan, messung.unitAmountCents, messung.currency);
  if (messung.unitAmountCents === plan.amountCents && currencyGleich(messung.currency, plan.currency))
    return { urteil: PREIS_URTEIL.OK, detail };
  return { urteil: PREIS_URTEIL.ABWEICHUNG, detail };
}

async function beanspruchen({
  store,
  nowMs,
  minIntervalMs,
}: {
  store: Store;
  nowMs: number;
  minIntervalMs: number;
}): Promise<boolean> {
  const bereiche = bereicheVon(store);
  return bereiche.ausfall.beanspruchMarker({
    code: LAUF_MARKER,
    nowMs,
    istFaellig: (marker) => !(marker?.lastSeenAt && nowMs - Date.parse(marker.lastSeenAt) < minIntervalMs),
  });
}

async function messePreis({
  plan,
  config,
  lesePreis,
}: {
  plan: Plan;
  config: Config;
  lesePreis: LesePreis;
}): Promise<Messung | null | undefined> {
  const priceId = priceIdForPlan(plan.slug, config);
  if (!priceId) return null;
  try {
    return await lesePreis(priceId);
  } catch (err) {
    console.warn(`${LOG_PREFIX} Abruf fehlgeschlagen slug=${plan.slug}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function pruefeTarife({
  config,
  lesePreis,
}: {
  config: Config;
  lesePreis: LesePreis;
}): Promise<{ befunde: Befund[]; unbekannt: number }> {
  const befunde: Befund[] = [];
  let unbekannt = 0;
  for (const plan of PLAN_CATALOG) {
    const { urteil, detail } = beurteilePreis(plan, await messePreis({ plan, config, lesePreis }));
    if (urteil === PREIS_URTEIL.UNBEKANNT) unbekannt += 1;
    else if (urteil === PREIS_URTEIL.ABWEICHUNG) befunde.push({ slug: plan.slug, detail });
  }
  return { befunde, unbekannt };
}

function driftZeile(befund: Befund): string {
  return `Hermes Betriebsmeldung\nKatalogpreis weicht vom Stripe-Price ab: ${befund.detail}`;
}

function unbekanntZeile({
  unbekannt,
  lauf,
  grenze,
}: {
  unbekannt: number;
  lauf: number;
  grenze: number;
}): string {
  return (
    "Hermes Betriebsmeldung\n" +
    `Preis-Waechter ohne Urteil: tarife=${String(unbekannt)} lauf=${String(lauf)} von ${String(grenze)}`
  );
}

async function meldeAbweichungen({
  store, config, audit, messaging, mailer, befunde, nowMs,
  meldeVollBefund,
}: Sweep & Pick<Melder, "meldeVollBefund"> & { befunde: Befund[]; nowMs: number }): Promise<void> {
  for (const befund of befunde)
    await meldeVollBefund({
      store, config, audit, messaging, mailer,
      bucket: priceDriftBucket(befund.slug), aktion: BEFUND_EVENT, zeile: driftZeile(befund), nowMs,
    });
}

export async function schliesseMarker({
  store,
  istZuSchliessen,
  nowMs,
}: {
  store: Store;
  istZuSchliessen: (code: string) => boolean;
  nowMs: number;
}): Promise<number> {
  const bereiche = bereicheVon(store);
  return bereiche.ausfall.offeneMarkerSchliessen({ istZuSchliessen, nowMs });
}

async function schliesseBehobene({
  store,
  audit,
  aktuelle,
  unbekannt,
  nowMs,
}: {
  store: Store;
  audit: Audit;
  aktuelle: ReadonlySet<string>;
  unbekannt: number;
  nowMs: number;
}): Promise<void> {
  if (unbekannt > 0) return;
  const geschlossen = await schliesseMarker({
    store, nowMs,
    istZuSchliessen: (code: string) => istPreisBefund(code) && !aktuelle.has(code),
  });
  if (geschlossen === 0) return;
  console.log(`${LOG_PREFIX} behoben marker=${String(geschlossen)}`);
  audit(BEHOBEN_EVENT, null, `marker=${String(geschlossen)}`);
}

async function offeneUnbekanntSlots(store: Store): Promise<Alert[]> {
  const bereiche = bereicheVon(store);
  const offene = await bereiche.ausfall.offeneMarkerListe();
  return offene.filter((alert) => istUnbekanntSlot(alert.code));
}

async function behandleUnwissenheit({
  store, config, audit, messaging, mailer, unbekannt, nowMs,
  meldeBetreiberNotiz, meldeVollBefund,
}: Sweep & Melder & { unbekannt: number; nowMs: number }): Promise<void> {
  if (unbekannt === 0) {
    const geschlossen = await schliesseMarker({ store, nowMs, istZuSchliessen: istUnbekanntSlot });
    if (geschlossen > 0) audit(BEHOBEN_EVENT, null, `unbekannt_slots=${String(geschlossen)}`);
    return;
  }
  const grenze = config.billing.priceDriftUnknownEscalateAfter;
  if (grenze <= 0) return;
  const offen = (await offeneUnbekanntSlots(store)).length;
  if (offen >= grenze) return;
  const lauf = offen + ERSTER_SLOT;
  const bucket = unbekanntSlot(lauf);
  const zeile = unbekanntZeile({ unbekannt, lauf, grenze });
  if (lauf < grenze) {
    await meldeBetreiberNotiz({ store, audit, bucket, aktion: UNBEKANNT_EVENT, zeile, nowMs });
    return;
  }
  await meldeVollBefund({
    store, config, audit, messaging, mailer,
    bucket, aktion: UNBEKANNT_ESKALIERT_EVENT, zeile, nowMs,
  });
}

export async function runPriceDriftSweep({
  store, config, audit, messaging, mailer, lesePreis, anlass, meldeBetreiberNotiz, meldeVollBefund, nowMs = jetztMs(),
}: Sweep & Melder & { lesePreis: LesePreis; anlass: string; nowMs?: number }): Promise<void> {
  try {
    const minIntervalMs = config.billing.priceDriftMinIntervalMs;
    if (minIntervalMs <= 0) return;
    if (!(await beanspruchen({ store, nowMs, minIntervalMs }))) return;
    const { befunde, unbekannt } = await pruefeTarife({ config, lesePreis });
    console.log(
      `${LOG_PREFIX} anlass=${anlass} geprueft=${String(PLAN_CATALOG.length)} abweichungen=${String(befunde.length)} unbekannt=${String(unbekannt)}`,
    );
    await meldeAbweichungen({ store, config, audit, messaging, mailer, meldeVollBefund, befunde, nowMs });
    await schliesseBehobene({
      store, audit, nowMs, unbekannt,
      aktuelle: new Set(befunde.map((befund) => priceDriftBucket(befund.slug))),
    });
    await behandleUnwissenheit({
      store, config, audit, messaging, mailer, meldeBetreiberNotiz, meldeVollBefund, unbekannt, nowMs,
    });
  } catch (err) {
    console.error(LOG_PREFIX, err instanceof Error ? err.message : String(err));
  }
}

export function makePriceDriftWatch({
  store, config, audit, messaging, mailer, lesePreis, meldeBetreiberNotiz, meldeVollBefund,
}: Sweep & Melder & { lesePreis: LesePreis }): {
  runPriceDriftSweep: () => Promise<void>;
  runBootProbe: () => Promise<void>;
} {
  if (typeof meldeBetreiberNotiz !== "function") throw new Error("makePriceDriftWatch: meldeBetreiberNotiz fehlt");
  if (typeof meldeVollBefund !== "function") throw new Error("makePriceDriftWatch: meldeVollBefund fehlt");
  const sweep = (anlass: string): Promise<void> =>
    runPriceDriftSweep({
      store, config, audit, messaging, mailer, lesePreis, anlass, meldeBetreiberNotiz, meldeVollBefund,
    });
  return {
    runPriceDriftSweep: () => sweep("sweep"),
    runBootProbe: () => sweep("boot"),
  };
}
