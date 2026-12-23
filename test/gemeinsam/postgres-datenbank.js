import { randomBytes } from "node:crypto";
import pg from "pg";

import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "./echtes-postgres.js";

const { Client } = pg;
const NAMENSBYTES = 6;
const PRUEFWERT_ZEICHEN = 32;
const TESTDATENBANK = /^hermes_pg_(\d+)_[0-9a-f]+$/;
const KENNUNG = "hermes-testdatenbank-auf-postgres:";
const SPERRE_AUFRAEUMEN = "hermes_pg_aufraeumen";
const NOCH_BENUTZT = "55006";
const LEER_ANLEGEN = "TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'C' LC_CTYPE 'C.UTF-8' STRATEGY FILE_COPY";
const ROLLENBEFEHL = /\b(?:CREATE|ALTER|DROP)\s+(?:ROLE|USER|GROUP)\b/i;
const ZAEHLT_ALS_AENDERUNG = new Set(["INSERT", "UPDATE", "DELETE", "COPY", "MERGE"]);
const FELDTYPEN_DER_LISTEN = "SELECT typarray::int AS liste, oid::int AS element FROM pg_type WHERE typarray <> 0";

function adresseLesen() {
  const adresse = process.env[POSTGRES_VARIABLE];
  if (adresse) return adresse;
  throw new Error(`HERMES_TESTDATENBANK=postgres braucht ${POSTGRES_VARIABLE}. Starte Postgres und setze ${POSTGRES_VARIABLE} auf seine Adresse, siehe README.md, Abschnitt 3d.`);
}

function laeuftNoch(prozess) {
  try {
    process.kill(prozess, 0);
    return true;
  } catch (fehler) {
    return fehler.code !== "ESRCH";
  }
}

async function unterSperre(verwaltung, name, arbeit) {
  await verwaltung.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [name]);
  try {
    return await arbeit();
  } finally {
    await verwaltung.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [name]);
  }
}

async function restLoeschen(verwaltung, name) {
  try {
    await verwaltung.query(`DROP DATABASE IF EXISTS "${name}"`);
  } catch (fehler) {
    if (fehler.code !== NOCH_BENUTZT) throw fehler;
  }
}

