import { aboAbgleichen, type AbgleichAbhaengigkeiten } from "./abo-abgleich.ts";
import { kundeDesEreignisses } from "../routes/stripe-webhook.ts";
import { MS_PER_HOUR, MS_PER_SECOND, jetztMs } from "../utils/eingang.ts";

const LESEFENSTER_STUNDEN = 2;

interface Logger {
  warn: (message: string) => void;
}

interface Abhaengigkeiten {
  mandantFuerStripeKunde: (kunde: string) => Promise<{ id?: string | undefined } | null | undefined> | { id?: string | undefined } | null | undefined;
  bereiche: {
    abgleich: { bestandsKundennummern: () => Promise<string[]>; kundenMitOffenemMinutenpaket: () => Promise<string[]> };
    nummernkauf: { mandantenMitHaengenderNummer: () => Promise<string[]> };
  };
  provision: (tenantId: string) => Promise<unknown>;
  billing: { listEvents: (abfrage: { seitSekunden: number }) => Promise<unknown[]> };
  abgleichDeps: AbgleichAbhaengigkeiten["deps"];
  logger?: Logger;
}

const fehlertext = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function mandantAbgleichen(kunde: string, { abgleichDeps, logger, mandantFuerStripeKunde }: Required<Abhaengigkeiten>): Promise<void> {
  let mandant = kunde;
  try {
    const gefunden = (await mandantFuerStripeKunde(kunde))?.id;
    if (!gefunden) return;
    mandant = gefunden;
    const abgleich = await aboAbgleichen({ tenant: mandant, deps: abgleichDeps });
    if (abgleich.stripeFehler) logger.warn(`[abgleich] stripe Abgleich fehlgeschlagen tenant=${mandant}: Stripe nicht erreichbar`);
  } catch (err) {
    logger.warn(`[abgleich] stripe Abgleich fehlgeschlagen tenant=${mandant}: ${fehlertext(err)}`);
  }
}

async function stripeSchritt(deps: Required<Abhaengigkeiten>): Promise<void> {
  const seitSekunden = Math.floor(jetztMs() / MS_PER_SECOND) - LESEFENSTER_STUNDEN * (MS_PER_HOUR / MS_PER_SECOND);
  const ereignisse = await deps.billing.listEvents({ seitSekunden });
  const kunden = new Set<string>();
  for (const ereignis of ereignisse) {
    const kunde = kundeDesEreignisses(ereignis)?.kunde;
    if (kunde) kunden.add(kunde);
  }
  for (const kunde of kunden) {
    await mandantAbgleichen(kunde, deps);
  }
}

async function bestandSchritt(deps: Required<Abhaengigkeiten>): Promise<void> {
  for (const kunde of await deps.bereiche.abgleich.bestandsKundennummern()) {
    await mandantAbgleichen(kunde, deps);
  }
}

async function minutenpaketeSchritt({ bereiche, abgleichDeps, logger }: Required<Abhaengigkeiten>): Promise<void> {
  for (const tenant of await bereiche.abgleich.kundenMitOffenemMinutenpaket()) {
    try {
      await aboAbgleichen({ tenant, deps: abgleichDeps });
    } catch (err) {
      logger.warn(`[abgleich] minutenpakete tenant=${tenant}: ${fehlertext(err)}`);
    }
  }
}

async function bestellungenSchritt({ bereiche, provision, logger }: Required<Abhaengigkeiten>): Promise<void> {
  for (const mandant of await bereiche.nummernkauf.mandantenMitHaengenderNummer()) {
    try {
      await provision(mandant);
    } catch (err) {
      logger.warn(`[abgleich] bestellungen tenant=${mandant}: ${fehlertext(err)}`);
    }
  }
}

export async function runStuendlicherAbgleich(abhaengigkeiten: Abhaengigkeiten): Promise<void> {
  const deps = { logger: console, ...abhaengigkeiten };
  const schritte: { name: string; lauf: () => Promise<void> }[] = [
    { name: "stripe", lauf: () => stripeSchritt(deps) },
    { name: "bestand", lauf: () => bestandSchritt(deps) },
    { name: "minutenpakete", lauf: () => minutenpaketeSchritt(deps) },
    { name: "bestellungen", lauf: () => bestellungenSchritt(deps) },
  ];
  for (const { name, lauf } of schritte) {
    try {
      await lauf();
    } catch (err) {
      deps.logger.warn(`[abgleich] ${name} ${fehlertext(err)}`);
    }
  }
}
