import { readFileSync } from "node:fs";
import pg from "pg";

import { monotonMs } from "../../src/utils/zeitquelle.ts";
import { SYSTEM_LESER } from "./system-leser.js";
import { datenbankLoeschenWennFrei, nameMitProzess, resteLoeschen, rolleLoeschenWennFrei, unterSperre } from "./testdatenbank-namen.js";

export const POSTGRES_VARIABLE = "HERMES_TEST_POSTGRES_URL";
const OHNE_POSTGRES = `kein Postgres, übersprungen (${POSTGRES_VARIABLE} fehlt)`;
const SQUAWK = readFileSync(new URL("../../tools/basis/squawk.toml", import.meta.url), "utf8");
const HAUPTVERSION = /^pg_version = "(\d+)\./m;
const aufgeraeumt = new Map();
const { Client } = pg;
const { arrayParser, builtins } = pg.types;
const BYTEA_KENNUNG = "\\x";
const PRUEFWERT_ZEICHEN = 32;
const KENNUNG = "hermes-testdatenbank-auf-postgres:";
const UNBENUTZT_NACH_TAGEN = 7;
const VORLAGEN_SQL = `SELECT datname AS name, shobj_description(oid, 'pg_database') AS vermerk,
  to_char(current_date, 'YYYY-MM-DD') AS heute, to_char(current_date - $1::int, 'YYYY-MM-DD') AS grenze
  FROM pg_database WHERE datname ~ '^hermes_vorlage_[0-9a-f]+$'`;
const LEER_ANLEGEN = "TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'C' LC_CTYPE 'C.UTF-8' STRATEGY FILE_COPY";
const OHNE_TRANSAKTION = "I";
const TRANSAKTION_ABGEBROCHEN = "E";
const OHNE_ROLLE = "none";
const uhrErsetzen = (name, einstellung, art) => `ALTER FUNCTION pg_catalog.${name}() RENAME TO ${name}_echt;
CREATE FUNCTION pg_catalog.${name}() RETURNS timestamptz LANGUAGE sql ${art} PARALLEL SAFE
  AS $$ SELECT coalesce(nullif(current_setting('${einstellung}', true), '')::timestamptz, pg_catalog.${name}_echt()) $$;`;
const UHR_SQL = [
  uhrErsetzen("now", "hermes.uhr_beginn", "STABLE"),
  uhrErsetzen("transaction_timestamp", "hermes.uhr_beginn", "STABLE"),
  uhrErsetzen("statement_timestamp", "hermes.uhr_beginn", "STABLE"),
  uhrErsetzen("clock_timestamp", "hermes.uhr", "VOLATILE"),
].join("\n");
const ROLLENBEFEHL = /\b(?:CREATE|ALTER|DROP)\s+(?:ROLE|USER|GROUP)\b/i;
const TEXT_ODER_SERVERBEFEHL = new RegExp(
  [
    String.raw`--.*|/\*[\s\S]*?\*/|'(?:[^']|'')*'|"(?:[^"]|"")*"`,
    String.raw`(?<rumpf>(?<marke>\$\w*\$)[\s\S]*?\k<marke>)`,
    String.raw`\b(?<verb>CREATE|ALTER|DROP)\s+(?:ROLE|USER|GROUP)\s+(?<rolle>"[^"]+"|\w+)(?:'(?:[^']|'')*'|[^;'])*`,
    String.raw`\b(?:GRANT|REVOKE)\b[^;']*?\bON\s+DATABASE\s+(?<datenbank>[^;]+?)\s+(?:TO|FROM)\b`,
  ].join("|"),
  "gi",
);
const LESEROLLE = "kennzahlen_leser";
const NICHTS_TUN = "DO $hermes$ BEGIN END $hermes$";
const ZAEHLT_ALS_AENDERUNG = new Set(["INSERT", "UPDATE", "DELETE", "COPY", "MERGE"]);
const FELDTYPEN_DER_LISTEN = "SELECT typarray::int AS liste, oid::int AS element FROM pg_type WHERE typarray <> 0";

export function hauptversionLautSquawk() {
  return Number(HAUPTVERSION.exec(SQUAWK)[1]);
}

