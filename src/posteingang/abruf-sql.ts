import { z } from "zod";

import { aufgabenWieSchritte, AUSWERTUNG, ergebnisAnsicht, NUTZUNG_DB_FRIST_MS, type GespeicherterAnruf, type UebersetzbarerAnruf } from "../begriffe/eingang.ts";
import { zeilenZuAnrufen } from "../anrufdaten/eingang.ts";
import { findeAnrufZuKennung, imMandantenArbeit, type leseVerbindung, macheAktionspunkteSql } from "../store/eingang.js";
import { fehlerText, jetztDatum } from "../utils/eingang.ts";

const GELESEN = z.array(z.object({ id: z.string().nullable(), offen_anzahl: z.number() }).passthrough());

type Laeufer = typeof leseVerbindung;
type AnrufeUebersetzen = (anrufe: UebersetzbarerAnruf[]) => Promise<UebersetzbarerAnruf[]>;

export interface Abhaengigkeiten {
  lesend: Laeufer;
  schreibend: Laeufer;
  posteingangGesehen: (tenantId: string, callIds: string[], zeitpunkt: string) => Promise<string[]>;
}

interface AbrufOptionen {
  limit: number;
  includeSeen: boolean;
  uebersetzen?: AnrufeUebersetzen;
}

interface Abruf {
  entries: unknown[];
  remaining: number;
  marked: number;
}

export interface PosteingangAbruf {
  abrufen: (tenantId: string, optionen: AbrufOptionen) => Promise<Abruf>;
}

const OFFEN_BEDINGUNG = `tenant_id = $1 AND inbox_entry_at IS NOT NULL AND ($2 OR inbox_seen_at IS NULL)`;
const OFFENE_ZULETZT = `(NOT $2 AND auswertung IS NOT DISTINCT FROM '${AUSWERTUNG.OFFEN}')`;
const LESEN_SQL = `WITH wahl AS (SELECT * FROM call WHERE ${OFFEN_BEDINGUNG} ORDER BY ${OFFENE_ZULETZT}, started_at COLLATE "C", seq LIMIT $3)
  SELECT wahl.*, (SELECT count(*)::int FROM call WHERE ${OFFEN_BEDINGUNG}) AS offen_anzahl
  FROM (SELECT 1) AS anker LEFT JOIN wahl ON true ORDER BY ${OFFENE_ZULETZT}, wahl.started_at COLLATE "C", wahl.seq`;
const FEHLER = "[pg] posteingang lesen fehlgeschlagen:";

const inAuswertung = (anruf: UebersetzbarerAnruf): boolean => anruf.auswertung === AUSWERTUNG.OFFEN;

const unveraendert: AnrufeUebersetzen = (anrufe) => Promise.resolve(anrufe);

function inboxEntryView(gespeichert: GespeicherterAnruf, uebersetzt: UebersetzbarerAnruf, offeneTexte: string[]) {
  const aufgaben = aufgabenWieSchritte(offeneTexte, gespeichert, uebersetzt);
  return {
    call_id: gespeichert.id,
    caller: gespeichert.from,
    started_at: gespeichert.startedAt,
    ...ergebnisAnsicht(uebersetzt),
    action_items: aufgaben,
    action_required: aufgaben.length > 0,
  };
}

export function machePosteingangAbruf({ lesend, schreibend, posteingangGesehen }: Abhaengigkeiten): PosteingangAbruf {
  const { aufgabenLesen } = macheAktionspunkteSql({ runner: lesend, schreiber: schreibend, findeAnrufZuKennung });
  const lesen = async (tenantId: string, { includeSeen, limit }: AbrufOptionen) => {
    try {
      return await lesend.withClient((client) =>
        imMandantenArbeit(client, { tenantId, fristMs: NUTZUNG_DB_FRIST_MS }, async () => {
          const alle = GELESEN.parse((await client.query(LESEN_SQL, [tenantId, includeSeen, limit])).rows);
          return { rows: alle.filter((zeile) => zeile.id), anzahl: alle[0]?.offen_anzahl ?? 0 };
        }));
    } catch (err) {
      console.error(FEHLER, fehlerText(err));
      throw err;
    }
  };
  return {
    async abrufen(tenantId, optionen) {
      const { includeSeen, uebersetzen = unveraendert } = optionen;
      const aufgaben = await aufgabenLesen(tenantId);
      const offeneTexte = (callId: string): string[] =>
        aufgaben
          .filter((punkt) => punkt["callId"] === callId && !punkt["done"])
          .reverse()
          .map((punkt) => punkt.text);
      const gelesen = await lesen(tenantId, optionen);
      const anrufe = zeilenZuAnrufen(gelesen.rows, [], []);
      const uebersetzt = new Map((await uebersetzen(anrufe)).map((call) => [call.id, call]));
      const zuMarkieren = includeSeen ? [] : anrufe.filter((call) => !inAuswertung(call)).map((call) => call.id);
      const markiert = new Set(zuMarkieren.length > 0 ? await posteingangGesehen(tenantId, zuMarkieren, jetztDatum().toISOString()) : []);
      const entries = anrufe
        .filter((call) => includeSeen || inAuswertung(call) || markiert.has(call.id))
        .map((call) => inboxEntryView(call, uebersetzt.get(call.id) ?? call, offeneTexte(call.id)));
      return { entries, remaining: gelesen.anzahl - anrufe.length, marked: markiert.size };
    },
  };
}
