export interface TextOrt {
  bestand: string;
  sprache: string;
  schluesselHash: string;
}

export interface TextAblage {
  lesen: (ort: TextOrt) => Promise<Record<string, string> | null>;
  ablegen: (ort: TextOrt, werte: Record<string, string>) => Promise<Record<string, string>>;
}

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: { werte: Record<string, string> }[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

const LESEN_SQL = `SELECT werte FROM texte_erzeugt WHERE bestand = $1 AND sprache = $2 AND schluessel_hash = $3`;
const ABLEGEN_SQL = `INSERT INTO texte_erzeugt (bestand, sprache, schluessel_hash, werte) VALUES ($1, $2, $3, $4::jsonb)
  ON CONFLICT DO NOTHING`;

const schluesselVon = ({ bestand, sprache, schluesselHash }: TextOrt) => [bestand, sprache, schluesselHash];

export function makePostgresTexteErzeugt(runner: Runner): TextAblage {
  const lesen: TextAblage["lesen"] = async (ort) => {
    const { rows } = await runner.withClient((client) => client.query(LESEN_SQL, schluesselVon(ort)));
    return rows[0]?.werte ?? null;
  };
  return {
    lesen,
    ablegen: async (ort, werte) => {
      await runner.withClient((client) => client.query(ABLEGEN_SQL, [...schluesselVon(ort), JSON.stringify(werte)]));
      return (await lesen(ort)) ?? werte;
    },
  };
}

export function makeSpeicherTexteErzeugt(): TextAblage {
  const ablage = new Map<string, Record<string, string>>();
  return {
    lesen: (ort) => Promise.resolve(ablage.get(JSON.stringify(schluesselVon(ort))) ?? null),
    ablegen: (ort, werte) => {
      const key = JSON.stringify(schluesselVon(ort));
      if (!ablage.has(key)) ablage.set(key, werte);
      return Promise.resolve(ablage.get(key) ?? werte);
    },
  };
}

export function macheTexteFassade(offenes: () => TextAblage | null | undefined): TextAblage {
  const speicher = makeSpeicherTexteErzeugt();
  const aktiv = () => offenes() ?? speicher;
  return {
    lesen: (ort) => aktiv().lesen(ort),
    ablegen: (ort, werte) => aktiv().ablegen(ort, werte),
  };
}
