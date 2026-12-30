import { ANBIETER_GESPRAECH_DONE, fertigesAnbieterErgebnis } from "../begriffe/eingang.ts";
import { ergebnisWartezeitMs } from "../config.ts";
import { jetztMs } from "../utils/eingang.ts";

interface Anruf {
  id: string;
  tenantId: string;
  endedAt: string;
}

interface Gespraech {
  status?: unknown;
}

interface BetragFehlt {
  grund: string;
  nachholbar: boolean;
}

interface ErgebnisWege<Art extends Gespraech> {
  store: {
    ergebnisBeanspruchen: (call: Anruf, bis: string) => Promise<{ gespraechGesichert: boolean; auswertbar: boolean } | null>;
    ergebnisVerschieben: (call: Anruf, faelligAt: string) => Promise<unknown>;
  };
  holeGespraech: (call: Anruf) => Promise<Art | null>;
  sichereGespraech: (call: Anruf, gespraech: Art) => Promise<BetragFehlt | null>;
  meldeBetragFehlt: (call: Anruf, grund: string) => Promise<void>;
  hatGesprocheneZeile: (gespraech: Art) => boolean;
  ergebnisSchreiben: (callId: string, stand: { auswertbar: boolean }) => Promise<unknown>;
  schrittMs: number;
  abstandMs: () => number;
}

type Lage = "auswertbar" | "nicht-auswertbar" | "noch-nicht-da";

interface Ausgang {
  lage: Lage;
  betragFehlt: string | null;
}

const inMs = (ms: number): string => new Date(jetztMs() + ms).toISOString();

const wartezeitUm = (call: Anruf): boolean => jetztMs() - Date.parse(call.endedAt) >= ergebnisWartezeitMs;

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
    console.error(`[ergebnis] Gespraech sichern fehlgeschlagen call=${call.id}:`, String(fehler));
    return nachWartezeit(call, "gespraech_nicht_gesichert");
  }
}

async function ermittleAusgang<Art extends Gespraech>(
  wege: ErgebnisWege<Art>,
  call: Anruf,
  { gespraechGesichert, auswertbar }: { gespraechGesichert: boolean; auswertbar: boolean },
): Promise<Ausgang> {
  if (gespraechGesichert) return { lage: auswertbar ? "auswertbar" : "nicht-auswertbar", betragFehlt: null };
  return auswertbar ? holeUndSichere(wege, call) : { lage: "nicht-auswertbar", betragFehlt: "gespraech_nicht_gelesen" };
}

export async function ergebnisSchritt<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf): Promise<void> {
  const { store } = wege;
  const stand = await store.ergebnisBeanspruchen(call, inMs(wege.schrittMs));
  if (!stand) return;
  const { lage, betragFehlt } = await ermittleAusgang(wege, call, stand);
  if (lage === "noch-nicht-da") {
    await store.ergebnisVerschieben(call, inMs(wege.abstandMs()));
    return;
  }
  if (betragFehlt) await wege.meldeBetragFehlt(call, betragFehlt);
  await wege.ergebnisSchreiben(call.id, { auswertbar: lage === "auswertbar" });
}
