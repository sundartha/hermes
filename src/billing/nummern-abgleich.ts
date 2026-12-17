import { jetztMs } from "../utils/zeitquelle.ts";
import { MS_PER_DAY } from "../utils/timer.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { kundenreferenz } from "../begriffe/nummern-vergabe.ts";

const MINDESTALTER_MS = MS_PER_DAY;
const HOECHSTENS_LOESCHEN_JE_LAUF = 3;
const AUDIT_OHNE_KONTO = "nummer_ohne_konto_geloescht";

interface TelnyxNummer {
  id: string;
  e164: string | null;
  connectionId: string | null;
  gekauftAm: string | null;
}

interface BekannteNummer {
  anbieterId: string | null;
  e164: string | null;
}

interface HermesNummer extends BekannteNummer {
  offeneNummerId: string | null;
}

interface Logger {
  warn: (message: string) => void;
}

interface Abhaengigkeiten {
  bereiche: {
    nummernkauf: {
      aktiveKundenOhneNummer: () => Promise<string[]>;
      bekannteNummern: () => Promise<HermesNummer[] | null>;
    };
  };
  provision: (tenantId: string) => Promise<unknown>;
  numberProvisioner: {
    alleNummern: () => Promise<TelnyxNummer[]>;
    releaseNumber: (providerNumberId: string) => Promise<unknown>;
    bestellungenZurReferenz: (referenz: string) => Promise<{ e164: string | null }[]>;
  } | null;
  auditStore: { record: (eintrag: { action: string; detail: string }) => Promise<unknown> };
  eigeneVerbindung: () => string | null | undefined;
  logger?: Logger;
}

async function kaufenSchritt({ bereiche, provision, logger }: Required<Abhaengigkeiten>): Promise<void> {
  for (const mandant of await bereiche.nummernkauf.aktiveKundenOhneNummer()) {
    try {
      await provision(mandant);
    } catch (err) {
      logger.warn(`[abgleich-nummern] kaufen tenant=${mandant}: ${fehlerText(err)}`);
    }
  }
}

const istAlt = (gekauftAm: string | null): boolean => {
  const zeit = Date.parse(gekauftAm ?? "");
  return Number.isFinite(zeit) && jetztMs() - zeit > MINDESTALTER_MS;
};

function ohneKonto(telnyx: TelnyxNummer[], bekannte: BekannteNummer[], eigeneVerbindung: string): TelnyxNummer[] {
  const ids = new Set(bekannte.map((nummer) => nummer.anbieterId).filter(Boolean));
  const rufnummern = new Set(bekannte.map((nummer) => nummer.e164).filter(Boolean));
  return telnyx.filter(
    (nummer) =>
      nummer.connectionId === eigeneVerbindung &&
      istAlt(nummer.gekauftAm) &&
      !ids.has(nummer.id) &&
      !(nummer.e164 && rufnummern.has(nummer.e164)),
  );
}

async function bestellteNummern(
  numberProvisioner: NonNullable<Abhaengigkeiten["numberProvisioner"]>,
  bekannte: HermesNummer[],
): Promise<BekannteNummer[]> {
  const bestellt: BekannteNummer[] = [];
  for (const { offeneNummerId } of bekannte) {
    if (!offeneNummerId) continue;
    const bestellungen = await numberProvisioner.bestellungenZurReferenz(kundenreferenz(offeneNummerId));
    bestellt.push(...bestellungen.map(({ e164 }) => ({ anbieterId: null, e164 })));
  }
  return bestellt;
}

async function loeschenSchritt({ bereiche, numberProvisioner, auditStore, eigeneVerbindung, logger }: Required<Abhaengigkeiten>): Promise<void> {
  const verbindung = eigeneVerbindung();
  if (!verbindung || !numberProvisioner) return;
  const telnyx = await numberProvisioner.alleNummern();
  const bekannte = await bereiche.nummernkauf.bekannteNummern();
  if (!bekannte) throw new Error("Nummern von Hermes nicht lesbar");
  if (bekannte.length === 0) {
    logger.warn("[abgleich-nummern] Hermes kennt 0 Nummern, es wird nichts geloescht");
    return;
  }
  const bestellt = await bestellteNummern(numberProvisioner, bekannte);
  const zuLoeschen = ohneKonto(telnyx, [...bekannte, ...bestellt], verbindung);
  if (zuLoeschen.length > HOECHSTENS_LOESCHEN_JE_LAUF) {
    logger.warn(`[abgleich-nummern] ${String(zuLoeschen.length)} Nummern ohne Konto, mehr als ${String(HOECHSTENS_LOESCHEN_JE_LAUF)}: es wird nichts geloescht`);
    return;
  }
  for (const nummer of zuLoeschen) {
    try {
      await numberProvisioner.releaseNumber(nummer.id);
      await auditStore.record({ action: AUDIT_OHNE_KONTO, detail: `provider_number_id=${nummer.id}` });
    } catch (err) {
      logger.warn(`[abgleich-nummern] loeschen provider_number_id=${nummer.id}: ${fehlerText(err)}`);
    }
  }
}

export async function runNummernAbgleich(abhaengigkeiten: Abhaengigkeiten): Promise<void> {
  const deps = { logger: console, ...abhaengigkeiten };
  const schritte = [
    { name: "loeschen", lauf: () => loeschenSchritt(deps) },
    { name: "kaufen", lauf: () => kaufenSchritt(deps) },
  ];
  for (const { name, lauf } of schritte) {
    try {
      await lauf();
    } catch (err) {
      deps.logger.warn(`[abgleich-nummern] ${name} ${fehlerText(err)}`);
    }
  }
}