async function verbunden(adresse) {
  const verbindung = new Client({ connectionString: adresse });
  verbindung.on("error", () => undefined);
  await verbindung.connect();
  return verbindung;
}

export async function mitVerbindung(adresse, arbeit) {
  const verbindung = await verbunden(adresse);
  try {
    return await arbeit(verbindung);
  } finally {
    await verbindung.end();
  }
}

function resteEinmalLoeschen(adresse) {
  if (!aufgeraeumt.has(adresse)) aufgeraeumt.set(adresse, mitVerbindung(adresse, resteLoeschen));
  return aufgeraeumt.get(adresse);
}

export function adresseFuer(adresse, datenbank) {
  const url = new URL(adresse);
  url.pathname = `/${datenbank}`;
  return url.href;
}

async function aufraeumen(verwaltung, offene, datenbank) {
  await Promise.allSettled(offene.map((verbindung) => verbindung.end()));
  try {
    await verwaltung.query(`DROP DATABASE IF EXISTS ${datenbank} WITH (FORCE)`);
  } finally {
    await verwaltung.end();
  }
}

export function adresseOderUeberspringen(t) {
  const adresse = process.env[POSTGRES_VARIABLE];
  if (adresse) return adresse;
  t.diagnostic(OHNE_POSTGRES);
  t.skip(OHNE_POSTGRES);
  return null;
}

export async function echteDatenbank(t) {
  const adresse = adresseOderUeberspringen(t);
  if (!adresse) return null;
  await resteEinmalLoeschen(adresse);
  const verwaltung = await verbunden(adresse);
  const datenbank = nameMitProzess("test");
  try {
    await verwaltung.query(`CREATE DATABASE ${datenbank}`);
  } catch (fehler) {
    await verwaltung.end();
    throw fehler;
  }
  const offene = [];
  t.after(() => aufraeumen(verwaltung, offene, datenbank));
  const eigene = adresseFuer(adresse, datenbank);
  return {
    adresse: eigene,
    async verbinden() {
      const verbindung = await verbunden(eigene);
      offene.push(verbindung);
      return verbindung;
    },
  };
}

function adresseLesen() {
  const adresse = process.env[POSTGRES_VARIABLE];
  if (adresse) return adresse;
  throw new Error(`Tests brauchen ${POSTGRES_VARIABLE}. Starte Postgres und setze ${POSTGRES_VARIABLE} auf seine Adresse, siehe README.md, Abschnitt 3d.`);
}

async function vorlagenAuflisten(verwaltung) {
  const { rows } = await verwaltung.query(VORLAGEN_SQL, [UNBENUTZT_NACH_TAGEN]);
  return rows;
}

async function benutzungVermerken(verwaltung, vorlage) {
  const { vermerk, heute } = (await vorlagenAuflisten(verwaltung)).find(({ name }) => name === vorlage);
  if (vermerk !== heute) await verwaltung.query(`COMMENT ON DATABASE "${vorlage}" IS '${heute}'`);
}

async function alteVorlageLoeschen(verwaltung, vorlage) {
  const stand = (await vorlagenAuflisten(verwaltung)).find(({ name }) => name === vorlage);
  if (!stand) return;
  if (stand.vermerk === null) await benutzungVermerken(verwaltung, vorlage);
  else if (stand.vermerk <= stand.grenze) await datenbankLoeschenWennFrei(verwaltung, vorlage);
}

async function alteVorlagenLoeschen(verwaltung) {
  for (const { name, vermerk, grenze } of await vorlagenAuflisten(verwaltung)) {
    if (vermerk === null || vermerk <= grenze) await unterSperre(verwaltung, name, () => alteVorlageLoeschen(verwaltung, name));
  }
}

function warteschlange() {
  let letzter = Promise.resolve();
  return (arbeit) => {
    const lauf = letzter.then(arbeit);
    letzter = lauf.catch(() => undefined);
    return lauf;
  };
}

