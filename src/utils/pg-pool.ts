export const POOL_GRENZEN = Object.freeze({
  maxHaupt: 6,
  maxPortal: 10,
  maxWarteschlange: 8,
  connectionTimeoutMillis: 10_000,
  statementTimeoutMs: 30_000,
  flushStatementTimeoutMs: 120_000,
  startStatementTimeoutMs: 300_000,
  datenbankBudget: 80,
  instanzen: 2,
  zusatzInstanzenBeimDeploy: 1,
});

type PoolUeberschreibung = Record<string, unknown>;
interface Anweisung {
  text: string;
  params: string[];
}
interface PoolHoerer {
  on: (ereignis: string, hoerer: (...argumente: never[]) => void) => unknown;
}
interface ClientHoerer {
  on: (ereignis: "error", hoerer: (fehler: Error) => void) => unknown;
  removeListener: (ereignis: "error", hoerer: (fehler: Error) => void) => unknown;
}

interface PoolOptionen extends PoolUeberschreibung {
  connectionString: string;
  max: number;
  connectionTimeoutMillis: number;
  statement_timeout: number;
}

function poolOptionen(connectionString: string, max: number, ueberschreibungen: PoolUeberschreibung = {}): PoolOptionen {
  return {
    connectionString,
    max,
    connectionTimeoutMillis: POOL_GRENZEN.connectionTimeoutMillis,
    statement_timeout: POOL_GRENZEN.statementTimeoutMs,
    ...ueberschreibungen,
  };
}

function verlangeAdresse(connectionString: string): void {
  if (!connectionString) {
    throw new Error("DATABASE_URL fehlt - ohne Datenbankadresse wird kein Pool angelegt.");
  }
}

export function hauptPoolOptionen(connectionString: string, ueberschreibungen?: PoolUeberschreibung): PoolOptionen {
  verlangeAdresse(connectionString);
  return poolOptionen(connectionString, POOL_GRENZEN.maxHaupt, ueberschreibungen);
}

export function portalPoolOptionen(connectionString: string, ueberschreibungen?: PoolUeberschreibung): PoolOptionen {
  verlangeAdresse(connectionString);
  return poolOptionen(connectionString, POOL_GRENZEN.maxPortal, ueberschreibungen);
}

export function poolFehlerZeile(name: string, fehler: Error): string {
  return `[pool:${name}] Verbindung im Leerlauf verloren: ${fehler.message}`;
}

export function clientFehlerZeile(name: string, fehler: Error): string {
  return `[pool:${name}] Verbindungsfehler: ${fehler.message}`;
}

export function ueberwacheClients(pool: PoolHoerer, name: string): void {
  const hoerer = new Map<ClientHoerer, (fehler: Error) => void>();
  pool.on("acquire", (client: ClientHoerer) => {
    const meldung = (fehler: Error) => {
      console.error(clientFehlerZeile(name, fehler));
    };
    hoerer.set(client, meldung);
    client.on("error", meldung);
  });
  pool.on("release", (_fehler: unknown, client: ClientHoerer) => {
    const meldung = hoerer.get(client);
    if (meldung) client.removeListener("error", meldung);
    hoerer.delete(client);
  });
}

export function flushAnfang(): Anweisung[] {
  return [
    { text: "BEGIN", params: [] },
    {
      text: `SELECT set_config('statement_timeout', $1, true)`,
      params: [String(POOL_GRENZEN.flushStatementTimeoutMs)],
    },
  ];
}

function sitzungsFrist(millisekunden: number): Anweisung {
  return {
    text: `SELECT set_config('statement_timeout', $1, false)`,
    params: [String(millisekunden)],
  };
}

interface StartFrist {
  anheben: Anweisung;
  zuruecksetzen: Anweisung;
}

export function startFrist(): StartFrist {
  return {
    anheben: sitzungsFrist(POOL_GRENZEN.startStatementTimeoutMs),
    zuruecksetzen: sitzungsFrist(POOL_GRENZEN.statementTimeoutMs),
  };
}
