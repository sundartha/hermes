import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { nebenherBis, starteHermesAufPostgresBisAustritt, starteHermesNebenher } from "../anrufe/hermes-mit-postgres.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { START_ROUTINE, START_SPERRE_NAMENSRAUM } from "../../src/begriffe/speicher.ts";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const EINMAL = 1;
const HALTE_SCHLUESSEL = 7_001;
const GLEICHSTAND_TABELLE = "provisioning_job";
const BEIDE = 2;
const HEIL_SMS = /geheilt/;
const HEILUNG_FERTIG = "[bootstrap-heal] Leerer Store aus den Deploy-Parametern geheilt";
const FREMDER_MANDANT = "tenant_start_sperre_fremd";
const HEILUNG_UEBERSPRUNGEN = "[bootstrap-heal] uebersprungen: andere Instanz";
const SWEEP_UEBERSPRUNGEN = "[el-trunk] sweep uebersprungen grund=andere_instanz";
const ZWEI_SCHLUESSEL_FORM = 2;
const AGENT_ID = "agent_start_sperre";
const SIP_USER = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER;
const ALARM_ZIEL = "+15005550009";
const DIDS = Object.freeze([
  { id: "num_start_a", e164: "+15005550101", registrierung: "phnum_start_a" },
  { id: "num_start_b", e164: "+15005550102", registrierung: "phnum_start_b" },
]);

async function rollenDatenbank(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const verwaltungsAdresse = new URL(process.env[POSTGRES_VARIABLE]);
  verwaltungsAdresse.pathname = new URL(db.adresse).pathname;
  const offene = [];
  const verbunden = async (adresse) => {
    const verbindung = new pg.Client({ connectionString: adresse });
    await verbindung.connect();
    offene.push(verbindung);
    return verbindung;
  };
  return {
    adresse: db.adresse,
    verbinden: () => verbunden(verwaltungsAdresse.href),
    schliessen: () => Promise.allSettled(offene.map((verbindung) => verbindung.end())),
  };
}

async function mitRollenDatenbank(t, lauf) {
  const db = await rollenDatenbank(t);
  if (!db) return;
  try {
    await lauf(db);
  } finally {
    await db.schliessen();
  }
}

function zaehleZeilen(instanzen, zeile) {
  return instanzen.filter((instanz) => instanz.ausgabe().includes(zeile)).length;
}

function ausgaben(instanzen) {
  return instanzen.map((instanz, nr) => `--- Instanz ${nr + 1} ---\n${instanz.ausgabe()}`).join("\n");
}

async function gleichstandHerstellen(db) {
  const verbindung = await db.verbinden();
  await verbindung.query("BEGIN");
  await verbindung.query(`LOCK TABLE ${GLEICHSTAND_TABELLE} IN ACCESS EXCLUSIVE MODE`);
  return verbindung;
}

