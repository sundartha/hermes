import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  BOOTSTRAP_TENANT_ID,
  makePgStore,
  pgliteAlsRolleOhneSuperuser,
  warteBis,
} from "../pg-helpers.js";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, nowSeconds } from "../helpers.js";
import { mitDatenbankVorDemStart, mitInstanzHinterRelais } from "../anrufe/zwei-instanzen-postgres.js";
import { EINSTELLUNGEN_NACHLADEN_FRIST_MS } from "../../src/begriffe/speicher.ts";
import { mitHermesAufPostgres, neueAnrufe } from "../anrufe/hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const GEPINNTER_TENANT = { ELEVENLABS_INBOUND_SCOPE: "allowlist", ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID };
const SECRET = "einstellungen-lesen-secret-0123456789";
const SUB = "sub-einstellungen-lesen";
const TENANT_ID = "t_sub-einstellungen-lesen";
const KUNDE_LESEN_LOG = "[pg] kunde lesen fehlgeschlagen";
const KUNDE_LESEN = /^\s*SELECT\b[\s\S]*\bprivate_number\b/i;
const HTTP_OK = 200;
const BOOT_NUMMER = "+15005550006";
const ANRUFER = "+4915112345678";
const OWNER_NAME = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;
const REGISTRIERUNG = "phnum_lesen";
const AGENT_ID = "agent_lesen";
const EL_ZUGANG = Object.freeze({
  ELEVENLABS_AGENT_ID: AGENT_ID,
  ELEVENLABS_INBOUND_ENABLED: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
});

function runnerFuer(db, vorQuery = async () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner, optionen) {
  const store = makePgStore(runner, optionen);
  await store.init();
  return store;
}

const sprache = async (store) => (await store.tenantContext(BOOTSTRAP_TENANT_ID)).settings.agentName;
const KUNDE_ODER_EINSTELLUNGEN_LESEN = /FROM settings WHERE|^\s*SELECT\b[\s\S]*\bprivate_number\b/i;
const RECHTE = ["allowCalendar", "allowBooking", "allowSummaries", "allowCallMemory", "allowBankData", "allowPersonalData", "allowResearch"];
const zeile = async (db, tenantId) => {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  return (await db.query(`SELECT * FROM settings WHERE tenant_id = $1`, [tenantId])).rows[0];
};

async function mitMandant(db, runner) {
  await instanz(runner);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_ID]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)`, [
    TENANT_ID,
    SUB,
  ]);
  return instanz(runner);
}

async function startApp(store, runner, audit = () => {}) {
  return starteSelfServiceApp({
    store,
    runner,
    secret: SECRET,
    sub: SUB,
    tenantId: TENANT_ID,
    email: `${SUB}@kunde.de`,
    aktiv: true,
    audit,
    config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://agent.test" }),
    billing: {},
    provision: async () => {},
  });
}

const zustand = async (app) =>
  (await abrufMitFrist(`${app.base}/api/self-service/state`, { headers: { Cookie: app.cookie } })).json();

const speichern = (app, body) =>
  abrufMitFrist(`${app.base}/api/self-service/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: app.cookie },
    body: JSON.stringify(body),
  });

function fehlerSammeln() {
  const meldungen = [];
  const original = console.error;
  console.error = (...teile) => meldungen.push(teile.join(" "));
  return { meldungen, wiederherstellen: () => (console.error = original) };
}

function haengendesLesen() {
  let freigeben;
  const tor = new Promise((weiter) => (freigeben = weiter));
  const zustandLesen = { haengt: false };
  const vorQuery = async (text) => {
    if (zustandLesen.haengt && KUNDE_ODER_EINSTELLUNGEN_LESEN.test(text)) await tor;
  };
  return { zustandLesen, vorQuery, freigeben };
}

test("Kriterium 7: GET /api/self-service/state auf B liefert nach einer Aenderung auf A die neuen Werte", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { agentName: "Alt" });
  const b = await instanz(runner);
  await a.updateSettings(TENANT_ID, { agentName: "Neu" });

  const app = await startApp(b, runner);
  try {
    const antwort = await zustand(app);
    assert.equal(antwort.settings.agentName, "Neu");
    assert.ok(!JSON.stringify(antwort).includes('"stand"'), "stand taucht in keiner Antwort auf");
  } finally {
    await app.close();
  }
});

