import { randomUUID } from "node:crypto";
import { on } from "node:events";

const ANTWORT_FRIST_MS = 120_000;

export async function frageKind(child, auftrag) {
  const id = randomUUID();
  const antworten = on(child, "message", { signal: AbortSignal.timeout(ANTWORT_FRIST_MS) });
  child.send({ id, ...auftrag });
  for await (const [antwort] of antworten) {
    if (antwort.id !== id) continue;
    if (antwort.fehler) throw new Error(antwort.fehler);
    return antwort.ergebnis;
  }
}

export const uhrDesKindes = (child) =>
  Object.freeze({
    anhalten: () => frageKind(child, { art: "uhrAnhalten" }),
    vorstellen: (ms) => frageKind(child, { art: "uhrVorstellen", ms }),
    stellen: (zeitpunkt) => frageKind(child, { art: "uhrStellen", zeitpunkt }),
  });
