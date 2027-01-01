import { z } from "zod";

import { ANRUF_AKTIV, AUSWERTUNG, type GespeicherterAnruf } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { liesUeberAlleKunden } from "../db/ueber-alle-kunden.ts";
import { DATENBANKZAHL } from "../utils/eingang.ts";
import type { Runner } from "./schreibvorgaenge.ts";

const OFFENE_SQL = `SELECT call.id, call.tenant_id, call.elevenlabs_conversation_id
  FROM call JOIN anruf_kosten ON anruf_kosten.call_id = call.id
  WHERE call.status <> $1 AND call.ended_at >= $2 COLLATE "C" AND call.ended_at <= $3 COLLATE "C"
    AND call.auswertung IS DISTINCT FROM '${AUSWERTUNG.OFFEN}'
    AND anruf_kosten.elevenlabs_loeschen_offen AND call.elevenlabs_conversation_id IS NOT NULL
  ORDER BY call.tenant_id, call.ended_at`;
const ABLEGEN_SQL = `INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_loeschen_offen)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`;
const GELOESCHT_SQL = `UPDATE anruf_kosten SET elevenlabs_loeschen_offen = false WHERE call_id = $1 AND tenant_id = $2`;

const KI_FELDER = `id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens`;
const KI_ABLEGEN_SQL = `INSERT INTO anruf_ki_kosten (${KI_FELDER}, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`;
const KI_VERMERK_LOESCHEN_SQL = `DELETE FROM anruf_ki_offen WHERE id = $1 AND tenant_id = $2`;
const KI_VORMERKEN_SQL = `INSERT INTO anruf_ki_offen (${KI_FELDER}, grund)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`;
const SUCHE_ABLEGEN_SQL = `INSERT INTO anruf_suche_kosten (id, tenant_id, call_id, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`;
const TELNYX_ABLEGEN_SQL = `INSERT INTO anruf_telnyx_kosten (call_id, bein, tenant_id, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`;
const TELNYX_FEHLENDE_SQL = `SELECT call.id, call.tenant_id
  FROM call JOIN anruf_telnyx_stand ON anruf_telnyx_stand.call_id = call.id
  WHERE call.status <> $1 AND call.ended_at >= $2 COLLATE "C" AND call.ended_at <= $3 COLLATE "C"
    AND call.answered_at IS NOT NULL AND call.telnyx_kosten_fehlen_gemeldet_am IS NULL
    AND NOT anruf_telnyx_stand.vollstaendig
  ORDER BY call.tenant_id, call.ended_at`;
const TELNYX_FEHLT_VERMERKEN_SQL = `UPDATE call SET telnyx_kosten_fehlen_gemeldet_am = now()
  WHERE id = $1 AND tenant_id = $2 AND telnyx_kosten_fehlen_gemeldet_am IS NULL RETURNING id`;
const ELEVENLABS_FEHLT_VERMERKEN_SQL = `UPDATE call SET elevenlabs_kosten_fehlen_gemeldet_am = now()
  WHERE id = $1 AND tenant_id = $2 AND elevenlabs_kosten_fehlen_gemeldet_am IS NULL
    AND answered_at IS NOT NULL AND elevenlabs_conversation_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM anruf_kosten WHERE anruf_kosten.call_id = call.id) RETURNING id`;
const KI_OFFEN_SQL = `SELECT ${KI_FELDER}, grund, erfasst_am FROM anruf_ki_offen ORDER BY tenant_id, erfasst_am`;

