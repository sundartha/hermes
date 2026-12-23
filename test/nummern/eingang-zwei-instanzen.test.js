import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import express from "express";

import { LOCALES } from "../../src/i18n/locales.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { speicherBereiche } from "../../src/store.js";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser, schemaErneutAnwenden } from "../pg-helpers.js";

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
const hash = (wert) => createHash("sha256").update(wert, "utf8").digest("hex");

function runnerFuer(db, vorQuery = async () => {}) {
  return {
    withClient: (arbeit) =>
      arbeit({
        query: async (text, werte) => {
          await vorQuery(text, werte);
          return db.query(text, werte);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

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
  const a = await instanz(db);
  a.load().numbers.push({ id, tenantId: mandant, e164, provider: "telnyx", status, country: "US", language: "en" });
  a.save();
  await a.drainFlushes();
  return a;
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

test("28a: eine auf A gekaufte aktive Nummer nimmt auf B ohne Neustart an, auch wenn B den Mandanten kennt", async () => {
  const db = await aufbau();
  const b = await instanz(db);
  assert.equal(b.load().tenants.some((mandant) => mandant.id === MANDANT), true);
  assert.deepEqual(b.load().numbers, []);
  await nummerKaufenAufA(db);
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
  assert.equal((await b.anrufeDesMandanten(MANDANT)).some((anruf) => anruf.tenantId === MANDANT && anruf.to === E164), true);
});
test("28a: kennt B den Mandanten noch nicht, wird er mit der Nummer geladen und der Anruf angenommen", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const b = await instanz(db);
  await mandantAnlegen(db, MANDANT);
  assert.equal(b.load().tenants.some((mandant) => mandant.id === MANDANT), false);
  await nummerKaufenAufA(db);
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
  assert.equal(b.load().tenants.some((mandant) => mandant.id === MANDANT), true);
});

test("28c: eine unbekannte Nummer bekommt weiter die Ansage und den Audit-Vermerk", async () => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db);
  const ergebnis = await anrufAn(b, UNBEKANNT);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28c: ein Anruf auf eine unbekannte Nummer landet nicht bei einer noch ungeschriebenen Nummer auf B und meldet keinen Datenbankfehler", async () => {
  const db = await aufbau();
  const b = await instanzMitUngeschriebenerNummer(db, "active");
  let ergebnis;
  const zeilen = await ohneLog(async () => {
    ergebnis = await anrufAn(b, UNBEKANNT);
  });
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
  assert.deepEqual(zeilen.filter((zeile) => zeile.includes("[pg] nummer nachladen fehlgeschlagen")), []);
});

test("28c: eine Nummer, die noch nicht aktiv ist, wird auf B nicht angenommen", async () => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db, { status: "provisioning" });
  const ergebnis = await anrufAn(b, E164);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(b.load().numbers.filter((nummer) => nummer.status === "active"), []);
});

test("28c: scheitert das Nachladen, bleibt die Ansage und der Fehler steht im Protokoll", async () => {
  const db = await aufbau();
  const b = await instanz(db, {}, async (text) => {
    if (/nummer_schluessel/.test(text)) throw new Error("Schluesselausfall");
  });
  await nummerKaufenAufA(db);
  let ergebnis;
  const zeilen = await ohneLog(async () => {
    ergebnis = await anrufAn(b, E164);
  });
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
  assert.ok(zeilen.some((zeile) => zeile.includes("[pg] nummer nachladen fehlgeschlagen: Schluesselausfall")), zeilen.join("|"));
  assert.deepEqual(b.load().numbers, []);
});

