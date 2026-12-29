import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { poolAufPglite, sqlWieHermes } from "../abrechnung/server-mit-testdatenbank.js";
import { pgliteAlsRolleOhneSuperuser, starteHermesAufPglite } from "../pg-helpers.js";
import { andereInstanzSchreibtZuerst, haeltZeilenGesperrt, halteDatenbankAn, hermesImSelbenProzess, liestNur, stoereDatenbank, sucheUeberAlleKunden } from "./datenbank-stoerung.js";
import { adresseOderUeberspringen } from "./echtes-postgres.js";
import { skriptLauf } from "./skript-lauf.js";
import { SYSTEM_LESER } from "./system-leser.js";

const AUF_POSTGRES = process.env.HERMES_TESTDATENBANK === "postgres";
const DIESE_DATEI = fileURLToPath(import.meta.url);
const KIND = fileURLToPath(new URL("./datenbank-stoerung-kind.js", import.meta.url));
const GRENZE = { timeout: 120_000 };
const GELINGT = "gelingt";

const db = await pgliteAlsRolleOhneSuperuser();
const sql = (text) => db.query(text);
poolAufPglite(db);
let tabellen = 0;

async function tabelleMitXundY() {
  tabellen += 1;
  const tabelle = `probe_${tabellen}`;
  await db.exec(`CREATE TABLE ${tabelle} (id text PRIMARY KEY, wert int); INSERT INTO ${tabelle} VALUES ('x', 1), ('y', 1)`);
  return tabelle;
}

const versuch = (text) => sql(text).then(() => GELINGT, (fehler) => fehler.message);

const lesen = (tabelle, id) => `SELECT id FROM ${tabelle} WHERE id = '${id}'`;

const lesestoerungAuf = (tabelle, id) => ({ tabelle, bei: "lesen", wenn: `gelesen.id = '${id}'` });

const hatZeilenregeln = async (tabelle) => {
  const { rows } = await sql(`SELECT relrowsecurity AS an, relforcerowsecurity AS erzwungen, (SELECT count(*)::int FROM pg_policy WHERE polrelid = c.oid) AS regeln
    FROM pg_class c WHERE oid = '${tabelle}'::regclass`);
  return rows[0];
};
const KEINE_ZEILENREGELN = { an: false, erzwungen: false, regeln: 0 };

const testlauf = (datei, zusatz = {}) =>
  skriptLauf(`Testlauf ${datei}`, [process.execPath, "--test", "--test-reporter=tap", datei], {
    env: { ...process.env, NODE_ENV: "test", NODE_TEST_CONTEXT: undefined, HERMES_TESTDATENBANK_PROZESS: undefined, ...zusatz },
  });

test("Ist das Lesen von x gestört, scheitert das Lesen von x, und y bleibt lesbar", async (t) => {
  const tabelle = await tabelleMitXundY();
  await stoereDatenbank(t, sql, lesestoerungAuf(tabelle, "x"));
  assert.equal(await versuch(lesen(tabelle, "x")), `Testaufbau: Lesen von ${tabelle} (gelesen.id = 'x') gestört`);
  assert.deepEqual((await sql(lesen(tabelle, "y"))).rows, [{ id: "y" }]);
});

for (const { oft, optionen, erwartet } of [
  { oft: "einmal", optionen: { hoechstens: 1 }, erwartet: ["scheitert", GELINGT] },
  { oft: "bis zur Behebung", optionen: {}, erwartet: ["scheitert", "scheitert"] },
]) {
  test(`Ist das Lesen einer ganzen Tabelle ${oft} gestört, scheitert es auch dann, wenn sie leer ist`, async (t) => {
    const tabelle = await tabelleMitXundY();
    await sql(`DELETE FROM ${tabelle}`);
    const stoerung = await stoereDatenbank(t, sql, { tabelle, bei: "lesen", ...optionen });
    const ergebnisse = [await versuch(`SELECT * FROM ${tabelle}`), await versuch(`SELECT * FROM ${tabelle}`)];
    await stoerung.beheben();
    assert.deepEqual(ergebnisse, erwartet.map((wert) => (wert === GELINGT ? GELINGT : `Testaufbau: Lesen von ${tabelle} gestört`)));
    assert.equal(await versuch(`SELECT * FROM ${tabelle}`), GELINGT, "nach dem Beheben ist die Tabelle lesbar");
  });
}

