import { z } from "zod";

import {
  LEBENSZEICHEN_FRIST_S,
  LEBENSZEICHEN_LOESCHALTER_MIN,
  LEBENSZEICHEN_TAKT_MS,
} from "../begriffe/eingang.ts";
import { fehlerText, loescheTakt, stelleTakt } from "../utils/eingang.ts";
import type { Laeufer } from "./verbindung.ts";

const MELDEN_SQL = `
  INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now())
  ON CONFLICT (kennung) DO UPDATE SET gemeldet_um = now()`;
const ABMELDEN_SQL = `DELETE FROM instanz_lebenszeichen WHERE kennung = $1`;
export const LEBENDE_SQL = `
  SELECT kennung FROM instanz_lebenszeichen WHERE gemeldet_um > now() - make_interval(secs => $1)`;
const AUFRAEUMEN_SQL = `
  DELETE FROM instanz_lebenszeichen WHERE gemeldet_um < now() - make_interval(mins => $1)`;

const LEBENDE = z.array(z.object({ kennung: z.string() }));

export interface Besitzlage {
  eigene: string;
  lebende: string[] | null;
}

export function arbeitGehoertLebenderFremder(
  besitzer: string | null | undefined,
  { eigene, lebende }: Besitzlage,
): boolean {
  if (!besitzer || besitzer === eigene) return false;
  return Array.isArray(lebende) && lebende.includes(besitzer);
}

export async function besitzLage(runner: Laeufer, kennung: string): Promise<Besitzlage> {
  try {
    const { rows } = await runner.withClient((client) => client.query(LEBENDE_SQL, [LEBENSZEICHEN_FRIST_S]));
    return { eigene: kennung, lebende: LEBENDE.parse(rows).map((zeile) => zeile.kennung) };
  } catch (fehler) {
    console.error("[instanz] Lebenszeichen nicht lesbar:", fehlerText(fehler));
    return { eigene: kennung, lebende: null };
  }
}

interface Einzellauf {
  starte: (arbeit: () => Promise<void>) => void;
  ende: () => Promise<void>;
}

export interface Taktvorgaben {
  kennung: string;
  nachMeldung?: () => Promise<unknown>;
}

export interface InstanzTakt {
  starten: () => Promise<void>;
  stoppen: () => Promise<void>;
  abmelden: () => Promise<void>;
}

function ohneUeberlappung(): Einzellauf {
  let lauf = Promise.resolve();
  let laeuft = false;
  return {
    starte(arbeit) {
      if (laeuft) return;
      laeuft = true;
      lauf = arbeit().finally(() => {
        laeuft = false;
      });
    },
    ende: () => lauf,
  };
}

export function makeInstanzTakt(
  runner: Laeufer,
  { kennung, nachMeldung = () => Promise.resolve() }: Taktvorgaben,
): InstanzTakt {
  let timer: NodeJS.Timeout | undefined;
  let meldeLauf = Promise.resolve();
  const uebernahme = ohneUeberlappung();

  const melden = async (): Promise<void> => {
    try {
      await runner.withClient(async (client) => {
        await client.query(MELDEN_SQL, [kennung]);
        await client.query(AUFRAEUMEN_SQL, [LEBENSZEICHEN_LOESCHALTER_MIN]);
      });
    } catch (fehler) {
      console.error("[instanz] Lebenszeichen nicht geschrieben:", fehlerText(fehler));
    }
  };
  const uebernehmen = async (): Promise<void> => {
    try {
      await nachMeldung();
    } catch (fehler) {
      console.error("[instanz] Uebernahme verwaister Arbeit fehlgeschlagen:", fehlerText(fehler));
    }
  };
  const takt = (): void => {
    const gemeldet = meldeLauf.then(melden);
    meldeLauf = gemeldet;
    uebernahme.starte(() => gemeldet.then(uebernehmen));
  };

  return {
    async starten() {
      meldeLauf = melden();
      await meldeLauf;
      timer = stelleTakt(takt, LEBENSZEICHEN_TAKT_MS);
      timer.unref();
    },
    async stoppen() {
      loescheTakt(timer);
      await Promise.all([meldeLauf, uebernahme.ende()]);
    },
    async abmelden() {
      try {
        await runner.withClient((client) => client.query(ABMELDEN_SQL, [kennung]));
      } catch (fehler) {
        console.error("[instanz] Abmelden fehlgeschlagen:", fehlerText(fehler));
      }
    },
  };
}
