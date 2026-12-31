import { jetztMs, fehlerText } from "../utils/eingang.ts";
import { kundenreferenz } from "../begriffe/eingang.ts";
import { HOECHSTENS_LOESCHEN_JE_LAUF, zuLoeschendeNummern, type TelnyxNummer } from "./nummern-loeschauswahl.ts";

const AUDIT_OHNE_KONTO = "nummer_ohne_konto_geloescht";
const BEFEHL_FUER_DIE_LISTE = "npm run nummern:ohne-konto";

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
  loeschenFreigegeben: () => boolean;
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

export async function nummernOhneKonto({
  bekannteNummern,
  numberProvisioner,
}: {
  bekannteNummern: () => Promise<HermesNummer[] | null>;
  numberProvisioner: NonNullable<Abhaengigkeiten["numberProvisioner"]>;
}): Promise<TelnyxNummer[]> {
  const telnyx = await numberProvisioner.alleNummern();
  const bekannte = await bekannteNummern();
  if (!bekannte) throw new Error("Nummern von Hermes nicht lesbar");
  if (bekannte.length === 0) throw new Error("Hermes kennt 0 Nummern, ohne Vergleich gilt keine Nummer als kontolos");
  const alle = [...bekannte, ...(await bestellteNummern(numberProvisioner, bekannte))];
  const ids = new Set(alle.map((nummer) => nummer.anbieterId));
  const rufnummern = new Set(alle.map((nummer) => nummer.e164));
  return telnyx.filter((nummer) => !ids.has(nummer.id) && !(nummer.e164 && rufnummern.has(nummer.e164)));
}

async function loeschenSchritt({ bereiche, numberProvisioner, auditStore, eigeneVerbindung, loeschenFreigegeben, logger }: Required<Abhaengigkeiten>): Promise<void> {
  const verbindung = eigeneVerbindung();
  if (!verbindung || !numberProvisioner) return;
  const { loeschen, anzahl, hindernis } = zuLoeschendeNummern({
    nummernOhneKonto: await nummernOhneKonto({ bekannteNummern: bereiche.nummernkauf.bekannteNummern, numberProvisioner }),
    eigeneVerbindung: verbindung,
    jetztMs: jetztMs(),
    freigegeben: loeschenFreigegeben(),
  });
  const befund = `[abgleich-nummern] ${String(anzahl)} Nummern ohne Konto`;
  if (hindernis === "nicht_freigegeben") {
    logger.warn(`${befund}, Loeschen nicht freigegeben. Liste: ${BEFEHL_FUER_DIE_LISTE}`);
  }
  if (hindernis === "zu_viele") {
    logger.warn(`${befund}, mehr als ${String(HOECHSTENS_LOESCHEN_JE_LAUF)}: es wird nichts geloescht. Liste: ${BEFEHL_FUER_DIE_LISTE}`);
  }
  for (const nummer of loeschen) {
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
