import type { ConvaiGespraech } from "../elevenlabs/registry.ts";
import { ANRUF_AKTIV, AUSWERTUNG, fertigesAnbieterErgebnis, type GespeicherterAnruf } from "../begriffe/eingang.ts";

interface Anruf extends Pick<GespeicherterAnruf, "id" | "tenantId" | "endedAt"> {
  status: string;
  auswertung?: unknown;
  gespraechGesichert: boolean;
}

type Lage = Pick<Anruf, "status" | "auswertung" | "gespraechGesichert">;

export type GemeldetesGespraech = Pick<ConvaiGespraech, "status" | "metadata"> & { conversation_id: string };

interface Wege {
  store: { anrufZumGespraech: (conversationId: string) => Promise<Anruf | null> };
  uebernimmGespraech: (call: Anruf, gespraech: GemeldetesGespraech) => Promise<boolean>;
  uebernimmKosten: (meldung: { tenantId: string; callId: string; gespraech: GemeldetesGespraech }) => Promise<boolean>;
}

export interface GespraechGemeldet {
  melde: (gespraech: GemeldetesGespraech) => Promise<{ spaeterNochmal: boolean }>;
}

type Folge = "uebergehen" | "spaeter" | "verarbeiten" | "nur_kosten";

const ERLEDIGT = { spaeterNochmal: false };
const SPAETER_NOCHMAL = { spaeterNochmal: true };

export function folgeDerGespraechsmeldung(anruf: Lage | null): Folge {
  if (!anruf) return "uebergehen";
  if (anruf.status === ANRUF_AKTIV) return "spaeter";
  return anruf.auswertung === AUSWERTUNG.OFFEN && !anruf.gespraechGesichert ? "verarbeiten" : "nur_kosten";
}

export function makeGespraechGemeldet({ store, uebernimmGespraech, uebernimmKosten }: Wege): GespraechGemeldet {
  return {
    async melde(gespraech) {
      if (!fertigesAnbieterErgebnis(gespraech)) {
        console.log("[el-meldung] uebergangen grund=gespraech_nicht_fertig");
        return ERLEDIGT;
      }
      const anruf = await store.anrufZumGespraech(gespraech.conversation_id);
      const folge = folgeDerGespraechsmeldung(anruf);
      if (!anruf || folge === "uebergehen") return ERLEDIGT;
      if (folge === "verarbeiten" && (await uebernimmGespraech(anruf, gespraech))) {
        console.log(`[el-meldung] gespraech uebernommen call=${anruf.id}`);
        return ERLEDIGT;
      }
      if (folge === "nur_kosten" && (await uebernimmKosten({ tenantId: anruf.tenantId, callId: anruf.id, gespraech }))) {
        console.log(`[el-meldung] kosten uebernommen call=${anruf.id}`);
        return ERLEDIGT;
      }
      console.log(`[el-meldung] gespraech spaeter call=${anruf.id} grund=${folge === "spaeter" ? "anruf_laeuft" : "nicht_gesichert"}`);
      return SPAETER_NOCHMAL;
    },
  };
}
