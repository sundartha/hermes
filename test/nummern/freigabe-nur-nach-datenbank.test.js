import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

import { TELNYX_RESERVIERUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { config } from "../../src/config.ts";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { nummernFreigabe, runNummernAbgleich } from "../../src/nummern/eingang.ts";

const KUNDE = "t_freigabe_db";
const NUMMER = "+4930555000991";
const NUMMER_ID = "num_freigabe_db";
const ANBIETER_ID = "pnum_freigabe_db";
const FEHLGESCHLAGEN_ID = "num_freigabe_db_failed";
const GEGENSTELLE = "+4915112349991";
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const VERTRAGSENDE_LAUF = "contract-end";

const NUMMER_EINFUEGEN_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, country)
  VALUES ($1, $2, $3, 'telnyx', $4, $5, 'DE')`;
const NUMMERNZEILE_SQL =
  "SELECT status, e164, provider_agent_phone_number_id FROM number WHERE id = $1";
const AUDIT_SQL = "SELECT action, detail FROM audit_log WHERE tenant_id = $1 ORDER BY id";
const PENDING_SQL = "SELECT number_release_pending FROM tenant WHERE id = $1";
const FREMDE_BINDUNG_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id)
  VALUES ($1, $2, 'ani_override', 'telnyx', NULL)`;
const EIGENE_BINDUNG_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id)
  VALUES ('pnu_eigen', $1, 'outbound_ani', 'telnyx', $2)`;
const BINDUNGEN_SQL = "SELECT id, released_at IS NULL AS offen FROM platform_number_use ORDER BY id";
const BINDUNG_SCHLIESSEN_SQL = "UPDATE platform_number_use SET released_at = now() WHERE id = $1";

const imMandanten = (db) => db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);

async function nummerInDatenbank(db, { id = NUMMER_ID, e164 = NUMMER, status = "active", anbieterId = ANBIETER_ID } = {}) {
  await imMandanten(db);
  await db.query(NUMMER_EINFUEGEN_SQL, [id, KUNDE, e164, status, anbieterId]);
}

async function nummernzeile(db, id = NUMMER_ID) {
  await imMandanten(db);
  return (await db.query(NUMMERNZEILE_SQL, [id])).rows[0];
}

async function auditZeilen(db) {
  return (await db.query(AUDIT_SQL, [KUNDE])).rows.map(({ action, detail }) => [action, detail]);
}

async function freigabeOffen(db) {
  await imMandanten(db);
  const [mandant] = (await db.query(PENDING_SQL, [KUNDE])).rows;
  return mandant.number_release_pending;
}

async function zweiInstanzen() {
  const { store: freigebende, runner, db } = await makePgTestStore();
  await legeMandantAn(freigebende, KUNDE);
  await freigebende.init();
  const andere = makePgStore(runner);
  await andere.init();
  return { freigebende, andere, db, runner };
}

function anbieterAbfangen(t, { antwort = () => HTTP_OK, beimLoeschen = async () => {} } = {}) {
  const loeschungen = [];
  const schluesselVorher = config.telephony.telnyxApiKey;
  config.telephony.telnyxApiKey = TELNYX_RESERVIERUNG_SCHLUESSEL;
  t.after(() => {
    config.telephony.telnyxApiKey = schluesselVorher;
  });
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (methode === "DELETE") {
      const kennung = String(adresse).split("/").pop();
      loeschungen.push(kennung);
      await beimLoeschen(kennung);
      const status = antwort(loeschungen.length);
      return new Response(status === HTTP_OK ? "{}" : JSON.stringify({ errors: [{ detail: "not found" }] }), { status });
    }
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${String(adresse)})`);
  });
  return loeschungen;
}

async function vertragsendeLauf({ freigebende, runner }) {
  const plaene = [];
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, () => {}));
  try {
    const { zeitplaeneAnmelden } = await wireWebLogin({
      sendeAlarm: () => {},
      app: express(),
      config: { ...config, ...webLoginBasisKonfiguration("https://api.workos.test"), telephony: config.telephony },
      store: freigebende,
      audit: () => {},
      provision: async () => ({}),
      zeitplan: { plane: async (name, _intervallMs, lauf) => plaene.push({ name, lauf }) },
      createPortalRunner: () => runner,
      stripeWebhookPath: "/webhooks/stripe",
      appPath: "/app",
      nummern: { freigabe: nummernFreigabe, abgleich: runNummernAbgleich },
    });
    await zeitplaeneAnmelden();
    await freigebende.setTenantSubscription(KUNDE, { dauerhaft: true, zustand: KUNDENZUSTAND.BEENDET });
    await freigebende.setContractEndCleanupPending(KUNDE, { numberReleasePending: true });
    const plan = plaene.find((eintrag) => eintrag.name === VERTRAGSENDE_LAUF);
    return { lauf: () => mitStummemLog(() => plan.lauf.lauf()) };
  } finally {
    for (const attrappe of stumm) attrappe.mock.restore();
  }
}