test("Das Lesen einer ganzen Tabelle erst ab dem 3. Mal zu stören lehnt die Hilfe beim Bestellen ab und verlangt eine Zeilenbedingung", async (t) => {
  const tabelle = await tabelleMitXundY();
  await assert.rejects(stoereDatenbank(t, sql, { tabelle, bei: "lesen", abMal: 3 }), /abMal braucht dort eine Zeilenbedingung/);
});

test("Eine Störung beim Schreiben auf eine Rolle zu beschränken lehnt die Hilfe beim Bestellen ab", async (t) => {
  const tabelle = await tabelleMitXundY();
  await assert.rejects(stoereDatenbank(t, sql, { tabelle, bei: "UPDATE", rolle: SYSTEM_LESER }), /rolle gibt es nur bei lesen, nicht bei UPDATE/);
});

for (const { bei, wenn, text, meldung } of [
  { bei: "INSERT", wenn: "NEW.id = 'z'", text: (tabelle) => `INSERT INTO ${tabelle} VALUES ('z', 1)`, meldung: (tabelle) => `Testaufbau: INSERT in ${tabelle} (NEW.id = 'z') gestört` },
  { bei: "UPDATE", wenn: "OLD.id = 'x' AND NEW.wert = 2", text: (tabelle) => `UPDATE ${tabelle} SET wert = 2 WHERE id = 'x'`, meldung: (tabelle) => `Testaufbau: UPDATE auf ${tabelle} (OLD.id = 'x' AND NEW.wert = 2) gestört` },
  { bei: "DELETE", wenn: "OLD.id = 'x'", text: (tabelle) => `DELETE FROM ${tabelle} WHERE id = 'x'`, meldung: (tabelle) => `Testaufbau: DELETE aus ${tabelle} (OLD.id = 'x') gestört` },
]) {
  test(`Ist ${bei} gestört, scheitert es und lässt die Zeilen unverändert; nach dem Beheben wirkt es`, async (t) => {
    const tabelle = await tabelleMitXundY();
    const zeilen = async () => (await sql(`SELECT id, wert FROM ${tabelle} ORDER BY id`)).rows;
    const stoerung = await stoereDatenbank(t, sql, { tabelle, bei, wenn });
    assert.equal(await versuch(text(tabelle)), meldung(tabelle));
    assert.deepEqual(await zeilen(), [{ id: "x", wert: 1 }, { id: "y", wert: 1 }]);
    await stoerung.beheben();
    assert.equal(await versuch(text(tabelle)), GELINGT);
    assert.notDeepEqual(await zeilen(), [{ id: "x", wert: 1 }, { id: "y", wert: 1 }]);
  });
}

test("Ist das Schreiben einer ganzen Tabelle gestört, scheitert auch ein UPDATE, das keine Zeile trifft", async (t) => {
  const tabelle = await tabelleMitXundY();
  await stoereDatenbank(t, sql, { tabelle, bei: "UPDATE" });
  assert.equal(await versuch(`UPDATE ${tabelle} SET wert = 2 WHERE id = 'gibt-es-nicht'`), `Testaufbau: UPDATE auf ${tabelle} gestört`);
});

const ZUGRIFFE = [
  { zugriff: "Lesen einer Zeile", bestellung: { bei: "lesen", wenn: "gelesen.id = 'x'" }, text: (tabelle) => lesen(tabelle, "x") },
  { zugriff: "Schreiben einer Zeile", bestellung: { bei: "UPDATE", wenn: "OLD.id = 'x'" }, text: (tabelle) => `UPDATE ${tabelle} SET wert = 2 WHERE id = 'x'` },
  { zugriff: "Schreiben der ganzen Tabelle", bestellung: { bei: "UPDATE" }, text: (tabelle) => `UPDATE ${tabelle} SET wert = 2` },
];
const WIE_OFT = [
  { oft: "einmal", optionen: { hoechstens: 1 }, erwartet: ["scheitert", GELINGT, GELINGT], treffer: 1 },
  { oft: "ab dem 3. Mal", optionen: { abMal: 3 }, erwartet: [GELINGT, GELINGT, "scheitert", "scheitert"], treffer: 2 },
  { oft: "nur beim 2. Mal", optionen: { abMal: 2, hoechstens: 1 }, erwartet: [GELINGT, "scheitert", GELINGT], treffer: 1 },
  { oft: "bis zur Behebung", optionen: {}, erwartet: ["scheitert", "scheitert", "scheitert"], treffer: 3 },
];

