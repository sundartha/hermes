import { AsyncLocalStorage } from "node:async_hooks";
import { restfristMs } from "../begriffe/eingang.ts";
import { innerhalbFrist, jetztMs } from "../utils/eingang.ts";

const ABGELAUFEN = "Datenbankarbeit vor der Antwort: Frist abgelaufen";

const geltendesEnde = new AsyncLocalStorage<number | undefined>();

const fristfehler = (ursache?: unknown): Error => Object.assign(new Error(ABGELAUFEN, { cause: ursache }), { frist: true });

function restBis(endeMs: number): number {
  const restMs = restfristMs({ endeMs, jetztMs: jetztMs() });
  if (restMs === null) throw fristfehler();
  return restMs;
}

export async function bisZeitpunkt<Ergebnis>(endeMs: number, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  const restMs = restBis(endeMs);
  const lauf = geltendesEnde.run(endeMs, arbeit).catch((fehler: unknown) => {
    throw jetztMs() >= endeMs ? fristfehler(fehler) : fehler;
  });
  const rechtzeitig = await innerhalbFrist(
    lauf.then(() => true),
    restMs,
    () => undefined,
  );
  if (!rechtzeitig) throw fristfehler();
  return lauf;
}

export function ohneZeitpunkt<Ergebnis>(arbeit: () => Ergebnis): Ergebnis {
  return geltendesEnde.run(undefined, arbeit);
}

export function pruefeZeitpunkt(): void {
  const endeMs = geltendesEnde.getStore();
  if (endeMs !== undefined) restBis(endeMs);
}

export function geltendeFristMs<Standard extends number | undefined>(standardMs: Standard): number | Standard {
  const endeMs = geltendesEnde.getStore();
  return endeMs === undefined ? standardMs : restBis(endeMs);
}
