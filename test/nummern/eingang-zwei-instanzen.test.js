import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import express from "express";

import { LOCALES } from "../../src/i18n/locales.ts";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { makeLeitungsplaetze, speicherBereiche } from "../../src/store/eingang.js";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { liestUeber, mitschreibenderRunner, zugriffeDerAbfragen } from "../gemeinsam/abfrageplan.js";
import { ABSENDER as EIGENE_NUMMER, MANDANT as ANRUFER, starteAnrufRoute } from "../gemeinsam/anrufstart-route.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { inAusleihe, sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { legeNummernAn, makePgStore, neueHermesDatenbank, pgliteAlsRolleOhneSuperuser, schemaErneutAnwenden } from "../pg-helpers.js";

const MANDANT = "t_eingang_a";
const FREMD = "t_eingang_fremd";
const E164 = "+12025550191";
const NEU = "+12025550192";
const UNBEKANNT = "+12025550199";
const ABSENDER = "+4930555000330";
const UNERREICHBAR = LOCALES.en.nummerNichtErreichbar;
const istUnerreichbar = (text) => text.includes(UNERREICHBAR);
const KURZE_FRIST_MS = 60;
const GROSSZUEGIGE_FRIST_MS = 60_000;
const LIEST_NUMMERN = /\bFROM number\b/;
const hash = (wert) => createHash("sha256").update(wert, "utf8").digest("hex");

const ausleihenJeDatenbank = new WeakMap();

function ausleihenVon(db) {
  if (!ausleihenJeDatenbank.has(db)) ausleihenJeDatenbank.set(db, sitzungsSperre());
  return ausleihenJeDatenbank.get(db);
}

function runnerFuer(db, vorQuery = async () => {}) {
  return {
    withClient: (arbeit) =>
      inAusleihe(ausleihenVon(db), (ohneAusleihe) =>
        arbeit({
          query: async (text, werte) => {
            await vorQuery(text, ohneAusleihe);
            return db.query(text, werte);
          },
          exec: (sql) => db.exec(sql),
        }),
      ),
  };
}

const sqlInEigenerAusleihe = (db) => (text) => runnerFuer(db).withClient((client) => client.query(text));

const kontext = (db, mandant) => db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);

async function instanz(db, optionen = {}, vorQuery) {
  const store = makePgStore(runnerFuer(db, vorQuery), { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS, ...optionen });
  await store.init();
  return store;
}

async function mandantAnlegen(db, id) {
  await kontext(db, id);
  const { stripePlanSlug, stripeCurrentPeriodStart } = kontingentSaat();
  await db.query(
    "INSERT INTO tenant (id, status, idp_subject, country, abo_zustand, stripe_plan_slug, stripe_current_period_start) VALUES ($1, 'active', $1, 'US', 'aktiv', $2, $3)",
    [id, stripePlanSlug, stripeCurrentPeriodStart],
  );
}

async function aufbau() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await mandantAnlegen(db, MANDANT);
  return db;
}

async function nummerKaufenAufA(db, { id = "num_eingang", e164 = E164, status = "active", mandant = MANDANT } = {}) {
  await kontext(db, mandant);
  await legeNummernAn(db, { numbers: [{ id, tenantId: mandant, e164, provider: "telnyx", status, country: "US" }] });
}

function appMit(store, audits) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(
    makeVoiceRoutes({
      store,
      config: withConfigNamespaces({
        skipTwilioSignatureCheck: true,
        machineDetection: { enabled: false, timeoutS: 25 },
        publicUrl: "https://hermes.test",
        minutenJeTarif: { starter: 30, business: 120 },
        elevenLabsInbound: { sipUser: "u", sipPassword: "p".repeat(32), begruessungslautEnabled: false },
      }),
      audit: (art) => audits.push(art),
      voiceRender: { render: (direktiven) => JSON.stringify(direktiven), turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
      directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
      ttsStore: { takeOnce: async () => null },
      lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: false }), armMaxDurationTimer: () => {} },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
      inboundBridges: { armBindingDeadline: () => {} },
      vorspannAblauf: { behandle: async () => {} },
    }),
  );
  return app;
}

let anrufNummer = 0;