for (const { zugriff, bestellung, text } of ZUGRIFFE) {
  for (const { oft, optionen, erwartet, treffer } of WIE_OFT) {
    test(`${zugriff}, ${oft} gestört: ${erwartet.join(", ")}, nach dem Beheben gelingt es`, async (t) => {
      const tabelle = await tabelleMitXundY();
      const stoerung = await stoereDatenbank(t, sql, { tabelle, ...bestellung, ...optionen });
      const ergebnisse = [];
      while (ergebnisse.length < erwartet.length) ergebnisse.push((await versuch(text(tabelle))) === GELINGT ? GELINGT : "scheitert");
      assert.deepEqual(ergebnisse, erwartet);
      assert.equal(await stoerung.treffer(), treffer);
      await stoerung.beheben();
      assert.equal(await versuch(text(tabelle)), GELINGT);
    });
  }
}

test("Ein gescheiterter Versuch zählt mit, auch wenn seine Transaktion zurückgerollt wird", async (t) => {
  const tabelle = await tabelleMitXundY();
  const schreiben = `UPDATE ${tabelle} SET wert = 2 WHERE id = 'x'`;
  await stoereDatenbank(t, sql, { tabelle, bei: "UPDATE", wenn: "OLD.id = 'x'", hoechstens: 1 });
  await db.exec("BEGIN");
  assert.equal(await versuch(schreiben), `Testaufbau: UPDATE auf ${tabelle} (OLD.id = 'x') gestört`);
  await db.exec("ROLLBACK");
  assert.equal(await versuch(schreiben), GELINGT);
});

test("Griff eine Störung nie, wirft beheben() mit Tabelle, Art und Bedingung und nimmt sie trotzdem weg", async (t) => {
  const tabelle = await tabelleMitXundY();
  const stoerung = await stoereDatenbank(t, sql, { tabelle, bei: "UPDATE", wenn: "OLD.id = 'x'", abMal: 2 });
  await sql(`UPDATE ${tabelle} SET wert = 2 WHERE id = 'x'`);
  await assert.rejects(stoerung.beheben(), { message: `Die bestellte Störung griff nie: UPDATE auf ${tabelle} (OLD.id = 'x'), ab dem 2. Mal` });
  assert.equal(await versuch(`UPDATE ${tabelle} SET wert = 3 WHERE id = 'x'`), GELINGT);
});

test("Ohne beheben() ist ein Test am Ende rot, wenn seine Störung nie griff oder die Datenbank schon zu ist, und sonst grün", GRENZE, async () => {
  const { status, ausgabe } = await testlauf(KIND);
  assert.equal(status, 1, ausgabe);
  assert.deepEqual(ausgabe.match(/^(?:not )?ok \d+ - .*$/gm), ["not ok 1 - griff nie", "ok 2 - griff", "not ok 3 - griff, Datenbank vor dem Testende geschlossen"], ausgabe);
  assert.match(ausgabe, /Die bestellte Störung griff nie: UPDATE auf probe \(OLD\.id = 'x'\)/);
  assert.match(ausgabe, /muss er vorher beheben\(\) aufrufen/);
});

for (const { fall, id, griff } of [{ fall: "griff", id: "x", griff: true }, { fall: "nie griff", id: "y", griff: false }]) {
  test(`zurueckziehen() nimmt eine Störung weg, die ${fall}, und antwortet ${griff}, ohne den Test rot zu machen`, async (t) => {
    const tabelle = await tabelleMitXundY();
    const stoerung = await stoereDatenbank(t, sql, lesestoerungAuf(tabelle, "x"));
    await versuch(lesen(tabelle, id));
    assert.equal(await stoerung.zurueckziehen(), griff);
    assert.equal(await versuch(lesen(tabelle, "x")), GELINGT);
  });
}

