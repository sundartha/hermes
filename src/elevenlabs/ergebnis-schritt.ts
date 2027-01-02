import { ANBIETER_GESPRAECH_DONE, type GespeicherterAnruf, beendetMsAus, fertigesAnbieterErgebnis, naechsterAbrufMs } from "../begriffe/eingang.ts";
import { ergebnisWartezeitMs } from "../config.ts";
import { fehlerKennung, jetztMs } from "../utils/eingang.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "endedAt">;

interface Gespraech {
  status?: unknown;
}

interface BetragFehlt {
  grund: string;
  nachholbar: boolean;
}

interface Stand {
  gespraechGesichert: boolean;
  auswertbar: boolean;
}

type Beanspruchen = (call: Anruf, bis: string) => Promise<Stand | null>;

export interface ErgebnisWege<Art extends Gespraech> {
  store: {
    ergebnisBeanspruchen: Beanspruchen;
    ergebnisFuerMeldungBeanspruchen: Beanspruchen;
    ergebnisVerschieben: (call: Anruf, faelligAt: string) => Promise<unknown>;
  };
  holeGespraech: (call: Anruf) => Promise<Art | null>;
  sichereGespraech: (call: Anruf, gespraech: Art) => Promise<BetragFehlt | null>;
  meldeBetragFehlt: (call: Anruf, grund: string) => Promise<void>;
  hatGesprocheneZeile: (gespraech: Art) => boolean;
  ergebnisSchreiben: (callId: string, stand: { auswertbar: boolean }) => Promise<unknown>;
  schrittMs: number;
}

type Lage = "auswertbar" | "nicht-auswertbar" | "noch-nicht-da";

interface Ausgang {
  lage: Lage;
  betragFehlt: string | null;
}

const inMs = (ms: number): string => new Date(jetztMs() + ms).toISOString();

const wartezeitUm = (call: Anruf): boolean => jetztMs() - beendetMsAus(call.endedAt) >= ergebnisWartezeitMs;

const naechsterAbrufUm = (call: Anruf): string =>
  new Date(naechsterAbrufMs({ beendetMs: beendetMsAus(call.endedAt), jetztMs: jetztMs(), wartezeitMs: ergebnisWartezeitMs })).toISOString();

const NOCH_NICHT_DA: Ausgang = { lage: "noch-nicht-da", betragFehlt: null };

const nachWartezeit = (call: Anruf, betragFehlt: string): Ausgang =>
  wartezeitUm(call) ? { lage: "nicht-auswertbar", betragFehlt } : NOCH_NICHT_DA;

async function sichere<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf, gespraech: Art): Promise<Ausgang> {
  const fehlt = await wege.sichereGespraech(call, gespraech);
  if (fehlt?.nachholbar && !wartezeitUm(call)) return NOCH_NICHT_DA;
  const auswertbar = gespraech.status === ANBIETER_GESPRAECH_DONE && wege.hatGesprocheneZeile(gespraech);
  return { lage: auswertbar ? "auswertbar" : "nicht-auswertbar", betragFehlt: fehlt?.grund ?? null };
}

async function holeUndSichere<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf): Promise<Ausgang> {
  try {
    const gelesen = await wege.holeGespraech(call);
    const gespraech = fertigesAnbieterErgebnis(gelesen);
    if (gespraech) return await sichere(wege, call, gespraech);
    return nachWartezeit(call, gelesen ? "gespraech_nicht_fertig" : "gespraech_nicht_gelesen");
  } catch (fehler) {
    console.error(`[ergebnis] Gespraech sichern fehlgeschlagen call=${call.id}: ${fehlerKennung(fehler)}`);
    return nachWartezeit(call, "gespraech_nicht_gesichert");
  }
}

async function ermittleAusgang<Art extends Gespraech>(
  wege: ErgebnisWege<Art>,
  call: Anruf,
  { gespraechGesichert, auswertbar }: Stand,
): Promise<Ausgang> {
  if (gespraechGesichert) return { lage: auswertbar ? "auswertbar" : "nicht-auswertbar", betragFehlt: null };
  return auswertbar ? holeUndSichere(wege, call) : { lage: "nicht-auswertbar", betragFehlt: "gespraech_nicht_gelesen" };
}

async function sichereOderVerschiebe<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf, stand: Stand): Promise<Ausgang | null> {
  const ausgang = await ermittleAusgang(wege, call, stand);
  if (ausgang.lage !== "noch-nicht-da") return ausgang;
  await wege.store.ergebnisVerschieben(call, naechsterAbrufUm(call));
  return null;
}

async function schliesseAb<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf, { lage, betragFehlt }: Ausgang): Promise<void> {
  if (betragFehlt) await wege.meldeBetragFehlt(call, betragFehlt);
  await wege.ergebnisSchreiben(call.id, { auswertbar: lage === "auswertbar" });
}

export async function ergebnisSchritt<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf): Promise<void> {
  const stand = await wege.store.ergebnisBeanspruchen(call, inMs(wege.schrittMs));
  const ausgang = stand && (await sichereOderVerschiebe(wege, call, stand));
  if (ausgang) await schliesseAb(wege, call, ausgang);
}

export async function sichereGemeldetesGespraech<Art extends Gespraech>(
  wege: Omit<ErgebnisWege<Art>, "holeGespraech">,
  call: Anruf,
  gespraech: Art,
): Promise<(() => Promise<void>) | null> {
  const stand = await wege.store.ergebnisFuerMeldungBeanspruchen(call, inMs(wege.schrittMs));
  const mitGespraech = { ...wege, holeGespraech: () => Promise.resolve(gespraech) };
  const ausgang = stand && (await sichereOderVerschiebe(mitGespraech, call, stand));
  return ausgang && (() => schliesseAb(mitGespraech, call, ausgang));
}
