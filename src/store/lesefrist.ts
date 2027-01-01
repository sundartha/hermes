import { geltendeFristMs } from "../db/antwortfrist.ts";
import { loescheWecker, stelleWecker } from "../utils/eingang.ts";
import type { Schreibreihe } from "./schreibreihe.ts";

const LESEFRIST_ANTEIL = 0.8;

interface Einstellungen {
  webhookZustellungZugriffFristMs: number;
}

interface Lesefrist {
  lesefristMs: () => number;
  mitLeseFristWarten: (vorgang: Promise<unknown>, meldung: string) => Promise<void>;
  anlegenAbwarten: (schreibreihe: Pick<Schreibreihe, "abwarten">, callId: string) => Promise<void>;
}

export function macheLesefrist(einstellungen: Einstellungen): Lesefrist {
  const zugriffFristMs = (): number => geltendeFristMs(einstellungen.webhookZustellungZugriffFristMs);

  async function mitLeseFristWarten(vorgang: Promise<unknown>, meldung: string): Promise<void> {
    const frist = Promise.withResolvers<never>();
    const zeitgeber = stelleWecker(() => {
      frist.reject(Object.assign(new Error(meldung), { frist: true }));
    }, zugriffFristMs());
    try {
      await Promise.race([vorgang, frist.promise]);
    } finally {
      loescheWecker(zeitgeber);
    }
  }

  return {
    lesefristMs: () => Math.ceil(zugriffFristMs() * LESEFRIST_ANTEIL),
    mitLeseFristWarten,
    anlegenAbwarten: (schreibreihe, callId) => mitLeseFristWarten(schreibreihe.abwarten(callId), "anruf: Lesefrist beim Anlegen abgelaufen"),
  };
}
