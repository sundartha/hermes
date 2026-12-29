import type { Verwerfen } from "../db/im-mandanten-arbeit.ts";
import { innerhalbVerbindungsfrist } from "../db/verbindungsfrist.ts";

export const FRIST_ABGELAUFEN = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";
const SCHREIBFRIST_MS = 120_000;

export const innerhalbSchreibfrist = <T>(lauf: Promise<T>, verwerfen?: Verwerfen): Promise<T> =>
  innerhalbVerbindungsfrist(lauf, { fristMs: SCHREIBFRIST_MS, meldung: FRIST_ABGELAUFEN, verwerfen });
