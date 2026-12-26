import pg from "pg";

const VERBINDUNG_FRIST_MS = 10_000;
const ABFRAGE_FRIST_MS = 60_000;
const GRUPPE_GROESSE = 200;
const GRUND_NICHT_ERREICHBAR = "datenbank_nicht_erreichbar";
const GRUND_FEHLER = "datenbank_fehler";
const NICHT_ERREICHBAR_CODES = Object.freeze(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"]);

export const TESTKUNDE_EMAIL_MUSTER = "^k6-bestand-([0-9]+)@last\\.invalid$";

const MANDANTEN_SQL = `SELECT tenant_id, min((regexp_match(email, $1))[1]::bigint)::text AS nummer FROM account GROUP BY tenant_id
  HAVING count(*) > 0 AND bool_and(email ~ $1) ORDER BY tenant_id`;

const NAECHSTE_NUMMER_SQL = `SELECT COALESCE(max((regexp_match(email, $1))[1]::bigint) + 1, 0)::text AS nummer FROM account WHERE email ~ $1`;

export class BestandDatenbankFehler extends Error {
  constructor(grund) {
    super(grund);
    this.name = "BestandDatenbankFehler";
    this.grund = grund;
  }
}

export function festerGrund(fehler) {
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

async function leseTestkunden(verbindung) {
  const { rows } = await verbindung.query(MANDANTEN_SQL, [TESTKUNDE_EMAIL_MUSTER]);
  return rows.map((zeile) => ({ mandant: zeile.tenant_id, nummer: Number(zeile.nummer) }));
}

export function testmandanten(verbindung) {
  return fest(async () => (await leseTestkunden(verbindung)).map(({ mandant }) => mandant));
}

async function leseGruppe(abfrage, mandanten, sql) {
  const anweisungen = mandanten.flatMap((mandant) => [`SELECT set_config('app.current_tenant', ${pg.escapeLiteral(String(mandant))}, true) AS mandant`, sql]);
  const ergebnisse = await abfrage(`BEGIN READ ONLY; ${anweisungen.join("; ")}; ROLLBACK`);
  const gelesene = ergebnisse.filter(({ command, fields }) => command === "SELECT" && fields[0].name !== "mandant");
  return gelesene.map(({ rows }) => rows);
}

export async function leseJeMandant(abfrage, mandanten, sql) {
  const zeilenJeMandant = [];
  for (let ab = 0; ab < mandanten.length; ab += GRUPPE_GROESSE) {
    zeilenJeMandant.push(...(await leseGruppe(abfrage, mandanten.slice(ab, ab + GRUPPE_GROESSE), sql)));
  }
  return zeilenJeMandant;
}

function lueckenloseBereiche(nummern) {
  const bereiche = [];
  for (const nummer of nummern.toSorted((links, rechts) => links - rechts)) {
    const letzter = bereiche.at(-1);
    if (letzter !== undefined && letzter.ab + letzter.kunden === nummer) letzter.kunden += 1;
    else bereiche.push({ ab: nummer, kunden: 1 });
  }
  return bereiche;
}

export function zaehleBestand(verbindung) {
  return fest(async () => {
    const testkunden = await leseTestkunden(verbindung);
    const mandanten = testkunden.map(({ mandant }) => mandant);
    const gezaehlt = await leseJeMandant((text) => verbindung.query(text), mandanten, "SELECT count(*)::text AS zahl FROM call");
    const anrufeJeMandant = gezaehlt.map(([{ zahl }]) => Number(zahl));
    const anrufe = anrufeJeMandant.reduce((summe, zahl) => summe + zahl, 0);
    const ohneAnruf = anrufeJeMandant.filter((zahl) => zahl === 0).length;
    const bereiche = lueckenloseBereiche(testkunden.filter((_kunde, stelle) => anrufeJeMandant[stelle] > 0).map(({ nummer }) => nummer));
    const { rows } = await verbindung.query(NAECHSTE_NUMMER_SQL, [TESTKUNDE_EMAIL_MUSTER]);
    return { kunden: mandanten.length, anrufe, ohneAnruf, naechsteNummer: Number(rows[0].nummer), bereiche };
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

export async function oeffneBestandDatenbank(adresse, { abfrageFristMs = ABFRAGE_FRIST_MS } = {}) {
  pruefeTls(adresse);
  const verbindung = new pg.Client({
    connectionString: adresse,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: VERBINDUNG_FRIST_MS,
    statement_timeout: abfrageFristMs,
  });
  verbindung.on("error", () => undefined);
  await verbindung.connect().catch(() => {
    throw new BestandDatenbankFehler(GRUND_NICHT_ERREICHBAR);
  });
  return {
    abfrage: (text, werte) => verbindung.query(text, werte),
    groesse: () => groesse(verbindung),
    zaehleBestand: () => zaehleBestand(verbindung),
    schliessen: () => verbindung.end().catch(() => undefined),
  };
}

export async function mitDatenbank(oeffne, adresse, arbeit) {
  const datenbank = await oeffne(adresse);
  try {
    return await arbeit(datenbank);
  } finally {
    await datenbank.schliessen();
  }
}
