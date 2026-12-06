import assert from "node:assert/strict";
import { test } from "node:test";

import { ELEVENLABS_INIT_PATH, INIT_GRUND, INIT_TOKEN_HEADER } from "../../src/routes/webhooks-elevenlabs-init.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { jsonNutzer, testBestand } from "../gemeinsam/json-speicher-nutzung.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, ROOT } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import * as hilfe from "./instanzen-auf-echtem-postgres.js";
import { zeilenBis } from "./zwei-instanzen-postgres.js";

const HILFE_DATEI = "test/anrufe/instanzen-auf-echtem-postgres.js";
const EINSTELLUNGEN_TEST = "test/einstellungen/lesen-zwei-instanzen.test.js";
const ANRUF_IDS_SQL = "SELECT id FROM call ORDER BY id";
const HTTP_VERBOTEN = 403;
const ERGEBNIS_DES_LAUFS = "ergebnis-des-laufs";
const ABLEHNUNG = `abgelehnt grund=${INIT_GRUND.TOKEN}`;
const EL_INIT_ZUGANG = Object.freeze({
  ELEVENLABS_AGENT_ID: "agent_saat",
  ELEVENLABS_INBOUND_ENABLED: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP_TENANT_ID,
  ...EL_INBOUND_ACCESS_BOOT_ENV,
});

function hilfeVorhanden(name) {
  assert.equal(
    typeof hilfe[name],
    "function",
    `${HILFE_DATEI} exportiert ${name}, das Hermes ueber starteHermesAufEchtemPostgres startet`,
  );
}

function mitDiagnosen(t) {
  const diagnosen = [];
  const beobachtet = new Proxy(t, {
    get(ziel, name) {
      if (name === "diagnostic") {
        return (zeile) => {
          diagnosen.push(zeile);
          ziel.diagnostic(zeile);
        };
      }
      const wert = Reflect.get(ziel, name, ziel);
      return typeof wert === "function" ? wert.bind(ziel) : wert;
    },
  });
  return { beobachtet, diagnosen };
}

const healthz = (instanz) => abrufMitFrist(`${instanz.localUrl}/healthz`);

async function antwortet(instanz) {
  const antwort = await healthz(instanz);
  await antwort.arrayBuffer();
  return typeof antwort.status === "number";
}

class AbsichtlicherFehler extends Error {}

test("mitDatenbankVorDemStart: die Saat steht vor starte() in der Datenbank, zweimal starte() ergibt zwei antwortende Instanzen", async (t) => {
  hilfeVorhanden("mitDatenbankVorDemStart");
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  let gestartet = [];
  await hilfe.mitDatenbankVorDemStart(t, { anrufe: ["c1", "c2"] }, async ({ sql, signer, modell, starte }) => {
    assert.deepEqual((await sql(ANRUF_IDS_SQL)).rows.map((zeile) => zeile.id), ["c1", "c2"]);
    assert.equal(typeof signer.sign, "function");
    assert.equal(typeof modell.url, "string");
    gestartet = [await starte(), await starte()];
    assert.notEqual(gestartet[0].localUrl, gestartet[1].localUrl);
    for (const instanz of gestartet) assert.equal(await antwortet(instanz), true);
  });
  for (const instanz of gestartet) {
    await assert.rejects(healthz(instanz), "nach dem Lauf ist jede gestartete Instanz gestoppt");
  }
});

test("mitDatenbankVorDemStart: ein Lauf ohne starte() laeuft durch und sein Rueckgabewert kommt beim Aufrufer an", async (t) => {
  hilfeVorhanden("mitDatenbankVorDemStart");
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const ergebnis = await hilfe.mitDatenbankVorDemStart(t, {}, async () => ERGEBNIS_DES_LAUFS);
  assert.equal(ergebnis, ERGEBNIS_DES_LAUFS);
});

test("mitDatenbankVorDemStart: wirft der Lauf nach starte(), kommt der Fehler beim Test an und die Instanz antwortet nicht mehr", async (t) => {
  hilfeVorhanden("mitDatenbankVorDemStart");
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  let instanz;
  await assert.rejects(
    hilfe.mitDatenbankVorDemStart(t, {}, async ({ starte }) => {
      instanz = await starte();
      throw new AbsichtlicherFehler("Lauf wirft");
    }),
    AbsichtlicherFehler,
  );
  assert.ok(instanz, "starte() hat eine Instanz geliefert");
  await assert.rejects(healthz(instanz), "nach dem Fehler im Lauf ist die Instanz gestoppt");
});

