import { LOCALES } from "../i18n/eingang.ts";

const TEXTE = LOCALES.en.prompt.gespraechslage;

interface Mandat {
  decide_freely?: unknown;
  fallback_order?: unknown;
}

interface Zonen {
  ownerZone?: string;
  calleeZone?: string;
  calleeZoneHypothesis?: string;
}

interface Lage {
  eingehend: boolean;
  owner: string;
  callee: string;
  ownerAmTelefon: boolean;
  pflichtsatz: string;
  objective: string;
  mandate: Mandat | null | undefined;
  time: Zonen;
  consultAllowed: unknown;
  lookupAllowed: unknown;
}

export const alsText = (wert: unknown): string => (typeof wert === "string" ? wert.trim() : "");

export const werkzeugTor = (erlaubt: unknown): string => (erlaubt === true ? "available" : "unavailable");

export const mandatsRahmen = (mandate: Mandat | null | undefined): string =>
  [alsText(mandate?.decide_freely), alsText(mandate?.fallback_order)].filter(Boolean).join(" ");

function zonenSatz({ owner, time }: Lage): string {
  const { ownerZone = "", calleeZone = "", calleeZoneHypothesis = "" } = time;
  const zone = calleeZone === "" ? calleeZoneHypothesis : calleeZone;
  if (!zone) return TEXTE.zoneUnbekannt({ owner, ownerZone });
  if (zone === ownerZone) return "";
  return calleeZone ? TEXTE.zoneBekannt({ owner, ownerZone, zone }) : TEXTE.zoneVermutet({ owner, ownerZone, zone });
}

function situation(lage: Lage): string {
  const { eingehend, owner, callee, ownerAmTelefon, pflichtsatz } = lage;
  if (eingehend) return ownerAmTelefon ? TEXTE.eingehendVomAuftraggeber({ owner, pflichtsatz }) : TEXTE.eingehend({ owner });
  if (ownerAmTelefon) return TEXTE.ausgehendAnAuftraggeber({ owner, pflichtsatz });
  return [TEXTE.ausgehend({ owner, callee }), zonenSatz(lage)].filter(Boolean).join(" ");
}

function offenePunkte({ owner, ownerAmTelefon, consultAllowed, lookupAllowed }: Lage): string {
  const nachschlagen = werkzeugTor(lookupAllowed);
  if (consultAllowed === true) return TEXTE.rueckfrageMoeglich({ owner, nachschlagen });
  const nurNachschlagen = TEXTE.nurNachschlagen({ nachschlagen });
  return ownerAmTelefon ? nurNachschlagen : `${TEXTE.rueckfrageUnmoeglich({ owner })} ${nurNachschlagen}`;
}

interface Lagetexte {
  situation: string;
  task: string;
  may_agree: string;
  open_points: string;
}

export function gespraechslage(lage: Lage): Lagetexte {
  return {
    situation: situation(lage),
    task: lage.eingehend ? TEXTE.aufgabeEingehend : lage.objective,
    may_agree: mandatsRahmen(lage.mandate) || TEXTE.keineZusage,
    open_points: offenePunkte(lage),
  };
}
