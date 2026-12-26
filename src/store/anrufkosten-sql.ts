import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { AUSWERTUNG } from "../begriffe/auswertung.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { jeMandantMitArbeit } from "./mandant-arbeit.ts";

const OFFENE_SQL = `SELECT call.id, call.tenant_id, call.direction, call.to_e164, call.answered_at,
    call.answered_unclear_reason, call.ended_at, call.elevenlabs_conversation_id, anruf_kosten.elevenlabs_loeschen_offen
  FROM call LEFT JOIN anruf_kosten ON anruf_kosten.call_id = call.id
  WHERE call.tenant_id = $1 AND call.status <> $2 AND call.ended_at >= $3 COLLATE "C" AND call.ended_at <= $4 COLLATE "C"
    AND call.auswertung IS DISTINCT FROM '${AUSWERTUNG.OFFEN}'
    AND (anruf_kosten.call_id IS NULL OR anruf_kosten.elevenlabs_loeschen_offen)
  ORDER BY call.ended_at ASC`;
const ABLEGEN_SQL = `INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, telnyx_minuten, telnyx_mikro_usd, elevenlabs_loeschen_offen)
  VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`;
const GELOESCHT_SQL = `UPDATE anruf_kosten SET elevenlabs_loeschen_offen = false WHERE call_id = $1 AND tenant_id = $2`;

const KI_FELDER = `id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens`;
const KI_ABLEGEN_SQL = `INSERT INTO anruf_ki_kosten (${KI_FELDER}, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`;
const KI_VERMERK_LOESCHEN_SQL = `DELETE FROM anruf_ki_offen WHERE id = $1 AND tenant_id = $2`;
const KI_VORMERKEN_SQL = `INSERT INTO anruf_ki_offen (${KI_FELDER}, grund)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`;
const KI_NAECHSTES_SQL = `SELECT min(erfasst_am::timestamptz) AS ab FROM anruf_ki_offen`;
const KOSTEN_NAECHSTES_SQL = `SELECT min(anruf_frist_lesbar(call.ended_at, '-infinity')) AS ab
  FROM call LEFT JOIN anruf_kosten ON anruf_kosten.call_id = call.id
  WHERE call.status <> $3 AND call.ended_at >= $4 COLLATE "C"
    AND (anruf_kosten.call_id IS NULL OR anruf_kosten.elevenlabs_loeschen_offen)`;
const SUCHE_ABLEGEN_SQL = `INSERT INTO anruf_suche_kosten (id, tenant_id, call_id, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`;
const KI_OFFEN_SQL = `SELECT ${KI_FELDER}, grund, erfasst_am FROM anruf_ki_offen WHERE tenant_id = $1 ORDER BY erfasst_am ASC`;

interface KiZeile {
  id: string;
  tenant_id: string;
  call_id: string;
  zweck: KiZweck;
  modell: string;
  eingabe_tokens: string | number;
  cache_schreib_tokens: string | number;
  cache_lese_tokens: string | number;
  ausgabe_tokens: string | number;
  grund: KiGrund;
  erfasst_am: string | Date;
}

