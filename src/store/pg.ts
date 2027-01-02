import { config } from "../config.ts";
import { fehlerText, startFrist } from "../utils/eingang.ts";
import { migrate } from "../db/migrate.ts";
import type { Skriptverbindung, Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { pruefeSystemLeserNichtGeerbt } from "../db/ueber-alle-kunden.ts";
import { mitZeitgrenze } from "./zeitgrenze.ts";

import { newId } from "./zustand/grundlagen.ts";

import {
  BOOTSTRAP_TENANT_ID,
  KYC_LEVEL,

  NUTZUNG_DB_FRIST_MS,
} from "../begriffe/eingang.ts";

import { macheNachLaufendenSchreibern } from "./nach-laufenden-schreibern.ts";
import { macheLesefrist } from "./lesefrist.ts";
import type { Skriptlaeufer } from "./pg-runner.ts";
import type { Schreibreihe } from "./schreibreihe.ts";
import type { Schreibvorgaenge } from "./schreibvorgaenge.ts";
import type { WacheRegister } from "./wache-register.ts";

import { macheKalenderSql } from "./kalender-sql.ts";

type Schemavorbereitung = (client: Skriptverbindung, tenantId: string) => Promise<void>;

interface Abhaengigkeiten {
  prepareSchema?: Schemavorbereitung;
  wache: WacheRegister;
  schreibvorgaenge: Schreibvorgaenge;
  schreibreihe: Schreibreihe;
}

interface Anrufbezug {
  tenantId: string;
  callId?: string | undefined;
}

type Arbeitsschritt = <Ergebnis>(bezug: Anrufbezug, arbeit: () => Promise<Ergebnis>) => Promise<Ergebnis>;

interface PgStore {
  init: (startRunner?: Skriptlaeufer) => Promise<void>;
  schreibvorgaengeAbwarten: Schreibvorgaenge["abwarten"];
  imArbeitsschritt: Arbeitsschritt;
  getCalendar: ReturnType<typeof macheKalenderSql>["liste"];
  newId: typeof newId;
  nachLaufendenSchreibern: ReturnType<typeof macheNachLaufendenSchreibern>;
}

export { BOOTSTRAP_TENANT_ID };
export { macheSchreibstand } from "./schreibstand.ts";
export { macheSpeicherSperre } from "./sperre.ts";

async function mitStartFrist<Ergebnis>(client: Verbindung, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
  const { anheben, zuruecksetzen } = startFrist();
  await client.query(anheben.text, anheben.params);
  try {
    return await arbeit();
  } finally {
    await client.query(zuruecksetzen.text, zuruecksetzen.params);
  }
}

export { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";

const { anlegenAbwarten, lesefristMs } = macheLesefrist(config.store);

export function makePgStore(
  runner: Skriptlaeufer,
  { prepareSchema = migrate, wache, schreibvorgaenge, schreibreihe }: Abhaengigkeiten,
): PgStore {
  async function init(startRunner: Skriptlaeufer = runner): Promise<void> {
    wache.leeren();
    await startRunner.withClient((client) => mitStartFrist(client, () => aufbauen(client, prepareSchema)));
  }

  return {
    init,
    schreibvorgaengeAbwarten: schreibvorgaenge.abwarten,
    imArbeitsschritt: macheArbeitsschritt({ runner, schreibreihe }),

    getCalendar: macheKalenderSql({ runner }).liste,

    newId,
    nachLaufendenSchreibern: macheNachLaufendenSchreibern({ schreibvorgaenge, wache }),
  };
}

function macheArbeitsschritt({ runner, schreibreihe }: { runner: Skriptlaeufer; schreibreihe: Schreibreihe }): Arbeitsschritt {
  const zuKunde = <Ergebnis>(tenantId: string, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> =>
    runner.withClient((client) => imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, () => arbeit()));

  async function zuAnruf<Ergebnis>({ tenantId, callId }: { tenantId: string; callId: string }, arbeit: () => Promise<Ergebnis>): Promise<Ergebnis> {
    try {
      await anlegenAbwarten(schreibreihe, callId);
      const imSchritt = (client: Verbindung): Promise<Ergebnis> => imMandantenArbeit(client, { tenantId, fristMs: lesefristMs() }, () => arbeit());
      return await mitZeitgrenze(runner, { arbeit: imSchritt, nurFrist: true });
    } catch (err) {
      console.error("[pg] Arbeitsschritt zu einem Anruf fehlgeschlagen:", fehlerText(err));
      throw err;
    }
  }

  return ({ tenantId, callId }, arbeit) => (callId === undefined ? zuKunde(tenantId, arbeit) : zuAnruf({ tenantId, callId }, arbeit));
}

async function betreiberAnmeldungEintragen(client: Verbindung): Promise<void> {
  const anmeldung = config.auth.ownerIdpSubject.trim();
  if (!anmeldung) return;
  await client.query(`UPDATE tenant SET idp_subject = $2 WHERE id = $1 AND COALESCE(idp_subject, '') = ''`, [
    BOOTSTRAP_TENANT_ID,
    anmeldung,
  ]);
}

async function aufbauen(client: Skriptverbindung, prepareSchema: Schemavorbereitung): Promise<void> {
  await prepareSchema(client, BOOTSTRAP_TENANT_ID);
  await pruefeSystemLeserNichtGeerbt(client);
  await betreiberAnmeldungEintragen(client);
  await client.query(`UPDATE tenant SET kyc_level = $2 WHERE id = $1 AND kyc_level IS NULL`, [
    BOOTSTRAP_TENANT_ID,
    KYC_LEVEL.ID_VERIFIED,
  ]);
}
