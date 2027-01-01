import { innerhalbVerbindungsfrist } from "../store/eingang.js";

type Verwerfen = Parameters<typeof innerhalbVerbindungsfrist>[1]["verwerfen"];

const FRIST_ABGELAUFEN = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";
const SCHREIBFRIST_MS = 120_000;

export const innerhalbSchreibfrist = <T>(lauf: Promise<T>, verwerfen: Verwerfen): Promise<T> =>
  innerhalbVerbindungsfrist(lauf, { fristMs: SCHREIBFRIST_MS, meldung: FRIST_ABGELAUFEN, verwerfen });
