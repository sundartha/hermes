import type { Laeufer } from "../kundendaten/eingang.ts";
import { imMandantenArbeit } from "../store/eingang.js";
import {
  type Beendet,
  type BeendeterAnruf,
  type GespraechZuLoeschen,
  KI_FELDER,
  type KiAntwort,
  type KiGrund,
  offeneGespraechsloeschungen,
  offeneKiAntworten,
  type OffeneKiAntwort,
  telnyxKostenFehlende,
} from "./ueber-alle-kunden.ts";

const ABLEGEN_SQL = `INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_loeschen_offen)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`;
const GELOESCHT_SQL = `UPDATE anruf_kosten SET elevenlabs_loeschen_offen = false WHERE call_id = $1 AND tenant_id = $2`;
const KI_ABLEGEN_SQL = `INSERT INTO anruf_ki_kosten (${KI_FELDER}, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`;
const KI_VERMERK_LOESCHEN_SQL = `DELETE FROM anruf_ki_offen WHERE id = $1 AND tenant_id = $2`;
const KI_VORMERKEN_SQL = `INSERT INTO anruf_ki_offen (${KI_FELDER}, grund)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`;
const SUCHE_ABLEGEN_SQL = `INSERT INTO anruf_suche_kosten (id, tenant_id, call_id, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`;
const TELNYX_ABLEGEN_SQL = `INSERT INTO anruf_telnyx_kosten (call_id, bein, tenant_id, kosten_mikro_usd)
  VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`;

interface Abhaengigkeiten {
  runner: Laeufer;
  schreiber: Laeufer;
}

export interface KostenZeile {
  tenantId: string;
  callId: string;
  elevenlabsMikroUsd: number;
  elevenlabsLoeschenOffen: boolean;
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

type Vermerk = "telnyxKostenFehlenVermerken" | "elevenlabsKostenFehlenVermerken";

export interface Anrufkosten {
  telnyxAblegen: (kosten: TelnyxKosten) => Promise<void>;
  telnyxFehlende: (zeitraum: Beendet) => Promise<BeendeterAnruf[]>;
  telnyxFehltVermerken: (anruf: AnrufKennung) => Promise<boolean>;
  elevenlabsFehltVermerken: (anruf: AnrufKennung) => Promise<boolean>;
  sucheAblegen: (suche: SucheKosten) => Promise<void>;
  kiAntwortAblegen: (antwort: KiAntwort, kostenMikroUsd: number) => Promise<void>;
  kiAntwortVormerken: (antwort: KiAntwort, grund: KiGrund) => Promise<void>;
  offeneKiAntworten: () => Promise<OffeneKiAntwort[]>;
  offeneAnrufe: (zeitraum: Beendet) => Promise<GespraechZuLoeschen[]>;
  ablegen: (zeile: KostenZeile) => Promise<void>;
  gespraechGeloescht: (anruf: AnrufKennung) => Promise<void>;
}

const kiWerte = (antwort: KiAntwort): unknown[] => [
  antwort.id, antwort.tenantId, antwort.callId, antwort.zweck, antwort.modell,
  antwort.eingabeTokens, antwort.cacheSchreibTokens, antwort.cacheLeseTokens, antwort.ausgabeTokens,
];

export function macheAnrufkostenAblage({ runner, schreiber }: Abhaengigkeiten): Anrufkosten {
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
  const vermerkeEinmal = (art: Vermerk) => (anruf: AnrufKennung) =>
    schreiber.withClient(async (client) => {
      const vermerke = await import("../anrufdaten/eingang.ts");
      return imMandantenArbeit(client, { tenantId: anruf.tenantId }, () => vermerke[art](client, anruf));
    });
  return {
    telnyxAblegen: ({ tenantId, callId, betraege }) =>
      inTransaktion(tenantId, betraege.map(({ bein, kostenMikroUsd }) => [TELNYX_ABLEGEN_SQL, [callId, bein, tenantId, kostenMikroUsd]])),
    telnyxFehlende: (zeitraum) => telnyxKostenFehlende(runner, zeitraum),
    telnyxFehltVermerken: vermerkeEinmal("telnyxKostenFehlenVermerken"),
    elevenlabsFehltVermerken: vermerkeEinmal("elevenlabsKostenFehlenVermerken"),
    sucheAblegen: (suche) =>
      imKontext(suche.tenantId, SUCHE_ABLEGEN_SQL, [suche.id, suche.tenantId, suche.callId, suche.kostenMikroUsd]),
    kiAntwortAblegen: (antwort, kostenMikroUsd) =>
      inTransaktion(antwort.tenantId, [
        [KI_ABLEGEN_SQL, [...kiWerte(antwort), kostenMikroUsd]],
        [KI_VERMERK_LOESCHEN_SQL, [antwort.id, antwort.tenantId]],
      ]),
    kiAntwortVormerken: (antwort, grund) => imKontext(antwort.tenantId, KI_VORMERKEN_SQL, [...kiWerte(antwort), grund]),
    offeneKiAntworten: () => offeneKiAntworten(runner),
    offeneAnrufe: (zeitraum) => offeneGespraechsloeschungen(runner, zeitraum),
    ablegen: async (zeile) => {
      await imKontext(zeile.tenantId, ABLEGEN_SQL, [
        zeile.callId, zeile.tenantId, zeile.elevenlabsMikroUsd, zeile.elevenlabsLoeschenOffen,
      ]);
    },
    gespraechGeloescht: ({ tenantId, callId }) => imKontext(tenantId, GELOESCHT_SQL, [callId, tenantId]),
  };
}
