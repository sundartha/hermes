import { z } from "zod";
import { AUSWERTUNG, type AnrufErgebnis, type Auswertung, type GespeicherterAnruf, type Transkriptzeile, nurTelefonmenue } from "../begriffe/eingang.ts";
import type { Verbindung } from "../db/arbeitsschritt.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { MS_PER_SECOND, angehalteneZeit, fehlerText, jetztDatum, jetztMs, loescheWecker, stelleWecker } from "../utils/eingang.ts";
import { neueTranskriptzeile } from "./anruf-felder.ts";
import { faelligeInPortionen } from "./kunde-mit-faelligem.ts";
import { einfuegen as aktionspunktEinfuegen, neuerAktionspunkt } from "./posteingang-sql.ts";
import type { Schreibreihe } from "./schreibreihe.ts";

const TRANSKRIPT_ANHAENGEN_SQL = `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,$3,$4,$5)`;
const TRANSKRIPT_LOESCHEN_SQL = `DELETE FROM transcript_segment WHERE tenant_id = $1 AND call_id = $2 RETURNING role, text`;
const TRANSKRIPT_GESCHLOSSEN_SQL = `UPDATE call SET menu_only = COALESCE(menu_only, $3::boolean),
  transcript_closed_at = COALESCE(transcript_closed_at, $4) WHERE tenant_id = $1 AND id = $2`;

const TRANSKRIPT_STAND_SQL = `SELECT transcript_closed_at IS NOT NULL AS closed FROM call WHERE tenant_id = $1 AND id = $2`;

const ZUSAMMENFASSUNG_SQL = `UPDATE call SET summary = $3, result = $4::jsonb, inbox_entry_at = COALESCE(inbox_entry_at, $5),
  auswertung = CASE WHEN auswertung = '${AUSWERTUNG.OFFEN}' THEN '${AUSWERTUNG.FERTIG}' ELSE auswertung END
  WHERE tenant_id = $1 AND id = $2 AND transcript_closed_at IS NULL RETURNING auswertung`;
const beanspruchenSql = (frei: string): string => `UPDATE anruf_frist f SET faellig_um = $3::timestamptz, lease_bis = $3::timestamptz, versuche = 0 FROM call c
  WHERE c.tenant_id = $1 AND c.id = $2 AND c.auswertung = '${AUSWERTUNG.OFFEN}'
    AND f.call_id = c.id AND f.art = 'abfrage' AND ${frei}
  RETURNING c.transcript_closed_at IS NOT NULL AS geschlossen, c.summary_attempts`;
const ERGEBNIS_BEANSPRUCHEN_SQL = beanspruchenSql("f.faellig_um <= COALESCE($4::timestamptz, now())");
const ERGEBNIS_FUER_MELDUNG_BEANSPRUCHEN_SQL = beanspruchenSql(
  "c.summary_attempts = 0 AND (f.lease_bis IS NULL OR f.lease_bis <= COALESCE($4::timestamptz, now()))",
);
const ERGEBNIS_VERSCHIEBEN_SQL = `UPDATE anruf_frist SET faellig_um = $3::timestamptz, lease_bis = NULL WHERE tenant_id = $1 AND call_id = $2 AND art = 'abfrage'`;
const ERGEBNIS_SCHLIESSEN_SQL = `UPDATE call SET auswertung = CASE WHEN summary IS NULL THEN $3 ELSE '${AUSWERTUNG.FERTIG}' END
  WHERE tenant_id = $1 AND id = $2 AND auswertung = '${AUSWERTUNG.OFFEN}' RETURNING auswertung`;
const ERGEBNIS_FRIST_LOESCHEN_SQL = `DELETE FROM anruf_frist WHERE tenant_id = $1 AND call_id = $2 AND art = 'abfrage'`;

const TRANSKRIPT_FAELLIG_SQL = `SELECT DISTINCT call.id, call.tenant_id FROM transcript_segment s
  JOIN call ON call.id = s.call_id AND call.tenant_id = s.tenant_id
  WHERE call.transcript_closed_at IS NOT NULL OR (call.status <> 'active' AND call.ended_at IS NOT NULL
    AND anruf_frist_lesbar(call.ended_at, '-infinity') <= $3::timestamptz - interval '24 hours')`;
