import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";
import { adresseOderUeberspringen } from "./echtes-postgres.js";
import { skriptLauf } from "./skript-lauf.js";

const AUF_POSTGRES = process.env.HERMES_TESTDATENBANK === "postgres";
const DIESE_DATEI = fileURLToPath(import.meta.url);
const KIND = fileURLToPath(new URL("./datenbank-stoerung-kind.js", import.meta.url));
const GRENZE = { timeout: 120_000 };
const GELINGT = "gelingt";

const db = await pgliteAlsRolleOhneSuperuser();
const sql = (text) => db.query(text);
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
    env: { ...process.env, NODE_ENV: "test", NODE_TEST_CONTEXT: undefined, __STRYKER_ACTIVE_MUTANT__: undefined, HERMES_TESTDATENBANK_PROZESS: undefined, ...zusatz },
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

test("Auf echtem Postgres gelten dieselben Fälle", { ...GRENZE, skip: AUF_POSTGRES && "läuft hier schon auf Postgres" }, async (t) => {
  if (!adresseOderUeberspringen(t)) return;
  const { status, ausgabe } = await testlauf(DIESE_DATEI, { HERMES_TESTDATENBANK: "postgres" });
  assert.equal(status, 0, ausgabe);
});
