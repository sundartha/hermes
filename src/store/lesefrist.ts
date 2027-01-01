import { config } from "../config.ts";
import { geltendeFristMs } from "../db/antwortfrist.ts";
import { loescheWecker, stelleWecker } from "../utils/eingang.ts";
import type { Schreibreihe } from "./schreibreihe.ts";

const LESEFRIST_ANTEIL = 0.8;

const zugriffFristMs = (): number => geltendeFristMs(config.store.webhookZustellungZugriffFristMs);

export const lesefristMs = (): number => Math.ceil(zugriffFristMs() * LESEFRIST_ANTEIL);

export async function mitLeseFristWarten(vorgang: Promise<unknown>, meldung: string): Promise<void> {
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

export const anlegenAbwarten = (schreibreihe: Pick<Schreibreihe, "abwarten">, callId: string): Promise<void> =>
  mitLeseFristWarten(schreibreihe.abwarten(callId), "anruf: Lesefrist beim Anlegen abgelaufen");
