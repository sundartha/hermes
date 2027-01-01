import { ZaehlenderClient } from "./zaehlender-client.ts";

export const POOL_GRENZEN = Object.freeze({
  maxHaupt: 6,
  maxPortal: 10,
  connectionTimeoutMillis: 10_000,
  statementTimeoutMs: 30_000,
  startStatementTimeoutMs: 300_000,
});

type PoolUeberschreibung = Record<string, unknown>;
interface Anweisung {
  text: string;
  params: string[];
}
interface PoolHoerer {
  on: {
    (ereignis: "acquire", hoerer: (client: ClientHoerer) => void): unknown;
    (ereignis: "release", hoerer: (fehler: unknown, client: ClientHoerer) => void): unknown;
  };
}
interface ClientHoerer {
  on: (ereignis: "error", hoerer: (fehler: Error) => void) => unknown;
  removeListener: (ereignis: "error", hoerer: (fehler: Error) => void) => unknown;
}

interface PoolOptionen extends PoolUeberschreibung {
  connectionString: string;
  max: number;
  connectionTimeoutMillis: number;
  Client: typeof ZaehlenderClient;
}

function poolOptionen(connectionString: string, max: number, ueberschreibungen: PoolUeberschreibung = {}): PoolOptionen {
  return {
    connectionString,
    max,
    connectionTimeoutMillis: POOL_GRENZEN.connectionTimeoutMillis,
    Client: ZaehlenderClient,
    ...ueberschreibungen,
  };
}

interface DatenbankAdressen {
  databaseUrl: string;
  poolerUrl?: string | undefined;
}

function verteilerPort(poolerUrl: string): string {
  const port = URL.canParse(poolerUrl) ? new URL(poolerUrl).port : "";
  if (!port) throw new Error("fehlt/ungueltig: DATABASE_POOLER_URL");
  return port;
}

export function laufendeAdresse({ databaseUrl, poolerUrl }: DatenbankAdressen): string {
  if (!databaseUrl || !poolerUrl) return databaseUrl;
  const adresse = new URL(databaseUrl);
  adresse.port = verteilerPort(poolerUrl);
  return adresse.href;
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
  pool.on("acquire", (client) => {
    const meldung = (fehler: Error) => {
      console.error(clientFehlerZeile(name, fehler));
    };
    hoerer.set(client, meldung);
    client.on("error", meldung);
  });
  pool.on("release", (_fehler, client) => {
    const meldung = hoerer.get(client);
    if (meldung) client.removeListener("error", meldung);
    hoerer.delete(client);
  });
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
