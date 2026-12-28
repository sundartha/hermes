import { innerhalbFrist } from "../utils/eingang.ts";
import type { Verwerfen } from "./im-mandanten-arbeit.ts";

interface Verbindungsfrist {
  fristMs: number;
  meldung: string;
  verwerfen?: Verwerfen | undefined;
}

export async function innerhalbVerbindungsfrist<T>(lauf: Promise<T>, { fristMs, meldung, verwerfen }: Verbindungsfrist): Promise<T> {
  const abgelaufen = new Error(meldung);
  const rechtzeitig = await innerhalbFrist(
    lauf.then(() => true),
    fristMs,
    () => verwerfen?.(abgelaufen),
  );
  if (!rechtzeitig) throw abgelaufen;
  return lauf;
}