test("Kriterium 7: GET /api/state auf B liefert nach einer Aenderung auf A die neuen Werte", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { agentName: "Alt" });
  const b = await instanz(runner);
  await a.updateSettings(TENANT_ID, { agentName: "Neu" });

  const tenant = { requestTenant: () => TENANT_ID, requireTenant: () => TENANT_ID, tenantOwnsCall: () => true };
  const config = withConfigNamespaces({ multiTenant: false, claudeModel: "m", voiceEngine: "budget" });
  const app = express();
  app.use(makeReadRoutes({ store: b, config, audit: () => {}, tenant }));
  const server = await new Promise((fertig) => {
    const s = app.listen(0, "127.0.0.1", () => fertig(s));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/state`);
    assert.equal(res.status, HTTP_OK);
    const antwort = await res.json();
    assert.equal(antwort.settings.agentName, "Neu");
    assert.ok(!("stand" in antwort.settings));
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
});

test("Kriterium 6: Sprache einer veralteten Instanz folgt der Datenbank (Nachstellung #3305, Fall 2)", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { agentName: "Alt" });
  const b = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { agentName: "Neu" });

  assert.equal(await sprache(b), "Neu", "B liest beim naechsten Mal den Stand der Datenbank, ohne nachzuladen");
});

test("Kriterium 8: A schaltet das Anrufgedaechtnis ab, B nutzt es beim naechsten Anruf nicht mehr", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { allowCallMemory: true });
  const b = await instanz(runner);
  const frueher = b.createCall({ direction: "outbound", from: BOOT_NUMMER, to: ANRUFER, tenantId: BOOTSTRAP_TENANT_ID });
  await b.persistCall(frueher.id);
  await b.zusammenfassungAbschliessen(frueher.id, { summary: "Termin vereinbart", result: { outcome: "Termin vereinbart", facts: [] }, actionItems: [] });
  assert.equal((await b.counterpartyMemoryGelesen(BOOTSTRAP_TENANT_ID, ANRUFER)).length, 1, "B erinnert sich");

  await a.updateSettings(BOOTSTRAP_TENANT_ID, { allowCallMemory: false });

  assert.deepEqual(await b.counterpartyMemoryGelesen(BOOTSTRAP_TENANT_ID, ANRUFER), []);
});

test("Kriterium 9: scheitert das Lesen, gelten alle Rechte-Felder als false, der alte Stand gilt nicht, das Log meldet es und der naechste Leser heilt", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  let lesenKaputt = false;
  const runner = runnerFuer(db, async (text) => {
    if (lesenKaputt && KUNDE_ODER_EINSTELLUNGEN_LESEN.test(text)) throw new Error("Datenbank weg");
  });
  const a = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, {
    agentName: "Alt",
    allowCallMemory: true,
    allowBankData: true,
    allowPersonalData: true,
    allowResearch: true,
  });
  await a.setTenantGeo(BOOTSTRAP_TENANT_ID, { timezone: "Europe/Vienna" });
  await a.setPrivateNumber(BOOTSTRAP_TENANT_ID, ANRUFER);
  const b = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { agentName: "Neu" });
  const log = fehlerSammeln();
  try {
    lesenKaputt = true;
    const kontext = await b.tenantContext(BOOTSTRAP_TENANT_ID);
    const eigeneNummer = await b.tenantPrivateNumber(BOOTSTRAP_TENANT_ID);
    lesenKaputt = false;

    for (const recht of RECHTE) assert.equal(kontext.settings[recht], false, recht);
    assert.notEqual(kontext.settings.agentName, "Alt", "kein alter Stand aus einer Kopie");
    assert.equal(kontext.ownerName, "", "kein alter Name aus einer Kopie");
    assert.equal(kontext.timezone, null, "keine Zeitzone, die niemand gelesen hat");
    assert.equal(eigeneNummer, null, "keine eigene Nummer, die niemand gelesen hat");
    assert.ok(log.meldungen.some((m) => m.includes(KUNDE_LESEN_LOG)), "Fehler wird geloggt");

    const danach = await b.tenantContext(BOOTSTRAP_TENANT_ID);
    assert.equal(danach.settings.agentName, "Neu", "naechster Leser heilt");
    assert.equal(danach.settings.allowBankData, true);
    assert.equal(danach.timezone, "Europe/Vienna");
    assert.equal(await b.tenantPrivateNumber(BOOTSTRAP_TENANT_ID), ANRUFER);
  } finally {
    log.wiederherstellen();
  }
});

test("Kriterium 9: haengt das Lesen, bricht es nach der Frist ab und der Leser bekommt abgeschaltete Rechte", async (t) => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const lesen = haengendesLesen();
  const runner = runnerFuer(db, lesen.vorQuery);
  const a = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { agentName: "Alt", allowBankData: true, allowCallMemory: true });
  const b = await instanz(runner);
  assert.equal((await b.tenantContext(BOOTSTRAP_TENANT_ID)).settings.allowCallMemory, true, "Vorbedingung: B kennt das Anrufgedaechtnis als eingeschaltet");
  const log = fehlerSammeln();
  try {
    lesen.zustandLesen.haengt = true;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gelesen = b.tenantContext(BOOTSTRAP_TENANT_ID);
    t.mock.timers.tick(EINSTELLUNGEN_NACHLADEN_FRIST_MS);
    const kontext = await gelesen;
    t.mock.timers.reset();
    for (const recht of RECHTE) assert.equal(kontext.settings[recht], false, recht);
    assert.notEqual(kontext.settings.agentName, "Alt", "kein alter Stand aus einer Kopie");
    assert.ok(log.meldungen.some((m) => m.includes(KUNDE_LESEN_LOG)), "Fristablauf wird geloggt");
  } finally {
    lesen.zustandLesen.haengt = false;
    lesen.freigeben();
    log.wiederherstellen();
  }
  const { settings } = await b.tenantContext(BOOTSTRAP_TENANT_ID);
  assert.equal(settings.allowBankData, true, "nach dem Haenger heilt der Stand");
  assert.equal(settings.allowCallMemory, true, "nach dem Haenger gilt auch das Anrufgedaechtnis wieder");
});

test("Kriterium 11: POST /api/self-service/settings prueft die Nur-Abschalten-Felder gegen den Stand der Datenbank", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { allowBankData: true });
  const b = await instanz(runner);
  await a.updateSettings(TENANT_ID, { allowBankData: false });
  const audits = [];
  const app = await startApp(b, runner, (...teile) => audits.push(teile.join(" ")));
  try {
    const res = await speichern(app, { allowBankData: true });

    assert.equal(res.status, HTTP_OK);
    assert.equal((await res.json()).allowBankData, false);
    assert.equal((await zeile(db, TENANT_ID)).allow_bank_data, false);
    assert.ok(audits.some((m) => m.includes("rejected=allowBankData")), audits.join("|"));
  } finally {
    await app.close();
  }
});

test("Kriterium 11: ist der Stand nicht lesbar, wird ein true fuer ein Nur-Abschalten-Feld abgelehnt", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  let lesenKaputt = false;
  const runner = runnerFuer(db, async (text) => {
    if (lesenKaputt && KUNDE_LESEN.test(text)) throw new Error("Datenbank weg");
  });
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { allowBankData: true, allowPersonalData: true });
  const b = await instanz(runner);
  const audits = [];
  const app = await startApp(b, runner, (...teile) => audits.push(teile.join(" ")));
  const log = fehlerSammeln();
  try {
    lesenKaputt = true;
    const res = await speichern(app, { allowBankData: true, allowPersonalData: true, agentName: "Frieda" });
    lesenKaputt = false;

    assert.equal(res.status, HTTP_OK);
    assert.ok(audits.some((m) => m.includes("rejected=allowBankData,allowPersonalData")), audits.join("|"));
    const gespeichert = await zeile(db, TENANT_ID);
    assert.equal(gespeichert.allow_bank_data, true, "die Datenbank behaelt ihren Wert");
    assert.equal(gespeichert.agent_name, "Frieda", "freie Felder werden weiter gespeichert");
    assert.ok(log.meldungen.some((m) => m.includes(KUNDE_LESEN_LOG)), "Fehler wird geloggt");
  } finally {
    log.wiederherstellen();
    await app.close();
  }
});

test("Kriterium 11: ist der Stand nicht lesbar, wird ein gesendetes false fuer ein Nur-Abschalten-Feld trotzdem gespeichert", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  let lesenKaputt = false;
  const runner = runnerFuer(db, async (text) => {
    if (lesenKaputt && KUNDE_LESEN.test(text)) throw new Error("Datenbank weg");
  });
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { allowBankData: true, allowPersonalData: true });
  const b = await instanz(runner);
  const app = await startApp(b, runner);
  const log = fehlerSammeln();
  try {
    lesenKaputt = true;
    const res = await speichern(app, { allowBankData: false });
    lesenKaputt = false;

    assert.equal(res.status, HTTP_OK);
    assert.equal((await res.json()).allowBankData, false);
    const gespeichert = await zeile(db, TENANT_ID);
    assert.equal(gespeichert.allow_bank_data, false, "das Abschalten landet in der Datenbank");
    assert.equal(gespeichert.allow_personal_data, true, "nicht gesendete Felder bleiben unberuehrt");
  } finally {
    log.wiederherstellen();
    await app.close();
  }
});

test("Kunde ohne hinterlegten Namen: GET /api/self-service/state nennt als Inhaber des Agenten einen leeren Text", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const store = await mitMandant(db, runner);
  const app = await startApp(store, runner);
  try {
    const antwort = await zustand(app);
    assert.equal(antwort.agent.owner, "");
  } finally {
    await app.close();
  }
});

test("Einstellungen speichern: das Audit nennt geaenderte und abgelehnte Felder, ein Strich steht fuer keine", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const store = await mitMandant(db, runner);
  const audits = [];
  const app = await startApp(store, runner, (name, _req, text) => audits.push([name, text]));
  try {
    for (const aenderung of [
      { agentName: "Frieda", agentStyle: "warm-persoenlich" },
      { agentName: "Karl", allowSummaries: false },
      { agentName: "Karl" },
    ]) {
      const res = await speichern(app, aenderung);
      assert.equal(res.status, HTTP_OK);
    }

    assert.deepEqual(audits, [
      ["self_service_settings", "keys=agentName,agentStyle rejected=-"],
      ["self_service_settings", "keys=agentName rejected=allowSummaries"],
      ["self_service_settings", "keys=- rejected=-"],
    ]);
  } finally {
    await app.close();
  }
});

function signierterEingang(signer, callSid, felder = {}) {
  const rumpf = new URLSearchParams({ From: ANRUFER, To: BOOT_NUMMER, CallSid: callSid, ...felder }).toString();
  const zeitstempel = String(nowSeconds());
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
      "telnyx-timestamp": zeitstempel,
    },
    body: rumpf,
  };
}

const eingangAuf = (instanzProzess, signer, callSid) =>
  abrufMitFrist(`${instanzProzess.localUrl}/voice/incoming`, signierterEingang(signer, callSid));

async function anrufEndet(instanzProzess, signer, callSid) {
  const antwort = await abrufMitFrist(`${instanzProzess.localUrl}/voice/status`, signierterEingang(signer, callSid, { CallStatus: "completed" }));
  assert.equal(antwort.status, HTTP_OK);
}

const anrufSprachen = async (sql) => (await sql(`SELECT language FROM call ORDER BY started_at, id`)).rows.map((r) => r.language);

const sprachenBis = (t, { sql, aenderungen }, anzahl) =>
  warteBis(t, { quellen: [aenderungen] }, async () => {
    const liste = await anrufSprachen(sql);
    return liste.length === anzahl ? liste : false;
  });

test("Kriterium 6 (Budget-Pfad): ein Anruf auf der veralteten Instanz B traegt die Eingangssprache en, egal welche Sprache A gesetzt hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDatenbankVorDemStart(t, { aenderungen: true }, async ({ sql, signer, starte, aenderungen }) => {
    const b = await starte();

    const res = await eingangAuf(b, signer, "CAlesen_budget");

    assert.equal(res.status, HTTP_OK);
    const sprachen = await sprachenBis(t, { sql, aenderungen }, 1);
    assert.deepEqual(sprachen, ["en"], "eingehender Anruf startet auf Englisch, die Einstellung de wirkt nicht");
  });
});

function initAnfrage(instanzProzess, token, nr) {
  return abrufMitFrist(`${instanzProzess.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: `conv_lesen_${nr}`,
      called_number: BOOT_NUMMER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: token },
    }),
  });
}

