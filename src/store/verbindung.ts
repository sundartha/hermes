import type { Verbindung, Verwerfen } from "../db/arbeitsschritt.ts";
import type { Runner } from "./schreibvorgaenge.ts";

export type Laeufer = Runner<[client: Verbindung, verwerfen: Verwerfen]>;

export function macheLaufendeVerbindung(offene: () => Laeufer): Laeufer {
  return { withClient: (arbeit) => offene().withClient(arbeit) };
}
