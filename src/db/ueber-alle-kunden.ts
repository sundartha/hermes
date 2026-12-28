import { inEigenerTransaktion, type Verwerfen } from "./im-mandanten-arbeit.ts";

const SYSTEM_LESER = "hermes_system_leser";
const GRUND = "Wechselt die Datenbankrolle";

const ERBENDE_EINTRAEGE_SQL = `SELECT quote_ident(pg_get_userbyid(m.member)) AS mitglied, quote_ident(pg_get_userbyid(m.grantor)) AS vergebender
  FROM pg_auth_members m JOIN pg_roles s ON s.oid = m.roleid JOIN pg_roles a ON a.rolname = current_user
  WHERE s.rolname = $1 AND m.inherit_option AND NOT a.rolsuper AND pg_has_role(a.oid, m.member, 'USAGE')`;

interface ErbenderEintrag {
  mitglied: string;
  vergebender: string;
}

interface Leser<Zeile> {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Laeufer<Zeile> {
  withClient: <T>(arbeit: (client: Leser<Zeile>, verwerfen: Verwerfen) => Promise<T>) => Promise<T>;
}

export function liesUeberAlleKunden<Zeile>(runner: Laeufer<Zeile>, festeAbfrage: string, werte: unknown[] = []): Promise<Zeile[]> {
  return runner.withClient((client, verwerfen) =>
    inEigenerTransaktion(client, { grund: GRUND, verwerfen }, async () => {
      await client.query(`SET LOCAL ROLE ${SYSTEM_LESER}`);
      const { rows } = await client.query(festeAbfrage, werte);
      return rows;
    }),
  );
}

const reparaturBefehl = ({ mitglied, vergebender }: ErbenderEintrag) =>
  `GRANT ${SYSTEM_LESER} TO ${mitglied} WITH INHERIT FALSE, SET TRUE GRANTED BY ${vergebender};`;

export async function pruefeSystemLeserNichtGeerbt(client: Leser<ErbenderEintrag>): Promise<void> {
  const { rows } = await client.query(ERBENDE_EINTRAEGE_SQL, [SYSTEM_LESER]);
  if (rows.length === 0) return;
  throw new Error(
    `Die Anmeldung von Hermes erbt die Rolle ${SYSTEM_LESER} und saehe ohne Wechsel alle Kunden. ` +
      `Als Superuser ausfuehren, dann Hermes neu starten:\n${rows.map(reparaturBefehl).join("\n")}`,
  );
}
