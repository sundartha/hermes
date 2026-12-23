import { POOL_GRENZEN } from "../utils/pg-pool.ts";
import { innerhalbFrist } from "./einstellungen-sql.js";

export const FRIST_ABGELAUFEN = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";

export type Verwerfen = (fehler: Error) => void;

export async function innerhalbSchreibfrist<T>(lauf: Promise<T>, verwerfen?: Verwerfen): Promise<T> {
  const abgelaufen = new Error(FRIST_ABGELAUFEN);
  const rechtzeitig: unknown = await innerhalbFrist(
    lauf.then(() => true),
    POOL_GRENZEN.flushStatementTimeoutMs,
    () => verwerfen?.(abgelaufen),
  );
  if (!rechtzeitig) throw abgelaufen;
  return lauf;
}