test("Eine Tabelle ohne Zeilenregeln hat nach dem Beheben wieder keine", async (t) => {
  const tabelle = await tabelleMitXundY();
  const stoerung = await stoereDatenbank(t, sql, lesestoerungAuf(tabelle, "x"));
  await versuch(lesen(tabelle, "x"));
  await stoerung.beheben();
  assert.deepEqual(await hatZeilenregeln(tabelle), KEINE_ZEILENREGELN);
});

test("Eine Tabelle mit eigenen Zeilenregeln behält sie nach dem Beheben", async (t) => {
  const tabelle = await tabelleMitXundY();
  await db.exec(`CREATE POLICY nur_x ON ${tabelle} USING (id = 'x'); ALTER TABLE ${tabelle} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${tabelle} FORCE ROW LEVEL SECURITY`);
  const stoerung = await stoereDatenbank(t, sql, lesestoerungAuf(tabelle, "x"));
  await versuch(lesen(tabelle, "x"));
  await stoerung.beheben();
  assert.deepEqual(await hatZeilenregeln(tabelle), { an: true, erzwungen: true, regeln: 1 });
});

for (const [zuerst, danach] of [["x", "y"], ["y", "x"]]) {
  test(`Sind x und y derselben Tabelle gestört und wird ${zuerst} behoben, bleibt ${danach} gestört; erst danach sind die Zeilenregeln wieder aus`, async (t) => {
    const tabelle = await tabelleMitXundY();
    const stoerungen = { x: await stoereDatenbank(t, sql, lesestoerungAuf(tabelle, "x")), y: await stoereDatenbank(t, sql, lesestoerungAuf(tabelle, "y")) };
    await versuch(lesen(tabelle, zuerst));
    await stoerungen[zuerst].beheben();
    assert.equal(await versuch(lesen(tabelle, zuerst)), GELINGT);
    assert.equal(await versuch(lesen(tabelle, danach)), `Testaufbau: Lesen von ${tabelle} (gelesen.id = '${danach}') gestört`);
    await stoerungen[danach].beheben();
    assert.deepEqual(await hatZeilenregeln(tabelle), KEINE_ZEILENREGELN);
  });
}

