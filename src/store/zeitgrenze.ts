import { geltendeFristMs, pruefeZeitpunkt } from "../db/antwortfrist.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { inEigenerTransaktion } from "../db/im-mandanten-arbeit.ts";
import { imHintergrund, loescheWecker, stelleEchtenWecker } from "../utils/eingang.ts";
import type { macheLaufendeVerbindung } from "./verbindung.ts";

const FRIST_SQLSTATES: ReadonlySet<unknown> = new Set(["57014", "55P03"]);
const GRUND = "Die Annahme muss vor der Antwort gespeichert sein, eine doppelte rollt zurueck";

type Laeufer = ReturnType<typeof macheLaufendeVerbindung>;

interface Frist {
  abgelaufen: boolean;
  ms: number;
}

interface Transaktion<Ergebnis> {
  arbeit: (client: Verbindung) => Promise<Ergebnis>;
  speichern?: (ergebnis: Ergebnis) => boolean;
  nurFrist?: boolean;
}

async function zugriffFristMs(): Promise<number> {
  const { config } = await import("../config.ts");
  const { webhookZustellungZugriffFristMs } = config.store;
  return geltendeFristMs(webhookZustellungZugriffFristMs);
}

const fristFehler = (): Error => Object.assign(new Error("webhook_zustellung: Zugriffsfrist abgelaufen"), { frist: true });

async function inTransaktion<Ergebnis>(
  client: Verbindung,
  { frist, arbeit, speichern, nurFrist = false }: Transaktion<Ergebnis> & { frist: Frist },
): Promise<Ergebnis> {
  const pruefeFrist = (): void => {
    if (frist.abgelaufen) throw fristFehler();
    pruefeZeitpunkt();
  };
  const anweisung: Verbindung = {
    ...client,
    query: async (text, params) => {
      pruefeFrist();
      return client.query(text, params);
    },
  };
  pruefeFrist();
  if (nurFrist) return arbeit(anweisung);
  return inEigenerTransaktion(client, { grund: GRUND, fristMs: frist.ms, speichern }, async () => {
    const ergebnis = await arbeit(anweisung);
    pruefeFrist();
    return ergebnis;
  });
}

export async function mitZeitgrenze<Ergebnis>(
  runner: Laeufer,
  transaktion: Transaktion<Ergebnis>,
  beiSpaeterBestaetigung: (ergebnis: Ergebnis) => void = () => undefined,
): Promise<Ergebnis> {
  const frist: Frist = { abgelaufen: false, ms: await zugriffFristMs() };
  const ablauf = Promise.withResolvers<never>();
  const zeitgeber = stelleEchtenWecker(() => {
    frist.abgelaufen = true;
    ablauf.reject(fristFehler());
  }, frist.ms);
  try {
    const zugriff = runner.withClient((client) => inTransaktion(client, { frist, ...transaktion }));
    imHintergrund(
      () =>
        zugriff.then(
          (ergebnis) => {
            if (frist.abgelaufen) beiSpaeterBestaetigung(ergebnis);
          },
          () => undefined,
        ),
      () => undefined,
    );
    return await Promise.race([zugriff, ablauf.promise]);
  } catch (err) {
    if (err instanceof Error && "code" in err && FRIST_SQLSTATES.has(err.code)) Object.assign(err, { frist: true });
    throw err;
  } finally {
    loescheWecker(zeitgeber);
  }
}