async function wartendeAufGleichstand(verbindung) {
  const { rows } = await verbindung.query(
    `SELECT count(*)::int AS anzahl FROM pg_locks
      WHERE relation = $1::regclass AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    [GLEICHSTAND_TABELLE],
  );
  return rows[0].anzahl;
}

async function gleichstandFreigeben(t, { gleichstand, leser, sperren, instanzen }) {
  await nebenherBis(
    t,
    { instanzen, quellen: [sperren] },
    async () => Boolean(await sperren.lesen()) && (await wartendeAufGleichstand(leser)) >= BEIDE,
  );
  const wartende = await wartendeAufGleichstand(leser);
  await gleichstand.query("COMMIT");
  return wartende;
}

async function schemaVorbereiten(db, nachher = async () => {}) {
  const erstStart = await starteHermesAufPostgresBisAustritt(db.adresse);
  assert.match(erstStart.output, /Keine aktive Nummer im Store/, "Vorlauf legt nur das Schema an");
  const verbindung = await db.verbinden();
  const { rows } = await verbindung.query("SELECT id FROM tenant");
  assert.equal(rows.length, EINMAL, "der Vorlauf legt nur den Besitzer-Mandanten an");
  await nachher(verbindung, rows[0].id);
  return rows[0].id;
}

async function zaehle(db, tabelle) {
  const verbindung = await db.verbinden();
  const { rows } = await verbindung.query(`SELECT count(*)::int AS anzahl FROM ${tabelle}`);
  return rows[0].anzahl;
}

async function starteSmsAttrappe(t) {
  const attrappe = await starteAnbieterServer(({ req, body, res, vermerke }) => {
    vermerke({ pfad: req.url, text: JSON.parse(body || "{}").text ?? "" });
    res.writeHead(HTTP_OK, { "content-type": "application/json" }).end("{}");
  });
  t.after(() => attrappe.close());
  return attrappe;
}

async function starteVorfallAttrappe(t) {
  const attrappe = await starteBetterStackAttrappe();
  t.after(() => attrappe.close());
  return attrappe;
}

function heilMeldungen(vorfaelle) {
  return vorfaelle.meldungen.filter((meldung) => HEIL_SMS.test(meldung.text)).length;
}

async function starteElAttrappe(t, { halten = false } = {}) {
  const abfragen = [];
  const gehalten = [];
  let offen = !halten;
  const attrappe = await starteAnbieterServer(({ req, res, vermerke }) => {
    const registrierung = req.url.split("/").pop();
    const nummer = DIDS.find((did) => did.registrierung === registrierung);
    abfragen.push(registrierung);
    vermerke(registrierung);
    const antwort = {
      phone_number: nummer?.e164,
      assigned_agent: { agent_id: AGENT_ID },
      inbound_trunk: { has_auth_credentials: true, username: SIP_USER, allowed_numbers: [nummer?.e164] },
      outbound_trunk: {},
    };
    const antworten = () => res.writeHead(HTTP_OK, { "content-type": "application/json" }).end(JSON.stringify(antwort));
    if (offen) antworten();
    else gehalten.push(antworten);
  });
  t.after(() => attrappe.close());
  const freigeben = () => {
    offen = true;
    gehalten.splice(0).forEach((antworten) => antworten());
  };
  return { ...attrappe, abfragen, freigeben };
}

async function nummernEinfuegen(verbindung, mandant) {
  await verbindung.query("BEGIN");
  await verbindung.query(`SELECT set_config('app.current_tenant', $1, true)`, [mandant]);
  for (const did of DIDS) {
    await verbindung.query(
      `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
       VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
      [did.id, mandant, did.e164, did.registrierung],
    );
  }
  await verbindung.query("COMMIT");
}

async function nummerEinfuegenAnhalten(verbindung) {
  await verbindung.query(`
    CREATE FUNCTION start_sperre_test_verzoegern() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_lock(${HALTE_SCHLUESSEL}); PERFORM pg_advisory_unlock(${HALTE_SCHLUESSEL}); RETURN NEW; END $$`);
  await verbindung.query(`
    CREATE TRIGGER start_sperre_test_verzoegern BEFORE INSERT ON number
    FOR EACH ROW EXECUTE FUNCTION start_sperre_test_verzoegern()`);
}

async function bisHeilungDieSperreFreigibt(t, { verbindung, instanz }) {
  await nebenherBis(t, { instanzen: [instanz] }, () => instanz.ausgabe().includes(HEILUNG_FERTIG));
  await verbindung.query("SELECT pg_advisory_lock($1, $2)", [START_SPERRE_NAMENSRAUM, START_ROUTINE.HEILUNG]);
  await verbindung.query("SELECT pg_advisory_unlock($1, $2)", [START_SPERRE_NAMENSRAUM, START_ROUTINE.HEILUNG]);
}

function bisAmGleichstand(t, { leser, sperren, instanz }) {
  return nebenherBis(
    t,
    { instanzen: [instanz], quellen: [sperren] },
    async () => Boolean(await sperren.lesen()) && (await wartendeAufGleichstand(leser)) > 0,
  );
}

function heilUmgebung(sms, vorfaelle) {
  return { TELNYX_API_KEY: "test", TELNYX_API_BASE: sms.url, PLATFORM_ALERT_SMS_TO: ALARM_ZIEL, BETTERSTACK_ALERT_URL: vorfaelle.url };
}