function wieVonTestdatenbank(antwort) {
  let affectedRows = 0;
  return [antwort].flat().map(({ command, rowCount, rows, fields }) => {
    if (ZAEHLT_ALS_AENDERUNG.has(command)) affectedRows += rowCount;
    const felder = fields.map(({ name, dataTypeID }) => ({ name, dataTypeID }));
    return { rows, fields: felder, affectedRows, ...(command === null ? {} : { command }), ...(rowCount === null ? {} : { rowCount }) };
  });
}

function ablehnen(befehl) {
  throw new Error(
    `"${befehl}" gilt auf Postgres für den ganzen Server und träfe andere Testläufe. Die Testhilfe lehnt deshalb ALTER ROLE auf geteilte Rollen und Rechte an fremden Datenbanken ab (Issue #8633).`,
  );
}

const nackterName = (name) => (name.startsWith('"') ? name.slice(1, -1) : name.toLowerCase());

const DARF_ROLLEN_ANLEGEN = /\sCREATEROLE\b/i;

const rechtNachreichenWennEsFehlt = (rolle) => {
  const fehlt = `EXISTS (SELECT FROM pg_roles WHERE rolname = '${nackterName(rolle)}' AND NOT rolcreaterole)`;
  return `IF ${fehlt} THEN
    LOCK TABLE pg_authid IN SHARE ROW EXCLUSIVE MODE;
    IF ${fehlt} THEN ALTER ROLE ${rolle} CREATEROLE; END IF;
  END IF`;
};

const rolleAnlegen = (befehl, rolle) => {
  const rechtNachreichen = DARF_ROLLEN_ANLEGEN.test(befehl) ? rechtNachreichenWennEsFehlt(rolle) : "NULL";
  return `DO $hermes$ BEGIN ${befehl}
; EXCEPTION WHEN duplicate_object OR unique_violation THEN ${rechtNachreichen}; END $hermes$`;
};

const eigeneLeserolle = (datenbank) => datenbank.replace(/^hermes_pg_/, "hermes_test_");
const eigenerSystemLeser = (datenbank) => `${eigeneLeserolle(datenbank)}_leser`;

export const mitEigenenRollen = (text, datenbank) => text.replace(new RegExp(SYSTEM_LESER, "gi"), eigenerSystemLeser(datenbank)).replace(new RegExp(LESEROLLE, "gi"), eigeneLeserolle(datenbank));
const mitProduktionsnamen = (text, datenbank) => text.replaceAll(eigenerSystemLeser(datenbank), SYSTEM_LESER).replaceAll(eigeneLeserolle(datenbank), LESEROLLE);

function werteFuerServer(wert, datenbank) {
  if (Array.isArray(wert)) return wert.map((einzelner) => werteFuerServer(einzelner, datenbank));
  return typeof wert === "string" ? mitEigenenRollen(wert, datenbank) : wert;
}

const leserMitProduktionsnamen = (verbindung) => ({
  getTypeParser(typ, format) {
    const lesen = verbindung.getTypeParser(typ, format);
    return (text) => lesen(mitProduktionsnamen(text, verbindung.database));
  },
});

const LESERECHT_UEBERNEHMEN_SQL = `DO $$ DECLARE vorher oid; tabelle regclass; spalten text; mit_regel boolean; mitglied regrole;
BEGIN
  SELECT DISTINCT polroles[1] INTO STRICT vorher FROM pg_policy WHERE polname = 'system_leser';
  CREATE ROLE ${SYSTEM_LESER} NOLOGIN;
  GRANT USAGE ON SCHEMA public TO ${SYSTEM_LESER};
  FOR tabelle, spalten, mit_regel IN SELECT * FROM (SELECT c.oid, (SELECT '(' || string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) || ')'
      FROM pg_attribute a, aclexplode(a.attacl) recht WHERE a.attrelid = c.oid AND recht.grantee = vorher) AS spaltenliste,
      EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'system_leser') AS regel
    FROM pg_class c WHERE c.relkind = 'r') freigabe WHERE regel OR spaltenliste IS NOT NULL LOOP
    EXECUTE format('GRANT SELECT %s ON %s TO ${SYSTEM_LESER}', spalten, tabelle);
    IF mit_regel THEN EXECUTE format('ALTER POLICY system_leser ON %s TO ${SYSTEM_LESER}', tabelle); END IF;
    IF spalten IS NOT NULL THEN EXECUTE format('REVOKE SELECT %s ON %s FROM %s', spalten, tabelle, vorher::regrole); END IF;
  END LOOP;
  FOR tabelle IN SELECT c.oid FROM pg_class c, aclexplode(c.relacl) recht
    WHERE c.relkind = 'v' AND recht.grantee = vorher AND recht.privilege_type = 'SELECT' LOOP
    EXECUTE format('GRANT SELECT ON %s TO ${SYSTEM_LESER}', tabelle);
  END LOOP;
  FOR mitglied IN SELECT DISTINCT member FROM pg_auth_members WHERE roleid = vorher LOOP
    EXECUTE format('GRANT ${SYSTEM_LESER} TO %s WITH INHERIT FALSE, SET TRUE', mitglied);
  END LOOP;
  EXECUTE format('DROP OWNED BY %s', vorher::regrole);
END $$`;

