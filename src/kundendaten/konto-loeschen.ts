import { z } from "zod";

import { BOOTSTRAP_TENANT_ID, KUNDENZUSTAND, type KontoLoeschKandidat, type KontoLoeschStand } from "../begriffe/eingang.ts";
import { imMandantenArbeit, type leseVerbindung } from "../store/eingang.js";

type Laeufer = typeof leseVerbindung;

interface GeloeschteAnrufdaten {
  calls: number;
  transcriptSegments: number;
  actionItems: number;
  notifications: number;
}

export interface LoeschAbhaengigkeiten {
  lesend: Laeufer;
  nachLaufendenSchreibern: <Ergebnis>(tenantId: string, loeschen: () => Promise<Ergebnis>) => Promise<Ergebnis>;
  anrufeDesKundenLoeschen: (tenantId: string) => Promise<GeloeschteAnrufdaten>;
  privateNummerLoeschen: (tenantId: string) => Promise<number>;
}

interface KontoLoeschen {
  eraseTenantData: (tenantId: string) => Promise<GeloeschteAnrufdaten & { privateNumber: number }>;
  kontoLoeschKandidaten: () => Promise<KontoLoeschKandidat[]>;
  kontoLoeschStand: (tenantId: string) => Promise<KontoLoeschStand | null>;
  kontoLoeschen: (tenantId: string, suspendedAt: KontoLoeschKandidat["suspendedAt"]) => Promise<boolean>;
}

const KANDIDATEN = z.array(z.object({ id: z.string(), suspended_at: z.string() }));
const STAND = z.array(
  z.object({
    suspended_at: z.string(),
    stripe_customer_id: z.string().nullable(),
    stripe_subscription_id: z.string().nullable(),
    idp_subject: z.string().nullable(),
  }),
);
const KONTEN = z.array(z.object({ sub: z.string() }));

const TABELLEN_OHNE_FREMDSCHLUESSEL = ["leitungsplatz", "anruf_frist"];

const BEDINGUNG = `t.id <> '${BOOTSTRAP_TENANT_ID}' AND t.abo_zustand = '${KUNDENZUSTAND.BEENDET}' AND t.suspended_at IS NOT NULL AND t.number_release_pending IS NOT TRUE`;
const FREIGEGEBEN = `NOT EXISTS (SELECT 1 FROM number n WHERE n.tenant_id = t.id AND n.status <> 'released')
  AND NOT EXISTS (SELECT 1 FROM provisioning_job j WHERE j.tenant_id = t.id AND j.status = 'queued')
  AND NOT EXISTS (SELECT 1 FROM leitung_auflegen a WHERE a.tenant_id = t.id)`;

const KANDIDATEN_SQL = `SELECT t.id, t.suspended_at FROM tenant t WHERE ${BEDINGUNG} ORDER BY t.id`;
const STAND_SQL = `SELECT t.suspended_at, t.stripe_customer_id, t.stripe_subscription_id, t.idp_subject FROM tenant t
  WHERE t.id = $1 AND ${BEDINGUNG} AND ${FREIGEGEBEN}`;
const SPERREN_SQL = `SELECT t.id FROM tenant t WHERE t.id = $1 AND ${BEDINGUNG} AND ${FREIGEGEBEN} AND t.suspended_at = $2 FOR UPDATE`;
const KONTEN_SQL = `SELECT sub FROM account WHERE tenant_id = $1 ORDER BY sub`;
const IDP_FREI_SQL = `SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM account WHERE sub = $2 AND tenant_id <> $1)
  AND NOT EXISTS (SELECT 1 FROM tenant WHERE idp_subject = $2 AND id <> $1)`;

export function macheKontoLoeschen({ lesend, nachLaufendenSchreibern, anrufeDesKundenLoeschen, privateNummerLoeschen }: LoeschAbhaengigkeiten): KontoLoeschen {
  return {
    eraseTenantData: (tenantId) =>
      nachLaufendenSchreibern(tenantId, async () => {
        const privateNumber = await privateNummerLoeschen(tenantId);
        return { ...(await anrufeDesKundenLoeschen(tenantId)), privateNumber };
      }),

    async kontoLoeschKandidaten() {
      const { rows } = await lesend.withClient((client) => client.query(KANDIDATEN_SQL));
      return KANDIDATEN.parse(rows).map((zeile) => ({ id: zeile.id, suspendedAt: zeile.suspended_at }));
    },

    kontoLoeschStand: (tenantId) =>
      lesend.withClient((client) =>
        imMandantenArbeit(client, { tenantId }, async () => {
          const zeile = STAND.parse((await client.query(STAND_SQL, [tenantId])).rows)[0];
          if (!zeile) return null;
          const kennungen = new Set(KONTEN.parse((await client.query(KONTEN_SQL, [tenantId])).rows).map((konto) => konto.sub));
          const idp = zeile.idp_subject;
          if (idp && !kennungen.has(idp) && (await client.query(IDP_FREI_SQL, [tenantId, idp])).rows.length > 0) kennungen.add(idp);
          return {
            suspendedAt: zeile.suspended_at,
            stripeCustomerId: zeile.stripe_customer_id,
            stripeSubscriptionId: zeile.stripe_subscription_id,
            workosKennungen: [...kennungen],
          };
        }),
      ),

    kontoLoeschen: (tenantId, suspendedAt) =>
      nachLaufendenSchreibern(tenantId, () =>
        lesend.withClient((client) =>
          imMandantenArbeit(client, { tenantId }, async () => {
            if ((await client.query(SPERREN_SQL, [tenantId, suspendedAt])).rows.length === 0) return false;
            for (const tabelle of TABELLEN_OHNE_FREMDSCHLUESSEL) await client.query(`DELETE FROM ${tabelle} WHERE tenant_id = $1`, [tenantId]);
            await client.query(`DELETE FROM profile WHERE tenant_id = $1`, [tenantId]);
            await client.query(`DELETE FROM tenant WHERE id = $1`, [tenantId]);
            return true;
          }),
        ),
      ),
  };
}