async function mitStummemLog(arbeit) {
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, () => {}));
  try {
    return await arbeit();
  } finally {
    for (const attrappe of stumm) attrappe.mock.restore();
  }
}

async function nachVertragsende(welt) {
  const { lauf } = await vertragsendeLauf(welt);
  await lauf();
  await welt.freigebende.schreibvorgaengeAbwarten();
}

const hatFreigabeAudit = (zeilen) => zeilen.some(([action]) => action === "did_released");
const abbrueche = (zeilen) => zeilen.filter(([action]) => action === "did_release_aborted");

test("Gibt Instanz A beim Vertragsende eine Nummer frei, die nur in der Datenbank steht, liest Instanz B danach keine aktive Nummer mehr", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  await welt.andere.init();
  assert.equal((await welt.andere.aktiveNummerVon(KUNDE))?.e164, NUMMER, "Ausgangslage: B liest die Nummer als aktiv");
  const loeschungen = anbieterAbfangen(t);

  await nachVertragsende(welt);

  assert.deepEqual(loeschungen, [ANBIETER_ID], "der Anbieter loescht die Nummer genau einmal");
  assert.deepEqual(await nummernzeile(welt.db), { status: "released", e164: null, provider_agent_phone_number_id: null });
  assert.equal(await welt.andere.aktiveNummerVon(KUNDE), null, "Instanz B liest keine aktive Nummer mehr, place_call endet damit in 403 keine_tenant_nummer");
  const zeilen = await auditZeilen(welt.db);
  assert.ok(hatFreigabeAudit(zeilen), JSON.stringify(zeilen));
  assert.equal(await freigabeOffen(welt.db), false);
});

test("Scheitert das Schreiben nach dem Loeschen beim Anbieter, bleibt die Freigabe offen, und der naechste Vertragsende-Lauf schreibt released nach", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  await welt.db.query(EIGENE_BINDUNG_SQL, [NUMMER, KUNDE]);
  const loeschungen = anbieterAbfangen(t, {
    antwort: (anzahl) => (anzahl === 1 ? HTTP_OK : HTTP_NOT_FOUND),
    beimLoeschen: async () => {
      if (loeschungen.length === 1) await welt.db.query(FREMDE_BINDUNG_SQL, ["pnu_rennen", NUMMER]);
    },
  });
  const { lauf } = await vertragsendeLauf(welt);

  await lauf();
  await welt.freigebende.schreibvorgaengeAbwarten();

  assert.deepEqual(loeschungen, [ANBIETER_ID], "Lauf 1 hat die Nummer beim Anbieter geloescht");
  assert.equal((await nummernzeile(welt.db)).status, "active", "der Trigger hat das Schreiben abgelehnt");
  assert.deepEqual(abbrueche(await auditZeilen(welt.db)), [
    ["did_release_aborted", `number=${NUMMER_ID} grund=store_mutation_nach_delete`],
  ]);
  assert.equal(await freigabeOffen(welt.db), true);
  const bindungen = await welt.db.query(BINDUNGEN_SQL);
  assert.deepEqual(
    bindungen.rows.map((zeile) => ({ ...zeile })),
    [{ id: "pnu_eigen", offen: false }, { id: "pnu_rennen", offen: true }],
    "die eigene Bindung bleibt geschlossen, denn beim Anbieter ist die Nummer schon geloescht; die fremde bleibt offen",
  );

  await welt.db.query(BINDUNG_SCHLIESSEN_SQL, ["pnu_rennen"]);
  await lauf();
  await welt.freigebende.schreibvorgaengeAbwarten();

  assert.deepEqual(await nummernzeile(welt.db), { status: "released", e164: null, provider_agent_phone_number_id: null });
  assert.ok(hatFreigabeAudit(await auditZeilen(welt.db)));
  assert.equal(await freigabeOffen(welt.db), false);
});

async function bleibtBeimAnbieter(t, welt, vorbereitung = async () => {}) {
  const loeschungen = anbieterAbfangen(t);
  const { lauf } = await vertragsendeLauf(welt);
  const aufraeumen = await vorbereitung();
  try {
    await lauf();
  } finally {
    await aufraeumen?.();
  }
  await welt.freigebende.schreibvorgaengeAbwarten();
  assert.deepEqual(loeschungen, [], "der Anbieter wird nicht aufgerufen");
  assert.equal((await nummernzeile(welt.db)).status, "active", "die Nummer bleibt aktiv");
  assert.equal(await freigabeOffen(welt.db), true, "die Freigabe bleibt fuer den naechsten Lauf offen");
  return auditZeilen(welt.db);
}