async function leserechtUebernehmen(kopie) {
  const { rows } = await kopie.query("SELECT 1 FROM pg_policy WHERE polname = 'system_leser' LIMIT 1");
  if (rows.length > 0) await kopie.exec(LESERECHT_UEBERNEHMEN_SQL);
}

const EINSTELLUNG_IN_DATENBANK = /^ALTER\s+ROLE\s+CURRENT_USER\s+IN\s+DATABASE\s+(?<datenbank>"[^"]+"|\w+)\s/i;

function gehoertZurDatenbank(befehl, rolle, eigeneDatenbank) {
  if (nackterName(rolle).startsWith(eigeneLeserolle(eigeneDatenbank))) return true;
  const datenbank = EINSTELLUNG_IN_DATENBANK.exec(befehl)?.groups.datenbank;
  return datenbank !== undefined && nackterName(datenbank) === eigeneDatenbank;
}

const ROLLENBEFEHLE = {
  DROP: () => NICHTS_TUN,
  CREATE: (befehl, rolle) => rolleAnlegen(befehl, rolle),
  ALTER: (befehl, rolle, eigeneDatenbank) => (gehoertZurDatenbank(befehl, rolle, eigeneDatenbank) ? befehl : ablehnen(befehl)),
};

function betrifftFremdeRolle(rumpf, datenbank) {
  const eigene = String.raw`\bCREATE\s+ROLE\s+${eigenerSystemLeser(datenbank)}\b|\bDROP\s+ROLE\s+(?:IF\s+EXISTS\s+)?${eigeneLeserolle(datenbank)}\b`;
  const ohneEigenen = rumpf.replace(new RegExp(eigene, "gi"), "");
  return ROLLENBEFEHL.test(ohneEigenen);
}

function fuerGeteiltenServer(text, eigeneDatenbank) {
  return mitEigenenRollen(text, eigeneDatenbank).replace(TEXT_ODER_SERVERBEFEHL, (treffer, ...rest) => {
    const { rumpf = "", verb, rolle, datenbank } = rest.at(-1);
    const fremdesRecht = datenbank !== undefined && nackterName(datenbank) !== eigeneDatenbank;
    if (fremdesRecht || betrifftFremdeRolle(rumpf, eigeneDatenbank)) ablehnen(treffer);
    return verb === undefined ? treffer : ROLLENBEFEHLE[verb.toUpperCase()](treffer, rolle, eigeneDatenbank);
  });
}

function anfrageFuerServer(anfrage, verbindung) {
  return {
    ...anfrage,
    text: fuerGeteiltenServer(anfrage.text, verbindung.database),
    values: werteFuerServer(anfrage.values, verbindung.database),
    types: leserMitProduktionsnamen(verbindung),
  };
}

const GEHALTENE_SPERREN_SQL = "SELECT FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()";
const SITZUNG_SQL = `SELECT name, current_setting(name) AS wert FROM pg_settings WHERE source = 'session'
  UNION ALL SELECT name, current_setting(name, true) FROM unnest(ARRAY['app.current_tenant', 'role']) AS name`;

