import { KONTAKT_ADRESSE } from "../begriffe/kontakt.ts";
import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";
import { STATUSZEILE_TEXTE, type StatuszeilenTexte } from "../i18n/statuszeile-texte.ts";
import { spracheVon } from "../i18n/sprache.ts";

const TRENNER = " · ";
const MS_PRO_S = 1000;
const DATUM_LAENGE = 10;
const NUMMER_AKTIV = "active";
const NUMMER_OHNE = new Set(["none", "released", ""]);

export interface StatuszeilenEingabe {
  sprache: unknown;
  zustand: string | null | undefined;
  cancelAtPeriodEnd: boolean | null | undefined;
  endetAm: number | null | undefined;
  nummer: string | null | undefined;
  numberStatus: string | null | undefined;
  restminuten: number | null | undefined;
}

const datumVon = (sekunden: number): string => new Date(sekunden * MS_PRO_S).toISOString().slice(0, DATUM_LAENGE);

function zustandTeile(t: StatuszeilenTexte, e: StatuszeilenEingabe): { zustand: string; naechster: string } {
  switch (e.zustand) {
    case KUNDENZUSTAND.AKTIV:
      return e.cancelAtPeriodEnd === true && typeof e.endetAm === "number"
        ? { zustand: t.zustand.aktivBis(datumVon(e.endetAm)), naechster: t.naechster.aktivGekuendigt }
        : { zustand: t.zustand.aktiv, naechster: t.naechster.aktiv };
    case KUNDENZUSTAND.ZAHLUNG_OFFEN:
      return { zustand: t.zustand.zahlungOffen, naechster: t.naechster.zahlungOffen };
    case KUNDENZUSTAND.BEENDET:
      return { zustand: t.zustand.beendet, naechster: t.naechster.beendet };
    case KUNDENZUSTAND.OHNE_ABO:
      return { zustand: t.zustand.ohneAbo, naechster: t.naechster.ohneAbo };
    default:
      return { zustand: t.zustand.unbekannt, naechster: t.naechster.unbekannt };
  }
}

function nummerTeil(t: StatuszeilenTexte, e: StatuszeilenEingabe): string {
  if (e.nummer && e.numberStatus === NUMMER_AKTIV) return t.nummer(e.nummer);
  if (e.numberStatus && !NUMMER_OHNE.has(e.numberStatus) && e.numberStatus !== NUMMER_AKTIV) return t.nummerWirdEingerichtet;
  return t.keineNummer;
}

function minutenTeil(t: StatuszeilenTexte, e: StatuszeilenEingabe): string {
  const laeuft = e.zustand === KUNDENZUSTAND.AKTIV || e.zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN;
  return laeuft && typeof e.restminuten === "number" ? t.minuten(e.restminuten) : t.keineMinuten;
}

export function statuszeile(eingabe: StatuszeilenEingabe): string {
  const t = spracheVon(eingabe.sprache) === "de" ? STATUSZEILE_TEXTE.de : STATUSZEILE_TEXTE.en;
  const { zustand, naechster } = zustandTeile(t, eingabe);
  return [
    zustand,
    nummerTeil(t, eingabe),
    minutenTeil(t, eingabe),
    t.naechsterSchritt(naechster),
    t.kontakt(KONTAKT_ADRESSE),
  ].join(TRENNER);
}

interface Kopie {
  zustand?: string | null;
  cancelAtPeriodEnd?: boolean | null;
  endetAm?: number | null;
  currentPeriodEnd?: number | null;
}

export function statuszeileAusKopie({
  sprache,
  abo,
  agent,
  quota,
}: {
  sprache: unknown;
  abo: Kopie;
  agent: { number: string | null; numberStatus: string | null | undefined };
  quota: { remainingMinutes: number } | null;
}): string {
  return statuszeile({
    sprache,
    zustand: abo.zustand,
    cancelAtPeriodEnd: abo.cancelAtPeriodEnd,
    endetAm: abo.endetAm ?? abo.currentPeriodEnd,
    nummer: agent.number,
    numberStatus: agent.numberStatus,
    restminuten: quota?.remainingMinutes ?? null,
  });
}
