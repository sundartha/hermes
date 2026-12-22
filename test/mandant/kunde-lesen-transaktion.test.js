import assert from "node:assert/strict";
import { test } from "node:test";

import { defaultSettings, speicherBereiche } from "../../src/store.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { EINSTELLUNGEN_NACHLADEN_FRIST_MS } from "../../src/begriffe/speicher.ts";

const TENANT = "t_kunde_lesen";
const FREMDER_KONTEXT = "t_fremd";
const WEITERE_KUNDEN = 49;
const NUMMER = "+4915100000002";
const KUNDE_LESEN_LOG = "[pg] kunde lesen fehlgeschlagen";
const KUNDE_LESEN = /^\s*SELECT\b[\s\S]*\bprivate_number\b/i;
const HOECHSTE_RUNDEN = 1_000;
const SCHALTER_IM_ZWEIFEL_AUS = [
  "allowCalendar",
  "allowBooking",
  "allowSummaries",
  "allowCallMemory",
  "allowBankData",
  "allowPersonalData",
  "allowResearch",
];

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  await speicher.drainFlushes();
  return speicher;
}

const alsMandant = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
async function kontextDerVerbindung(db) {
  const { rows } = await db.query(`SELECT current_setting('app.current_tenant', true) AS kontext`);
  return rows[0].kontext;
}

const zeilenText = (aufruf) => aufruf.arguments.map(String).join(" ");
const geloggt = (fehlerausgabe) => fehlerausgabe.mock.calls.some((aufruf) => zeilenText(aufruf).includes(KUNDE_LESEN_LOG));