test("28c: haengt das Nachladen laenger als die Frist, bleibt die Ansage", async () => {
  const db = await aufbau();
  let freigeben;
  const tor = new Promise((weiter) => (freigeben = weiter));
  const haengt = { an: false };
  const b = await instanz(db, { einstellungenFristMs: KURZE_FRIST_MS }, async (text) => {
    if (haengt.an && /nummer_schluessel/.test(text)) await tor;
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

test("28a: kennt B die aktive Nummer schon seit dem Start, liest es sie fuer den Anruf trotzdem aus der Datenbank", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const lesezugriffe = [];
  const b = await instanz(db, {}, async (text) => {
    if (/nummer_schluessel/.test(text)) lesezugriffe.push(text);
  });
  assert.equal(b.load().numbers.length, 1);
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
  assert.notDeepEqual(lesezugriffe, []);
});

test("28a: hat B die Nummer nur als beantragt in der Kopie, wird sie aus der Datenbank als aktiv uebernommen und nicht doppelt gefuehrt", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db, { status: "provisioning" });
  const b = await instanz(db);
  assert.deepEqual(b.load().numbers.map((nummer) => nummer.status), ["provisioning"]);
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET status = 'active' WHERE id = 'num_eingang'");
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
});

test("28c: scheitert das Lesen der Nummernzeile, wird die Transaktion zurueckgenommen und die Ansage bleibt", async () => {
  const db = await aufbau();
  const befehle = [];
  const b = await instanz(db, {}, async (text) => {
    befehle.push(text);
    if (/FROM number WHERE tenant_id = \$1 AND e164 = \$2/.test(text)) throw new Error("Zeilenausfall");
  });
  await nummerKaufenAufA(db);
  let ergebnis;
  const zeilen = await ohneLog(async () => {
    ergebnis = await anrufAn(b, E164);
  });
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.ok(zeilen.some((zeile) => zeile.includes("[pg] nummer nachladen fehlgeschlagen: Zeilenausfall")), zeilen.join("|"));
  assert.equal(befehle.filter((text) => text === "ROLLBACK").length, 1);
  assert.equal(befehle.includes("COMMIT"), false);
});

async function nummerFreigebenAufA(db, id = "num_eingang", mandant = MANDANT) {
  await kontext(db, mandant);
  await db.query("UPDATE number SET status = 'released', e164 = NULL, provider_agent_phone_number_id = NULL WHERE id = $1", [id]);
}

test("28a: gibt A die Nummer frei, die B beim Start als aktiv geladen hat, bekommt der naechste Anruf auf B die Ansage", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  assert.deepEqual(b.load().numbers.map((nummer) => [nummer.id, nummer.status]), [["num_eingang", "active"]]);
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
  const b = await instanz(db, {}, async (text) => {
    if (haengt.an && /\bFROM tenant\b/.test(text)) await tor;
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
  assert.equal(b.load().numbers.some((nummer) => nummer.e164 === "+12025551000" && nummer.status === "active"), true);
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

function schreibsperre() {
  let gesperrt = false;
  const vorQuery = async (text) => {
    if (gesperrt && /^\s*(INSERT INTO|UPDATE) number\b/.test(text))
      throw new Error("Schreibausfall");
  };
  const sichernScheitert = async (store, mandant = MANDANT) => {
    gesperrt = true;
    await ohneLog(async () => {
      await store.nummernSichern(mandant).catch(() => {});
    });
    gesperrt = false;
  };
  return { sichernScheitert, vorQuery };
}

const nummerAuf = (store, id) => store.load().numbers.find((nummer) => nummer.id === id);
function aktiveIds(store) {
  const aktive = store.load().numbers.filter((nummer) => nummer.status === "active");
  return aktive.map((nummer) => nummer.id);
}

async function zeileInDb(db, id, mandant = MANDANT) {
  await kontext(db, mandant);
  return (
    (
      await db.query(
        "SELECT status, e164, provider_agent_phone_number_id FROM number WHERE id = $1",
        [id],
      )
    ).rows[0] ?? null
  );
}

async function instanzMitUngeschriebenerNummer(db, status) {
  const { sichernScheitert, vorQuery } = schreibsperre();
  const b = await instanz(db, {}, vorQuery);
  b.load().numbers.push({ id: "num_nur_b", tenantId: MANDANT, e164: E164, provider: "telnyx", status, country: "US", language: "en" });
  await sichernScheitert(b);
  assert.equal(await zeileInDb(db, "num_nur_b"), null);
  return b;
}

test("28c: eine erst beantragte Nummer, deren Sichern auf B gescheitert ist, nimmt keinen Anruf an", async () => {
  const db = await aufbau();
  const b = await instanzMitUngeschriebenerNummer(db, "provisioning");
  const ergebnis = await anrufAn(b, E164);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine erst beantragte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28a: scheitert auf B das Sichern einer neu aktivierten Nummer, nimmt B den Anruf darauf trotzdem an", async () => {
  const db = await aufbau();
  const { sichernScheitert, vorQuery } = schreibsperre();
  const b = await instanz(db, {}, vorQuery);
  const kopie = b.load().numbers;
  kopie.push({
    id: "num_nur_b",
    tenantId: MANDANT,
    e164: E164,
    provider: "telnyx",
    status: "active",
    country: "US",
    language: "en",
  });
  await sichernScheitert(b);
  assert.equal(await zeileInDb(db, "num_nur_b"), null);
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
});

test("28a: hat B die Registrierung der Nummer gesetzt, aber noch nicht geschrieben, liefert die Nummernsuche fuer place_call trotzdem die eigene Registrierung", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const { sichernScheitert, vorQuery } = schreibsperre();
  const b = await instanz(db, {}, vorQuery);
  nummerAuf(b, "num_eingang").providerAgentPhoneNumberId = "phnum_eigen";
  await sichernScheitert(b);
  assert.equal((await zeileInDb(db, "num_eingang")).provider_agent_phone_number_id, null);
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.providerAgentPhoneNumberId, "phnum_eigen");
  assert.equal(angenommen(await anrufAn(b, E164)), true);
});

test("28a: traegt A die Registrierung der Nummer nach dem Start von B ein, liefert die Nummernsuche fuer place_call auf B diese Registrierung", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  assert.equal(nummerAuf(b, "num_eingang").providerAgentPhoneNumberId ?? null, null);
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET provider_agent_phone_number_id = 'phnum_von_a' WHERE id = 'num_eingang'");
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.providerAgentPhoneNumberId, "phnum_von_a");
});

