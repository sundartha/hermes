import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { adresseFuer, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { aboMitFreienMinuten, KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { startRouterApp } from "../operator-route-app.js";
import { legeAnrufeAn, warteBis } from "../pg-helpers.js";
import { DEUTSCH, eingehenderAnruf, starteUebersetzer } from "./uebersetzer-attrappe.js";

const START = { timeout: 240_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const HOECHSTENS_ANWEISUNGEN = 12;
const HOECHSTENS_MIT_WARTENDEM_UND_SPRACHE = 14;
const LISTE = "/api/state";
const LISTE_AUF_DEUTSCH = "/api/state?language=de&result_language=de";
const ZEIT = "2026-01-02T00:00:00.000Z";
const ZUSAMMENFASSUNG_DEUTSCH = "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.";

const NUMMER_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('num_' || $1, $1, $2, 'telnyx', 'active', 'DE')";
const KONTO_SQL = "INSERT INTO account (sub, email, tenant_id) VALUES ('sub_' || $1, $1 || '@kunde.invalid', $1)";
const UEBERSETZUNG_SQL = `INSERT INTO zusammenfassung_uebersetzt (call_id, sprache, tenant_id, texte, text) VALUES ($1, 'de', $2, $3, $4)`;
const OFFENE_TRANSAKTIONEN_SQL = `SELECT query FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`;

function beobachteDatenbank(t) {
  const lage = { anweisungen: [], verbindungen: 0, stoerung: null };
  const { query } = pg.Client.prototype;
  const { connect } = pg.Pool.prototype;
  t.mock.method(pg.Client.prototype, "query", function beobachtet(...angaben) {
    const [sql] = angaben;
    lage.anweisungen.push(sql);
    if (lage.stoerung?.test(sql)) return Promise.reject(new Error("Datenbank gestört"));
    return query.apply(this, angaben);
  });
  t.mock.method(pg.Pool.prototype, "connect", function gezaehlt(...angaben) {
    lage.verbindungen += 1;
    return connect.apply(this, angaben);
  });
  return lage;
}

async function starteAnrufliste(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const modell = await starteUebersetzer();
  t.after(() => modell.close());
  const [speicher, { makeReadRoutes }, { erzeugeTexte }] = await importNachKonfiguration(
    { ANTHROPIC_BASE_URL: modell.url },
    { store: pgSpeicherKonfiguration(db.adresse), llm: { anthropicApiKey: "test-anrufliste" } },
    () => import("../../src/store/eingang.js"),
    () => import("../../src/anrufe/routen/api-read.ts"),
    () => import("../../src/anrufe/eingang.ts"),
  );
  await speicher.oeffneSpeicher();
  const verwaltung = new pg.Client({ connectionString: adresseFuer(process.env[POSTGRES_VARIABLE], new URL(db.adresse).pathname.slice(1)) });
  verwaltung.on("error", () => {});
  await verwaltung.connect();
  t.after(() => verwaltung.end());
  const app = await startRouterApp(
    makeReadRoutes({
      store: speicher,
      config: withConfigNamespaces({ minutenJeTarif: KONTINGENT_JE_TARIF, llmModel: "claude-haiku-4-5", voiceEngine: "budget" }),
      audit: () => {},
      tenant: {
        requestTenant: (req) => req.headers["x-kunde"],
        requireTenant: (req) => req.headers["x-kunde"],
        tenantOwnsCall: (anruf, tenantId) => anruf.tenantId === tenantId,
      },
      ergebnisseIn: erzeugeTexte().ergebnisseIn,
    }),
  );
  t.after(app.close);
  return { app, modell, speicher, verwaltung, datenbank: beobachteDatenbank(t) };
}

const laufend = (felder) => ({ direction: "outbound", status: "active", startedAt: ZEIT, ...felder });

async function kundeMit({ app, speicher, verwaltung }, { kunde, nummer, anrufe }) {
  await verwaltung.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [kunde]);
  await legeAnrufeAn(verwaltung, anrufe.map((anruf) => ({ ...anruf, tenantId: kunde })));
  await verwaltung.query(NUMMER_SQL, [kunde, nummer]);
  await verwaltung.query(KONTO_SQL, [kunde]);
  await speicher.setTenantSubscription(kunde, { ...aboMitFreienMinuten(), subscriptionId: `sub_${kunde}` });
  return async (pfad) => {
    const antwort = await abrufMitFrist(`${app.base}${pfad}`, { headers: { "x-kunde": kunde } });
    const text = await antwort.text();
    return { status: antwort.status, text, body: antwort.status === HTTP_OK ? JSON.parse(text) : null };
  };
}

const uebersetzungLiegtVor = ({ verwaltung }, { kunde, callId }) =>
  verwaltung.query(UEBERSETZUNG_SQL, [callId, kunde, JSON.stringify(DEUTSCH), ZUSAMMENFASSUNG_DEUTSCH]);

async function gemessen(datenbank, abruf) {
  Object.assign(datenbank, { anweisungen: [], verbindungen: 0 });
  const antwort = await abruf();
  return { antwort, anweisungen: datenbank.anweisungen, verbindungen: datenbank.verbindungen };
}

const aufEinerZeile = (sql) => sql.replace(/\s+/g, " ").slice(0, 80);

function pruefeAufwand({ anweisungen, verbindungen }, hoechstens) {
  assert.ok(anweisungen.length > 0, "Ausgangslage: der Abruf hat die Datenbank gefragt");
  assert.ok(anweisungen.length <= hoechstens, `${String(anweisungen.length)} Anweisungen, erlaubt sind ${String(hoechstens)}:\n${anweisungen.map(aufEinerZeile).join("\n")}`);
  assert.equal(verbindungen, 1, "Datenbankverbindungen, die der Abruf belegt hat");
}

const queuedJeAnruf = ({ calls }) => Object.fromEntries(calls.map(({ id, queued }) => [id, queued === true]));

test("Die Anrufliste und der Agentenstatus lesen in einer kurzen Transaktion", START, async (t) => {
  const hermes = await starteAnrufliste(t);
  if (!hermes) return;
  const { datenbank, modell, verwaltung } = hermes;

  await t.test(`Ein Abruf mit laufendem Abo und laufendem Anruf stellt höchstens ${HOECHSTENS_ANWEISUNGEN} Anweisungen über eine Verbindung`, GRENZE, async () => {
    const kunde = "t_laufend";
    const abrufen = await kundeMit(hermes, { kunde, nummer: "+4930555000601", anrufe: [laufend({ id: "anruf_laufend", answeredAt: ZEIT })] });
    const messung = await gemessen(datenbank, () => abrufen(LISTE));
    assert.equal(messung.antwort.status, HTTP_OK, messung.antwort.text);
    const { calls, agent, tarifFehlt } = messung.antwort.body;
    assert.deepEqual(
      { anrufe: calls.map(({ id }) => id), nummer: agent.number, tarifFehlt },
      { anrufe: ["anruf_laufend"], nummer: "+4930555000601", tarifFehlt: false },
    );
    pruefeAufwand(messung, HOECHSTENS_ANWEISUNGEN);
  });

  await t.test(`Mit wartendem Anruf und schon gespeicherter Übersetzung sind es höchstens ${HOECHSTENS_MIT_WARTENDEM_UND_SPRACHE} Anweisungen über eine Verbindung`, GRENZE, async () => {
    const kunde = "t_wartend";
    const abrufen = await kundeMit(hermes, {
      kunde,
      nummer: "+4930555000602",
      anrufe: [eingehenderAnruf("anruf_uebersetzt"), laufend({ id: "anruf_im_gespraech", answeredAt: ZEIT }), laufend({ id: "anruf_wartet" })],
    });
    await uebersetzungLiegtVor(hermes, { kunde, callId: "anruf_uebersetzt" });
    const messung = await gemessen(datenbank, () => abrufen(LISTE_AUF_DEUTSCH));
    assert.equal(messung.antwort.status, HTTP_OK, messung.antwort.text);
    const { body } = messung.antwort;
    assert.deepEqual(queuedJeAnruf(body), { anruf_uebersetzt: false, anruf_im_gespraech: false, anruf_wartet: true }, "wartet auf eine freie Leitung");
    assert.equal(body.calls.find(({ id }) => id === "anruf_uebersetzt").summary, ZUSAMMENFASSUNG_DEUTSCH);
    pruefeAufwand(messung, HOECHSTENS_MIT_WARTENDEM_UND_SPRACHE);
  });

  await t.test("Während das Sprachmodell an einer Übersetzung arbeitet, ist keine Transaktion offen", GRENZE, async (t) => {
    const abrufen = await kundeMit(hermes, { kunde: "t_neu_uebersetzt", nummer: "+4930555000603", anrufe: [eingehenderAnruf("anruf_neu")] });
    modell.lage.gehalten = [];
    t.after(() => modell.freigeben());
    const abruf = abrufen(LISTE_AUF_DEUTSCH);
    await Promise.race([abruf, warteBis(t, { quellen: [modell.ereignisse] }, () => modell.lage.gehalten.length > 0)]);
    assert.equal(modell.lage.gehalten.length, 1, "Übersetzungen, auf die der Abruf gerade wartet");
    const { rows } = await verwaltung.query(OFFENE_TRANSAKTIONEN_SQL);
    assert.deepEqual(rows, [], "offene Transaktionen und ihre letzte Anweisung");

    modell.freigeben();
    const { status, text, body } = await abruf;
    assert.equal(status, HTTP_OK, text);
    assert.deepEqual(body.calls.map(({ summary }) => summary), [ZUSAMMENFASSUNG_DEUTSCH]);
  });

  await t.test("Die Antwort nennt weder die E-Mail-Adresse noch die Kennung des Kundenkontos", GRENZE, async () => {
    const abrufen = await kundeMit(hermes, { kunde: "t_konto", nummer: "+4930555000604", anrufe: [] });
    const { status, text } = await abrufen(LISTE);
    assert.equal(status, HTTP_OK, text);
    assert.deepEqual(["t_konto@kunde.invalid", "sub_t_konto", "konten"].filter((wert) => text.includes(wert)), []);
  });

  for (const { lage, anweisung, kunde, nummer } of [
    { lage: "Sind die Einstellungen des Kunden nicht lesbar", anweisung: /\bJOIN settings\b/, kunde: "t_ohne_einstellungen", nummer: "+4930555000605" },
    { lage: "Sind die Anrufe nicht lesbar", anweisung: /\bFROM call c\b/, kunde: "t_ohne_anrufe", nummer: "+4930555000609" },
    { lage: "Sind die Leitungsplätze nicht lesbar", anweisung: /\bFROM leitungsplatz\b/, kunde: "t_ohne_plaetze", nummer: "+4930555000606" },
    { lage: "Sind die gespeicherten Übersetzungen nicht lesbar", anweisung: /\bFROM zusammenfassung_uebersetzt\b/, kunde: "t_ohne_uebersetzung", nummer: "+4930555000607" },
    { lage: "Lässt sich die Transaktion nicht abschließen", anweisung: /^COMMIT$/, kunde: "t_ohne_abschluss", nummer: "+4930555000608" },
  ]) {
    await t.test(`${lage}, meldet Hermes einen Fehler statt eines erfundenen Stands`, GRENZE, async (t) => {
      const uebersetzt = `anruf_uebersetzt_${kunde}`;
      const abrufen = await kundeMit(hermes, { kunde, nummer, anrufe: [eingehenderAnruf(uebersetzt), laufend({ id: `anruf_wartet_${kunde}` })] });
      await uebersetzungLiegtVor(hermes, { kunde, callId: uebersetzt });
      const vorher = await abrufen(LISTE_AUF_DEUTSCH);
      assert.equal(vorher.status, HTTP_OK, `Ausgangslage: ohne Störung antwortet Hermes, ${vorher.text}`);

      t.mock.method(console, "error", () => {});
      t.mock.method(console, "warn", () => {});
      datenbank.stoerung = anweisung;
      t.after(() => {
        datenbank.stoerung = null;
      });
      const { antwort, anweisungen } = await gemessen(datenbank, () => abrufen(LISTE_AUF_DEUTSCH));
      assert.ok(anweisungen.some((sql) => anweisung.test(sql)), "Ausgangslage: die Störung hat eine Anweisung getroffen");
      assert.equal(antwort.status, HTTP_SERVER_FEHLER, antwort.text);
    });
  }
});
