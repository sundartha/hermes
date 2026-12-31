import { z } from "zod";

import { imMandantenArbeit, type leseVerbindung } from "../store/eingang.js";
import type { Texte } from "./uebersetzungs-modell.ts";

type Laeufer = typeof leseVerbindung;

interface UebersetzungOrt {
  tenantId: string;
  callId: string;
  sprache: string;
}

interface UebersetzungAblage {
  lesen: (orte: { tenantId: string; callIds: string[]; sprache: string }) => Promise<Map<string, Texte>>;
  ablegen: (ort: UebersetzungOrt, texte: Texte) => Promise<Texte>;
}

interface Zeile {
  call_id: string;
  texte: Texte;
}

const ZEILEN: z.ZodType<Zeile[]> = z.array(z.object({ call_id: z.string(), texte: z.record(z.string()) }));

const LESEN_SQL = `SELECT call_id, texte FROM zusammenfassung_uebersetzt
  WHERE call_id = ANY($1::text[]) AND sprache = $2 AND tenant_id = $3 AND texte IS NOT NULL`;
const ABLEGEN_SQL = `INSERT INTO zusammenfassung_uebersetzt AS alt (call_id, sprache, tenant_id, texte) VALUES ($1, $2, $3, $4::jsonb)
  ON CONFLICT (call_id, sprache) DO UPDATE SET texte = EXCLUDED.texte || COALESCE(alt.texte, '{}'::jsonb)
  WHERE alt.tenant_id = EXCLUDED.tenant_id
  RETURNING call_id, texte`;

export function macheErgebnisUebersetzt({ lesend, schreibend }: { lesend: Laeufer; schreibend: Laeufer }): UebersetzungAblage {
  return {
    lesen: async ({ tenantId, callIds, sprache }) => {
      const { rows } = await lesend.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, () => client.query(LESEN_SQL, [callIds, sprache, tenantId])),
      );
      return new Map(ZEILEN.parse(rows).map(({ call_id: callId, texte }) => [callId, texte]));
    },
    ablegen: async ({ tenantId, callId, sprache }, texte) => {
      const werte = [callId, sprache, tenantId, JSON.stringify(texte)];
      const { rows } = await schreibend.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, () => client.query(ABLEGEN_SQL, werte)),
      );
      return ZEILEN.parse(rows)[0]?.texte ?? texte;
    },
  };
}