async function datenbankMitKunde() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  await db.query(
    `INSERT INTO tenant (id, status, country, timezone, owner_name, first_name) VALUES ($1, 'active', 'DE', 'Europe/Berlin', 'Ada Lovelace', 'Ada')`,
    [TENANT],
  );
  await alsMandant(db, TENANT);
  await db.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ($1, 'Iris', 'Guten Tag', false, false, true, false, true)`,
    [TENANT],
  );
  return db;
}

async function abfragenBeimLesen(db) {
  const abfragen = { an: false, liste: [] };
  const speicher = await instanz(
    runnerFuer(db, (text) => {
      if (abfragen.an) abfragen.liste.push(text.trim());
    }),
  );
  abfragen.an = true;
  const kunde = await speicher.kunde(TENANT);
  abfragen.an = false;
  assert.equal(kunde.settings.agentName, "Iris");
  return abfragen.liste;
}

function pruefeEineTransaktion(abfragen) {
  assert.equal(abfragen.length, 4, abfragen.join(" | "));
  assert.match(abfragen[0], /^BEGIN\b/i);
  assert.match(abfragen[1], /set_config\(\s*'app\.current_tenant'\s*,\s*\$1\s*,\s*true\s*\)/);
  assert.match(abfragen[2], /^SELECT\b/i);
  assert.match(abfragen[3], /^COMMIT\b/i);
}

test("Kriterium 6: kunde() schickt bei 1 und bei 50 Kunden dieselben vier Abfragen: BEGIN, set_config, ein SELECT, COMMIT", async () => {
  const db = await datenbankMitKunde();
  const beiEinem = await abfragenBeimLesen(db);

  for (let nummer = 1; nummer <= WEITERE_KUNDEN; nummer += 1) {
    await db.query(`INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'DE')`, [`t_weiter_${nummer}`]);
  }
  const beiFuenfzig = await abfragenBeimLesen(db);

  pruefeEineTransaktion(beiEinem);
  assert.deepEqual(beiFuenfzig, beiEinem);
});

test("Kriterium 7: kunde() liest die Einstellungen unter dem Kunden des Aufrufs und lässt den Kontext der Verbindung danach unverändert", async () => {
  const db = await datenbankMitKunde();
  const speicher = await instanz(runnerFuer(db));
  await alsMandant(db, FREMDER_KONTEXT);

  const kunde = await speicher.kunde(TENANT);

  assert.equal(kunde.settings.agentName, "Iris", "ohne Kundenkontext in der Transaktion liefert settings keine Zeile");
  assert.equal(kunde.settings.allowBankData, true);
  assert.equal(kunde.ownerName, "Ada Lovelace");
  assert.equal(kunde.firstName, "Ada");
  assert.equal(kunde.country, "DE");
  assert.equal(kunde.timezone, "Europe/Berlin");
  assert.equal(kunde.privateNumber, null);
  assert.equal(await kontextDerVerbindung(db), FREMDER_KONTEXT);
});

const OHNE_NAMEN = (db) => db.query(`UPDATE tenant SET owner_name = NULL, first_name = NULL WHERE id = $1`, [TENANT]);
const NICHTS_VORHER = async () => {};

const SCHREIBWEGE = [
  { name: "eigene Nummer", vorher: NICHTS_VORHER, schreiben: (speicher) => speicher.setPrivateNumber(TENANT, NUMMER), spalte: "private_number", erwartet: NUMMER },
  { name: "Zeitzone", vorher: NICHTS_VORHER, schreiben: (speicher) => speicher.setTenantGeo(TENANT, { timezone: "Europe/Vienna" }), spalte: "timezone", erwartet: "Europe/Vienna" },
  { name: "Newsletter-Zustimmung", vorher: NICHTS_VORHER, schreiben: (speicher) => speicher.setNewsletterConsent(TENANT, true), spalte: "newsletter_consent", erwartet: true },
  {
    name: "Name",
    vorher: OHNE_NAMEN,
    schreiben: (speicher) => speicherBereiche(speicher).mandantProfil.identitaetSetzen(TENANT, { firstName: "Grace", lastName: "Hopper" }),
    spalte: "owner_name",
    erwartet: "Grace Hopper",
  },
];

for (const { name, vorher, schreiben, spalte, erwartet } of SCHREIBWEGE) {
  test(`Kriterium 7: das Schreiben von ${name} ist bei der Rückkehr bestätigt und lässt den Kontext der Verbindung unverändert`, async () => {
    const db = await datenbankMitKunde();
    await vorher(db);
    const speicher = await instanz(runnerFuer(db));
    await alsMandant(db, FREMDER_KONTEXT);

    await schreiben(speicher);

    assert.equal(await kontextDerVerbindung(db), FREMDER_KONTEXT);
    const { rows } = await db.query(`SELECT ${spalte} AS wert FROM tenant WHERE id = $1`, [TENANT]);
    assert.equal(rows[0].wert, erwartet);
  });
}

test("Kriterium 8: wirft das Lesen der Kundenzeile, wirft kunde(), und kundeOderRueckfall() liefert den Rückfall und loggt", async (t) => {
  const db = await datenbankMitKunde();
  const kaputt = { an: false };
  const speicher = await instanz(
    runnerFuer(db, (text) => {
      if (kaputt.an && KUNDE_LESEN.test(text)) throw new Error("Datenbank weg");
    }),
  );
  const fehlerausgabe = t.mock.method(console, "error", () => {});

  kaputt.an = true;
  await assert.rejects(speicher.kunde(TENANT), /Datenbank weg/);
  const rueckfall = await speicher.kundeOderRueckfall(TENANT);
  kaputt.an = false;

  pruefeRueckfall(rueckfall);
  assert.ok(geloggt(fehlerausgabe), "Lesefehler wird geloggt");
  assert.equal((await speicher.kunde(TENANT)).settings.agentName, "Iris", "das nächste Lesen ist wieder frisch");
});

function pruefeRueckfall(rueckfall) {
  assert.equal(rueckfall.ownerName, "");
  assert.equal(rueckfall.country, null);
  assert.equal(rueckfall.timezone, null);
  assert.equal(rueckfall.privateNumber, null);
  assert.equal(rueckfall.profile, null);
  const vorgaben = defaultSettings();
  for (const feld of Object.keys(vorgaben)) {
    const erwartet = SCHALTER_IM_ZWEIFEL_AUS.includes(feld) ? false : vorgaben[feld];
    assert.deepEqual(rueckfall.settings[feld], erwartet, feld);
  }
}

function haengendesLesen() {
  let freigeben;
  const tor = new Promise((weiter) => (freigeben = weiter));
  const zustand = { haengt: false };
  const vorQuery = async (text) => {
    if (zustand.haengt && KUNDE_LESEN.test(text)) await tor;
  };
  return { zustand, vorQuery, freigeben };
}

const naechsteRunde = () => new Promise((weiter) => setImmediate(weiter));

test("Kriterium 8: hängt das Lesen der Kundenzeile, liefert kundeOderRueckfall() nach der Frist den Rückfall", async (t) => {
  const db = await datenbankMitKunde();
  const lesen = haengendesLesen();
  const speicher = await instanz(runnerFuer(db, lesen.vorQuery));
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const ergebnis = { fertig: false, wert: null };

  lesen.zustand.haengt = true;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const laufend = speicher.kundeOderRueckfall(TENANT).then((wert) => Object.assign(ergebnis, { fertig: true, wert }));
    for (let runde = 0; !ergebnis.fertig && runde < HOECHSTE_RUNDEN; runde += 1) {
      t.mock.timers.tick(EINSTELLUNGEN_NACHLADEN_FRIST_MS);
      await naechsteRunde();
    }
    assert.ok(ergebnis.fertig, "kehrt nach der Frist zurück, nicht erst nach dem Hänger");
    await laufend;
  } finally {
    t.mock.timers.reset();
    lesen.zustand.haengt = false;
    lesen.freigeben();
  }

  pruefeRueckfall(ergebnis.wert);
  assert.ok(geloggt(fehlerausgabe), "Fristablauf wird geloggt");
});