async function resteLoeschen(verwaltung) {
  const { rows } = await verwaltung.query(
    "SELECT datname FROM pg_database WHERE datname LIKE 'hermes\\_pg\\_%' AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datid = pg_database.oid)",
  );
  for (const { datname } of rows) {
    const treffer = TESTDATENBANK.exec(datname);
    if (treffer && !laeuftNoch(Number(treffer[1]))) await restLoeschen(verwaltung, datname);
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

function wieVonPglite(antwort) {
  let affectedRows = 0;
  return [antwort].flat().map(({ command, rowCount, rows, fields }) => {
    if (ZAEHLT_ALS_AENDERUNG.has(command)) affectedRows += rowCount;
    const felder = fields.map(({ name, dataTypeID }) => ({ name, dataTypeID }));
    return { rows, fields: felder, affectedRows, ...(command === null ? {} : { command }), ...(rowCount === null ? {} : { rowCount }) };
  });
}

function rollenbefehlAblehnen(text) {
  if (ROLLENBEFEHL.test(text))
    throw new Error("Rollen gelten auf Postgres für den ganzen Server und träfen andere Testläufe. Mit HERMES_TESTDATENBANK=postgres lehnt die Testhilfe CREATE, ALTER und DROP ROLE deshalb ab (Issue #8634).");
}

function abfragenAn(verbindung, vorJeder) {
  const nacheinander = warteschlange();
  const senden = (anfrage) =>
    nacheinander(async () => {
      vorJeder();
      rollenbefehlAblehnen(anfrage.text);
      return wieVonPglite(await verbindung.query(anfrage));
    });
  const query = async (text, werte = [], { rowMode } = {}) => (await senden({ text, values: werte, rowMode, queryMode: "extended" }))[0];
  return {
    query,
    exec: (text, { rowMode } = {}) => senden({ text, rowMode }),
    sql: (teile, ...werte) => query(teile.reduce((text, teil, stelle) => `${text}$${stelle}${teil}`), werte),
  };
}

function transaktionAn(verbindung) {
  let beendet = false;
  const abfragen = abfragenAn(verbindung, () => {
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

async function inTransaktion(verbindung, rueckruf) {
  const { transaktion, beenden } = transaktionAn(verbindung);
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

async function nochNicht(funktion) {
  throw new Error(`${funktion} geht mit HERMES_TESTDATENBANK=postgres noch nicht (Issue #8634, Häppchen 3).`);
}

function testdatenbank(verbindung, nachDemTrennen) {
  const nacheinander = warteschlange();
  let geschlossen = false;
  let schliessen = null;
  const abfragen = abfragenAn(verbindung, () => {
    if (geschlossen) throw new Error("Die Testdatenbank ist geschlossen.");
  });
  const trennen = async () => {
    geschlossen = true;
    await verbindung.end();
    await nachDemTrennen();
  };
  return {
    query: (...argumente) => nacheinander(() => abfragen.query(...argumente)),
    exec: (...argumente) => nacheinander(() => abfragen.exec(...argumente)),
    sql: (...argumente) => nacheinander(() => abfragen.sql(...argumente)),
    transaction: (rueckruf) =>
      nacheinander(() => {
        if (geschlossen) throw new Error("Die Testdatenbank ist geschlossen.");
        return inTransaktion(verbindung, rueckruf);
      }),
    clone: () => nochNicht("clone"),
    dumpDataDir: () => nochNicht("dumpDataDir"),
    close() {
      schliessen ??= nacheinander(trennen);
      return schliessen;
    },
    get closed() {
      return geschlossen;
    },
  };
}

function leserWieVonPglite(types) {
  const listen = new Map();
  const leser = (typ) => {
    if (!listen.has(typ)) return types.parsers[typ] ?? String;
    return (text) => types.arrayParser(text, leser(listen.get(typ)), typ);
  };
  return { listen, getTypeParser: leser };
}

async function verbinden(adresse, types) {
  const leser = leserWieVonPglite(types);
  const zeitzone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const verbindung = new Client({ connectionString: adresse, options: `-c TimeZone=${zeitzone}`, types: leser });
  verbindung.on("error", () => undefined);
  await verbindung.connect();
  const { rows } = await verbindung.query(FELDTYPEN_DER_LISTEN);
  for (const { liste, element } of rows) leser.listen.set(liste, element);
  return verbindung;
}

const abbildVon = (name) => new Blob([`${KENNUNG}${name}`]);

async function nameAus(abbild) {
  const inhalt = await abbild.text();
  if (!inhalt.startsWith(KENNUNG)) throw new Error("Das Abbild stammt nicht von der Testhilfe für Postgres. Mit HERMES_TESTDATENBANK=postgres lassen sich keine Abbilder von PGlite laden.");
  return inhalt.slice(KENNUNG.length);
}

export async function testdatenbankenAufPostgres({ pruefwert, types }) {
  const adresse = adresseLesen();
  const verwalten = (arbeit) => mitVerbindung(adresse, arbeit);
  const loeschen = (name) => verwalten((verwaltung) => verwaltung.query(`DROP DATABASE IF EXISTS "${name}"`));

  async function anlegen(angaben, nachDemTrennen) {
    const name = `hermes_pg_${process.pid}_${randomBytes(NAMENSBYTES).toString("hex")}`;
    await verwalten((verwaltung) => verwaltung.query(`CREATE DATABASE "${name}" ${angaben}`));
    try {
      return { name, datenbank: testdatenbank(await verbinden(adresseFuer(adresse, name), types), () => nachDemTrennen(name)) };
    } catch (fehler) {
      await loeschen(name);
      throw fehler;
    }
  }

  async function eingerichtet(einrichten) {
    const { name, datenbank } = await anlegen(LEER_ANLEGEN, () => undefined);
    try {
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
    const ziel = `hermes_vorlage_${pruefwert([name, LEER_ANLEGEN, ...schluesselTeile]).slice(0, PRUEFWERT_ZEICHEN)}`;
    await verwalten((verwaltung) =>
      unterSperre(verwaltung, ziel, async () => {
        const { rowCount } = await verwaltung.query("SELECT FROM pg_database WHERE datname = $1", [ziel]);
        if (rowCount > 0) return;
        const gebaut = await eingerichtet(einrichten);
        await verwaltung.query(`ALTER DATABASE "${gebaut}" RENAME TO "${ziel}"`);
      }),
    );
    return abbildVon(ziel);
  }

  async function vorlageFuerDiesenProzess(einrichten) {
    const name = await eingerichtet(einrichten);
    process.once("beforeExit", () => loeschen(name));
    return abbildVon(name);
  }

  async function oeffnen(abbild) {
    const quelle = await nameAus(abbild);
    const { datenbank } = await anlegen(`TEMPLATE "${quelle}" STRATEGY FILE_COPY`, loeschen);
    return datenbank;
  }

  await verwalten((verwaltung) => unterSperre(verwaltung, SPERRE_AUFRAEUMEN, () => resteLoeschen(verwaltung)));
  return { vorlage, vorlageFuerDiesenProzess, oeffnen };
}