function sweepUmgebung(el, mandant) {
  return {
    ELEVENLABS_INBOUND_ENABLED: "true",
    ELEVENLABS_INBOUND_TENANT_IDS: mandant,
    ...EL_INBOUND_ACCESS_BOOT_ENV,
    ELEVENLABS_API_KEY: "test",
    ELEVENLABS_API_BASE: el.url,
    ELEVENLABS_AGENT_ID: AGENT_ID,
  };
}

test(
  "Heilung: A und B starten gleichzeitig auf leerer Datenbank, es entsteht ein Mandant und eine Alarm-SMS",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitRollenDatenbank(t, async (db) => {
      const sms = await starteSmsAttrappe(t);
      const vorfaelle = await starteVorfallAttrappe(t);
      await schemaVorbereiten(db, nummerEinfuegenAnhalten);
      const halter = await db.verbinden();
      await halter.query("SELECT pg_advisory_lock($1)", [HALTE_SCHLUESSEL]);
      const leser = await db.verbinden();
      const sperren = await sperrAenderungen(t, db.adresse);
      const umgebung = heilUmgebung(sms, vorfaelle);
      const gleichstand = await gleichstandHerstellen(db);
      const instanzen = starteHermesNebenher(t, db.adresse, [umgebung, umgebung]);
      const amGleichstand = await gleichstandFreigeben(t, { gleichstand, leser, sperren, instanzen });
      await nebenherBis(t, { instanzen }, () => zaehleZeilen(instanzen, HEILUNG_UEBERSPRUNGEN) > 0);
      await halter.query("SELECT pg_advisory_unlock($1)", [HALTE_SCHLUESSEL]);
      await Promise.all(instanzen.map((instanz) => instanz.bereit));
      await vorfaelle.schranke();
      const belege = `\nam Gleichstand: ${amGleichstand}\n${ausgaben(instanzen)}`;
      assert.equal(await zaehle(db, "tenant"), EINMAL, `genau ein Mandant${belege}`);
      assert.equal(await zaehle(db, "number"), EINMAL, `genau eine Nummer${belege}`);
      assert.equal(heilMeldungen(vorfaelle), EINMAL, `genau eine Alarm-Meldung${belege}`);
      assert.equal(zaehleZeilen(instanzen, HEILUNG_UEBERSPRUNGEN), EINMAL, `die andere Instanz meldet das Ueberspringen${belege}`);
    }),
);

test(
  "Heilung: B bekommt die Sperre erst nach dem Commit von A, mit leerem Start-Schnappschuss, und heilt nicht erneut",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitRollenDatenbank(t, async (db) => {
      const sms = await starteSmsAttrappe(t);
      const vorfaelle = await starteVorfallAttrappe(t);
      await schemaVorbereiten(db);
      const verwaltung = await db.verbinden();
      const sperren = await sperrAenderungen(t, db.adresse);
      const umgebung = heilUmgebung(sms, vorfaelle);
      const gleichstand = await gleichstandHerstellen(db);
      const [b] = starteHermesNebenher(t, db.adresse, [umgebung]);
      await bisAmGleichstand(t, { leser: verwaltung, sperren, instanz: b });
      b.anhalten();
      await gleichstand.query("COMMIT");
      const [a] = starteHermesNebenher(t, db.adresse, [umgebung]);
      await bisHeilungDieSperreFreigibt(t, { verbindung: verwaltung, instanz: a });
      b.fortsetzen();
      const bereit = await Promise.all([a.bereit, b.bereit]);
      await vorfaelle.schranke();
      const belege = `\n${ausgaben([a, b])}`;
      assert.deepEqual(bereit, [true, true], `beide Instanzen laufen, B kennt die Nummer von A${belege}`);
      assert.equal(await zaehle(db, "tenant"), EINMAL, `genau ein Mandant${belege}`);
      assert.equal(await zaehle(db, "number"), EINMAL, `genau eine Nummer${belege}`);
      assert.equal(heilMeldungen(vorfaelle), EINMAL, `genau eine Alarm-Meldung${belege}`);
      assert.ok(!b.ausgabe().includes(HEILUNG_FERTIG), `B heilt nicht noch einmal${belege}`);
    }),
);

