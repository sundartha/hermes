import {
  KONTAKT_ADRESSE,
  KUNDENZUSTAND,
  NUMBER_DISPLAY_STATUS,
  NUMBER_STATUS,
} from "../begriffe/eingang.ts";
import { STATUSZEILE_TEXTE, type StatuszeilenTexte, spracheVon } from "../i18n/eingang.ts";
import { restanteil } from "./restminuten.ts";
import { tarifFehlt, type TarifLesung } from "./subscribe.ts";

const TRENNER = " · ";
const MS_PRO_S = 1000;
const DATUM_LAENGE = 10;
const NUMMER_OHNE = new Set<string>([NUMBER_DISPLAY_STATUS.NONE, NUMBER_STATUS.RELEASED]);

export interface StatuszeilenEingabe {
  sprache: unknown;
  zustand: string | null | undefined;
  cancelAtPeriodEnd: boolean | null | undefined;
  endetAm: number | null | undefined;
  nummer: string | null | undefined;
  numberStatus: string | null | undefined;
  restanteil: number | null | undefined;
}

const datumVon = (sekunden: number): string => new Date(sekunden * MS_PRO_S).toISOString().slice(0, DATUM_LAENGE);

function zustandTeile(texte: StatuszeilenTexte, eingabe: StatuszeilenEingabe): { zustand: string; naechster: string } {
  switch (eingabe.zustand) {
    case KUNDENZUSTAND.AKTIV:
      return eingabe.cancelAtPeriodEnd === true && typeof eingabe.endetAm === "number"
        ? { zustand: texte.zustand.aktivBis(datumVon(eingabe.endetAm)), naechster: texte.naechster.aktivGekuendigt }
        : { zustand: texte.zustand.aktiv, naechster: texte.naechster.aktiv };
    case KUNDENZUSTAND.ZAHLUNG_OFFEN:
      return { zustand: texte.zustand.zahlungOffen, naechster: texte.naechster.zahlungOffen };
    case KUNDENZUSTAND.BEENDET:
      return { zustand: texte.zustand.beendet, naechster: texte.naechster.beendet };
    case KUNDENZUSTAND.OHNE_ABO:
      return { zustand: texte.zustand.ohneAbo, naechster: texte.naechster.ohneAbo };
    default:
      return { zustand: texte.zustand.unbekannt, naechster: texte.naechster.unbekannt };
  }
}

function nummerTeil(texte: StatuszeilenTexte, eingabe: StatuszeilenEingabe): string {
  if (eingabe.nummer && eingabe.numberStatus === NUMBER_DISPLAY_STATUS.ACTIVE) return texte.nummer(eingabe.nummer);
  const status = eingabe.numberStatus;
  const wirdEingerichtet = status && status !== NUMBER_DISPLAY_STATUS.ACTIVE && !NUMMER_OHNE.has(status);
  return wirdEingerichtet ? texte.nummerWirdEingerichtet : texte.keineNummer;
}

function gespraechszeitTeil(texte: StatuszeilenTexte, eingabe: StatuszeilenEingabe): string {
  const laeuft = eingabe.zustand === KUNDENZUSTAND.AKTIV || eingabe.zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN;
  return laeuft && typeof eingabe.restanteil === "number" ? texte.gespraechszeit(eingabe.restanteil) : texte.keineMinuten;
}

export function statuszeile(eingabe: StatuszeilenEingabe): string {
  const texte = spracheVon(eingabe.sprache) === "de" ? STATUSZEILE_TEXTE.de : STATUSZEILE_TEXTE.en;
  const { zustand, naechster } = zustandTeile(texte, eingabe);
  return [
    zustand,
    nummerTeil(texte, eingabe),
    gespraechszeitTeil(texte, eingabe),
    texte.naechsterSchritt(naechster),
    texte.kontakt(KONTAKT_ADRESSE),
  ].join(TRENNER);
}

interface Kopie {
  subscriptionId?: string | null;
  zustand?: string | null;
  cancelAtPeriodEnd?: boolean | null;
  endetAm?: number | null;
  currentPeriodEnd?: number | null;
}

export function statuszeileAusKopie({
  sprache,
  aboLesung,
  agent,
  quota,
}: {
  sprache: unknown;
  aboLesung: TarifLesung & { abo: Kopie };
  agent: { number: string | null; numberStatus: string | null | undefined };
  quota: { includedMinutes: number; remainingMinutes: number } | null;
}): string {
  const { abo } = aboLesung;
  return statuszeile({
    sprache,
    zustand: abo.zustand ?? (tarifFehlt(aboLesung) ? KUNDENZUSTAND.OHNE_ABO : null),
    cancelAtPeriodEnd: abo.cancelAtPeriodEnd,
    endetAm: abo.endetAm ?? abo.currentPeriodEnd,
    nummer: agent.number,
    numberStatus: agent.numberStatus,
    restanteil: quota ? restanteil(quota) : null,
  });
}
