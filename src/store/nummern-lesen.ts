import { z } from "zod";

import { geltendeFristMs } from "../db/antwortfrist.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import {
  EINSTELLUNGEN_NACHLADEN_FRIST_MS,
  NUMBER_STATUS,
  type BekannteNummer,
  type GespeicherteNummer,
  type Nummernauftrag,
} from "../begriffe/eingang.ts";
import { fehlerText, innerhalbFrist, POOL_GRENZEN } from "../utils/eingang.ts";
import { AUFTRAG_SPALTEN, alsAuftrag, offeneLesen, type Laeufer, type OffenerAuftrag } from "./offene-auftraege-sql.ts";
import { findActiveNumber } from "./views.ts";

const NACHLADEN_FEHLER = "[pg] nummer nachladen fehlgeschlagen:";
const NACHLADEN_FRIST_ABGELAUFEN = "Frist abgelaufen";
const KUNDE_ZUR_NUMMER_SQL = `SELECT tenant_id FROM number WHERE e164 = $1`;
const NUMMER_LESEN_SQL = `SELECT * FROM number WHERE tenant_id = $1 AND e164 = $2 AND status = '${NUMBER_STATUS.ACTIVE}' ORDER BY id`;
const ALLE_NUMMERN_SQL = `SELECT * FROM number WHERE tenant_id = $1 ORDER BY created_at, id`;
const ALLE_AUFTRAEGE_SQL = `SELECT ${AUFTRAG_SPALTEN} FROM provisioning_job WHERE tenant_id = $1 ORDER BY created_at, id`;
const BEKANNTE_SQL = `SELECT id, status, provider_number_id, e164 FROM nummern_aller_mandanten() WHERE status <> $1`;
const AKTIVE_VORHANDEN_SQL = `SELECT EXISTS (SELECT 1 FROM nummern_aller_mandanten() WHERE status = '${NUMBER_STATUS.ACTIVE}') AS vorhanden`;
const ALLE_AKTIV_SQL = `SELECT * FROM nummern_aller_mandanten() WHERE ($1::text IS NULL OR status = $1::text) ORDER BY created_at, id`;
const BINDUNGEN_SQL = `SELECT provider_number_id, e164 FROM platform_number_use WHERE released_at IS NULL`;

const ZEITPUNKT = z.union([z.date().transform((zeit) => zeit.toISOString()), z.string()]);
const NUMMER = z.object({
  id: z.string(),
  tenant_id: z.string(),
  e164: z.string().nullable(),
  status: z.string(),
  provider: z.string().nullable(),
  country: z.string().nullable(),
  provider_number_id: z.string().nullable(),
  provider_agent_phone_number_id: z.string().nullable(),
  monthly_cost_cents: z.number().nullable(),
  el_inbound_trunk_belegt_at: ZEITPUNKT.nullable(),
  el_inbound_trunk_zugang_fp: z.string().nullable(),
  kauf_aufgegeben_at: ZEITPUNKT.nullable(),
});
export const AUFTRAG_ZEILE = z.object({
  id: z.string(),
  tenant_id: z.string(),
  number_id: z.string(),
  kind: z.string(),
  status: z.string(),
  idempotency_key: z.string(),
  attempts: z.number(),
  last_error: z.string().nullable(),
  created_at: z.union([z.date(), z.string()]),
  instanz: z.string().nullable(),
});
const KUNDEN = z.array(NUMMER.pick({ tenant_id: true }));
const BEKANNTE = z.array(NUMMER.pick({ id: true, status: true, provider_number_id: true, e164: true }));
const BINDUNGEN = z.array(NUMMER.pick({ provider_number_id: true, e164: true }));
const VORHANDEN = z.tuple([z.object({ vorhanden: z.boolean() })]);

interface Abhaengigkeiten {
  runner: Laeufer;
  fristMs?: number | undefined;
}

interface NurUnter {
  mandant: string;
}

interface Nummernbild {
  numbers: GespeicherteNummer[];
  provisioningJobs: Nummernauftrag[];
}

export interface NummernLesen {
  nummerZurRufnummer: (e164: string, nurUnter?: NurUnter) => Promise<GespeicherteNummer | null>;
  aktiveNummerVon: (tenantId: string) => Promise<GespeicherteNummer | null>;
  nummernbildVon: (tenantId: string) => Promise<Nummernbild>;
  bekannte: () => Promise<BekannteNummer[]>;
  aktiveNummerVorhanden: () => Promise<boolean>;
  alleNummern: (auswahl?: { status?: string | undefined }) => Promise<GespeicherteNummer[]>;
  offene: () => Promise<OffenerAuftrag[]>;
}