test("28a: ohne Registrierung in Datenbank und Kopie liefert die Nummernsuche fuer place_call keine eigene Registrierung", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.tenantId, MANDANT);
  assert.equal(treffer.providerAgentPhoneNumberId ?? null, null);
});

test("28a: gibt A eine Nummer frei, bekommt der Anruf auf B die Ansage, auch wenn B fuer eine andere Nummer desselben Mandanten noch ungeschriebene Aenderungen hat", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  await nummerKaufenAufA(db, { id: "num_zweite", e164: ZWEITE });
  const { sichernScheitert, vorQuery } = schreibsperre();
  const b = await instanz(db, {}, vorQuery);
  nummerAuf(b, "num_zweite").providerAgentPhoneNumberId = "phnum_zweite";
  await sichernScheitert(b);
  assert.deepEqual(aktiveIds(b).sort(), ["num_eingang", "num_zweite"]);
  await nummerFreigebenAufA(db);
  const ergebnis = await anrufAn(b, E164);
  assert.ok(
    istUnerreichbar(ergebnis.text),
    `englische Ansage fuer eine freigegebene Nummer: ${ergebnis.text}`,
  );
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28a: gibt A eine Nummer frei, an der B eine ungeschriebene eigene Aenderung hat, bekommt der Anruf auf B trotzdem die Ansage", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const { sichernScheitert, vorQuery } = schreibsperre();
  const b = await instanz(db, {}, vorQuery);
  nummerAuf(b, "num_eingang").providerAgentPhoneNumberId = "phnum_eigen";
  await sichernScheitert(b);
  await nummerFreigebenAufA(db);
  assert.equal((await zeileInDb(db, "num_eingang")).status, "released");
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
  const mandantAufB = () => b.load().tenants.find((mandant) => mandant.id === MANDANT);
  assert.equal(mandantAufB().status, "active");
  await kontext(db, MANDANT);
  await db.query("UPDATE tenant SET status = 'suspended' WHERE id = $1", [MANDANT]);
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.tenantId, MANDANT);
  assert.equal(mandantAufB().status, "suspended");
});

test("28c: die Nummernsuche begrenzt ihre Abfragen in der Datenbank auf die Frist und laesst die Grenze der Verbindung danach unveraendert", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const befehle = [];
  const mitschreiben = { an: false };
  const b = await instanz(db, { einstellungenFristMs: KURZE_FRIST_MS }, async (text, werte) => {
    if (mitschreiben.an) befehle.push({ text, werte: werte ?? [] });
  });
  const grenzeDerVerbindung = async () => {
    const { rows } = await db.query("SHOW statement_timeout");
    return rows[0].statement_timeout;
  };
  const vorher = await grenzeDerVerbindung();
  mitschreiben.an = true;
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  mitschreiben.an = false;
  assert.equal(treffer?.tenantId, MANDANT);
  const begonnen = befehle.findIndex((befehl) => befehl.text === "BEGIN");
  const grenze = befehle.findIndex((befehl) => /statement_timeout/.test(befehl.text));
  const schluesselGelesen = befehle.findIndex((befehl) => /nummer_schluessel/.test(befehl.text));
  assert.ok(
    begonnen >= 0 && grenze > begonnen && schluesselGelesen > grenze,
    befehle.map((befehl) => befehl.text).join(" | "),
  );
  const gesetzt = `${befehle[grenze].text} ${befehle[grenze].werte.join(" ")}`;
  assert.match(gesetzt, new RegExp(`\\b${KURZE_FRIST_MS}\\b`));
  assert.equal(await grenzeDerVerbindung(), vorher);
});
