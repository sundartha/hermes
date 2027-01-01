import { z } from "zod";

import type { Verbindung } from "../db/arbeitsschritt.ts";
import { inEigenerTransaktion, inTransaktion, kundeFestlegen } from "../db/im-mandanten-arbeit.ts";
import { LEITUNGSPLATZ_DB_FRIST_MS } from "../begriffe/eingang.ts";
import { sha256Hex } from "../utils/eingang.ts";

interface Laeufer {
  withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

interface Nummernpaar {
  von: string | null;
  an: string | null;
}

interface Leitungsmeldung {
  leitung: string;
  von?: string | undefined;
  an?: string | undefined;
  gemeldetUm?: string | undefined;
}

export interface AnrufstartMarker {
  setze: (marker: { callId: string; tenantId: string; jetztIso: string }) => Promise<boolean>;
  lies: (callId: string) => Promise<string | null>;
  vermerkeAuftrag: (auftrag: Nummernpaar & { callId: string; tenantId: string; inhaltVonIso: string; jetztIso: string }) => Promise<boolean>;
  nimmAusZuordnung: (callId: string) => Promise<void>;
  ordneLeitungZu: (meldung: Leitungsmeldung) => Promise<{ callId: string | null; beauftragtUm: string | null }>;
}

const VERSUCHE = z.array(z.object({ versucht_at: z.coerce.date() }));
const ZUORDNUNGEN = z.array(z.object({ call_id: z.string(), tenant_id: z.string() }));
const BEGONNENE = z.array(z.object({ started_at: z.string() }));

type Zugeordnet = z.infer<typeof ZUORDNUNGEN>[number] & { started_at?: string | undefined };

const SETZEN_SQL = `INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at) VALUES ($1, $2, $3)
  ON CONFLICT (call_id) DO NOTHING`;
const LESEN_SQL = `SELECT versucht_at FROM anrufstart_marker WHERE call_id = $1`;
const AUFTRAG_SQL = `INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at, nummern_hash) VALUES ($1, $2, $3, $4)
  ON CONFLICT (call_id) DO UPDATE SET nummern_hash = EXCLUDED.nummern_hash WHERE anrufstart_marker.nummern_hash IS NULL`;
const INHALT_STEHT_SQL = `UPDATE call SET el_bound_at = COALESCE(el_bound_at, $3) WHERE tenant_id = $1 AND id = $2 AND status = 'active'`;
const GRUND_AUFTRAG = "Ist der Anruf schon beendet, wird der Vermerk zurückgenommen";

const LEITUNG_SUCHEN_SQL = `SELECT call_id, tenant_id FROM anrufstart_marker WHERE leitung = $1`;
const ERLAUBTE_UHRABWEICHUNG = "5 seconds";
const NUMMERNPAAR_SPERRE = 9974;
const NUMMERNPAAR_SPERREN_SQL = `SELECT pg_advisory_xact_lock($1, hashtext($2))`;
const NEUESTEN_OHNE_LEITUNG_BELEGEN_SQL = `UPDATE anrufstart_marker SET leitung = $1 WHERE call_id = (
    SELECT call_id FROM anrufstart_marker WHERE nummern_hash = $2 AND leitung IS NULL
      AND ($3::timestamptz IS NULL OR versucht_at <= $3::timestamptz + interval '${ERLAUBTE_UHRABWEICHUNG}')
    ORDER BY versucht_at DESC LIMIT 1)
  RETURNING call_id, tenant_id`;
const LEITUNG_AM_ANRUF_SQL = `UPDATE call SET call_control_id = $3 WHERE tenant_id = $1 AND id = $2 AND call_control_id IS NULL
  RETURNING started_at`;

const AUS_ZUORDNUNG_NEHMEN_SQL = `UPDATE anrufstart_marker SET nummern_hash = '' WHERE call_id = $1`;

const nummernHash = ({ von, an }: Nummernpaar) => sha256Hex(`${String(von)}|${String(an)}`);

async function belegeNeuesten(
  client: Verbindung,
  { leitung, von, an, gemeldetUm }: Leitungsmeldung & { von: string; an: string },
): Promise<Zugeordnet | null> {
  const paar = nummernHash({ von, an });
  await client.query(NUMMERNPAAR_SPERREN_SQL, [NUMMERNPAAR_SPERRE, paar]);
  const [inzwischen] = ZUORDNUNGEN.parse((await client.query(LEITUNG_SUCHEN_SQL, [leitung])).rows);
  if (inzwischen) return inzwischen;
  const [belegt] = ZUORDNUNGEN.parse((await client.query(NEUESTEN_OHNE_LEITUNG_BELEGEN_SQL, [leitung, paar, gemeldetUm ?? null])).rows);
  if (!belegt) return null;
  await kundeFestlegen(client, belegt.tenant_id);
  const [anruf] = BEGONNENE.parse((await client.query(LEITUNG_AM_ANRUF_SQL, [belegt.tenant_id, belegt.call_id, leitung])).rows);
  return { ...belegt, started_at: anruf?.started_at };
}

export function makePostgresAnrufstartMarker(runner: Laeufer): AnrufstartMarker {
  const inSchritt = <T>(arbeit: (client: Verbindung) => Promise<T>) =>
    runner.withClient((client) => inTransaktion(client, { fristMs: LEITUNGSPLATZ_DB_FRIST_MS }, () => arbeit(client)));

  return {
    async setze({ callId, tenantId, jetztIso }) {
      const { rowCount } = await runner.withClient((client) => client.query(SETZEN_SQL, [callId, tenantId, jetztIso]));
      return rowCount === 1;
    },
    async lies(callId) {
      const { rows } = await runner.withClient((client) => client.query(LESEN_SQL, [callId]));
      const [versuch] = VERSUCHE.parse(rows);
      return versuch ? versuch.versucht_at.toISOString() : null;
    },
    vermerkeAuftrag: ({ callId, tenantId, von, an, inhaltVonIso, jetztIso }) =>
      runner.withClient((client) =>
        inEigenerTransaktion(client, { grund: GRUND_AUFTRAG, fristMs: LEITUNGSPLATZ_DB_FRIST_MS, speichern: (vermerkt) => vermerkt }, async () => {
          await kundeFestlegen(client, tenantId);
          const auftrag = await client.query(AUFTRAG_SQL, [callId, tenantId, jetztIso, nummernHash({ von, an })]);
          if (auftrag.rowCount !== 1) return false;
          const laufend = await client.query(INHALT_STEHT_SQL, [tenantId, callId, inhaltVonIso]);
          return laufend.rowCount === 1;
        }),
      ),
    async nimmAusZuordnung(callId) {
      await runner.withClient((client) => client.query(AUS_ZUORDNUNG_NEHMEN_SQL, [callId]));
    },
    ordneLeitungZu: ({ leitung, von, an, gemeldetUm }) =>
      inSchritt(async (client) => {
        const [bekannt] = ZUORDNUNGEN.parse((await client.query(LEITUNG_SUCHEN_SQL, [leitung])).rows);
        const zeile: Zugeordnet | null = bekannt ?? (von && an ? await belegeNeuesten(client, { leitung, von, an, gemeldetUm }) : null);
        return { callId: zeile?.call_id ?? null, beauftragtUm: zeile?.started_at ? new Date(zeile.started_at).toISOString() : null };
      }),
  };
}