const VERSUCHE_JE_ANRUF = 3;
const VERSUCH_ABSTAND = `CASE WHEN summary_attempts >= 2 THEN interval '30 minutes' ELSE interval '5 minutes' END`;
const VERSUCH_FREI_AB = `COALESCE(summary_attempt_at + ${VERSUCH_ABSTAND}, '-infinity'::timestamptz)`;
const VERSUCH_BELEGEN_SQL = `WITH belegt AS (UPDATE call SET summary_attempt_at = $3::timestamptz, summary_attempts = summary_attempts + 1
  WHERE tenant_id = $1 AND id = $2 AND transcript_closed_at IS NULL AND summary_attempts < ${String(VERSUCHE_JE_ANRUF)}
  AND ${VERSUCH_FREI_AB} <= $3::timestamptz RETURNING id, summary_attempts, auswertung),
naechster AS (UPDATE anruf_frist f SET faellig_um = $3::timestamptz + ${VERSUCH_ABSTAND}, lease_bis = NULL
  FROM belegt WHERE f.call_id = belegt.id AND f.art = 'abfrage' AND belegt.auswertung = '${AUSWERTUNG.OFFEN}')
SELECT id FROM belegt`;
const VERSUCH_VERBRAUCHT_SQL = `SELECT summary_attempts >= ${String(VERSUCHE_JE_ANRUF)} AS verbraucht FROM call WHERE tenant_id = $1 AND id = $2 AND transcript_closed_at IS NULL`;

const TRANSKRIPT_LOG = "[transkript] loeschen fehlgeschlagen call=";
const TRANSKRIPT_WARTE_MELDUNG_S = 5;
const TRANSKRIPT_WARTE_MELDUNG_MS = TRANSKRIPT_WARTE_MELDUNG_S * MS_PER_SECOND;
const SCHON_ABGESCHLOSSEN = new Error("Transkript schon geschlossen");

const GESPRAECHSZEILEN = z.array(z.object({ role: z.string(), text: z.string() }));
const STAND = z.array(z.object({ closed: z.boolean() }));
const VERSUCHE = z.array(z.object({ verbraucht: z.boolean() }));
const BEANSPRUCHT = z.array(z.object({ geschlossen: z.boolean(), summary_attempts: z.coerce.number() }));
const AUSGEWERTET = z.array(z.object({ auswertung: z.string().nullable() }));

type Anrufkennung = Pick<GespeicherterAnruf, "id" | "tenantId">;

interface Zusammenfassung {
  summary?: string | null;
  result?: AnrufErgebnis | null;
  actionItems: string[];
  imPosteingang: boolean;
}

interface Stand {
  gespraechGesichert: boolean;
  auswertbar: boolean;
}

interface Aufraeumstand {
  geloescht: number;
  ueberfaellig: number;
}

