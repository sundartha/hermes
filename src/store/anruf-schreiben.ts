import { z } from "zod";

import type { Detektorzahlen, GespeicherterAnruf } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { jetztDatum, jetztMs } from "../utils/eingang.ts";
import * as regeln from "./anruf-felder.ts";
import type { Anrufbestand, Feldaenderung } from "./anruf-felder.ts";
import type { Schreibreihe } from "./schreibreihe.ts";

const ZEILE_VORHANDEN_SQL = `SELECT 1 FROM call WHERE tenant_id = $1 AND id = $2`;
const ABFRAGE_SQL = `UPDATE call SET consult_polled_at_ms = $3 WHERE tenant_id = $1 AND id = $2`;
const WEBHOOK_ANKER_SQL = `UPDATE call SET webhook_anchors = $3 WHERE tenant_id = $1 AND id = $2`;
const FEHLERSERIE_SQL =
  "UPDATE call SET permanent_fehler_serie = CASE WHEN $3::boolean THEN permanent_fehler_serie + 1 ELSE 0 END WHERE tenant_id = $1 AND id = $2 AND status = 'active' AND ($3::boolean OR permanent_fehler_serie <> 0) RETURNING permanent_fehler_serie";
const einmalSql = (spalte: string): string => `UPDATE call SET ${spalte} = $3 WHERE tenant_id = $1 AND id = $2 AND ${spalte} IS NULL`;

const FEHLERSERIE = z.array(z.object({ permanent_fehler_serie: z.coerce.number() }));

interface Auftrag {
  callId: string;
  sql: string;
  aendern: (bestand: Anrufbestand, callId: string) => Feldaenderung;
  werte: (call: GespeicherterAnruf) => unknown[];
  uebernehmen?: (call: GespeicherterAnruf, zeile: unknown) => GespeicherterAnruf;
}

interface Geschrieben {
  call: GespeicherterAnruf | null;
  geschrieben: boolean;
}

type SchreibeAnruf = (auftrag: Auftrag) => Promise<Geschrieben>;

interface Abhaengigkeiten {
  runner: { withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T> };
  schreibreihe: Pick<Schreibreihe, "schreibeJeAnruf" | "merke">;
  lese: (callId: string) => Promise<GespeicherterAnruf | null>;
  zeileFehlt: (callId: string) => void;
}

type Gespeichert = Promise<GespeicherterAnruf | null>;

interface AnrufMarken {
  markAnswered: (callId: string, abgehobenUm?: string | null) => Gespeichert;
  recordAnsweredUnclearReason: (callId: string, grund: string | null | undefined) => Gespeichert;
  recordBridgedAt: (callId: string, zeitpunkt: string | null | undefined) => Gespeichert;
  recordElDetectorCounts: (callId: string, zaehlung: Detektorzahlen | null | undefined) => Gespeichert;
  recordWebhookAnchors: (callId: string, anker: string[]) => Gespeichert;
  markBilled: (callId: string) => Gespeichert;
  markInboxEntry: (callId: string, gehoertHinein: boolean) => Gespeichert;
  noteConsultPoll: (callId: string) => Promise<void>;
  fortschreibeFehlerserie: (fehler: { callId: string; tenantId: string; permanent: boolean }) => Promise<number>;
}

export const nurVomErsten = ({ call, geschrieben }: Geschrieben): GespeicherterAnruf | null => (geschrieben ? call : null);

export function macheAnrufSchreiben({ runner, schreibreihe, lese, zeileFehlt }: Abhaengigkeiten): SchreibeAnruf {
  async function zeileSchreiben(call: GespeicherterAnruf, { callId, sql, werte, uebernehmen }: Auftrag): Promise<Geschrieben> {
    const neueWerte = werte(call);
    const { zeile, vorhanden } = await runner.withClient((client) =>
      imMandantenArbeit(client, { tenantId: call.tenantId }, async (verbindung) => {
        const { rows } = await verbindung.query(sql, [call.tenantId, callId, ...neueWerte]);
        if (rows.length > 0) return { zeile: rows[0], vorhanden: true };
        const gefunden = await verbindung.query(ZEILE_VORHANDEN_SQL, [call.tenantId, callId]);
        return { zeile: null, vorhanden: gefunden.rows.length > 0 };
      }),
    );
    if (!vorhanden) zeileFehlt(callId);
    if (!zeile) return { call, geschrieben: false };
    return { call: uebernehmen ? uebernehmen(call, zeile) : call, geschrieben: true };
  }

  return (auftrag) => {
    const { callId, aendern } = auftrag;
    const zeitpunkt = jetztDatum().toISOString();
    const lauf = schreibreihe.schreibeJeAnruf(callId, async () => {
      const gelesen = await lese(callId);
      if (!gelesen) return { call: null, geschrieben: false };
      const { call, changed } = aendern({ calls: [structuredClone(gelesen)], zeitpunkt }, callId);
      return call && changed ? zeileSchreiben(call, auftrag) : { call, geschrieben: false };
    });
    schreibreihe.merke(callId, lauf);
    return lauf;
  };
}

