import type { Schreibvorgaenge } from "./schreibvorgaenge.ts";
import type { WacheRegister } from "./wache-register.ts";

interface Abhaengigkeiten {
  schreibvorgaenge: Pick<Schreibvorgaenge, "merke" | "momentaufnahme">;
  wache: Pick<WacheRegister, "mandantVon" | "kennungenVon" | "austragen">;
}

export function macheNachLaufendenSchreibern({ schreibvorgaenge, wache }: Abhaengigkeiten) {
  return <Ergebnis>(tenantId: string, loeschen: () => Promise<Ergebnis>): Promise<Ergebnis> => {
    const vorher = schreibvorgaenge.momentaufnahme((callId) => {
      const mandant = callId === undefined ? undefined : wache.mandantVon(callId);
      return mandant === undefined || mandant === tenantId;
    });
    const loeschenUndAustragen = async (): Promise<Ergebnis> => {
      const ergebnis = await loeschen();
      if (ergebnis !== false) for (const callId of wache.kennungenVon(tenantId)) wache.austragen(callId);
      return ergebnis;
    };
    return schreibvorgaenge.merke(vorher.then(loeschenUndAustragen));
  };
}