interface Laeufer {
  withClient: <T>(arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
}

interface Schreibweg {
  schreibeMitVerbindung: <T>(callId: string, arbeit: (client: Verbindung) => Promise<T>) => Promise<T>;
  leseMitVerbindung: (callId: string, client: Verbindung) => Promise<GespeicherterAnruf | null>;
}

interface Abhaengigkeiten extends Schreibweg {
  runner: Laeufer;
  schreibeJeAnruf: Schreibreihe["schreibeJeAnruf"];
  lese: (callId: string) => Promise<GespeicherterAnruf | null>;
}

interface Aufraeumweg {
  runner: Parameters<typeof faelligeInPortionen>[0];
  schreiber: Laeufer;
}

interface Gespraechsverlauf {
  transkriptAnhaengen: (callId: string, zeile: { role: string; text: string | undefined }) => Promise<Transkriptzeile | undefined>;
  transkriptSchliessen: (callId: string) => Promise<void>;
  transkriptGeschlossen: (callId: string) => Promise<boolean>;
  zusammenfassungBelegen: (callId: string) => Promise<boolean>;
  zusammenfassungVerbraucht: (callId: string) => Promise<boolean>;
  zusammenfassungAbschliessen: (callId: string, zusammenfassung: Zusammenfassung) => Promise<boolean>;
  ergebnisBeanspruchen: (call: Anrufkennung, bis: string) => Promise<Stand | null>;
  ergebnisFuerMeldungBeanspruchen: (call: Anrufkennung, bis: string) => Promise<Stand | null>;
  ergebnisVerschieben: (call: Anrufkennung, faelligAt: string) => Promise<void>;
  ergebnisSchliessen: (call: Anrufkennung, auswertung: Auswertung) => Promise<void>;
}

const jetztIso = (): string => new Date(jetztMs()).toISOString();

async function transkriptSchliessenIn(client: Verbindung, { id, tenantId }: Anrufkennung, { vollstaendig = true } = {}): Promise<void> {
  const geloescht = GESPRAECHSZEILEN.parse((await client.query(TRANSKRIPT_LOESCHEN_SQL, [tenantId, id])).rows);
  const nurMenue = vollstaendig && geloescht.length > 0 ? nurTelefonmenue(geloescht) : null;
  await client.query(TRANSKRIPT_GESCHLOSSEN_SQL, [tenantId, id, nurMenue, jetztIso()]);
}

async function transkriptLoeschenEinzeln(client: Verbindung, call: Anrufkennung): Promise<boolean> {
  const wartet = stelleWecker(() => {
    console.warn(`[transkript] loeschen wartet auf eine Sperre seit ${String(TRANSKRIPT_WARTE_MELDUNG_S)}s call=${call.id}`);
  }, TRANSKRIPT_WARTE_MELDUNG_MS);
  try {
    await imMandantenArbeit(client, { tenantId: call.tenantId }, () => transkriptSchliessenIn(client, call));
    return true;
  } catch (err) {
    console.error(`${TRANSKRIPT_LOG}${call.id}:`, fehlerText(err));
    return false;
  } finally {
    loescheWecker(wartet);
  }
}

async function transkriptPortionLoeschen(
  schreiber: Laeufer,
  anrufe: Anrufkennung[],
): Promise<{ geloescht: number; verbunden: boolean }> {
  let geloescht = 0;
  for (const call of anrufe) {
    try {
      if (await schreiber.withClient((client) => transkriptLoeschenEinzeln(client, call))) geloescht += 1;
    } catch (err) {
      console.error(`${TRANSKRIPT_LOG}${call.id}:`, fehlerText(err));
      return { geloescht, verbunden: false };
    }
  }
  return { geloescht, verbunden: true };
}

export async function faelligeTranskripteLoeschen({ runner, schreiber }: Aufraeumweg): Promise<Aufraeumstand> {
  const summe = { geloescht: 0, ueberfaellig: 0 };
  try {
    for await (const zeilen of faelligeInPortionen(runner, TRANSKRIPT_FAELLIG_SQL, [jetztIso()])) {
      const anrufe = zeilen.map(({ id, tenant_id: tenantId }) => ({ id, tenantId }));
      const { geloescht, verbunden } = await transkriptPortionLoeschen(schreiber, anrufe);
      summe.geloescht += geloescht;
      summe.ueberfaellig += anrufe.length - geloescht;
      if (!verbunden) break;
    }
  } catch (err) {
    console.error("[transkript] lesen fehlgeschlagen:", fehlerText(err));
    summe.ueberfaellig += 1;
  }
  if (summe.geloescht > 0) console.log(`[transkript] geschlossen: ${String(summe.geloescht)} Anrufe`);
  return summe;
}

const macheAmGelesenenAnruf =
  ({ schreibeMitVerbindung, leseMitVerbindung }: Schreibweg) =>
  <T>(callId: string, arbeit: (client: Verbindung, call: GespeicherterAnruf) => Promise<T>): Promise<T | null> =>
    schreibeMitVerbindung(callId, async (client) => {
      const call = await leseMitVerbindung(callId, client);
      return call && arbeit(client, call);
    });

type AmGelesenenAnruf = ReturnType<typeof macheAmGelesenenAnruf>;

const abfragen = async (client: Verbindung, tenantId: string, [sql, werte]: [sql: string, werte: unknown[]]): Promise<unknown[]> =>
  (await imMandantenArbeit(client, { tenantId }, () => client.query(sql, werte))).rows;

function macheTranskript({ runner, schreibeJeAnruf, lese }: Abhaengigkeiten, amGelesenenAnruf: AmGelesenenAnruf): Pick<Gespraechsverlauf, "transkriptAnhaengen" | "transkriptSchliessen" | "transkriptGeschlossen"> {
  return {
    transkriptAnhaengen: (callId, { role, text }) => {
      const zeile = neueTranskriptzeile({ role, text, at: jetztDatum().toISOString() });
      return schreibeJeAnruf(callId, async () => {
        const call = await lese(callId);
        if (!call) return undefined;
        await runner.withClient((client) =>
          abfragen(client, call.tenantId, [TRANSKRIPT_ANHAENGEN_SQL, [callId, call.tenantId, zeile.role, zeile.text, zeile.at]]),
        );
        return zeile;
      });
    },
    async transkriptSchliessen(callId) {
      await amGelesenenAnruf(callId, (client, call) =>
        imMandantenArbeit(client, { tenantId: call.tenantId }, () => transkriptSchliessenIn(client, call)),
      );
    },
    async transkriptGeschlossen(callId) {
      const zeilen = await amGelesenenAnruf(callId, (client, { id, tenantId }) => abfragen(client, tenantId, [TRANSKRIPT_STAND_SQL, [tenantId, id]]));
      return STAND.parse(zeilen ?? [])[0]?.closed ?? false;
    },
  };
}

function macheVersuche(amGelesenenAnruf: AmGelesenenAnruf): Pick<Gespraechsverlauf, "zusammenfassungBelegen" | "zusammenfassungVerbraucht"> {
  return {
    async zusammenfassungBelegen(callId) {
      const belegt = await amGelesenenAnruf(callId, (client, { tenantId }) =>
        abfragen(client, tenantId, [VERSUCH_BELEGEN_SQL, [tenantId, callId, jetztIso()]]),
      );
      return belegt !== null && belegt.length > 0;
    },
    async zusammenfassungVerbraucht(callId) {
      const zeilen = await amGelesenenAnruf(callId, (client, { tenantId }) => abfragen(client, tenantId, [VERSUCH_VERBRAUCHT_SQL, [tenantId, callId]]));
      return VERSUCHE.parse(zeilen ?? [])[0]?.verbraucht ?? false;
    },
  };
}

async function zusammenfassungSchreiben(
  client: Verbindung,
  call: GespeicherterAnruf,
  { callId, summary, result, actionItems, imPosteingang }: Zusammenfassung & { callId: string },
): Promise<void> {
  const { tenantId } = call;
  for (const text of actionItems) {
    await aktionspunktEinfuegen(client, { callId, tenantId }, neuerAktionspunkt(callId, { text, type: "todo" }));
  }
  const werte = [tenantId, callId, summary ?? null, result ? JSON.stringify(result) : null, imPosteingang ? jetztDatum().toISOString() : null];
  const [gespeichert] = AUSGEWERTET.parse((await client.query(ZUSAMMENFASSUNG_SQL, werte)).rows);
  if (!gespeichert) throw SCHON_ABGESCHLOSSEN;
  if (gespeichert.auswertung) await client.query(ERGEBNIS_FRIST_LOESCHEN_SQL, [tenantId, callId]);
  await transkriptSchliessenIn(client, call);
}

async function zusammenfassungEinmal(client: Verbindung, call: GespeicherterAnruf, zusammenfassung: Zusammenfassung & { callId: string }): Promise<boolean> {
  try {
    await imMandantenArbeit(client, { tenantId: call.tenantId }, () => zusammenfassungSchreiben(client, call, zusammenfassung));
    return true;
  } catch (fehler) {
    if (fehler === SCHON_ABGESCHLOSSEN) return false;
    throw fehler;
  }
}

function macheErgebnisschritte({
  schreibeMitVerbindung,
}: Schreibweg): Pick<Gespraechsverlauf, "ergebnisBeanspruchen" | "ergebnisFuerMeldungBeanspruchen" | "ergebnisVerschieben" | "ergebnisSchliessen"> {
  const amAnruf = <T>({ id, tenantId }: Anrufkennung, arbeit: (client: Verbindung) => Promise<T>): Promise<T> =>
    schreibeMitVerbindung(id, (client) => imMandantenArbeit(client, { tenantId }, () => arbeit(client)));
  const beanspruche =
    (sql: string) =>
    (call: Anrufkennung, bis: string): Promise<Stand | null> =>
      amAnruf(call, async (client) => {
        const { rows } = await client.query(sql, [call.tenantId, call.id, bis, angehalteneZeit()]);
        const [beansprucht] = BEANSPRUCHT.parse(rows);
        if (!beansprucht) return null;
        const { geschlossen, summary_attempts: versuche } = beansprucht;
        return { gespraechGesichert: versuche > 0, auswertbar: !geschlossen && versuche < VERSUCHE_JE_ANRUF };
      });
  return {
    ergebnisBeanspruchen: beanspruche(ERGEBNIS_BEANSPRUCHEN_SQL),
    ergebnisFuerMeldungBeanspruchen: beanspruche(ERGEBNIS_FUER_MELDUNG_BEANSPRUCHEN_SQL),
    ergebnisVerschieben: (call, faelligAt) =>
      amAnruf(call, async (client) => {
        await client.query(ERGEBNIS_VERSCHIEBEN_SQL, [call.tenantId, call.id, faelligAt]);
      }),
    ergebnisSchliessen: (call, auswertung) =>
      amAnruf(call, async (client) => {
        const { rows } = await client.query(ERGEBNIS_SCHLIESSEN_SQL, [call.tenantId, call.id, auswertung]);
        const [geschlossen] = AUSGEWERTET.parse(rows);
        if (!geschlossen) return;
        await transkriptSchliessenIn(client, call, { vollstaendig: geschlossen.auswertung === AUSWERTUNG.FERTIG });
        await client.query(ERGEBNIS_FRIST_LOESCHEN_SQL, [call.tenantId, call.id]);
      }),
  };
}

export function macheGespraechsverlauf(abhaengigkeiten: Abhaengigkeiten): Gespraechsverlauf {
  const amGelesenenAnruf = macheAmGelesenenAnruf(abhaengigkeiten);
  return {
    ...macheTranskript(abhaengigkeiten, amGelesenenAnruf),
    ...macheVersuche(amGelesenenAnruf),
    ...macheErgebnisschritte(abhaengigkeiten),
    zusammenfassungAbschliessen: async (callId, zusammenfassung) =>
      (await amGelesenenAnruf(callId, (client, call) => zusammenfassungEinmal(client, call, { ...zusammenfassung, callId }))) ?? false,
  };
}
