import { BOOTSTRAP_TENANT_ID } from "../begriffe/eingang.ts";
import type { Skriptverbindung, Verbindung } from "../db/arbeitsschritt.ts";
import { betreiberEintragen, migrate } from "../db/migrate.ts";
import { pruefeSystemLeserNichtGeerbt } from "../db/ueber-alle-kunden.ts";
import { startFrist } from "../utils/eingang.ts";
import { macheArbeitsschritt, type Arbeitsschritt } from "./arbeitsschritt-zum-kunden.ts";
import type { macheLesefrist } from "./lesefrist.ts";
import { macheNachLaufendenSchreibern } from "./nach-laufenden-schreibern.ts";
import type { Skriptlaeufer } from "./pg-runner.ts";
import type { macheSchreibstand } from "./schreibstand.ts";
import type { Schreibvorgaenge } from "./schreibvorgaenge.ts";

interface Abhaengigkeiten {
  schreibstand: ReturnType<typeof macheSchreibstand>;
  config: {
    auth: { ownerIdpSubject: string };
    store: Parameters<typeof macheLesefrist>[0];
  };
  prepareSchema?: (client: Skriptverbindung, tenantId: string) => Promise<void>;
}

export interface Speicher {
  init: (startRunner?: Skriptlaeufer) => Promise<void>;
  schreibvorgaengeAbwarten: Schreibvorgaenge["abwarten"];
  imArbeitsschritt: Arbeitsschritt;
  nachLaufendenSchreibern: ReturnType<typeof macheNachLaufendenSchreibern>;
}

async function mitStartFrist<Ergebnis>(client: Verbindung, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  const { anheben, zuruecksetzen } = startFrist();
  await client.query(anheben.text, anheben.params);
  try {
    return await arbeit();
  } finally {
    await client.query(zuruecksetzen.text, zuruecksetzen.params);
  }
}

export function macheSpeicher(runner: Skriptlaeufer, { schreibstand, config, prepareSchema = migrate }: Abhaengigkeiten): Speicher {
  const { schreibvorgaenge, schreibreihe, wache } = schreibstand;

  async function aufbauen(client: Skriptverbindung): Promise<void> {
    await prepareSchema(client, BOOTSTRAP_TENANT_ID);
    await pruefeSystemLeserNichtGeerbt(client);
    await betreiberEintragen(client, config.auth.ownerIdpSubject);
  }

  return {
    async init(startRunner = runner) {
      wache.leeren();
      await startRunner.withClient((client) => mitStartFrist(client, () => aufbauen(client)));
    },
    schreibvorgaengeAbwarten: schreibvorgaenge.abwarten,
    imArbeitsschritt: macheArbeitsschritt({ runner, schreibreihe, einstellungen: config.store }),
    nachLaufendenSchreibern: macheNachLaufendenSchreibern({ schreibvorgaenge, wache }),
  };
}