const KI_ZWECK = z.enum(["zusammenfassung", "uebersetzung", "briefing"]);
const KI_GRUND = z.enum(["speicher", "preis", "nutzung"]);
const OFFENE = z.array(z.object({ id: z.string(), tenant_id: z.string(), elevenlabs_conversation_id: z.string() }));
const TELNYX_FEHLENDE = z.array(z.object({ id: z.string(), tenant_id: z.string() }));
const KI_OFFENE = z.array(
  z.object({
    id: z.string(),
    tenant_id: z.string(),
    call_id: z.string(),
    zweck: KI_ZWECK,
    modell: z.string(),
    eingabe_tokens: DATENBANKZAHL,
    cache_schreib_tokens: DATENBANKZAHL,
    cache_lese_tokens: DATENBANKZAHL,
    ausgabe_tokens: DATENBANKZAHL,
    grund: KI_GRUND,
    erfasst_am: z.date(),
  }),
);

type Laeufer = Runner<[client: Verbindung]>;

export type OffenerAnruf = Pick<GespeicherterAnruf, "id" | "tenantId"> & {
  elevenlabsConversationId: NonNullable<GespeicherterAnruf["elevenlabsConversationId"]>;
};

export interface OffeneAnrufeAnfrage {
  seitIso: string;
  bisIso: string;
}

export interface KostenZeile {
  tenantId: string;
  callId: string;
  elevenlabsMikroUsd: number;
  elevenlabsLoeschenOffen: boolean;
}

export type KiZweck = z.infer<typeof KI_ZWECK>;
export type KiGrund = z.infer<typeof KI_GRUND>;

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

export interface TelnyxBetrag {
  bein: string;
  kostenMikroUsd: number;
}

export interface TelnyxKosten {
  tenantId: string;
  callId: string;
  betraege: TelnyxBetrag[];
}

export interface AnrufKennung {
  tenantId: string;
  callId: string;
}

export interface Anrufkosten {
  telnyxAblegen: (kosten: TelnyxKosten) => Promise<void>;
  telnyxFehlende: (anfrage: OffeneAnrufeAnfrage) => Promise<Pick<GespeicherterAnruf, "id" | "tenantId">[]>;
  telnyxFehltVermerken: (anruf: AnrufKennung) => Promise<boolean>;
  elevenlabsFehltVermerken: (anruf: AnrufKennung) => Promise<boolean>;
  sucheAblegen: (suche: SucheKosten) => Promise<void>;
  kiAntwortAblegen: (antwort: KiAntwort, kostenMikroUsd: number) => Promise<void>;
  kiAntwortVormerken: (antwort: KiAntwort, grund: KiGrund) => Promise<void>;
  offeneKiAntworten: () => Promise<OffeneKiAntwort[]>;
  offeneAnrufe: (anfrage: OffeneAnrufeAnfrage) => Promise<OffenerAnruf[]>;
  ablegen: (zeile: KostenZeile) => Promise<void>;
  gespraechGeloescht: (anruf: AnrufKennung) => Promise<void>;
}

const zuAnruf = (zeile: z.infer<typeof OFFENE>[number]): OffenerAnruf => ({
  id: zeile.id,
  tenantId: zeile.tenant_id,
  elevenlabsConversationId: zeile.elevenlabs_conversation_id,
});

const kiWerte = (antwort: KiAntwort): unknown[] => [
  antwort.id, antwort.tenantId, antwort.callId, antwort.zweck, antwort.modell,
  antwort.eingabeTokens, antwort.cacheSchreibTokens, antwort.cacheLeseTokens, antwort.ausgabeTokens,
];

const zuKiAntwort = (zeile: z.infer<typeof KI_OFFENE>[number]): OffeneKiAntwort => ({
  id: zeile.id,
  tenantId: zeile.tenant_id,
  callId: zeile.call_id,
  zweck: zeile.zweck,
  modell: zeile.modell,
  eingabeTokens: zeile.eingabe_tokens,
  cacheSchreibTokens: zeile.cache_schreib_tokens,
  cacheLeseTokens: zeile.cache_lese_tokens,
  ausgabeTokens: zeile.ausgabe_tokens,
  grund: zeile.grund,
  erfasstAm: zeile.erfasst_am.toISOString(),
});