async function sitzungMerken(verbindung, funktion) {
  if (verbindung.getTransactionStatus() !== OHNE_TRANSAKTION) throw new Error(`${funktion} geht nicht: In der Testdatenbank ist eine Transaktion offen, und zum Kopieren muss die Testhilfe die Verbindung trennen.`);
  const { rowCount } = await verbindung.query(GEHALTENE_SPERREN_SQL);
  if (rowCount > 0) throw new Error(`${funktion} geht nicht: Die Sitzung hält eine Advisory-Sperre, und zum Kopieren muss die Testhilfe die Verbindung trennen.`);
  const { rows } = await verbindung.query(SITZUNG_SQL);
  return rows.filter(({ wert }) => wert !== null);
}

async function sitzungWiederherstellen(verbindung, einstellungen) {
  const rolleZuletzt = einstellungen.toSorted((a, b) => Number(a.name === "role") - Number(b.name === "role"));
  for (const { name, wert } of rolleZuletzt) await verbindung.query("SELECT set_config($1, $2, false)", [name, wert]);
}

async function neueSitzung({ jetzt, adresse, verbindungOeffnen, kopierwege }) {
  let verbindung = await verbindungOeffnen();
  return {
    jetzt,
    adresse,
    kopierwege,
    get verbindung() {
      return verbindung;
    },
    async neuVerbinden() {
      verbindung = await verbindungOeffnen();
    },
  };
}

async function kopieren(sitzung, funktion) {
  const einstellungen = await sitzungMerken(sitzung.verbindung, funktion);
  await sitzung.verbindung.end();
  try {
    return await sitzung.kopierwege[funktion]();
  } finally {
    await sitzung.neuVerbinden();
    await sitzungWiederherstellen(sitzung.verbindung, einstellungen);
  }
}

async function adresseMitRolle({ verbindung, adresse }) {
  const { rows } = await verbindung.query("SELECT current_setting('role') AS rolle");
  const [{ rolle }] = rows;
  if (rolle === OHNE_ROLLE) return adresse;
  const url = new URL(adresse);
  url.searchParams.set("options", `-c role=${rolle}`);
  return url.href;
}

async function uhrStellen({ verbindung, jetzt }) {
  const stand = verbindung.getTransactionStatus();
  if (stand === TRANSAKTION_ABGEBROCHEN) return;
  const zeit = new Date(jetzt()).toISOString();
  const beginn = stand === OHNE_TRANSAKTION ? `; SET hermes.uhr_beginn = '${zeit}'` : "";
  await verbindung.query(`SET hermes.uhr = '${zeit}'${beginn}`);
}

const transaktionsstandAbwarten = (verbindung) => verbindung.query("").catch(() => undefined);

async function absenden(verbindung, anfrage, onNotice = () => undefined) {
  verbindung.on("notice", onNotice);
  try {
    return await verbindung.query(anfrage);
  } catch (fehler) {
    await transaktionsstandAbwarten(verbindung);
    throw fehler;
  } finally {
    verbindung.off("notice", onNotice);
  }
}

function abfragenAn(sitzung, vorJeder) {
  const nacheinander = warteschlange();
  const senden = (anfrage, onNotice) =>
    nacheinander(async () => {
      vorJeder();
      const { verbindung } = sitzung;
      const uebersetzt = anfrageFuerServer(anfrage, verbindung);
      await uhrStellen(sitzung);
      return wieVonTestdatenbank(await absenden(verbindung, uebersetzt, onNotice));
    });
  const query = async (text, werte = [], { rowMode, onNotice } = {}) => (await senden({ text, values: werte, rowMode, queryMode: "extended" }, onNotice))[0];
  return {
    query,
    exec: (text, { rowMode, onNotice } = {}) => senden({ text, rowMode }, onNotice),
    sql: (teile, ...werte) => query(teile.reduce((text, teil, stelle) => `${text}$${stelle}${teil}`), werte),
  };
}

function transaktionAn(sitzung) {
  let beendet = false;
  const abfragen = abfragenAn(sitzung, () => {
    if (beendet) throw new Error("Transaction is closed");
  });
  const beenden = async (befehl) => {
    await abfragen.exec(befehl);
    beendet = true;
  };
  const transaktion = {
    ...abfragen,
    rollback: () => beenden("ROLLBACK"),
    get closed() {
      return beendet;
    },
  };
  return { transaktion, beenden };
}