test("Fuehrt Instanz B einen Anruf mit der Nummer, gibt Instanz A sie beim Vertragsende nicht frei, auch wenn A den Anruf nie gesehen hat", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  const anruf = welt.andere.createCall({ direction: "outbound", from: NUMMER, to: GEGENSTELLE, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await welt.andere.persistCall(anruf.id);

  const zeilen = await bleibtBeimAnbieter(t, welt);

  assert.equal(abbrueche(zeilen).length, 1, JSON.stringify(zeilen));
  assert.ok(!hatFreigabeAudit(zeilen));
});

test("Fuehrt Instanz B einen Anruf an die Nummer, gibt Instanz A sie beim Vertragsende nicht frei", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  const anruf = welt.andere.createCall({ direction: "inbound", from: GEGENSTELLE, to: NUMMER, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await welt.andere.persistCall(anruf.id);

  const zeilen = await bleibtBeimAnbieter(t, welt);

  assert.equal(abbrueche(zeilen).length, 1, JSON.stringify(zeilen));
});

test("Eine fremde Plattform-Bindung, die Instanz B in die Tabelle geschrieben hat, haelt die Freigabe beim Vertragsende auf Instanz A", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  await welt.db.query(FREMDE_BINDUNG_SQL, ["pnu_fremd", NUMMER]);

  const zeilen = await bleibtBeimAnbieter(t, welt);

  assert.deepEqual(abbrueche(zeilen), [["did_release_aborted", `number=${NUMMER_ID} grund=platform_number_in_use`]]);
});

test("Ist die Tabelle der Nummern nicht lesbar, gibt das Vertragsende keine Nummer frei, auch nicht die aus der eigenen Kopie", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  await welt.freigebende.init();

  await bleibtBeimAnbieter(t, welt, async () => {
    await welt.db.exec("ALTER TABLE number RENAME TO number_weg");
    return () => welt.db.exec("ALTER TABLE number_weg RENAME TO number");
  });
});

test("Ist der Anrufstand nicht lesbar, gibt das Vertragsende die Nummer nicht frei", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  await welt.freigebende.init();

  await bleibtBeimAnbieter(t, welt, async () => {
    const { beheben } = await stoereDatenbank(t, (text, werte) => welt.db.query(text, werte), sucheUeberAlleKunden("call"));
    return beheben;
  });
});

test("Steht die Nummer nur noch in der Kopie als aktiv, in der Datenbank aber schon als freigegeben, ruft das Vertragsende den Anbieter nicht", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  await welt.freigebende.init();
  await imMandanten(welt.db);
  await welt.db.query("UPDATE number SET status = 'released', e164 = NULL WHERE id = $1", [NUMMER_ID]);
  const loeschungen = anbieterAbfangen(t);

  await nachVertragsende(welt);

  assert.deepEqual(loeschungen, [], "der Anbieter wird nicht aufgerufen");
  assert.ok(!hatFreigabeAudit(await auditZeilen(welt.db)));
});

test("Eine fehlgeschlagene Nummer, die nur in der Datenbank steht, wird beim Vertragsende ohne Anbieter-Aufruf freigegeben", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db, { id: FEHLGESCHLAGEN_ID, e164: null, status: "failed", anbieterId: null });
  const loeschungen = anbieterAbfangen(t);

  await nachVertragsende(welt);

  assert.deepEqual(loeschungen, []);
  assert.equal((await nummernzeile(welt.db, FEHLGESCHLAGEN_ID)).status, "released");
});

test("Das Vertragsende gibt die Nummer frei, auch wenn das Zurueckschreiben der eigenen Kopie scheitert", async (t) => {
  const welt = await zweiInstanzen();
  await nummerInDatenbank(welt.db);
  await welt.freigebende.init();
  const loeschungen = anbieterAbfangen(t);
  const { lauf } = await vertragsendeLauf(welt);
  welt.freigebende.save = () => {
    throw new Error("Testaufbau: die Kopie wird nicht zurueckgeschrieben");
  };

  await lauf();

  assert.deepEqual(loeschungen, [ANBIETER_ID]);
  assert.deepEqual(await nummernzeile(welt.db), { status: "released", e164: null, provider_agent_phone_number_id: null });
  assert.ok(hatFreigabeAudit(await auditZeilen(welt.db)));
});
