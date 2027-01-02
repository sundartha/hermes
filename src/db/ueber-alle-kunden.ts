import { z } from "zod";
import { geltendeFristMs } from "./antwortfrist.ts";
import { verbindungVerwerfen } from "./arbeitsschritt.ts";
import { inEigenerTransaktion } from "./im-mandanten-arbeit.ts";
import { innerhalbVerbindungsfrist } from "./verbindungsfrist.ts";

const SYSTEM_LESER = "hermes_system_leser";
const GRUND = "Wechselt die Datenbankrolle";
const VERBINDUNG_TOT = "Lesen ueber alle Kunden: Datenbank antwortet nicht, Verbindung verworfen";
const VORRANG_DER_DATENBANKFRIST = 2;
const ABSTAND_NACH_ANTWORTFRIST_MS = 1_500;

const ERBENDE_EINTRAEGE_SQL = `SELECT quote_ident(pg_get_userbyid(m.member)) AS mitglied, quote_ident(pg_get_userbyid(m.grantor)) AS vergebender
  FROM pg_auth_members m JOIN pg_roles s ON s.oid = m.roleid JOIN pg_roles a ON a.rolname = current_user
  WHERE s.rolname = $1 AND m.inherit_option AND NOT a.rolsuper AND pg_has_role(a.oid, m.member, 'USAGE')`;

const ERBENDE_EINTRAEGE = z.array(z.object({ mitglied: z.string(), vergebender: z.string() }));

export interface Leser<Zeile> {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Laeufer<Zeile> {
  withClient: <T>(arbeit: (client: Leser<Zeile>) => Promise<T>) => Promise<T>;
}

export interface Angaben {
  werte?: unknown[];
  fristMs?: number | undefined;
}

function verbindungsgrenzeMs(fristMs: number | undefined): number | undefined {
  const restMs = geltendeFristMs(undefined);
  if (restMs !== undefined) return restMs + ABSTAND_NACH_ANTWORTFRIST_MS;
  return fristMs === undefined ? undefined : VORRANG_DER_DATENBANKFRIST * fristMs;
}

export async function liesUeberAlleKundenMitVerbindung<Zeile>(
  client: Leser<Zeile>,
  festeAbfrage: string,
  { werte = [], fristMs }: Angaben = {},
): Promise<Zeile[]> {
  const grenzeMs = verbindungsgrenzeMs(fristMs);
  const lesen = inEigenerTransaktion(client, { grund: GRUND, fristMs }, async () => {
    await client.query(`SET LOCAL ROLE ${SYSTEM_LESER}`);
    const { rows } = await client.query(festeAbfrage, werte);
    return rows;
  });
  if (grenzeMs === undefined) return lesen;
  return innerhalbVerbindungsfrist(lesen, {
    fristMs: grenzeMs,
    meldung: VERBINDUNG_TOT,
    verwerfen: (fehler) => { verbindungVerwerfen(client, fehler); },
  });
}

export function liesUeberAlleKunden<Zeile>(runner: Laeufer<Zeile>, festeAbfrage: string, angaben: Angaben = {}): Promise<Zeile[]> {
  return runner.withClient((client) => liesUeberAlleKundenMitVerbindung(client, festeAbfrage, angaben));
}

const reparaturBefehl = ({ mitglied, vergebender }: z.infer<typeof ERBENDE_EINTRAEGE>[number]) =>
  `GRANT ${SYSTEM_LESER} TO ${mitglied} WITH INHERIT FALSE, SET TRUE GRANTED BY ${vergebender};`;

export async function pruefeSystemLeserNichtGeerbt(client: Leser<unknown>): Promise<void> {
  const { rows } = await client.query(ERBENDE_EINTRAEGE_SQL, [SYSTEM_LESER]);
  if (rows.length === 0) return;
  throw new Error(
    `Die Anmeldung von Hermes erbt die Rolle ${SYSTEM_LESER} und saehe ohne Wechsel alle Kunden. ` +
      `Als Superuser ausfuehren, dann Hermes neu starten:\n${ERBENDE_EINTRAEGE.parse(rows).map(reparaturBefehl).join("\n")}`,
  );
}