export function makePostgresAnrufkosten(runner: Laeufer, schreiber: Laeufer = runner): Anrufkosten {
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
  const vermerkeEinmal = (abfrage: string) => ({ tenantId, callId }: AnrufKennung) =>
    schreiber.withClient((client) =>
      imMandantenArbeit(client, { tenantId }, async () => (await client.query(abfrage, [callId, tenantId])).rows.length > 0),
    );
  return {
    telnyxAblegen: ({ tenantId, callId, betraege }) =>
      inTransaktion(tenantId, betraege.map(({ bein, kostenMikroUsd }) => [TELNYX_ABLEGEN_SQL, [callId, bein, tenantId, kostenMikroUsd]])),
    telnyxFehlende: async ({ seitIso, bisIso }) =>
      TELNYX_FEHLENDE.parse(await liesUeberAlleKunden(runner, TELNYX_FEHLENDE_SQL, { werte: [ANRUF_AKTIV, seitIso, bisIso] })).map(
        ({ id, tenant_id: tenantId }) => ({ id, tenantId }),
      ),
    telnyxFehltVermerken: vermerkeEinmal(TELNYX_FEHLT_VERMERKEN_SQL),
    elevenlabsFehltVermerken: vermerkeEinmal(ELEVENLABS_FEHLT_VERMERKEN_SQL),
    sucheAblegen: (suche) =>
      imKontext(suche.tenantId, SUCHE_ABLEGEN_SQL, [suche.id, suche.tenantId, suche.callId, suche.kostenMikroUsd]),
    kiAntwortAblegen: (antwort, kostenMikroUsd) =>
      inTransaktion(antwort.tenantId, [
        [KI_ABLEGEN_SQL, [...kiWerte(antwort), kostenMikroUsd]],
        [KI_VERMERK_LOESCHEN_SQL, [antwort.id, antwort.tenantId]],
      ]),
    kiAntwortVormerken: (antwort, grund) => imKontext(antwort.tenantId, KI_VORMERKEN_SQL, [...kiWerte(antwort), grund]),
    offeneKiAntworten: async () => KI_OFFENE.parse(await liesUeberAlleKunden(runner, KI_OFFEN_SQL)).map(zuKiAntwort),
    offeneAnrufe: async ({ seitIso, bisIso }) =>
      OFFENE.parse(await liesUeberAlleKunden(runner, OFFENE_SQL, { werte: [ANRUF_AKTIV, seitIso, bisIso] })).map(zuAnruf),
    ablegen: async (zeile) => {
      await imKontext(zeile.tenantId, ABLEGEN_SQL, [
        zeile.callId, zeile.tenantId, zeile.elevenlabsMikroUsd, zeile.elevenlabsLoeschenOffen,
      ]);
    },
    gespraechGeloescht: ({ tenantId, callId }) => imKontext(tenantId, GELOESCHT_SQL, [callId, tenantId]),
  };
}

export function macheAnrufkostenFassade(offenes: () => Anrufkosten): Anrufkosten {
  return {
    telnyxAblegen: (kosten) => offenes().telnyxAblegen(kosten),
    telnyxFehlende: (anfrage) => offenes().telnyxFehlende(anfrage),
    telnyxFehltVermerken: (anruf) => offenes().telnyxFehltVermerken(anruf),
    elevenlabsFehltVermerken: (anruf) => offenes().elevenlabsFehltVermerken(anruf),
    sucheAblegen: (suche) => offenes().sucheAblegen(suche),
    kiAntwortAblegen: (antwort, kosten) => offenes().kiAntwortAblegen(antwort, kosten),
    kiAntwortVormerken: (antwort, grund) => offenes().kiAntwortVormerken(antwort, grund),
    offeneKiAntworten: () => offenes().offeneKiAntworten(),
    offeneAnrufe: (anfrage) => offenes().offeneAnrufe(anfrage),
    ablegen: (zeile) => offenes().ablegen(zeile),
    gespraechGeloescht: (anruf) => offenes().gespraechGeloescht(anruf),
  };
}