async function initAntwortFuerEingang(instanzProzess, signer, nr) {
  const eingang = await eingangAuf(instanzProzess, signer, `CAlesen_el_${nr}`);
  assert.equal(eingang.status, HTTP_OK);
  const token = (await eingang.text()).match(new RegExp(`${EL_CALL_BINDING_SIP_HEADER}=([0-9a-f]{32})`))[1];
  const init = await initAnfrage(instanzProzess, token, nr);
  assert.equal(init.status, HTTP_OK, await init.clone().text());
  return (await init.json()).conversation_config_override.agent;
}

test("Kriterium 6 (ElevenLabs-Eingang): Anruf und Antwort des Init-Webhooks tragen die Eingangssprache en, auch wenn A eine andere Sprache in die Datenbank schreibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitDatenbankVorDemStart(t, { env: EL_ZUGANG, aenderungen: true }, async ({ sql, signer, starte, aenderungen }) => {
    await sql(`UPDATE tenant SET owner_name = $2, first_name = $3 WHERE id = $1`, [
      BOOTSTRAP_TENANT_ID,
      OWNER_NAME,
      OWNER_TEST_FIRST_NAME,
    ]);
    await sql(`UPDATE number SET provider_agent_phone_number_id = $2 WHERE tenant_id = $1`, [
      BOOTSTRAP_TENANT_ID,
      REGISTRIERUNG,
    ]);
    const b = await starte();
    const erste = await initAntwortFuerEingang(b, signer, 1);
    assert.equal(erste.language, "en", "Eingangssprache en, die Einstellung fr wirkt nicht");

    const zweite = await initAntwortFuerEingang(b, signer, 2);

    assert.equal(zweite.language, "en", "Eingangssprache en, die Einstellung de wirkt nicht");
    assert.equal(zweite.first_message, erste.first_message);
    const sprachen = await sprachenBis(t, { sql, aenderungen }, 2);
    assert.deepEqual(sprachen, ["en", "en"], "beide eingehenden Anrufe starten auf Englisch");
  });
});