async function anrufAn(store, nummer) {
  anrufNummer += 1;
  const audits = [];
  const server = await new Promise((resolve) => {
    const srv = appMit(store, audits).listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/voice/incoming`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: `CA_${nummer}_${anrufNummer}`, From: ABSENDER, To: nummer }).toString(),
    });
    return { text: await antwort.text(), audits };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function ohneLog(arbeit) {
  const original = { error: console.error, log: console.log };
  const zeilen = [];
  console.error = (...teile) => zeilen.push(teile.join(" "));
  console.log = (...teile) => zeilen.push(teile.join(" "));
  try {
    await arbeit();
  } finally {
    console.error = original.error;
    console.log = original.log;
  }
  return zeilen;
}

const angenommen = (ergebnis) => !istUnerreichbar(ergebnis.text) && !ergebnis.audits.includes("inbound_unrouted");
const schluessel = async (db) => (await db.query("SELECT e164_hash, tenant_id FROM nummer_schluessel ORDER BY e164_hash")).rows;

test("28a: eine auf A gekaufte aktive Nummer nimmt auf B ohne Neustart an", async () => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db);
  await db.exec("DELETE FROM nummer_schluessel");
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
  assert.equal((await b.exportTenantDataGelesen(MANDANT)).calls.some((anruf) => anruf.tenantId === MANDANT && anruf.to === E164), true);
});
test("28a: ist der Mandant erst nach dem Start von B entstanden, nimmt B den Anruf auf seine Nummer an", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const b = await instanz(db);
  await mandantAnlegen(db, MANDANT);
  await nummerKaufenAufA(db);
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
});

test("28c: eine unbekannte Nummer bekommt weiter die Ansage und den Audit-Vermerk", async () => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db);
  const ergebnis = await anrufAn(b, UNBEKANNT);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28c: eine Nummer, die noch nicht aktiv ist, wird auf B nicht angenommen", async () => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db, { status: "provisioning" });
  const ergebnis = await anrufAn(b, E164);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28c: scheitert das Nachladen, bleibt die Ansage und der Fehler steht im Protokoll", async (t) => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db);
  const { meldung, beheben } = await stoereDatenbank(t, sqlInEigenerAusleihe(db), sucheUeberAlleKunden("number"));
  let ergebnis;
  const zeilen = await ohneLog(async () => {
    ergebnis = await anrufAn(b, E164);
  });
  await beheben();
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
  assert.ok(zeilen.some((zeile) => zeile.includes(`[pg] nummer nachladen fehlgeschlagen: ${meldung}`)), zeilen.join("|"));
});

test("28c: haengt das Nachladen laenger als die Frist, bleibt die Ansage", async () => {
  const db = await aufbau();
  let freigeben;
  const tor = new Promise((weiter) => (freigeben = weiter));
  const haengt = { an: false };
  const b = await instanz(db, { einstellungenFristMs: KURZE_FRIST_MS }, async (text) => {
    if (haengt.an && LIEST_NUMMERN.test(text)) await tor;
  });
  await nummerKaufenAufA(db);
  haengt.an = true;
  let ergebnis;
  const zeilen = await ohneLog(async () => {
    ergebnis = await anrufAn(b, E164);
  });
  freigeben();
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.ok(zeilen.some((zeile) => zeile.includes("[pg] nummer nachladen fehlgeschlagen: Frist abgelaufen")), zeilen.join("|"));
});

test("SG-38 Unter der App-Rolle ist keine Nummer eines fremden Mandanten lesbar und die Schluesseltabelle hat nur Hash und Mandant", async () => {
  const db = await aufbau();
  await mandantAnlegen(db, FREMD);
  await nummerKaufenAufA(db);
  await kontext(db, FREMD);
  assert.deepEqual((await db.query("SELECT id FROM number")).rows, []);
  const spalten = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'nummer_schluessel' ORDER BY column_name");
  assert.deepEqual(spalten.rows.map((zeile) => zeile.column_name), ["e164_hash", "tenant_id"]);
  assert.deepEqual(await schluessel(db), [{ e164_hash: hash(E164), tenant_id: MANDANT }]);
});

test("28b: Aendern der Nummer und Loeschen der Zeile pflegen die Schluesseltabelle", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET e164 = $1 WHERE id = 'num_eingang'", [NEU]);
  assert.deepEqual(await schluessel(db), [{ e164_hash: hash(NEU), tenant_id: MANDANT }]);
  await db.query("UPDATE number SET e164 = NULL WHERE id = 'num_eingang'");
  assert.deepEqual(await schluessel(db), []);
  await db.query("UPDATE number SET e164 = $1 WHERE id = 'num_eingang'", [E164]);
  assert.deepEqual(await schluessel(db), [{ e164_hash: hash(E164), tenant_id: MANDANT }]);
  await db.query("DELETE FROM number WHERE id = 'num_eingang'");
  assert.deepEqual(await schluessel(db), []);
});

test("28b: Nummern, die schon vor der Migration in der Datenbank standen, stehen danach in der Schluesseltabelle", async () => {
  const db = await aufbau();
  await mandantAnlegen(db, FREMD);
  await nummerKaufenAufA(db);
  await nummerKaufenAufA(db, { id: "num_fremd", e164: NEU, mandant: FREMD });
  await db.exec("DELETE FROM nummer_schluessel");
  await db.exec("DELETE FROM schema_migrations WHERE version = 30");
  await schemaErneutAnwenden(db);
  assert.deepEqual(
    await schluessel(db),
    [
      { e164_hash: hash(E164), tenant_id: MANDANT },
      { e164_hash: hash(NEU), tenant_id: FREMD },
    ].sort((links, rechts) => links.e164_hash.localeCompare(rechts.e164_hash)),
  );
});

test("28a: stand die Nummer beim Start von B noch als beantragt in der Datenbank und ist inzwischen aktiv, nimmt B den Anruf an", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db, { status: "provisioning" });
  const b = await instanz(db);
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET status = 'active' WHERE id = 'num_eingang'");
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
});

test("28c: scheitert das Lesen der Nummernzeile, bleibt die Ansage und der Fehler steht im Protokoll", async () => {
  const db = await aufbau();
  const b = await instanz(db, {}, async (text) => {
    if (/FROM number WHERE tenant_id = \$1 AND e164 = \$2/.test(text)) throw new Error("Zeilenausfall");
  });
  await nummerKaufenAufA(db);
  let ergebnis;
  const zeilen = await ohneLog(async () => {
    ergebnis = await anrufAn(b, E164);
  });
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.ok(zeilen.some((zeile) => zeile.includes("[pg] nummer nachladen fehlgeschlagen: Zeilenausfall")), zeilen.join("|"));
});

async function nummerFreigebenAufA(db, id = "num_eingang", mandant = MANDANT) {
  await runnerFuer(db).withClient(async (client) => {
    await kontext(client, mandant);
    await client.query("UPDATE number SET status = 'released', e164 = NULL, provider_agent_phone_number_id = NULL WHERE id = $1", [id]);
  });
}

test("28a: gibt A die Nummer frei, die B beim Start als aktiv geladen hat, bekommt der naechste Anruf auf B die Ansage", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  assert.equal(angenommen(await anrufAn(b, E164)), true);
  await nummerFreigebenAufA(db);
  const ergebnis = await anrufAn(b, E164);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine freigegebene Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28a: steht die Nummer in der Datenbank nicht mehr auf aktiv, wird sie auf B nicht angenommen, auch wenn sie dort als aktiv bekannt ist", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET status = 'released' WHERE id = 'num_eingang'");
  const ergebnis = await anrufAn(b, E164);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine freigegebene Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28c: laesst sich der Mandant zur gefundenen Nummer nicht laden, bleibt die Ansage", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const mandantAus = { an: false };
  const b = await instanz(db, {}, async (text) => {
    if (mandantAus.an && /\bFROM tenant\b/.test(text)) throw new Error("Mandantenausfall");
  });
  await mandantAnlegen(db, MANDANT);
  await nummerKaufenAufA(db);
  mandantAus.an = true;
  let ergebnis;
  await ohneLog(async () => {
    ergebnis = await anrufAn(b, E164);
  });
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage ohne ladbaren Mandanten: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28c: haengt das Laden des Mandanten zur gefundenen Nummer, bekommt der Anrufer nach der Frist die Ansage und der Ausfall steht im Protokoll", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  let freigeben;
  const tor = new Promise((weiter) => (freigeben = weiter));
  const haengt = { an: false };
  const b = await instanz(db, {}, async (text, ohneAusleihe) => {
    if (haengt.an && /\bFROM tenant\b/.test(text)) await ohneAusleihe(() => tor);
  });
  haengt.an = true;
  let ergebnis;
  const zeilen = await ohneLog(async () => {
    try {
      ergebnis = await anrufAn(b, E164);
    } finally {
      freigeben();
    }
  });
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage ohne ladbaren Mandanten: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
  assert.ok(zeilen.some((zeile) => zeile.includes("[pg] ensureTenant fehlgeschlagen: Frist abgelaufen")), zeilen.join("|"));
});

async function abfragenFuerSucheBei(mandantenzahl) {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  for (let nr = 0; nr < mandantenzahl; nr += 1) {
    const mandant = `t_zaehl_${String(nr).padStart(2, "0")}`;
    await mandantAnlegen(db, mandant);
    await db.query(
      "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ($1, $2, $3, 'telnyx', 'active', 'US')",
      [`num_zaehl_${nr}`, mandant, `+1202555${String(1000 + nr)}`],
    );
  }
  const zaehler = { an: false, abfragen: 0 };
  const b = await instanz(db, {}, async () => {
    if (zaehler.an) zaehler.abfragen += 1;
  });
  zaehler.an = true;
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164("+12025551000");
  zaehler.an = false;
  assert.equal(treffer?.tenantId, "t_zaehl_00");
  return zaehler.abfragen;
}

test("Kriterium 7: die Suche einer Nummer liest die Datenbank und braucht bei 1 und bei 25 Mandanten gleich viele Abfragen", async () => {
  const beiEinem = await abfragenFuerSucheBei(1);
  const beiVielen = await abfragenFuerSucheBei(25);
  assert.ok(beiEinem > 0, `die Suche muss die Datenbank lesen, auch wenn die Nummer seit dem Start bekannt ist (Abfragen: ${beiEinem})`);
  assert.equal(beiVielen, beiEinem);
});

const ZWEITE = "+12025550193";

test("28a: traegt A die Registrierung der Nummer nach dem Start von B ein, liefert die Nummernsuche fuer place_call auf B diese Registrierung", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET provider_agent_phone_number_id = 'phnum_von_a' WHERE id = 'num_eingang'");
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.providerAgentPhoneNumberId, "phnum_von_a");
});

test("28a: ohne Registrierung in der Datenbank liefert die Nummernsuche fuer place_call keine eigene Registrierung", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.tenantId, MANDANT);
  assert.equal(treffer.providerAgentPhoneNumberId ?? null, null);
});

test("28a: gibt A eine Nummer frei, bekommt der Anruf auf B die Ansage, auch wenn derselbe Mandant eine zweite aktive Nummer hat", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  await nummerKaufenAufA(db, { id: "num_zweite", e164: ZWEITE });
  const b = await instanz(db);
  await nummerFreigebenAufA(db);
  const ergebnis = await anrufAn(b, E164);
  assert.ok(
    istUnerreichbar(ergebnis.text),
    `englische Ansage fuer eine freigegebene Nummer: ${ergebnis.text}`,
  );
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28a: sperrt A den Mandanten, sieht B den gesperrten Status, sobald es fuer einen Anruf die Nummer sucht", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  const statusAufB = async () => (await b.mandantSperreGelesen(MANDANT)).felder.status;
  assert.equal(await statusAufB(), "active");
  await kontext(db, MANDANT);
  await db.query("UPDATE tenant SET status = 'suspended' WHERE id = $1", [MANDANT]);
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.tenantId, MANDANT);
  assert.equal(await statusAufB(), "suspended");
});

test("28c: die Nummernsuche begrenzt ihre Abfragen in der Datenbank auf die Frist und laesst die Grenze der Verbindung danach unveraendert", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const grenzeDerVerbindung = async () => {
    const { rows } = await db.query("SHOW statement_timeout");
    return rows[0].statement_timeout;
  };
  const grenzenBeimLesen = new Set();
  const b = await instanz(db, { einstellungenFristMs: KURZE_FRIST_MS }, async (text) => {
    if (LIEST_NUMMERN.test(text)) grenzenBeimLesen.add(await grenzeDerVerbindung());
  });
  const vorher = await grenzeDerVerbindung();
  grenzenBeimLesen.clear();
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.tenantId, MANDANT);
  assert.deepEqual([...grenzenBeimLesen], [`${KURZE_FRIST_MS}ms`]);
  assert.equal(await grenzeDerVerbindung(), vorher);
});

for (const { fall, mandant, gefunden } of [
  { fall: "unter dem Kunden, dem sie gehoert, wird sie gefunden", mandant: MANDANT, gefunden: E164 },
  { fall: "unter einem anderen Kunden wird sie nicht gefunden", mandant: FREMD, gefunden: null },
  { fall: "fehlt der Kunde (undefined), wird sie nicht gefunden", mandant: undefined, gefunden: null },
  { fall: "fehlt der Kunde (null), wird sie nicht gefunden", mandant: null, gefunden: null },
  { fall: "ist der Kunde leer, wird sie nicht gefunden", mandant: "", gefunden: null },
]) {
  test(`Startet ein Kunde einen Anruf, sucht Hermes die Absendernummer nur unter ihm: ${fall}`, async () => {
    const db = await aufbau();
    await mandantAnlegen(db, FREMD);
    await nummerKaufenAufA(db);
    const store = await instanz(db);
    const nummer = await store.numberRecordByE164(E164, { mandant });
    assert.equal(nummer?.e164 ?? null, gefunden);
  });
}

test("Startet ein Kunde einen Anruf, waehlt Hermes von seiner eigenen Nummer auch, waehrend die Suche ueber alle Kunden gestoert ist", async (t) => {
  const db = await aufbau();
  await mandantAnlegen(db, ANRUFER);
  await nummerKaufenAufA(db, { id: "num_absender", e164: EIGENE_NUMMER, mandant: ANRUFER });
  await db.query("UPDATE number SET provider_agent_phone_number_id = 'phnum_absender' WHERE id = 'num_absender'");
  const store = await instanz(db);
  const route = await starteAnrufRoute({
    makeCallRoutes,
    speicher: { ...store, makeLeitungsplaetze },
    jetztMs: () => 0,
    numberRecordByE164: store.numberRecordByE164,
  });
  t.after(route.schliesse);
  const { beheben } = await stoereDatenbank(t, sqlInEigenerAusleihe(db), sucheUeberAlleKunden("number"));
  const antwort = await route.anlegen("Termin verschieben");
  const ohneKunden = await store.numberRecordByE164(EIGENE_NUMMER);
  await beheben();
  assert.equal(antwort.status, 200, `Antwort auf den Anrufstart: ${JSON.stringify(antwort.body)}`);
  assert.equal(antwort.body.status, "dialing");
  assert.equal(ohneKunden, null, "ohne Angabe des Kunden scheitert die gestoerte Suche");
});

test("Bei 2.000 Nummern findet Hermes den Kunden einer angerufenen Nummer ueber den Index, ohne die ganze Tabelle zu lesen", async () => {
  const db = await neueHermesDatenbank();
  await db.query("INSERT INTO tenant (id, status) SELECT 'k-' || n, 'active' FROM generate_series(1, 200) AS n");
  await db.query(`INSERT INTO number (id, tenant_id, e164, provider, status, country)
    SELECT 'num-' || n, 'k-' || (n % 200 + 1), '+1202' || (5550000 + n), 'telnyx', 'active', 'US' FROM generate_series(1, 2000) AS n`);
  await db.query("DELETE FROM nummer_schluessel");
  await db.query("ANALYZE number");
  const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
  const store = makePgStore(runner, { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS });
  const { ergebnis, abfragen } = await gesendeteAbfragen(() => store.numberRecordByE164("+12025550007"));
  assert.equal(ergebnis?.tenantId, "k-8");
  liestUeber(await zugriffeDerAbfragen(db, abfragen, "number"), "number_e164_key", "Nummernsuche");
});