async function inTransaktion(sitzung, rueckruf) {
  const { transaktion, beenden } = transaktionAn(sitzung);
  await transaktion.exec("BEGIN");
  try {
    const ergebnis = await rueckruf(transaktion);
    if (!transaktion.closed) await beenden("COMMIT");
    return ergebnis;
  } catch (fehler) {
    if (!transaktion.closed) await beenden("ROLLBACK");
    throw fehler;
  }
}

function testdatenbank(sitzung, nachDemTrennen) {
  const nacheinander = warteschlange();
  let geschlossen = false;
  let schliessen = null;
  const nurOffen = () => {
    if (geschlossen) throw new Error("Die Testdatenbank ist geschlossen.");
  };
  const abfragen = abfragenAn(sitzung, nurOffen);
  const trennen = async () => {
    geschlossen = true;
    await sitzung.verbindung.end();
    await nachDemTrennen();
  };
  const kopie = (funktion) =>
    nacheinander(() => {
      nurOffen();
      return kopieren(sitzung, funktion);
    });
  return {
    query: (...argumente) => nacheinander(() => abfragen.query(...argumente)),
    exec: (...argumente) => nacheinander(() => abfragen.exec(...argumente)),
    sql: (...argumente) => nacheinander(() => abfragen.sql(...argumente)),
    transaction: (rueckruf) =>
      nacheinander(() => {
        nurOffen();
        return inTransaktion(sitzung, rueckruf);
      }),
    adresse: () =>
      nacheinander(() => {
        nurOffen();
        return adresseMitRolle(sitzung);
      }),
    clone: () => kopie("clone"),
    dumpDataDir: () => kopie("dumpDataDir"),
    close() {
      schliessen ??= nacheinander(trennen);
      return schliessen;
    },
    get closed() {
      return geschlossen;
    },
  };
}

const alsDatum = (text) => new Date(text);

function alsGanzzahl(text) {
  const zahl = Number(text);
  return Number.isSafeInteger(zahl) ? zahl : BigInt(text);
}

const LESER_JE_FELDTYP = new Map([
  [builtins.BOOL, (text) => text === "t"],
  [builtins.BYTEA, (text) => Uint8Array.from(Buffer.from(text.slice(BYTEA_KENNUNG.length), "hex"))],
  [builtins.INT8, alsGanzzahl],
  [builtins.INT2, Number],
  [builtins.INT4, Number],
  [builtins.OID, Number],
  [builtins.FLOAT4, Number],
  [builtins.FLOAT8, Number],
  [builtins.JSON, JSON.parse],
  [builtins.JSONB, JSON.parse],
  [builtins.DATE, alsDatum],
  [builtins.TIMESTAMP, alsDatum],
  [builtins.TIMESTAMPTZ, alsDatum],
]);

function feldtypenLeser() {
  const listen = new Map();
  const leser = (typ) => {
    if (!listen.has(typ)) return LESER_JE_FELDTYP.get(typ) ?? String;
    return (text) => arrayParser.create(text, leser(listen.get(typ))).parse();
  };
  return { listen, getTypeParser: leser };
}

async function verbinden(adresse) {
  const leser = feldtypenLeser();
  const zeitzone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const verbindung = new Client({ connectionString: adresse, options: `-c TimeZone=${zeitzone}`, types: leser });
  verbindung.on("error", () => undefined);
  await verbindung.connect();
  const { rows } = await verbindung.query(FELDTYPEN_DER_LISTEN);
  for (const { liste, element } of rows) leser.listen.set(liste, element);
  return verbindung;
}

const UHR_ABWEICHUNG_MS = 50;

export const echteZeitMs = () => performance.timeOrigin + monotonMs();

function uhrFuerHermes(jetzt) {
  const gestellt = new WeakSet();
  return async function hermesVerbindungUhrStellen(verbindung, senden) {
    const verstellt = Math.abs(jetzt() - echteZeitMs()) > UHR_ABWEICHUNG_MS;
    if (!verstellt && !gestellt.has(verbindung)) return;
    const zeit = verstellt ? new Date(jetzt()).toISOString() : "";
    if (verstellt) gestellt.add(verbindung);
    else gestellt.delete(verbindung);
    await senden(`SET hermes.uhr = '${zeit}'; SET hermes.uhr_beginn = '${zeit}'`);
  };
}