export function macheAnrufMarken({
  runner,
  schreibreihe,
  lese,
  schreibeAnruf,
}: Omit<Abhaengigkeiten, "zeileFehlt"> & { schreibeAnruf: SchreibeAnruf }): AnrufMarken {
  const marke = async (auftrag: Auftrag): Gespeichert => (await schreibeAnruf(auftrag)).call;
  return {
    markAnswered: (callId, abgehobenUm) =>
      marke({
        callId,
        sql: einmalSql("answered_at"),
        aendern: (bestand, id) => regeln.markAnswered(bestand, id, abgehobenUm),
        werte: (call) => [call.answeredAt],
      }),
    recordAnsweredUnclearReason: (callId, grund) =>
      marke({
        callId,
        sql: einmalSql("answered_unclear_reason"),
        aendern: (bestand, id) => regeln.recordAnsweredUnclearReason(bestand, id, grund),
        werte: (call) => [call.answeredUnclearReason],
      }),
    recordBridgedAt: (callId, zeitpunkt) =>
      marke({
        callId,
        sql: einmalSql("bridged_at"),
        aendern: (bestand, id) => regeln.recordBridgedAt(bestand, id, zeitpunkt),
        werte: (call) => [call.bridgedAt],
      }),
    recordElDetectorCounts: async (callId, zaehlung) =>
      nurVomErsten(
        await schreibeAnruf({
          callId,
          sql: `${einmalSql("el_detector_counts")} RETURNING id`,
          aendern: (bestand, id) => regeln.recordElDetectorCounts(bestand, id, zaehlung),
          werte: (call) => [JSON.stringify(call.elDetectorCounts)],
        }),
      ),
    recordWebhookAnchors: (callId, anker) =>
      marke({
        callId,
        sql: WEBHOOK_ANKER_SQL,
        aendern: (bestand, id) => regeln.recordWebhookAnchors(bestand, id, anker),
        werte: (call) => [call.webhookAnchors.length > 0 ? JSON.stringify(call.webhookAnchors) : null],
      }),
    markBilled: (callId) => marke({ callId, sql: einmalSql("billed_at"), aendern: regeln.markBilled, werte: (call) => [call.billedAt] }),
    markInboxEntry: (callId, gehoertHinein) =>
      marke({
        callId,
        sql: einmalSql("inbox_entry_at"),
        aendern: (bestand, id) => regeln.markInboxEntry(bestand, id, gehoertHinein),
        werte: (call) => [call.inboxEntryAt],
      }),
    noteConsultPoll: (callId) => {
      const abgefragtMs = jetztMs();
      return schreibreihe.schreibeJeAnruf(callId, async () => {
        const call = await lese(callId);
        if (!call) return;
        await runner.withClient((client) =>
          imMandantenArbeit(client, { tenantId: call.tenantId }, () => client.query(ABFRAGE_SQL, [call.tenantId, callId, abgefragtMs])),
        );
      });
    },
    fortschreibeFehlerserie: ({ callId, tenantId, permanent }) =>
      schreibreihe.schreibeJeAnruf(callId, async () => {
        const { rows } = await runner.withClient((client) =>
          imMandantenArbeit(client, { tenantId }, () => client.query(FEHLERSERIE_SQL, [tenantId, callId, permanent])),
        );
        return FEHLERSERIE.parse(rows)[0]?.permanent_fehler_serie ?? 0;
      }),
  };
}