async function gescheiterteZeileX() {
  tabellen += 1;
  const tabelle = `vorgang_${tabellen}`;
  await db.exec(`CREATE TABLE ${tabelle} (id text PRIMARY KEY, status text, stand int); INSERT INTO ${tabelle} VALUES ('x', 'failed', 1)`);
  return { tabelle, zeile: async () => (await sql(`SELECT status, stand FROM ${tabelle} WHERE id = 'x'`)).rows[0] };
}
async function inTransaktion(arbeit) {
  await db.exec("BEGIN");
  try {
    const ergebnis = await arbeit();
    await db.exec("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await db.exec("ROLLBACK");
    throw fehler;
  }
}
const andereAktiviertX = (tabelle) => ({ tabelle, wenn: "gelesen.id = 'x'", schreibt: `UPDATE ${tabelle} SET status = 'active', stand = stand + 1 WHERE id = 'x'` });

test("Schreibt eine andere Instanz zuerst, liefert das Lesen noch den alten Stand und jedes weitere den neuen; sie schreibt nur einmal", async (t) => {
  const { tabelle, zeile } = await gescheiterteZeileX();
  const andere = await andereInstanzSchreibtZuerst(t, sql, andereAktiviertX(tabelle));
  assert.deepEqual([await zeile(), await zeile(), await zeile()], [
    { status: "failed", stand: 1 },
    { status: "active", stand: 2 },
    { status: "active", stand: 2 },
  ]);
  assert.equal(await andere.treffer(), 1);
});

for (const { fall, bedingung, geaendert, danach } of [
  { fall: "ein folgendes UPDATE mit Bedingung auf den gelesenen Stand ändert nichts", bedingung: " AND status = 'failed'", geaendert: 0, danach: "active" },
  { fall: "ein folgendes UPDATE ohne diese Bedingung überschreibt ihren Stand", bedingung: "", geaendert: 1, danach: "provisioning" },
]) {
  test(`Schreibt eine andere Instanz zuerst: ${fall}`, async (t) => {
    const { tabelle, zeile } = await gescheiterteZeileX();
    await andereInstanzSchreibtZuerst(t, sql, andereAktiviertX(tabelle));
    const { rows } = await inTransaktion(async () => {
      await zeile();
      return sql(`UPDATE ${tabelle} SET status = 'provisioning' WHERE id = 'x'${bedingung} RETURNING id`);
    });
    assert.equal(rows.length, geaendert);
    assert.equal((await zeile()).status, danach);
  });
}

test("Trifft das Schreiben der anderen Instanz keine Zeile, scheitert das Lesen mit dieser Meldung, und beheben() wirft", async (t) => {
  const { tabelle } = await gescheiterteZeileX();
  const schreibt = `UPDATE ${tabelle} SET status = 'active' WHERE id = 'gibt-es-nicht'`;
  const andere = await andereInstanzSchreibtZuerst(t, sql, { tabelle, wenn: "gelesen.id = 'x'", schreibt });
  assert.equal(await versuch(lesen(tabelle, "x")), `Testaufbau: Das Schreiben der anderen Instanz trifft keine Zeile: ${schreibt}, Lesen von ${tabelle} (gelesen.id = 'x')`);
  await assert.rejects(andere.beheben(), /^Error: Die andere Instanz hat nie geschrieben: Lesen von/);
});

test("Wird die Zeile nie gelesen, wirft beheben(), weil die andere Instanz nie geschrieben hat", async (t) => {
  const { tabelle } = await gescheiterteZeileX();
  const andere = await andereInstanzSchreibtZuerst(t, sql, andereAktiviertX(tabelle));
  await assert.rejects(andere.beheben(), /^Error: Die andere Instanz hat nie geschrieben: Lesen von/);
});

test("Rollt der Leser zurück, ist auch das Schreiben der anderen Instanz weg; es zählt nicht und geschieht beim nächsten Lesen erneut", async (t) => {
  const { tabelle, zeile } = await gescheiterteZeileX();
  const andere = await andereInstanzSchreibtZuerst(t, sql, andereAktiviertX(tabelle));
  await assert.rejects(inTransaktion(async () => {
    await zeile();
    throw new Error("abgebrochen");
  }), /abgebrochen/);
  assert.equal(await andere.treffer(), 0);
  await zeile();
  assert.equal(await andere.treffer(), 1);
  assert.deepEqual(await zeile(), { status: "active", stand: 2 });
});

test("Schreibt eine andere Instanz erst beim UPDATE derselben Zeile, trifft dieses keine Zeile, und ihr Stand gilt; das nächste UPDATE wirkt wieder", async (t) => {
  const { tabelle, zeile } = await gescheiterteZeileX();
  const andere = await andereInstanzSchreibtZuerst(t, sql, { ...andereAktiviertX(tabelle), bei: "UPDATE", wenn: "OLD.status = 'failed'" });
  const aendern = (status) => sql(`UPDATE ${tabelle} SET status = '${status}' WHERE id = 'x' RETURNING id`);
  assert.deepEqual(await zeile(), { status: "failed", stand: 1 }, "das Lesen löst noch nichts aus");
  assert.deepEqual((await aendern("provisioning")).rows, []);
  assert.deepEqual(await zeile(), { status: "active", stand: 2 });
  assert.equal(await andere.treffer(), 1);
  assert.deepEqual((await aendern("released")).rows, [{ id: "x" }]);
});

test("Mit haeltZeilenGesperrt schreibt die andere Instanz erst, wenn der Leser Zeilen der genannten Tabelle gesperrt hält", async (t) => {
  const { tabelle, zeile } = await gescheiterteZeileX();
  const gesperrt = await tabelleMitXundY();
  const bestellung = andereAktiviertX(tabelle);
  const andere = await andereInstanzSchreibtZuerst(t, sql, { ...bestellung, wenn: `${bestellung.wenn} AND ${haeltZeilenGesperrt(gesperrt)}` });
  await zeile();
  assert.equal(await andere.treffer(), 0, "ohne Sperre");
  await inTransaktion(async () => {
    await sql(`SELECT id FROM ${gesperrt} WHERE id = 'x' FOR UPDATE`);
    await zeile();
  });
  assert.equal(await andere.treffer(), 1, "mit Sperre");
});

test("Mit liestNur ist nur das reine Lesen gestört, UPDATE und SELECT FOR UPDATE derselben Zeile gelingen", async (t) => {
  const tabelle = await tabelleMitXundY();
  await stoereDatenbank(t, sql, { tabelle, bei: "lesen", wenn: `gelesen.id = 'x' AND ${liestNur(tabelle)}` });
  assert.equal(await versuch(`UPDATE ${tabelle} SET wert = 2 WHERE id = 'x'`), GELINGT);
  assert.equal(await versuch(`${lesen(tabelle, "x")} FOR UPDATE`), GELINGT);
  assert.match(await versuch(lesen(tabelle, "x")), /^Testaufbau: Lesen von/);
});

const MANDANT = "t_halter";
const ANDERER_MANDANT = "t_zweite_anfrage";
const alsMandant = (mandant) => `SELECT set_config('app.current_tenant', '${mandant}', true)`;
const MANDANT_LESEN = "SELECT current_setting('app.current_tenant', true) AS mandant";
let srv;

before(async () => {
  srv = await starteHermesAufPglite();
}, GRENZE);
after(() => srv?.stop());

async function hermesTabelleMitXundY() {
  tabellen += 1;
  const tabelle = `probe_${tabellen}`;
  await srv.ueberHermesVerbindung([`CREATE TABLE ${tabelle} (id text PRIMARY KEY, wert int)`, `INSERT INTO ${tabelle} VALUES ('x', 1), ('y', 1)`]);
  return tabelle;
}

test("Ist die Suche über alle Kunden gestört, scheitert sie auch ohne Treffer, das Lesen unter einem Kunden gelingt weiter, und nach dem Beheben sucht sie wieder", GRENZE, async (t) => {
  const tabelle = await hermesTabelleMitXundY();
  await srv.ueberHermesVerbindung([`GRANT SELECT ON ${tabelle} TO ${SYSTEM_LESER}`]);
  const suche = async (id) => (await srv.ueberHermesVerbindung(["BEGIN", `SET LOCAL ROLE ${SYSTEM_LESER}`, lesen(tabelle, id), "COMMIT"]))[2];
  const stoerung = await stoereDatenbank(t, srv.sql, sucheUeberAlleKunden(tabelle));
  assert.equal(await suche("gibt-es-nicht"), `Testaufbau: Lesen von ${tabelle} nur für eine Rolle gestört`);
  assert.deepEqual(await srv.ueberHermesVerbindung([lesen(tabelle, "x")]), [[{ id: "x" }]]);
  await stoerung.beheben();
  assert.deepEqual(await suche("x"), [{ id: "x" }]);
});

const idsIn = async (tabelle) => (await srv.sql(`SELECT id FROM ${tabelle} ORDER BY id`)).rows.map(({ id }) => id);

function anfrageAnHermes(anweisungen) {
  const anfrage = { beantwortet: false };
  anfrage.antwort = srv.ueberHermesVerbindung(anweisungen).finally(() => {
    anfrage.beantwortet = true;
  });
  anfrage.antwort.catch(() => undefined);
  return anfrage;
}

for (const { was, bestellung, anweisung, ergebnis } of [
  { was: "Lesen", bestellung: { bei: "lesen", wenn: "gelesen.id = 'x'" }, anweisung: (tabelle) => `SELECT wert FROM ${tabelle} WHERE id = 'x'`, ergebnis: [{ wert: 1 }] },
  { was: "Schreiben", bestellung: { bei: "UPDATE", wenn: "OLD.id = 'x'" }, anweisung: (tabelle) => `UPDATE ${tabelle} SET wert = 2 WHERE id = 'x' RETURNING wert`, ergebnis: [{ wert: 2 }] },
]) {
  for (const { wo, einbetten, antworten } of [
    { wo: "ohne Transaktion", einbetten: (text) => [text], antworten: (zeilen) => [zeilen] },
    { wo: "in einer Transaktion", einbetten: (text) => ["BEGIN", text, "COMMIT"], antworten: (zeilen) => [[], zeilen, []] },
  ]) {
    test(`Ein angehaltenes ${was} ${wo} antwortet erst nach der Freigabe, dann mit seinem richtigen Ergebnis`, GRENZE, async (t) => {
      const tabelle = await hermesTabelleMitXundY();
      const halt = await halteDatenbankAn(t, srv, { tabelle, ...bestellung });
      const anfrage = anfrageAnHermes(einbetten(anweisung(tabelle)));
      await halt.erreicht(t);
      assert.deepEqual(await idsIn(tabelle), ["x", "y"], "der Test kann während des Halts lesen");
      assert.equal(anfrage.beantwortet, false, "vor der Freigabe antwortet die Datenbank nicht");
      await halt.freigeben();
      assert.deepEqual(await anfrage.antwort, antworten(ergebnis));
    });
  }
}

test("erreicht() erfüllt sich erst am Haltepunkt und endet sonst mit der Zeitgrenze des Tests", GRENZE, async (t) => {
  const tabelle = await hermesTabelleMitXundY();
  const halt = await halteDatenbankAn(t, srv, { tabelle, bei: "lesen", wenn: "gelesen.id = 'x'" });
  const zeitgrenze = new AbortController();
  const vorher = halt.erreicht({ signal: zeitgrenze.signal });
  vorher.catch(() => undefined);
  assert.deepEqual(await srv.ueberHermesVerbindung([lesen(tabelle, "y")]), [[{ id: "y" }]], "y ist nicht angehalten");
  zeitgrenze.abort();
  await assert.rejects(vorher, /Bedingung bis zur Zeitgrenze des Tests nicht erfuellt/);
  const anfrage = anfrageAnHermes([lesen(tabelle, "x")]);
  await halt.erreicht(t);
  await halt.freigeben();
  assert.deepEqual(await anfrage.antwort, [[{ id: "x" }]]);
});

for (const { ende, folge, danach } of [
  { ende: "COMMIT", folge: "stehen nach der Freigabe beide Schreibungen", danach: ["halter", "x", "y", "zweite"] },
  { ende: "ROLLBACK", folge: "fehlt nach ihrem Abbruch nur ihre eigene Schreibung", danach: ["x", "y", "zweite"] },
]) {
  test(`Ist eine speichernde Transaktion angehalten, liest der Test, und eine zweite Anfrage speichert und antwortet; danach ${folge}`, GRENZE, async (t) => {
    const tabelle = await hermesTabelleMitXundY();
    const halt = await halteDatenbankAn(t, srv, { tabelle, bei: "INSERT", wenn: "NEW.id = 'halter'" });
    const anfrage = anfrageAnHermes(["BEGIN", alsMandant(MANDANT), `INSERT INTO ${tabelle} VALUES ('halter', 1)`, ende]);
    await halt.erreicht(t);
    assert.deepEqual((await srv.sqlAlsHermes(ANDERER_MANDANT, lesen(tabelle, "y"))).rows, [{ id: "y" }]);
    const zweite = await srv.ueberHermesVerbindung(["BEGIN", alsMandant(ANDERER_MANDANT), `INSERT INTO ${tabelle} VALUES ('zweite', 1) RETURNING id`, MANDANT_LESEN, "COMMIT"]);
    assert.deepEqual(zweite.slice(2), [[{ id: "zweite" }], [{ mandant: ANDERER_MANDANT }], []]);
    assert.equal(anfrage.beantwortet, false, "die erste Anfrage wartet noch auf ihr Transaktionsende");
    await halt.freigeben();
    assert.deepEqual((await anfrage.antwort).slice(2), [[], []], "die erste Anfrage endet ohne Fehler");
    assert.deepEqual(await idsIn(tabelle), danach);
  });
}

test("Rollt die Transaktion nach dem Haltepunkt auf einen Savepoint zurück und schreibt weiter, hält sie erst an ihrem Ende an und behält ihren Mandanten", GRENZE, async (t) => {
  const tabelle = await hermesTabelleMitXundY();
  const halt = await halteDatenbankAn(t, srv, { tabelle, bei: "INSERT", wenn: "NEW.id = 'verworfen'" });
  const anfrage = anfrageAnHermes([
    "BEGIN",
    alsMandant(MANDANT),
    "SAVEPOINT versuch",
    `INSERT INTO ${tabelle} VALUES ('verworfen', 1)`,
    `INSERT INTO ${tabelle} VALUES ('x', 1)`,
    "ROLLBACK TO SAVEPOINT versuch",
    `INSERT INTO ${tabelle} VALUES ('spaeter', 1)`,
    MANDANT_LESEN,
    "COMMIT",
  ]);
  await halt.erreicht(t);
  assert.deepEqual(await idsIn(tabelle), ["spaeter", "x", "y"], "am Halt ist die ganze Transaktion schon gespeichert, auch für andere sichtbar");
  assert.equal(anfrage.beantwortet, false);
  await halt.freigeben();
  assert.deepEqual((await anfrage.antwort).slice(5), [[], [], [{ mandant: MANDANT }], []]);
});

test("Meldet eine Transaktion ihren Haltepunkt mehrmals, ist es ein Halt", GRENZE, async (t) => {
  const tabelle = await hermesTabelleMitXundY();
  const halt = await halteDatenbankAn(t, srv, { tabelle, bei: "lesen", wenn: "gelesen.wert = 1" });
  const beideZeilen = `SELECT id FROM ${tabelle} ORDER BY id`;
  const anfrage = anfrageAnHermes(["BEGIN", beideZeilen, beideZeilen, "COMMIT"]);
  await halt.erreicht(t);
  await halt.freigeben();
  await anfrage.antwort;
  assert.equal(await halt.halte(), 1);
});

test("Wird ein Haltepunkt nie erreicht, ist der Test am Ende rot", GRENZE, async () => {
  const tabelle = await hermesTabelleMitXundY();
  const amTestende = [];
  await halteDatenbankAn({ after: (arbeit) => amTestende.push(arbeit) }, srv, { tabelle, bei: "UPDATE", wenn: "OLD.id = 'x'" });
  await assert.rejects(amTestende[0](), { message: `Der bestellte Haltepunkt wurde nie erreicht: UPDATE auf ${tabelle} (OLD.id = 'x')` });
});

test("Gibt der Test nicht frei, geschieht es an seinem Ende", GRENZE, async (t) => {
  const tabelle = await hermesTabelleMitXundY();
  const amTestende = [];
  const halt = await halteDatenbankAn({ after: (arbeit) => amTestende.push(arbeit) }, srv, { tabelle, bei: "lesen", wenn: "gelesen.id = 'x'" });
  const anfrage = anfrageAnHermes([lesen(tabelle, "x")]);
  await halt.erreicht(t);
  assert.equal(anfrage.beantwortet, false);
  await amTestende[0]();
  assert.deepEqual(await anfrage.antwort, [[{ id: "x" }]]);
});

for (const { weg, werte, bedingung } of [
  { weg: "ohne Werte", werte: undefined, bedingung: "id = 'x'" },
  { weg: "mit Werten", werte: ["x"], bedingung: "id = $1" },
]) {
  test(`Läuft Hermes im Prozess des Tests, antwortet ein angehaltenes Lesen ${weg} erst nach der Freigabe`, GRENZE, async (t) => {
    const tabelle = await tabelleMitXundY();
    const halt = await halteDatenbankAn(t, hermesImSelbenProzess(sqlWieHermes), { tabelle, bei: "lesen", wenn: "gelesen.id = 'x'" });
    let beantwortet = false;
    const antwort = sqlWieHermes(`SELECT wert FROM ${tabelle} WHERE ${bedingung}`, werte).finally(() => {
      beantwortet = true;
    });
    await halt.erreicht(t);
    assert.deepEqual((await sql(lesen(tabelle, "y"))).rows, [{ id: "y" }], "der Test kann während des Halts lesen");
    assert.equal(beantwortet, false, "vor der Freigabe antwortet die Datenbank nicht");
    await halt.freigeben();
    assert.deepEqual((await antwort).rows, [{ wert: 1 }]);
  });
}

test("Auf echtem Postgres gelten dieselben Fälle", { ...GRENZE, skip: AUF_POSTGRES && "läuft hier schon auf Postgres" }, async (t) => {
  if (!adresseOderUeberspringen(t)) return;
  const { status, ausgabe } = await testlauf(DIESE_DATEI, { HERMES_TESTDATENBANK: "postgres" });
  assert.equal(status, 0, ausgabe);
});