test(
  "Heilung: unter der Sperre hat ein anderer Mandant schon Nummern, B mit leerem Schnappschuss heilt nicht",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitRollenDatenbank(t, async (db) => {
      const sms = await starteSmsAttrappe(t);
      const vorfaelle = await starteVorfallAttrappe(t);
      await schemaVorbereiten(db);
      const verwaltung = await db.verbinden();
      const sperren = await sperrAenderungen(t, db.adresse);
      const gleichstand = await gleichstandHerstellen(db);
      const [b] = starteHermesNebenher(t, db.adresse, [heilUmgebung(sms, vorfaelle)]);
      await bisAmGleichstand(t, { leser: verwaltung, sperren, instanz: b });
      await verwaltung.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [FREMDER_MANDANT]);
      await nummernEinfuegen(verwaltung, FREMDER_MANDANT);
      await gleichstand.query("COMMIT");
      const bereit = await b.bereit;
      await vorfaelle.schranke();
      const belege = `\n${ausgaben([b])}`;
      assert.equal(bereit, true, `B laeuft mit den Nummern des anderen Mandanten${belege}`);
      assert.ok(!b.ausgabe().includes(HEILUNG_FERTIG), `B heilt nicht${belege}`);
      assert.equal(await zaehle(db, "number"), DIDS.length, `nur die Nummern des anderen Mandanten${belege}`);
      assert.equal(heilMeldungen(vorfaelle), 0, `keine Alarm-Meldung${belege}`);
    }),
);

test(
  "Start-Sweep: B startet, waehrend der Sweep von A laeuft, und fragt keine Nummer ein zweites Mal ab",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitRollenDatenbank(t, async (db) => {
      const el = await starteElAttrappe(t, { halten: true });
      const mandant = await schemaVorbereiten(db, nummernEinfuegen);
      const umgebung = sweepUmgebung(el, mandant);
      const instanzen = starteHermesNebenher(t, db.adresse, [umgebung, umgebung]);
      await nebenherBis(t, { instanzen }, () => zaehleZeilen(instanzen, SWEEP_UEBERSPRUNGEN) >= EINMAL);
      el.freigeben();
      assert.deepEqual(
        await Promise.all(instanzen.map((instanz) => instanz.bereit)),
        [true, true],
        `beide Instanzen laufen:\n${instanzen.map((instanz) => instanz.ausgabe()).join("\n---\n")}`,
      );
      await nebenherBis(t, { instanzen }, () => zaehleZeilen(instanzen, "[el-trunk] sweep fertig") >= EINMAL);
      assert.deepEqual([...el.abfragen].sort(), DIDS.map((did) => did.registrierung), "je aktiver Nummer genau eine Abfrage");
      assert.equal(zaehleZeilen(instanzen, SWEEP_UEBERSPRUNGEN), EINMAL, "die andere Instanz meldet das Ueberspringen");
    }),
);

test(
  "Startsperre: Zwei-Schluessel-Form, ein gehaltener Ein-Schluessel-Lock laesst den Sweep nicht ausfallen",
  { timeout: ZEITGRENZE_MS },
  (t) =>
    mitRollenDatenbank(t, async (db) => {
      const el = await starteElAttrappe(t, { halten: true });
      const mandant = await schemaVorbereiten(db, nummernEinfuegen);
      const halter = await db.verbinden();
      for (const wert of ["anmeldung@example.test", mandant, "2"]) {
        await halter.query("SELECT pg_advisory_lock(hashtext($1))", [wert]);
      }
      const [instanz] = starteHermesNebenher(t, db.adresse, [sweepUmgebung(el, mandant)]);
      assert.equal(await instanz.bereit, true, instanz.ausgabe());
      await nebenherBis(t, { instanzen: [instanz], quellen: [el.ereignisse] }, () => el.abfragen.length > 0);
      const { rows } = await halter.query(
        `SELECT 1 FROM pg_locks
          WHERE locktype = 'advisory' AND objsubid = ${ZWEI_SCHLUESSEL_FORM} AND granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      );
      assert.equal(rows.length, EINMAL, "der Sweep haelt genau eine Sperre in der Zwei-Schluessel-Form");
      el.freigeben();
      await nebenherBis(t, { instanzen: [instanz] }, () => instanz.ausgabe().includes("[el-trunk] sweep fertig"));
      assert.deepEqual([...el.abfragen].sort(), DIDS.map((did) => did.registrierung), "je aktiver Nummer genau eine Abfrage");
    }),
);
