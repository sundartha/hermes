import { z } from "zod";

import { ANRUF_AKTIV } from "../begriffe/eingang.ts";
import { angehalteneZeit, fehlerText } from "../utils/eingang.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { holeFaellige, type FaelligeFrist, type Fristanfrage, type Laeufer } from "./fristen-sql.ts";
import { imMandanten } from "./im-mandanten.ts";

interface Vorspannfrist {
  tenantId: string;
  callId: string;
  frist: string;
}

type FaelligeVorspannfrist = FaelligeFrist & { frist: string };

interface VorspannFristenSpeicher {
  setze: (frist: Vorspannfrist & { faelligAt: string }) => Promise<void>;
  leere: (frist: Vorspannfrist) => Promise<unknown>;
  faellige: (anfrage: Omit<Fristanfrage, "art">) => Promise<FaelligeVorspannfrist[]>;
}

export interface Fristeneintraege {
  faelligeFristen: (anfrage: Fristanfrage) => Promise<(FaelligeFrist | FaelligeVorspannfrist)[]>;
  setzeVorspannFrist: VorspannFristenSpeicher["setze"];
  leereVorspannFrist: VorspannFristenSpeicher["leere"];
}

const ANRUFZEILEN = z.array(z.object({ status: z.string(), instanz: z.string().nullable() }));

const FEHLER = "[vorspann-fristen] faellige Fristen lesen fehlgeschlagen:";
const ARTEN = Object.freeze(["klingel", "wiedergabe", "elBein"]);

const ANRUF_SPERREN_SQL = "SELECT status, instanz FROM call WHERE tenant_id = $1 AND id = $2 FOR SHARE";
const SETZEN_SQL = `WITH v AS (
  SELECT call_id, tenant_id FROM vorspann_zustand WHERE tenant_id = $1 AND call_id = $2 FOR UPDATE)
INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um, instanz)
SELECT call_id, $3, tenant_id, $4::timestamptz, $5 FROM v
ON CONFLICT (call_id, art) DO UPDATE SET faellig_um = EXCLUDED.faellig_um, versuche = 0, tenant_id = EXCLUDED.tenant_id, instanz = EXCLUDED.instanz`;
const LEEREN_SQL = `DELETE FROM anruf_frist f USING vorspann_zustand v
WHERE v.tenant_id = $1 AND v.call_id = $2 AND f.call_id = v.call_id AND f.tenant_id = v.tenant_id AND f.art = $3`;

export function macheVorspannFristenSql({ runner, schreiber }: { runner: Laeufer; schreiber: Laeufer }): VorspannFristenSpeicher {
  return {
    setze: ({ tenantId, callId, frist, faelligAt }) =>
      schreiber.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, async () => {
          const [anruf] = ANRUFZEILEN.parse((await client.query(ANRUF_SPERREN_SQL, [tenantId, callId])).rows);
          if (anruf && anruf.status !== ANRUF_AKTIV) return;
          await client.query(SETZEN_SQL, [tenantId, callId, frist, faelligAt, anruf?.instanz ?? null]);
        }),
      ),
    leere: ({ tenantId, callId, frist }) =>
      schreiber.withClient((client) => imMandanten(client, tenantId, [LEEREN_SQL, [tenantId, callId, frist]])),
    faellige: async ({ limitJeMandant, leaseMs }) => {
      try {
        const jetzt = angehalteneZeit();
        const gefunden = await holeFaellige(runner, { arten: ARTEN, limitJeMandant, leaseMs, jetzt });
        return gefunden.map(({ art, ...treffer }) => ({ ...treffer, frist: art }));
      } catch (fehler) {
        console.error(FEHLER, fehlerText(fehler));
        throw fehler;
      }
    },
  };
}

export const fristenEintraege = ({ vorspann, uebrige }: { vorspann: VorspannFristenSpeicher; uebrige: (anfrage: Fristanfrage) => Promise<FaelligeFrist[]> }): Fristeneintraege => ({
  faelligeFristen: (anfrage) => (anfrage.art === "vorspann" ? vorspann.faellige(anfrage) : uebrige(anfrage)),
  setzeVorspannFrist: vorspann.setze,
  leereVorspannFrist: vorspann.leere,
});