test("mitDatenbankVorDemStart: lehnt eine gestartete Instanz ab, steht genau die Zeile mit abgelehnt grund= als Diagnose im Testbericht", async (t) => {
  hilfeVorhanden("mitDatenbankVorDemStart");
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const { beobachtet, diagnosen } = mitDiagnosen(t);
  let abgelehnt = [];
  await hilfe.mitDatenbankVorDemStart(beobachtet, { env: EL_INIT_ZUGANG }, async ({ starte }) => {
    const instanz = await starte();
    const antwort = await abrufMitFrist(`${instanz.localUrl}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: "falsches-init-token" },
      body: JSON.stringify({ agent_id: EL_INIT_ZUGANG.ELEVENLABS_AGENT_ID }),
    });
    await antwort.arrayBuffer();
    assert.equal(antwort.status, HTTP_VERBOTEN);
    abgelehnt = await zeilenBis(
      () => instanz.stdout.split("\n").filter((zeile) => zeile.includes(ABLEHNUNG)),
      (zeilen) => zeilen.length >= 1,
    );
  });
  assert.equal(abgelehnt.length, 1, "die Instanz schreibt genau eine Ablehnung in ihre Ausgabe");
  assert.deepEqual(
    diagnosen.filter((zeile) => zeile.includes("abgelehnt grund=")),
    abgelehnt,
    "die Ablehnungszeile der Instanz steht nach dem Lauf als Diagnose im Testbericht",
  );
});

test("mitZweiInstanzenUndCommitRelais: sql sieht die Saat, a und b antworten im Lauf und nach dem Lauf nicht mehr", async (t) => {
  hilfeVorhanden("mitZweiInstanzenUndCommitRelais");
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  let instanzen = [];
  const ergebnis = await hilfe.mitZweiInstanzenUndCommitRelais(
    t,
    { anrufe: ["c1"], relaisBei: "b" },
    async ({ a, b, sql, signer, relais, modell }) => {
      assert.deepEqual((await sql(ANRUF_IDS_SQL)).rows.map((zeile) => zeile.id), ["c1"]);
      assert.equal(typeof signer.sign, "function");
      assert.equal(typeof relais.halteCommitNachInsert, "function");
      assert.equal(typeof modell.url, "string");
      instanzen = [a, b];
      assert.notEqual(a.localUrl, b.localUrl);
      for (const instanz of instanzen) assert.equal(await antwortet(instanz), true);
      return ERGEBNIS_DES_LAUFS;
    },
  );
  assert.equal(ergebnis, ERGEBNIS_DES_LAUFS);
  for (const instanz of instanzen) {
    await assert.rejects(healthz(instanz), "nach dem Lauf sind a und b gestoppt");
  }
});

test("mitZweiInstanzenUndCommitRelais: wirft der Lauf, kommt der Fehler beim Aufrufer an und beide Instanzen sind gestoppt", async (t) => {
  hilfeVorhanden("mitZweiInstanzenUndCommitRelais");
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  let instanzen = [];
  await assert.rejects(
    hilfe.mitZweiInstanzenUndCommitRelais(t, { relaisBei: "a" }, async ({ a, b }) => {
      instanzen = [a, b];
      throw new AbsichtlicherFehler("Lauf wirft");
    }),
    AbsichtlicherFehler,
  );
  assert.equal(instanzen.length, 2);
  for (const instanz of instanzen) {
    await assert.rejects(healthz(instanz), "nach dem Fehler im Lauf sind a und b gestoppt");
  }
});

test("JSON-Ratsche: die Hilfe ohne JSON-Server und der Einstellungstest mit zwei Instanzen zaehlen nicht als JSON-Nutzer", () => {
  const nutzer = jsonNutzer(testBestand(ROOT));
  assert.equal(nutzer.includes(HILFE_DATEI), false, `${HILFE_DATEI} bleibt ohne JSON-Speicher`);
  assert.equal(
    nutzer.includes(EINSTELLUNGEN_TEST),
    false,
    `${EINSTELLUNGEN_TEST} laeuft ohne JSON-Server, nur ueber ${HILFE_DATEI}`,
  );
});
