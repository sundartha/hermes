import { ANBIETER_GESPRAECH_DONE, fertigesAnbieterErgebnis } from "../begriffe/anbieter-gespraech.ts";
import { AUSWERTUNG, type Auswertung } from "../begriffe/auswertung.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { jetztMs } from "../utils/zeitquelle.ts";

const ERGEBNIS_WARTEZEIT_S = 600;
const ERGEBNIS_WARTEZEIT_MS = ERGEBNIS_WARTEZEIT_S * MS_PER_SECOND;

interface Anruf {
  id: string;
  tenantId: string;
  endedAt: string;
}

interface Gespraech {
  status?: unknown;
}

interface ErgebnisWege<Art extends Gespraech> {
  store: {
    ergebnisBeanspruchen: (call: Anruf, bis: string) => Promise<{ gespraechGesichert: boolean; auswertbar: boolean } | null>;
    ergebnisVerschieben: (call: Anruf, faelligAt: string) => Promise<unknown>;
    ergebnisSchliessen: (call: Anruf, auswertung: Auswertung) => Promise<unknown>;
  };
  holeGespraech: (call: Anruf) => Promise<Art | null>;
  sichereGespraech: (call: Anruf, gespraech: Art) => Promise<unknown>;
  hatGesprocheneZeile: (gespraech: Art) => boolean;
  ergebnisSchreiben: (callId: string) => Promise<unknown>;
  schrittMs: number;
  abstandMs: () => number;
}

type Lage = "auswertbar" | "nicht-auswertbar" | "noch-nicht-da";

const inMs = (ms: number): string => new Date(jetztMs() + ms).toISOString();

const wartezeitUm = (call: Anruf): boolean => jetztMs() - Date.parse(call.endedAt) >= ERGEBNIS_WARTEZEIT_MS;

async function holeUndSichere<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf): Promise<Lage> {
  try {
    const gespraech = fertigesAnbieterErgebnis(await wege.holeGespraech(call));
    if (gespraech) {
      await wege.sichereGespraech(call, gespraech);
      return gespraech.status === ANBIETER_GESPRAECH_DONE && wege.hatGesprocheneZeile(gespraech) ? "auswertbar" : "nicht-auswertbar";
    }
  } catch (fehler) {
    console.error(`[ergebnis] Gespraech sichern fehlgeschlagen call=${call.id}:`, String(fehler));
  }
  return wartezeitUm(call) ? "nicht-auswertbar" : "noch-nicht-da";
}

export async function ergebnisSchritt<Art extends Gespraech>(wege: ErgebnisWege<Art>, call: Anruf): Promise<void> {
  const { store } = wege;
  const stand = await store.ergebnisBeanspruchen(call, inMs(wege.schrittMs));
  if (!stand) return;
  let lage: Lage = stand.auswertbar ? "auswertbar" : "nicht-auswertbar";
  if (stand.auswertbar && !stand.gespraechGesichert) lage = await holeUndSichere(wege, call);
  if (lage === "auswertbar") await wege.ergebnisSchreiben(call.id);
  else if (lage === "noch-nicht-da") await store.ergebnisVerschieben(call, inMs(wege.abstandMs()));
  else await store.ergebnisSchliessen(call, AUSWERTUNG.NICHT_MOEGLICH);
}
