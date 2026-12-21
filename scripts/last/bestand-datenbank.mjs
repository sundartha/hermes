import pg from "pg";

const VERBINDUNG_FRIST_MS = 10_000;
const ABFRAGE_FRIST_MS = 60_000;
const GRUPPE_GROESSE = 200;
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
  let anrufe = 0;
  await verbindung.query("BEGIN READ ONLY");
  try {
    for (const mandant of mandanten) {
      await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [mandant]);
      const { rows } = await verbindung.query("SELECT count(*)::text AS zahl FROM call");
      anrufe += Number(rows[0].zahl);
    }
  } finally {
    await verbindung.query("ROLLBACK");
  }
  return anrufe;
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

export async function oeffneBestandDatenbank(adresse) {
  const verbindung = new pg.Client({
    connectionString: adresse,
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
    schliessen: () => verbindung.end().catch(() => undefined),
  };
}