test("Kriterium 6 (place_call): ein Auftrag ohne language ueber B nimmt die Sprache, die A gesetzt hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermesAufPostgres(t, { aenderungen: true }, async ({ srv, sql, aenderungen }) => {
    const { rufeAn } = neueAnrufe();

    const res = await rufeAn(srv);

    assert.equal(res.status, HTTP_OK);
    const sprachen = await sprachenBis(t, { sql, aenderungen }, 1);
    assert.deepEqual(sprachen, ["en"], "ohne language startet der Anruf auf dem Rueckfall en, die gespeicherte Sprache wirkt nicht");
  });
});

test("Kriterium 9 (Eingang): haengt die Datenbank, antwortet /voice/incoming im normalen Pfad, meldet es im Log und der naechste Eingang heilt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzHinterRelais(t, { env: GEPINNTER_TENANT, aenderungen: true }, async ({ a, sql, signer, aenderungen }) => {
    const erster = await eingangAuf(a, signer, "CAlesen_basis");
    assert.equal(erster.status, HTTP_OK);
    await sprachenBis(t, { sql, aenderungen }, 1);
    assert.doesNotMatch(a.stdout, /\[pg\] kunde lesen fehlgeschlagen/);

    await sql("BEGIN");
    await sql("LOCK TABLE settings IN ACCESS EXCLUSIVE MODE");
    let zweiter;
    try {
      zweiter = await eingangAuf(a, signer, "CAlesen_haengt");
    } finally {
      await sql("COMMIT");
    }

    assert.equal(zweiter.status, HTTP_OK);
    assert.match(await zweiter.text(), /<Dial/, "normaler Antwortpfad, kein technisches Ende");
    assert.match(a.stdout, /\[pg\] kunde lesen fehlgeschlagen/);
    const sprachen = await sprachenBis(t, { sql, aenderungen }, 2);
    assert.deepEqual(sprachen, ["en", "en"], "Eingangssprache en, die Einstellung fr wirkt nicht");

    await anrufEndet(a, signer, "CAlesen_basis");
    const meldungen = a.stdout.match(/\[pg\] kunde lesen fehlgeschlagen/g).length;
    const dritter = await eingangAuf(a, signer, "CAlesen_danach");
    assert.equal(dritter.status, HTTP_OK);
    const danach = await sprachenBis(t, { sql, aenderungen }, 3);
    assert.deepEqual(danach, ["en", "en", "en"], "auch der naechste Eingang startet auf Englisch");
    assert.equal(a.stdout.match(/\[pg\] kunde lesen fehlgeschlagen/g).length, meldungen, "der naechste Eingang heilt: keine neue Fehlermeldung");
  });
});