interface Zeile {
  id: string;
  tenant_id: string;
  direction: string;
  to_e164: string | null;
  answered_at: string | null;
  answered_unclear_reason: string | null;
  ended_at: string;
  elevenlabs_conversation_id: string | null;
  elevenlabs_loeschen_offen: boolean | null;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: (Zeile & KiZeile)[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

export interface OffenerAnruf {
  id: string;
  tenantId: string;
  direction: string;
  toE164: string | null;
  answeredAt: string | null;
  answeredUnclearReason: string | null;
  endedAt: string;
  elevenlabsConversationId: string | null;
  elevenlabsLoeschenOffen: boolean;
}

export interface OffeneAnrufeAnfrage {
  seitIso: string;
  bisIso: string;
}

export interface KostenZeile {
  tenantId: string;
  callId: string;
  elevenlabsMikroUsd: number;
  telnyxMinuten: number;
  telnyxMikroUsd: number;
  elevenlabsLoeschenOffen: boolean;
}

export type KiZweck = "zusammenfassung" | "uebersetzung" | "briefing";
export type KiGrund = "speicher" | "preis" | "nutzung";

export interface KiAntwort {
  id: string;
  tenantId: string;
  callId: string;
  zweck: KiZweck;
  modell: string;
  eingabeTokens: number;
  cacheSchreibTokens: number;
  cacheLeseTokens: number;
  ausgabeTokens: number;
}

export interface OffeneKiAntwort extends KiAntwort {
  grund: KiGrund;
  erfasstAm: string;
}

export interface SucheKosten {
  id: string;
  tenantId: string;
  callId: string;
  kostenMikroUsd: number;
}

export interface Anrufkosten {
  sucheAblegen: (suche: SucheKosten) => Promise<void>;
  kiAntwortAblegen: (antwort: KiAntwort, kostenMikroUsd: number) => Promise<void>;
  kiAntwortVormerken: (antwort: KiAntwort, grund: KiGrund) => Promise<void>;
  offeneKiAntworten: () => Promise<OffeneKiAntwort[]>;
  offeneAnrufe: (anfrage: OffeneAnrufeAnfrage) => Promise<OffenerAnruf[]>;
  ablegen: (zeile: KostenZeile) => Promise<void>;
  gespraechGeloescht: (anruf: { tenantId: string; callId: string }) => Promise<void>;
}

const zuAnruf = (zeile: Zeile): OffenerAnruf => ({
  id: zeile.id,
  tenantId: zeile.tenant_id,
  direction: zeile.direction,
  toE164: zeile.to_e164,
  answeredAt: zeile.answered_at,
  answeredUnclearReason: zeile.answered_unclear_reason,
  endedAt: zeile.ended_at,
  elevenlabsConversationId: zeile.elevenlabs_conversation_id,
  elevenlabsLoeschenOffen: zeile.elevenlabs_loeschen_offen === true,
});

const kiWerte = (antwort: KiAntwort): unknown[] => [
  antwort.id, antwort.tenantId, antwort.callId, antwort.zweck, antwort.modell,
  antwort.eingabeTokens, antwort.cacheSchreibTokens, antwort.cacheLeseTokens, antwort.ausgabeTokens,
];

const zuKiAntwort = (zeile: KiZeile): OffeneKiAntwort => ({
  id: zeile.id,
  tenantId: zeile.tenant_id,
  callId: zeile.call_id,
  zweck: zeile.zweck,
  modell: zeile.modell,
  eingabeTokens: Number(zeile.eingabe_tokens),
  cacheSchreibTokens: Number(zeile.cache_schreib_tokens),
  cacheLeseTokens: Number(zeile.cache_lese_tokens),
  ausgabeTokens: Number(zeile.ausgabe_tokens),
  grund: zeile.grund,
  erfasstAm: new Date(zeile.erfasst_am).toISOString(),
});

export function makePostgresAnrufkosten(runner: Runner, schreiber: Runner = runner): Anrufkosten {
  const imKontext = (tenantId: string, abfrage: string, werte: unknown[]) =>
    schreiber.withClient((client) => imMandantenArbeit(client, { tenantId }, async () => {
        await client.query(abfrage, werte);
      }));
  const inTransaktion = (tenantId: string, schritte: [string, unknown[]][]) =>
    schreiber.withClient((client) =>
      imMandantenArbeit(client, { tenantId }, async () => {
        for (const [abfrage, werte] of schritte) await client.query(abfrage, werte);
      }),
    );
  return {
    sucheAblegen: (suche) =>
      imKontext(suche.tenantId, SUCHE_ABLEGEN_SQL, [suche.id, suche.tenantId, suche.callId, suche.kostenMikroUsd]),
    kiAntwortAblegen: (antwort, kostenMikroUsd) =>
      inTransaktion(antwort.tenantId, [
        [KI_ABLEGEN_SQL, [...kiWerte(antwort), kostenMikroUsd]],
        [KI_VERMERK_LOESCHEN_SQL, [antwort.id, antwort.tenantId]],
      ]),
    kiAntwortVormerken: (antwort, grund) => imKontext(antwort.tenantId, KI_VORMERKEN_SQL, [...kiWerte(antwort), grund]),
    offeneKiAntworten: async () =>
      (
        await jeMandantMitArbeit(runner, {
          art: "ki_offen",
          bis: "infinity",
          arbeit: async (client, tenantId) => {
            const { rows } = await client.query(KI_OFFEN_SQL, [tenantId]);
            return rows.map(zuKiAntwort);
          },
          naechstesSql: KI_NAECHSTES_SQL,
        })
      ).flat(),
    offeneAnrufe: async ({ seitIso, bisIso }) =>
      (
        await jeMandantMitArbeit(runner, {
          art: "kosten",
          bis: bisIso,
          arbeit: async (client, tenantId) => {
            const { rows } = await client.query(OFFENE_SQL, [tenantId, ANRUF_AKTIV, seitIso, bisIso]);
            return rows.map(zuAnruf);
          },
          naechstesSql: KOSTEN_NAECHSTES_SQL,
          werte: [ANRUF_AKTIV, seitIso],
        })
      ).flat(),
    ablegen: async (zeile) => {
      await imKontext(zeile.tenantId, ABLEGEN_SQL, [
        zeile.callId, zeile.tenantId, zeile.elevenlabsMikroUsd, zeile.telnyxMinuten, zeile.telnyxMikroUsd,
        zeile.elevenlabsLoeschenOffen,
      ]);
    },
    gespraechGeloescht: ({ tenantId, callId }) => imKontext(tenantId, GELOESCHT_SQL, [callId, tenantId]),
  };
}

export function macheAnrufkostenFassade(offenes: () => Anrufkosten | null | undefined): Anrufkosten {
  return {
    sucheAblegen: (suche) => offenes()?.sucheAblegen(suche) ?? Promise.resolve(),
    kiAntwortAblegen: (antwort, kosten) => offenes()?.kiAntwortAblegen(antwort, kosten) ?? Promise.resolve(),
    kiAntwortVormerken: (antwort, grund) => offenes()?.kiAntwortVormerken(antwort, grund) ?? Promise.resolve(),
    offeneKiAntworten: () => offenes()?.offeneKiAntworten() ?? Promise.resolve([]),
    offeneAnrufe: (anfrage) => offenes()?.offeneAnrufe(anfrage) ?? Promise.resolve([]),
    ablegen: (zeile) => offenes()?.ablegen(zeile) ?? Promise.resolve(),
    gespraechGeloescht: (anruf) => offenes()?.gespraechGeloescht(anruf) ?? Promise.resolve(),
  };
}
