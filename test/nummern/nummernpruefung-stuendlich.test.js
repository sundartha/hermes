import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { adminAdresse, nebenherBis, starteHermesAufPostgresBisAustritt, starteHermesNebenher } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { LISTE_ABFRAGEN, starteNummernkonto } from "../gemeinsam/el-nummernkonto.js";
import { LAUF_NUMMERNPRUEFUNG, e164Von, eintrag, kennungVon, nummer } from "../gemeinsam/start-abgleich.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const MINUTE_MS = 60_000;
const EINE_STUNDE_SECHZEHN_MS = 76 * MINUTE_MS;
const ZEITPLAN = `zeitplan_${LAUF_NUMMERNPRUEFUNG}`;
const NUMMER_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
  VALUES ('num_abgleich_1', $1, $2, 'telnyx', 'active', $3)`;
const TAKT_WIRD_FAELLIG_SQL = "INSERT INTO pgboss.job (name, policy) VALUES ($1, 'exclusive')";
const LAEUFE_SQL = "SELECT state FROM pgboss.job WHERE name = $1";

test("Laufen zwei Server, prüfen sie die Nummern bei ElevenLabs nicht beim Start, und ein fälliger Takt führt zusammen zu genau einer Prüfung", ZEITGRENZE, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await starteHermesAufPostgresBisAustritt(db.adresse);
  const { anfragen, umgebung } = await starteNummernkonto(t, { liste: [eintrag(1)] });
  await mitVerbindung(adminAdresse(db.adresse), async (verwaltung) => {
    await verwaltung.query(NUMMER_SQL, [BOOTSTRAP_TENANT_ID, e164Von(1), kennungVon(1)]);
    const mitGemeinsamemZeitplan = { ...umgebung, QUEUE_BACKEND: "pgboss" };
    const server = starteHermesNebenher(t, db.adresse, [mitGemeinsamemZeitplan, mitGemeinsamemZeitplan]);
    for (const { bereit, ausgabe } of server) assert.equal(await bereit, true, ausgabe());
    for (const { hintergrund } of server) await hintergrund.abwarten();
    assert.deepEqual(anfragen, [], "beim Start der beiden Server");

    const quellen = [await sperrAenderungen(t, db.adresse)];
    await verwaltung.query(TAKT_WIRD_FAELLIG_SQL, [ZEITPLAN]);
    const laeufe = async () => (await verwaltung.query(LAEUFE_SQL, [ZEITPLAN])).rows.map(({ state }) => state);
    await nebenherBis(t, { instanzen: server, quellen }, async () => (await laeufe()).includes("completed"));

    assert.deepEqual(anfragen, [LISTE_ABFRAGEN], "nach dem Takt");
  });
});

test("Liefert ElevenLabs die Nummernliste nicht, zählt /healthz die Prüfung 1 h 16 min nach dem Serverstart als überfällig, bis ein Lauf Erfolg hat", ZEITGRENZE, async (t) => {
  let antworteMitListe = false;
  const beantworteListe = (res) => {
    res.writeHead(antworteMitListe ? 200 : 503, { "content-type": "application/json" }).end(JSON.stringify(antworteMitListe ? [eintrag(1)] : { detail: "gestört" }));
  };
  const { umgebung } = await starteNummernkonto(t, { beantworteListe });
  const srv = await starteHermesAufTestdatenbank({ env: { ...umgebung, ...UHR_STEHT_AB_DEM_START }, seed: seedState({ numbers: [nummer(1)] }) });
  t.after(() => srv.stop());
  const ueberfaellige = async () => (await (await abrufMitFrist(`${srv.localUrl}/healthz`)).json()).zeitplaeneUeberfaellig;
  await srv.hintergrund.anhalten();
  await srv.uhr.vorstellen(EINE_STUNDE_SECHZEHN_MS);

  await assert.rejects(srv.hintergrund.starte(LAUF_NUMMERNPRUEFUNG), /503/, "ohne Nummernliste gilt der Lauf als gescheitert");
  const nachDemFehlschlag = await ueberfaellige();
  await srv.warteBis(t, () => srv.stdout.includes("[el-trunk] sweep fehler\n"));

  antworteMitListe = true;
  await srv.hintergrund.starte(LAUF_NUMMERNPRUEFUNG);
  await srv.uhr.vorstellen(MINUTE_MS + 1);
  assert.equal(await ueberfaellige(), nachDemFehlschlag - 1, "nach dem Erfolg ist genau die Prüfung der Nummern nicht mehr überfällig");
});