export function zeileZuNummer(gelesen: unknown): GespeicherteNummer {
  const zeile = NUMMER.parse(gelesen);
  const { el_inbound_trunk_belegt_at: belegtAt, kauf_aufgegeben_at: aufgegebenAt, monthly_cost_cents: monatsmiete } = zeile;
  return {
    id: zeile.id,
    e164: zeile.e164,
    tenantId: zeile.tenant_id,
    provider: zeile.provider,
    status: zeile.status,
    providerNumberId: zeile.provider_number_id,
    country: zeile.country,
    providerAgentPhoneNumberId: zeile.provider_agent_phone_number_id,
    ...(belegtAt !== null && { elInboundTrunkBelegtAt: belegtAt, elInboundTrunkZugangFp: zeile.el_inbound_trunk_zugang_fp }),
    ...(aufgegebenAt !== null && { kaufAufgegebenAt: aufgegebenAt }),
    ...(monatsmiete !== null && { monthlyCostCents: monatsmiete }),
  };
}

async function kundeZurNummer(runner: Laeufer, e164: string, fristMs: number): Promise<string | undefined> {
  const [zeile] = KUNDEN.parse(await liesUeberAlleKunden(runner, KUNDE_ZUR_NUMMER_SQL, { werte: [e164], fristMs }));
  return zeile?.tenant_id;
}

function macheNachladen({ runner, fristMs }: Abhaengigkeiten & { fristMs: number }): NummernLesen["nummerZurRufnummer"] {
  const lesen: NummernLesen["nummerZurRufnummer"] = async (e164, nurUnter) => {
    const tenantId = nurUnter ? nurUnter.mandant : await kundeZurNummer(runner, e164, fristMs);
    if (!tenantId) return null;
    const { rows } = await runner.withClient((client) =>
      imMandantenArbeit(client, { tenantId, fristMs }, () => client.query(NUMMER_LESEN_SQL, [tenantId, e164])),
    );
    return rows.length > 0 ? zeileZuNummer(rows[0]) : null;
  };
  return async (e164, nurUnter) => {
    try {
      const wartezeitMs = geltendeFristMs(fristMs);
      const nummer = await innerhalbFrist(lesen(e164, nurUnter), wartezeitMs, () => undefined);
      if (nummer === false) throw Object.assign(new Error(NACHLADEN_FRIST_ABGELAUFEN), { frist: true });
      return nummer;
    } catch (fehler) {
      console.error(NACHLADEN_FEHLER, fehlerText(fehler));
      throw fehler;
    }
  };
}

const macheNummernbild = (runner: Laeufer): NummernLesen["nummernbildVon"] => (tenantId) =>
  runner.withClient((client) =>
    imMandantenArbeit(client, { tenantId, fristMs: POOL_GRENZEN.statementTimeoutMs }, async () => {
      const { rows: nummern } = await client.query(ALLE_NUMMERN_SQL, [tenantId]);
      const { rows: auftraege } = await client.query(ALLE_AUFTRAEGE_SQL, [tenantId]);
      return { numbers: nummern.map(zeileZuNummer), provisioningJobs: auftraege.map((zeile) => alsAuftrag(AUFTRAG_ZEILE.parse(zeile))) };
    }),
  );

async function bekannteLesen(client: Verbindung): Promise<BekannteNummer[]> {
  const nummern = BEKANNTE.parse((await client.query(BEKANNTE_SQL, [NUMBER_STATUS.RELEASED])).rows);
  const bindungen = BINDUNGEN.parse((await client.query(BINDUNGEN_SQL)).rows);
  return [
    ...nummern.map(({ id, status, provider_number_id: anbieterId, e164 }) => ({
      anbieterId,
      e164,
      offeneNummerId: status === NUMBER_STATUS.PROVISIONING ? id : null,
    })),
    ...bindungen.map(({ provider_number_id: anbieterId, e164 }) => ({ anbieterId, e164, offeneNummerId: null })),
  ];
}

export function macheNummernLesen({ runner, fristMs = EINSTELLUNGEN_NACHLADEN_FRIST_MS }: Abhaengigkeiten): NummernLesen {
  const nummernbildVon = macheNummernbild(runner);
  return {
    nummerZurRufnummer: macheNachladen({ runner, fristMs }),
    aktiveNummerVon: async (tenantId) => findActiveNumber(await nummernbildVon(tenantId), tenantId) ?? null,
    nummernbildVon,
    bekannte: () => runner.withClient(bekannteLesen),
    aktiveNummerVorhanden: () =>
      runner.withClient(async (client) => {
        const [{ vorhanden }] = VORHANDEN.parse((await client.query(AKTIVE_VORHANDEN_SQL)).rows);
        return vorhanden;
      }),
    alleNummern: ({ status } = {}) =>
      runner.withClient(async (client) => (await client.query(ALLE_AKTIV_SQL, [status ?? null])).rows.map(zeileZuNummer)),
    offene: () => offeneLesen(runner, zeileZuNummer),
  };
}
