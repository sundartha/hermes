import { type AktiverAnruf, type GespeicherterAnruf, type Leser, ANRUF_SPERRE_FRIST_MS } from "../begriffe/eingang.ts";
import { inEigenerTransaktion, kundeFestlegen, ohneZeitpunkt, pruefeZeitpunkt } from "../store/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";
import { AKTIVE_SQL } from "./aktive-anrufe-sql.ts";
import { zeilenZuAnrufen } from "./anruf-lesen.ts";
import { zaehleAusgehendMitVerbindung } from "./ausgehende-zaehlen-sql.ts";
import type { Laeufer, Verbindung } from "./typen.ts";

const GRUND = "Der Anruf muss vor dem Waehlen gespeichert sein, eine Ablehnung rollt zurueck";
const AKTIVE_FEHLER = "[pg] aktive anrufe lesen fehlgeschlagen:";

interface Abhaengigkeiten {
  runner: Laeufer;
  baueAnruf: (felder: object) => AktiverAnruf;
  schreibeAnrufZeile: (client: Verbindung, call: AktiverAnruf) => Promise<unknown>;
  uebernehme: (call: AktiverAnruf) => void;
  zuruecknehmen: (call: AktiverAnruf) => Promise<void>;
}

interface Schritt {
  client: Verbindung;
  leser: Leser<GespeicherterAnruf>;
  schreibeZeile: () => Promise<unknown>;
  bestaetige: () => void;
}

interface Anspruch {
  call: AktiverAnruf;
  inTransaktion: <E>(ablauf: (schritt: Schritt) => Promise<E>) => Promise<E>;
}

export type AnrufBeanspruchen = (anfrage: { felder: object; tenantId: string }) => Anspruch;

function macheLeser(client: Verbindung, tenantId: string): Leser<GespeicherterAnruf> {
  return {
    async aktiveAnrufe() {
      try {
        return zeilenZuAnrufen((await client.query(AKTIVE_SQL, [tenantId])).rows, [], []);
      } catch (fehler) {
        console.error(AKTIVE_FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
    zaehleAusgehend: zaehleAusgehendMitVerbindung(client),
  };
}

export function macheAnrufBeanspruchen({ runner, baueAnruf, schreibeAnrufZeile, uebernehme, zuruecknehmen }: Abhaengigkeiten): AnrufBeanspruchen {
  return ({ felder, tenantId }) => {
    const call = baueAnruf(felder);

    async function inTransaktion<E>(ablauf: (schritt: Schritt) => Promise<E>): Promise<E> {
      const anspruch = { bestaetigt: false };
      const bestaetige = (): void => {
        pruefeZeitpunkt();
        anspruch.bestaetigt = true;
      };
      const transaktion = (client: Verbindung): Promise<E> =>
        inEigenerTransaktion(client, { grund: GRUND, fristMs: ANRUF_SPERRE_FRIST_MS, speichern: () => anspruch.bestaetigt }, async () => {
          await kundeFestlegen(client, tenantId);
          return ablauf({ client, leser: macheLeser(client, tenantId), schreibeZeile: () => schreibeAnrufZeile(client, call), bestaetige });
        });
      let ergebnis: E;
      try {
        ergebnis = await runner.withClient(transaktion);
        pruefeZeitpunkt();
      } catch (fehler) {
        if (anspruch.bestaetigt) await ohneZeitpunkt(() => zuruecknehmen(call));
        throw fehler;
      }
      if (anspruch.bestaetigt) uebernehme(call);
      return ergebnis;
    }

    return { call, inTransaktion };
  };
}
