import { innerhalbFrist } from "./einstellungen-sql.js";

export const FRIST_ABGELAUFEN = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";
const SCHREIBFRIST_MS = 120_000;

export type Verwerfen = (fehler: Error) => void;

export async function innerhalbSchreibfrist<T>(lauf: Promise<T>, verwerfen?: Verwerfen): Promise<T> {
  const abgelaufen = new Error(FRIST_ABGELAUFEN);
  const rechtzeitig: unknown = await innerhalbFrist(
    lauf.then(() => true),
    SCHREIBFRIST_MS,
    () => verwerfen?.(abgelaufen),
  );
  if (!rechtzeitig) throw abgelaufen;
  return lauf;
}
