import assert from "node:assert/strict";
import { test } from "node:test";

import { adminAdresse, nebenherBis, starteHermesAufPostgresBisAustritt, starteHermesNebenher } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { seedState } from "../helpers.js";
import { ZUGANGS_KOPF } from "../last/ersatz-starten.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const LAUF = "nummerntausch";
const ZEITPLAN = `zeitplan_${LAUF}`;
const MINUTE_MS = 60_000;
const EIN_TAG_SECHZEHN_MINUTEN_MS = 86_400_000 + 16 * MINUTE_MS;
const KUNDE = "t_tausch_taeglich";
const ALTE_NUMMER = "+4915799990031";
const TAUSCH_AN = Object.freeze({
  PROVISIONING_ENABLED: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  TELNYX_CONNECTION_ID: "tausch-taeglich-verbindung",
  TELNYX_SIP_TRUNK_USERNAME: "tausch-taeglich-sip",
  TELNYX_SIP_TRUNK_PASSWORD: "tausch-taeglich-sip-wort",
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_NUMBER_REGISTRATION_ENABLED: "true",
  ELEVENLABS_AGENT_ID: "agent_tausch_taeglich",
});

const BESTELLEN = "POST /v2/number_orders";
const NUMMERN_BEI_TELNYX = "/v2/phone_numbers";
const NUMMERNWEGE = ["/v2/available_phone_numbers", "/v2/number_orders", NUMMERN_BEI_TELNYX];
const KUNDE_SQL = "INSERT INTO tenant (id, status, kyc_level) VALUES ($1, 'active', 'card')";
const NUMMER_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, country)
  VALUES ('num_alt', $1, $2, 'telnyx', 'active', 'pn_alt', 'DE')`;
const TAKT_WIRD_FAELLIG_SQL = "INSERT INTO pgboss.job (name, policy) VALUES ($1, 'exclusive')";
const LAEUFE_SQL = "SELECT state FROM pgboss.job WHERE name = $1";
const VERSUCHE_SQL = "SELECT attempts FROM provisioning_job WHERE kind = 'number_swap'";
const FREIGABEN_SQL = "SELECT tenant_id, detail FROM audit_log WHERE action = 'did_released'";

const kundeMitDeutscherNummer = (providerNumberId) =>
  seedState({
    tenants: [{ id: KUNDE, status: "active", kycLevel: "card", ownerName: "Tausch Taeglich" }],
    numbers: [{ id: "num_alt", tenantId: KUNDE, e164: ALTE_NUMMER, provider: "telnyx", status: "active", providerNumberId, country: "DE" }],
  });

async function beiTelnyx(nachbau, pfad, optionen = {}) {
  const antwort = await nachbau.hole(pfad, { ...optionen, headers: { "content-type": "application/json", ...ZUGANGS_KOPF } });
  return (await antwort.json()).data;
}

const nummernBeiTelnyx = async (nachbau) => (await beiTelnyx(nachbau, NUMMERN_BEI_TELNYX)).map((nummer) => ({ id: nummer.id, e164: nummer.phone_number }));

async function alteNummerKaufen(nachbau) {
  await beiTelnyx(nachbau, "/v2/number_orders", { method: "POST", body: JSON.stringify({ phone_numbers: [{ phone_number: ALTE_NUMMER }] }) });
  return (await nummernBeiTelnyx(nachbau))[0].id;
}

async function nummernanfragen(nachbau) {
  const anfragen = await nachbau.anfragen();
  return anfragen.filter(({ pfad }) => NUMMERNWEGE.some((weg) => pfad.startsWith(weg))).map(({ methode, pfad }) => `${methode} ${pfad}`);
}

test("Hat ein Kunde eine Nummer außerhalb von +1, fragt ein startender Server Telnyx nichts; erst der tägliche Lauf kauft genau einen Ersatz und gibt die alte Nummer frei", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const alteId = await alteNummerKaufen(nachbau);
  const vorDemStart = (await nummernanfragen(nachbau)).length;
  const srv = await starteHermesAufTestdatenbank({
    env: { ...nachbau.umgebungFuerHermes, ...TAUSCH_AN, ...UHR_STEHT_AB_DEM_START },
    seed: kundeMitDeutscherNummer(alteId),
  });
  t.after(() => srv.stop());
  const anfragenSeitStart = async () => (await nummernanfragen(nachbau)).slice(vorDemStart);

  await srv.hintergrund.abwarten();
  assert.deepEqual(await anfragenSeitStart(), [], "nach dem Start");

  await srv.hintergrund.starte(LAUF);
  const gestellt = await anfragenSeitStart();
  assert.equal(gestellt.filter((anfrage) => anfrage === BESTELLEN).length, 1, "der Lauf bestellt genau einmal");
  const [ersatzBeiTelnyx, ...weitere] = await nummernBeiTelnyx(nachbau);
  assert.deepEqual(weitere, [], "bei Telnyx bleibt genau eine Nummer, die alte ist freigegeben");
  assert.match(ersatzBeiTelnyx.e164, /^\+1\d{10}$/);
  const { numbers } = await srv.leseSpeicher();
  const desKunden = numbers.filter(({ tenantId }) => tenantId === KUNDE);
  assert.equal(desKunden.find(({ id }) => id === "num_alt").status, "released");
  assert.deepEqual(
    desKunden.filter(({ id }) => id !== "num_alt").map(({ e164, status }) => ({ e164, status })),
    [{ e164: ersatzBeiTelnyx.e164, status: "active" }],
  );
  assert.deepEqual((await srv.sql(FREIGABEN_SQL)).rows, [{ tenant_id: KUNDE, detail: `number=num_alt provider=${alteId}` }]);
});

test("Laufen zwei Server und Telnyx lehnt den Kauf ab, verbraucht ein fälliger Takt genau einen der drei Kaufversuche und der Start keinen", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await starteHermesAufPostgresBisAustritt(db.adresse);
  const nachbau = await starteNachbau(t);
  await nachbau.bestelle({ methode: "POST", pfad: "/v2/number_orders", status: 422, inhalt: JSON.stringify({ errors: [{ title: "abgelehnt" }] }), anzahl: "alle" });
  await mitVerbindung(adminAdresse(db.adresse), async (verwaltung) => {
    await verwaltung.query(KUNDE_SQL, [KUNDE]);
    await verwaltung.query(NUMMER_SQL, [KUNDE, ALTE_NUMMER]);
    const umgebung = { ...nachbau.umgebungFuerHermes, ...TAUSCH_AN, QUEUE_BACKEND: "pgboss" };
    const server = starteHermesNebenher(t, db.adresse, [umgebung, umgebung]);
    for (const { bereit, ausgabe } of server) assert.equal(await bereit, true, ausgabe());
    for (const { hintergrund } of server) await hintergrund.abwarten();
    assert.deepEqual(await nummernanfragen(nachbau), [], "beim Start der beiden Server");

    const quellen = [await sperrAenderungen(t, db.adresse)];
    await verwaltung.query(TAKT_WIRD_FAELLIG_SQL, [ZEITPLAN]);
    const laeufe = async () => (await verwaltung.query(LAEUFE_SQL, [ZEITPLAN])).rows.map(({ state }) => state);
    await nebenherBis(t, { instanzen: server, quellen }, async () => (await laeufe()).includes("completed"));

    assert.deepEqual((await verwaltung.query(VERSUCHE_SQL)).rows, [{ attempts: 1 }], "verbrauchte Kaufversuche nach dem Takt");
  });
});

test("Sind die Nummern nicht lesbar, steht der Abbruch des Tauschs im Log, und /healthz zählt den Lauf 24 h 16 min nach dem Serverstart als überfällig, bis er Erfolg hat", ZEITGRENZE, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { ...UHR_STEHT_AB_DEM_START } });
  t.after(() => srv.stop());
  const ueberfaellige = async () => (await (await abrufMitFrist(`${srv.localUrl}/healthz`)).json()).zeitplaeneUeberfaellig;
  await srv.hintergrund.anhalten();
  await srv.uhr.vorstellen(EIN_TAG_SECHZEHN_MINUTEN_MS);
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "number", bei: "lesen" });

  await assert.rejects(srv.hintergrund.starte(LAUF), { message: stoerung.meldung }, "der Lauf gilt als gescheitert");
  const nachDemFehlschlag = await ueberfaellige();
  await srv.warteBis(t, () => srv.stdout.includes(`[nummerntausch] Lauf abgebrochen: ${stoerung.meldung}\n`));

  await stoerung.beheben();
  await srv.hintergrund.starte(LAUF);
  await srv.uhr.vorstellen(MINUTE_MS + 1);
  assert.equal(await ueberfaellige(), nachDemFehlschlag - 1, "nach dem Erfolg ist genau der Nummerntausch nicht mehr überfällig");
});