const alsKopieVon = (quelle) => `TEMPLATE "${quelle}" STRATEGY FILE_COPY`;

const abbildVon = (name) => new Blob([`${KENNUNG}${name}`]);

async function nameAus(abbild) {
  const inhalt = await abbild.text();
  if (!inhalt.startsWith(KENNUNG)) throw new Error("Das Abbild stammt nicht von der Testhilfe für Postgres.");
  return inhalt.slice(KENNUNG.length);
}

export async function testdatenbankenAufPostgres({ pruefwert, jetzt }) {
  const adresse = adresseLesen();
  const verwalten = (arbeit) => mitVerbindung(adresse, arbeit);
  const loeschen = (name) =>
    verwalten(async (verwaltung) => {
      await verwaltung.query(`DROP DATABASE IF EXISTS "${name}"`);
      for (const rolle of [eigeneLeserolle(name), eigenerSystemLeser(name)]) await rolleLoeschenWennFrei(verwaltung, rolle);
    });

  async function datenbankAnlegen(angaben) {
    const name = nameMitProzess("pg");
    await verwalten((verwaltung) => verwaltung.query(`CREATE DATABASE "${name}" ${angaben}`));
    return name;
  }

  async function anlegen(angaben, nachDemTrennen) {
    const name = await datenbankAnlegen(angaben);
    const kopierwege = { clone: () => kopieVon(name), dumpDataDir: async () => abbildVon(await datenbankAnlegen(alsKopieVon(name))) };
    try {
      const eigene = adresseFuer(adresse, name);
      const sitzung = await neueSitzung({ jetzt, adresse: eigene, verbindungOeffnen: () => verbinden(eigene), kopierwege });
      return { name, datenbank: testdatenbank(sitzung, () => nachDemTrennen(name)) };
    } catch (fehler) {
      await loeschen(name);
      throw fehler;
    }
  }

  async function kopieVon(quelle) {
    const { datenbank } = await anlegen(alsKopieVon(quelle), loeschen);
    try {
      await leserechtUebernehmen(datenbank);
      return datenbank;
    } catch (fehler) {
      await datenbank.close();
      throw fehler;
    }
  }

  async function eingerichtet(einrichten) {
    const { name, datenbank } = await anlegen(LEER_ANLEGEN, () => undefined);
    try {
      await datenbank.exec(UHR_SQL);
      await einrichten(datenbank);
      await datenbank.close();
      return name;
    } catch (fehler) {
      await datenbank.close();
      await loeschen(name);
      throw fehler;
    }
  }

  async function vorlage(name, einrichten, schluesselTeile) {
    const ziel = `hermes_vorlage_${pruefwert([name, LEER_ANLEGEN, UHR_SQL, ...schluesselTeile]).slice(0, PRUEFWERT_ZEICHEN)}`;
    await verwalten(async (verwaltung) => {
      const neu = await unterSperre(verwaltung, ziel, async () => {
        const { rowCount } = await verwaltung.query("SELECT FROM pg_database WHERE datname = $1", [ziel]);
        if (rowCount === 0) await verwaltung.query(`ALTER DATABASE "${await eingerichtet(einrichten)}" RENAME TO "${ziel}"`);
        await benutzungVermerken(verwaltung, ziel);
        return rowCount === 0;
      });
      if (neu) await alteVorlagenLoeschen(verwaltung);
    });
    return abbildVon(ziel);
  }

  async function vorlageFuerDiesenProzess(einrichten) {
    const name = await eingerichtet(einrichten);
    process.once("beforeExit", () => loeschen(name));
    return abbildVon(name);
  }

  const oeffnen = async (abbild) => kopieVon(await nameAus(abbild));

  await resteEinmalLoeschen(adresse);
  return { vorlage, vorlageFuerDiesenProzess, oeffnen, hermesVerbindungUhrStellen: uhrFuerHermes(jetzt) };
}
