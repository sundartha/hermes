import pg from "pg";

const VERBINDUNG_FRIST_MS = 10_000;
const ABFRAGE_FRIST_MS = 60_000;
const GRUPPE_GROESSE = 200;
export const LOESCHEN_GRUPPE = 100;
const GRUND_NICHT_AUSGESETZT = "staging_nicht_ausgesetzt";
const GRUND_NICHT_ERREICHBAR = "datenbank_nicht_erreichbar";
const GRUND_FEHLER = "datenbank_fehler";
const NICHT_ERREICHBAR_CODES = Object.freeze(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

export const TESTKUNDE_EMAIL_MUSTER = "^k6-bestand-[0-9]+@last\\.invalid$";

const MANDANTEN_SQL = `SELECT tenant_id FROM account GROUP BY tenant_id
  HAVING count(*) > 0 AND bool_and(email ~ $1) ORDER BY tenant_id`;

export class BestandDatenbankFehler extends Error {
  constructor(grund) {
    super(grund);
    this.name = "BestandDatenbankFehler";
  }
}

function festerGrund(fehler) {
  if (fehler instanceof BestandDatenbankFehler) return fehler;
  const erreichbar = typeof fehler?.code === "string" && NICHT_ERREICHBAR_CODES.includes(fehler.code);
  return new BestandDatenbankFehler(erreichbar || /timeout|terminated|ended/i.test(String(fehler?.message)) ? GRUND_NICHT_ERREICHBAR : GRUND_FEHLER);
}

async function fest(arbeit) {
  try {
    return await arbeit();
  } catch (fehler) {
    throw festerGrund(fehler);
  }
}

export function groesse(verbindung) {
  return fest(async () => {
    const { rows } = await verbindung.query("SELECT pg_database_size(current_database())::text AS bytes");
    return Number(rows[0].bytes);
  });
}

export function testmandanten(verbindung) {
  return fest(async () => {
    const { rows } = await verbindung.query(MANDANTEN_SQL, [TESTKUNDE_EMAIL_MUSTER]);
    return rows.map((zeile) => zeile.tenant_id);
  });
}

async function zaehleGruppe(verbindung, mandanten) {
  const anweisungen = mandanten.flatMap((mandant) => [
    `SELECT set_config('app.current_tenant', ${verbindung.escapeLiteral(String(mandant))}, true)`,
    "SELECT count(*)::text AS zahl FROM call",
  ]);
  const ergebnisse = [].concat(await verbindung.query(`BEGIN READ ONLY; ${anweisungen.join("; ")}; ROLLBACK`));
  const zaehlungen = ergebnisse.filter((ergebnis) => ergebnis.fields[0]?.name === "zahl");
  return zaehlungen.reduce((summe, ergebnis) => summe + Number(ergebnis.rows[0].zahl), 0);
}

export function zaehleBestand(verbindung) {
  return fest(async () => {
    const mandanten = await testmandanten(verbindung);
    let anrufe = 0;
    for (let ab = 0; ab < mandanten.length; ab += GRUPPE_GROESSE) {
      anrufe += await zaehleGruppe(verbindung, mandanten.slice(ab, ab + GRUPPE_GROESSE));
    }
    return { kunden: mandanten.length, anrufe };
  });
}

const TABELLEN_SQL = "SELECT DISTINCT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name = 'tenant_id' ORDER BY c.table_name";

const FREMDSCHLUESSEL_SQL = `SELECT child.relname AS kind, parent.relname AS eltern FROM pg_constraint c
  JOIN pg_class child ON child.oid = c.conrelid JOIN pg_class parent ON parent.oid = c.confrelid
  WHERE c.contype = 'f' AND child.relnamespace = 'public'::regnamespace AND parent.relnamespace = 'public'::regnamespace AND child.oid <> parent.oid`;

export function kinderZuerst(tabellen, kanten) {
  const offen = new Map(tabellen.map((tabelle) => [tabelle, new Set()]));
  for (const { kind, eltern } of kanten) if (offen.has(kind) && offen.has(eltern)) offen.get(eltern).add(kind);
  const folge = [];
  while (offen.size > 0) {
    const bereit = [...offen.keys()].filter((tabelle) => [...offen.get(tabelle)].every((kind) => !offen.has(kind)));
    const naechste = bereit.length > 0 ? bereit : [...offen.keys()].slice(0, 1);
    for (const tabelle of naechste) {
      folge.push(tabelle);
      offen.delete(tabelle);
    }
  }
  return folge;
}

const FREMDSCHLUESSEL_SPALTEN_SQL = `SELECT DISTINCT child.relname AS tabelle, a.attname AS spalte FROM pg_constraint c
  JOIN pg_class child ON child.oid = c.conrelid JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
  WHERE c.contype = 'f' AND child.relnamespace = 'public'::regnamespace AND child.relkind = 'r'`;
const HILFSINDEX_VORSATZ = "hermes_last_loeschen_";
const BEZEICHNER_LAENGE_MAX = 63;

function hilfsindexName(tabelle, spalte) {
  return `${HILFSINDEX_VORSATZ}${tabelle}_${spalte}`.slice(0, BEZEICHNER_LAENGE_MAX);
}

async function legeHilfsindizesAn(verbindung, tabellen) {
  const { rows } = await verbindung.query(FREMDSCHLUESSEL_SPALTEN_SQL);
  const ziele = new Map(tabellen.map((tabelle) => [`${tabelle}.tenant_id`, { tabelle, spalte: "tenant_id" }]));
  for (const { tabelle, spalte } of rows) ziele.set(`${tabelle}.${spalte}`, { tabelle, spalte });
  const angelegt = [];
  for (const { tabelle, spalte } of ziele.values()) {
    const name = hilfsindexName(tabelle, spalte);
    const sql = `CREATE INDEX IF NOT EXISTS ${verbindung.escapeIdentifier(name)} ON ${verbindung.escapeIdentifier(tabelle)} (${verbindung.escapeIdentifier(spalte)})`;
    if (await verbindung.query(sql).then(() => true, () => false)) angelegt.push(name);
  }
  return angelegt;
}

async function entferneHilfsindizes(verbindung, namen) {
  for (const name of namen) await verbindung.query(`DROP INDEX IF EXISTS ${verbindung.escapeIdentifier(name)}`).catch(() => undefined);
}

async function loescheMandant(verbindung, tabellen, mandant) {
  const anweisungen = [
    `SELECT set_config('app.current_tenant', ${verbindung.escapeLiteral(String(mandant))}, true)`,
    ...tabellen.map((tabelle) => `DELETE FROM ${verbindung.escapeIdentifier(tabelle)} WHERE tenant_id = ${verbindung.escapeLiteral(String(mandant))}`),
    `DELETE FROM tenant WHERE id = ${verbindung.escapeLiteral(String(mandant))}`,
  ];
  await verbindung.query(anweisungen.join("; "));
}

async function loescheGruppe(verbindung, { tabellen, mandanten, vorCommit }) {
  await verbindung.query("BEGIN");
  try {
    for (const mandant of mandanten) await loescheMandant(verbindung, tabellen, mandant);
    if ((await vorCommit()) !== true) throw new BestandDatenbankFehler(GRUND_NICHT_AUSGESETZT);
    await verbindung.query("COMMIT");
  } catch (fehler) {
    await verbindung.query("ROLLBACK").catch(() => undefined);
    throw fehler;
  }
}

export function loescheBestand(verbindung, { vorCommit }) {
  return fest(async () => {
    const mandanten = await testmandanten(verbindung);
    const { rows } = await verbindung.query(TABELLEN_SQL);
    const { rows: kanten } = await verbindung.query(FREMDSCHLUESSEL_SQL);
    const tabellen = kinderZuerst(rows.map((zeile) => zeile.table_name), kanten);
    const hilfsindizes = mandanten.length > 0 ? await legeHilfsindizesAn(verbindung, tabellen) : [];
    try {
      for (let ab = 0; ab < mandanten.length; ab += LOESCHEN_GRUPPE) {
        await loescheGruppe(verbindung, { tabellen, mandanten: mandanten.slice(ab, ab + LOESCHEN_GRUPPE), vorCommit });
      }
    } finally {
      await entferneHilfsindizes(verbindung, hilfsindizes);
    }
    return mandanten.length;
  });
}

const SCHWACHE_MODI = Object.freeze(["disable", "allow", "prefer", "no-verify"]);
const FREMDE_TLS_PARAMETER = Object.freeze(["ssl", "uselibpqcompat", "sslrootcert", "sslcert", "sslkey"]);
const GRUND_OHNE_TLS = "datenbank_ohne_tls";

function pruefeTls(adresse) {
  let parameter;
  try {
    parameter = new URL(adresse).searchParams;
  } catch {
    throw new BestandDatenbankFehler(GRUND_FEHLER);
  }
  if (FREMDE_TLS_PARAMETER.some((name) => parameter.has(name))) throw new BestandDatenbankFehler(GRUND_OHNE_TLS);
  const modi = parameter.getAll("sslmode");
  if (modi.length > 1 || modi.some((modus) => SCHWACHE_MODI.includes(modus))) throw new BestandDatenbankFehler(GRUND_OHNE_TLS);
}

export async function oeffneBestandDatenbank(adresse) {
  pruefeTls(adresse);
  const verbindung = new pg.Client({
    connectionString: adresse,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: VERBINDUNG_FRIST_MS,
    statement_timeout: ABFRAGE_FRIST_MS,
  });
  verbindung.on("error", () => undefined);
  await verbindung.connect().catch(() => {
    throw new BestandDatenbankFehler(GRUND_NICHT_ERREICHBAR);
  });
  return {
    groesse: () => groesse(verbindung),
    zaehleBestand: () => zaehleBestand(verbindung),
    loescheBestand: (optionen) => loescheBestand(verbindung, optionen),
    schliessen: () => verbindung.end().catch(() => undefined),
  };
}
