const MELDEN_SQL = `INSERT INTO stripe_kunde_abgleich AS a (kunde, gemeldet_am) VALUES ($1, clock_timestamp())
  ON CONFLICT (kunde) DO UPDATE SET gemeldet_am = greatest(a.gemeldet_am, clock_timestamp())
  RETURNING gemeldet_am::text AS zeit`;
const UHR_SQL = "SELECT clock_timestamp()::text AS zeit";
const ERGEBNIS_SEIT_SQL = "SELECT ergebnis FROM stripe_kunde_abgleich WHERE kunde = $1 AND gelesen_am >= $2::timestamptz";
const ERLEDIGEN_SQL = `INSERT INTO stripe_kunde_abgleich AS a (kunde, gelesen_am, ergebnis) VALUES ($1, $2::timestamptz, $3::jsonb)
  ON CONFLICT (kunde) DO UPDATE SET gelesen_am = EXCLUDED.gelesen_am, ergebnis = EXCLUDED.ergebnis
  WHERE a.gelesen_am IS NULL OR a.gelesen_am < EXCLUDED.gelesen_am`;

interface Verbindung<Zeile> {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Zeile[] }>;
}

interface Laeufer<Zeile> {
  withClient: <T>(arbeit: (client: Verbindung<Zeile>) => Promise<T>) => Promise<T>;
}

interface StripeAbgleich<Ergebnis> {
  melde: (kunde: string) => Promise<string>;
  uhr: () => Promise<string>;
  ergebnisSeit: (kunde: string, zeit: string) => Promise<Ergebnis | null>;
  erledige: (kunde: string, gelesen: { gelesenAm: string; ergebnis?: Ergebnis }) => Promise<void>;
}

interface Antwort<Ergebnis> {
  zeit: string;
  ergebnis: Ergebnis | null;
}

export function makeStripeAbgleich<Ergebnis>({ runner, schreiber }: Record<"runner" | "schreiber", Laeufer<Antwort<Ergebnis>>>): StripeAbgleich<Ergebnis> {
  const zeitpunkt = async (laeufer: Laeufer<Antwort<Ergebnis>>, sql: string, werte: unknown[] = []): Promise<string> => {
    const { rows } = await laeufer.withClient((client) => client.query(sql, werte));
    if (!rows[0]) throw new Error("stripe_kunde_abgleich: Datenbank nennt keinen Zeitpunkt");
    return rows[0].zeit;
  };
  return {
    melde: (kunde) => zeitpunkt(schreiber, MELDEN_SQL, [kunde]),
    uhr: () => zeitpunkt(runner, UHR_SQL),
    async ergebnisSeit(kunde, zeit) {
      const { rows } = await runner.withClient((client) => client.query(ERGEBNIS_SEIT_SQL, [kunde, zeit]));
      return rows[0]?.ergebnis ?? null;
    },
    async erledige(kunde, { gelesenAm, ergebnis }) {
      const inhalt = ergebnis === undefined ? null : JSON.stringify(ergebnis);
      await schreiber.withClient((client) => client.query(ERLEDIGEN_SQL, [kunde, gelesenAm, inhalt]));
    },
  };
}
