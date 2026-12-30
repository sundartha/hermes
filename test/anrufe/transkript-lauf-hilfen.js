import { isoVor } from "../_iel-inbound-harness.js";
import { exporteAbJetzt } from "../gemeinsam/otlp-empfaenger.js";

const MINUTENTAKT_MS = 60_000;
const MS_JE_S = 1000;
const TAKT_AUF_SIGNAL = [
  "const echt = globalThis.setInterval;",
  "const laeufe = [];",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${MINUTENTAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  laeufe.push(() => funktion(...rest));",
  "  return echt(() => {}, ms);",
  "};",
  'process.on("SIGUSR2", () => { for (const lauf of laeufe) lauf(); });',
].join("\n");

export const MINUTENTAKT_AUF_SIGNAL = Object.freeze({
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(TAKT_AUF_SIGNAL)}`,
});

export const starteMinutenlauf = (srv) => srv.child.kill("SIGUSR2");

export const KENNZAHL_UEBERFAELLIG = "hermes.transcript.overdue";

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);

export function ueberfaelligIn(export_) {
  const punkte = metrikenVon(export_).filter(({ name }) => name === KENNZAHL_UEBERFAELLIG).flatMap((m) => m.sum.dataPoints);
  if (punkte.length === 0) return null;
  return punkte.reduce((summe, punkt) => summe + Number(punkt.asInt ?? punkt.asDouble), 0);
}

export const STUNDE_MS = 3_600_000;
export const MINUTE_MS = 60_000;
export const vorMs = (ms) => isoVor(ms / MS_JE_S);

export const ANRUF_ANLEGEN_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, 'tok_' || $1, 'outbound', 'active', '+4930555800001', '+4915112348555', 'Termin vereinbaren', $3, $3, 600, 'telnyx')`;
export const ZEILE_ANLEGEN_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, $3, $4, $5)";
export const ANRUF_BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1";
export const STAND_SQL = `SELECT transcript_closed_at,
  (SELECT count(*)::int FROM transcript_segment s WHERE s.call_id = c.id) AS zeilen
  FROM call c WHERE c.id = $1`;
export const FRIST_SQL = `SELECT (transcript_delete_by::timestamptz = ended_at::timestamptz + interval '24 hours') AS frist_passt
  FROM call WHERE id = $1`;

export const GESPRAECH = [
  { role: "agent", text: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel." },
  { role: "caller", text: "Praxis Dr. Beispiel, Dienstag 14 Uhr passt." },
  { role: "agent", text: "Danke, dann ist Dienstag 14 Uhr eingetragen." },
];

export async function beendetOhneSchliessen(sql, { callId, tenantId, endeVorMs }) {
  const beginn = vorMs(endeVorMs + 5 * MINUTE_MS);
  await sql(ANRUF_ANLEGEN_SQL, [callId, tenantId, beginn]);
  for (const zeile of GESPRAECH) await sql(ZEILE_ANLEGEN_SQL, [callId, tenantId, zeile.role, zeile.text, beginn]);
  await sql(ANRUF_BEENDEN_SQL, [callId, vorMs(endeVorMs)]);
}

export const LOESCHEN_GESPERRT_TEXT = "Loeschen gesperrt 8555";
const SPERRE_FUNKTION_SQL = `CREATE OR REPLACE FUNCTION transkript_loeschen_gesperrt_8555() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${LOESCHEN_GESPERRT_TEXT}'; END $$ LANGUAGE plpgsql`;

export async function sperreLoeschen(sql, callIds) {
  const liste = callIds.map((id) => `'${id}'`).join(", ");
  await sql(SPERRE_FUNKTION_SQL);
  await sql(`CREATE TRIGGER transkript_loeschen_gesperrt_8555 BEFORE DELETE ON transcript_segment
    FOR EACH ROW WHEN (OLD.call_id IN (${liste})) EXECUTE FUNCTION transkript_loeschen_gesperrt_8555()`);
}

export const gibLoeschenFrei = (sql) => sql("DROP TRIGGER transkript_loeschen_gesperrt_8555 ON transcript_segment");

export const zeilenMit = (text, teil) => text.split("\n").filter((zeile) => zeile.includes(teil));

const LAUF_PRAEFIX = "[transkript] ";
const ANFAENGE_EINZELNER_MELDUNGEN = ["loeschen ", "geschlossen:"];
const istEinzelneMeldung = (zeile) => ANFAENGE_EINZELNER_MELDUNGEN.some((anfang) => zeile.slice(LAUF_PRAEFIX.length).startsWith(anfang));

export function laufGescheitertZeile(text) {
  return text.split("\n").find((zeile) => zeile.startsWith(LAUF_PRAEFIX) && !istEinzelneMeldung(zeile));
}

const UNLESBAR_NAME = "transcript_segment_unlesbar_8794";
export const machTranskripteUnlesbar = (sql) => sql(`ALTER TABLE transcript_segment RENAME TO ${UNLESBAR_NAME}`);
export const machTranskripteLesbar = (sql) => sql(`ALTER TABLE ${UNLESBAR_NAME} RENAME TO transcript_segment`);

export const SUCHTEXT_IM_HANDBUCH_TRANSKRIPT_UEBERFAELLIG = "[transkript] loeschen fehlgeschlagen call=";

export const ueberfaelligWerte = (exporte) => exporte.map(ueberfaelligIn).filter((wert) => wert !== null);

export async function ueberfaelligImNaechstenExport({ t, srv, empfaenger }) {
  const danachErfasste = exporteAbJetzt(empfaenger);
  const naechster = () => {
    const [wert] = ueberfaelligWerte(danachErfasste());
    return wert === undefined ? undefined : { wert };
  };
  return (await srv.warteBis(t, naechster, [empfaenger.ereignisse])).wert;
}
