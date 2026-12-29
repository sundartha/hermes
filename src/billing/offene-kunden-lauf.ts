import { aboAbgleichen, type AbgleichAbhaengigkeiten, type AbgleichErgebnis, type MandantFuerStripeKunde } from "./abo-abgleich.ts";
import { ALARM_AB_VERSUCHEN, naechsterVersuchInS, sammelalarm, type GescheiterterKunde } from "./offene-kunden.ts";
import { provisionAuditDetail, provisionWiederholen } from "./provision-outcome.ts";
import { MS_PER_DAY, MS_PER_SECOND, jetztDatum, jetztMs } from "../utils/eingang.ts";

const ERLEDIGTE_BEHALTEN_MS = MS_PER_DAY;
const AKTIVIERUNG_ALARM_PRAEFIX = "[Hermes] Aktivierung wartet auf Provisioning: ";

type AbgleichDeps = AbgleichAbhaengigkeiten["deps"];

type SendeAlarm = (args: {
  messaging: unknown;
  config: unknown;
  store: unknown;
  prefix: string;
  detail: string;
  logTag: string;
  jetzt: () => Date;
}) => void;

export type OffeneKundenDienste = Omit<AbgleichDeps, "req" | "store"> & {
  store: AbgleichDeps["store"] & { findTenantByCustomer: MandantFuerStripeKunde };
  sendeAlarm: SendeAlarm;
  messaging: unknown;
  mandantFuerStripeKunde: MandantFuerStripeKunde;
};

export type Verlauf = { art: "kein_mandant" } | { art: "fehler"; grund: string } | { art: "offen"; grund: string } | { art: "ok" };

interface Auftrag {
  seit?: string;
  req?: unknown;
}

interface Stand {
  mandant: string;
  abgleich: AbgleichErgebnis;
}

const fehlertext = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const nummernkaufOffen = (stand: Stand | null): boolean => provisionWiederholen(stand?.abgleich.aktivierung?.provisioned);

function aktivierungAlarmieren({ messaging, config, store, sendeAlarm }: OffeneKundenDienste, { mandant, abgleich }: Stand): void {
  if (abgleich.aktivierung?.activated !== false) return;
  sendeAlarm({
    messaging, config, store, prefix: AKTIVIERUNG_ALARM_PRAEFIX,
    detail: `tenant=${mandant} ${provisionAuditDetail(abgleich.aktivierung.provisioned)}`,
    logTag: "stripe-money-event", jetzt: jetztDatum,
  });
}

async function lesenUndAnwenden(dienste: OffeneKundenDienste, kunde: string, { seit, req }: Required<Auftrag>): Promise<Stand | null> {
  const { mandantFuerStripeKunde, store } = dienste;
  const nachgesehenAm = await store.stripeAbgleich.uhr();
  const gefunden = await mandantFuerStripeKunde(kunde);
  const mandant = gefunden?.id;
  if (mandant === undefined) {
    await store.stripeAbgleich.erledige(kunde, { gelesenAm: nachgesehenAm });
    return null;
  }
  const abgleich = await aboAbgleichen({ tenant: mandant, seit, gelesen: gefunden?.gelesen, deps: { ...dienste, req } });
  if (abgleich.stripeFehler) throw new Error(`Stripe nicht erreichbar kunde=${kunde}`);
  return { mandant, abgleich };
}

async function gespeicherterStand({ store }: OffeneKundenDienste, kunde: string, abgleich: AbgleichErgebnis | null): Promise<Stand | null> {
  const mandant = abgleich && (await store.findTenantByCustomer(kunde))?.id;
  return mandant ? { mandant, abgleich } : null;
}

async function fehlversuchVermerken({ store }: OffeneKundenDienste, kunde: string, seit: string): Promise<void> {
  try {
    await store.stripeAbgleich.vermerkeFehlversuch(kunde, {
      seit,
      naechster: (versuche) => new Date(jetztMs() + naechsterVersuchInS(versuche) * MS_PER_SECOND),
    });
  } catch (err) {
    console.warn(`[stripe-offen] Fehlversuch nicht vermerkt kunde=${kunde}: ${fehlertext(err)}`);
  }
}

async function versuche(dienste: OffeneKundenDienste, kunde: string, auftrag: Required<Auftrag>): Promise<Stand | null> {
  const { stripeAbgleich } = dienste.store;
  let { seit } = auftrag;
  try {
    for (;;) {
      const stand = await lesenUndAnwenden(dienste, kunde, { ...auftrag, seit });
      if (nummernkaufOffen(stand)) {
        await fehlversuchVermerken(dienste, kunde, seit);
        return stand;
      }
      const danach = await stripeAbgleich.lage(kunde);
      if (!danach?.offen) return stand;
      if (danach.gemeldetAm === seit) throw new Error(`Kunde nach dem Abgleich noch offen kunde=${kunde}`);
      seit = danach.gemeldetAm;
    }
  } catch (err) {
    await fehlversuchVermerken(dienste, kunde, seit);
    throw err;
  }
}

function verlaufZu(dienste: OffeneKundenDienste, stand: Stand | null): Verlauf {
  if (!stand) return { art: "kein_mandant" };
  if (nummernkaufOffen(stand)) return { art: "offen", grund: `Nummernkauf nicht gespeichert tenant=${stand.mandant}` };
  aktivierungAlarmieren(dienste, stand);
  return { art: "ok" };
}

export async function verarbeiteKunde(dienste: OffeneKundenDienste, kunde: string, { seit, req = null }: Auftrag = {}): Promise<Verlauf> {
  try {
    const lage = seit === undefined ? await dienste.store.stripeAbgleich.lage(kunde) : { gemeldetAm: seit, offen: true, ergebnis: null };
    const stand = lage?.offen
      ? await versuche(dienste, kunde, { seit: lage.gemeldetAm, req })
      : await gespeicherterStand(dienste, kunde, lage?.ergebnis ?? null);
    return verlaufZu(dienste, stand);
  } catch (err) {
    return { art: "fehler", grund: fehlertext(err) };
  }
}

interface Lauf {
  stripeAbgleich: {
    faellige: (jetzt: Date) => Promise<string[]>;
    zuAlarmieren: (abVersuchen: number) => Promise<GescheiterterKunde[]>;
    vermerkeAlarm: (kunden: string[], jetzt: Date) => Promise<void>;
    loescheErledigte: (vor: Date) => Promise<void>;
  };
  reiheEin: (kunde: string) => unknown;
  alarm: (vorfall: { anlass: string; schluessel: string; meldezeile: string }) => Promise<boolean>;
}

async function gescheiterteAlarmieren({ stripeAbgleich, alarm }: Lauf): Promise<void> {
  const gescheiterte = await stripeAbgleich.zuAlarmieren(ALARM_AB_VERSUCHEN);
  const vorfall = sammelalarm(gescheiterte);
  if (!vorfall) return;
  console.warn(vorfall.meldezeile);
  const angenommen = await alarm({ anlass: "stripe-offen", ...vorfall });
  if (angenommen) await stripeAbgleich.vermerkeAlarm(gescheiterte.map(({ kunde }) => kunde), jetztDatum());
}

export async function runOffeneKundenLauf(lauf: Lauf): Promise<void> {
  const { stripeAbgleich, reiheEin } = lauf;
  await gescheiterteAlarmieren(lauf);
  for (const kunde of await stripeAbgleich.faellige(jetztDatum())) await reiheEin(kunde);
  await stripeAbgleich.loescheErledigte(new Date(jetztMs() - ERLEDIGTE_BEHALTEN_MS));
}
