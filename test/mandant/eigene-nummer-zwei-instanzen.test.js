import { test } from "node:test";
import assert from "node:assert/strict";

import { seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAblehnendeAttrappe, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BOOTSTRAP_TENANT_ID, makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser, starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_TORE_PASSIERT = 502;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const TENANT = BOOTSTRAP_TENANT_ID;
const NUMMER_ALT = "+4915100000001";
const NUMMER_NEU = "+4915100000002";
const US_ZIEL_OHNE_VORWAHL = "2025550123";
const US_ZIEL = "+12025550123";
const KUNDE_LESEN = /FROM tenant t\s/;
const GATE_ERROR = /\[audit\] place_call_denied .*grund=gate_error/g;

const seedMit = ({ privateNumber = null, country = "DE" } = {}) =>
  seedState({
    tenants: [{ id: TENANT, status: "active", firstName: "Alice", ownerName: "Alice Beispiel", privateNumber, country }],
  });

async function mitInstanzB({ privateNumber, country, erlaubt = TENANT, env = {}, anbieterLehntAb = false }, lauf) {
  const anbieter = anbieterLehntAb ? await starteAblehnendeAttrappe(HTTP_BAD_REQUEST, "enzi", [TENANT]) : { env: {}, close: async () => {} };
  const srv = await starteHermesAufPglite({
    env: {
      ALLOWED_COUNTRY_CODES: "+49",
      DIAGNOSTIC_RETENTION_DAYS: "7",
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: erlaubt,
      ...vorspannMandantenUmgebung([TENANT]),
      ...anbieter.env,
      ...env,
    },
    seed: seedMit({ privateNumber, country }),
  });
  try {
    await srv.leseSpeicher();
    return await lauf(srv);
  } finally {
    await srv.stop();
    await anbieter.close();
  }
}

const instanzASchreibt = (srv, text, werte) => srv.sql(text, werte);
const nummerAufA = (srv, nummer) => instanzASchreibt(srv, "UPDATE tenant SET private_number = $2 WHERE id = $1", [TENANT, nummer]);
const landAufA = (srv, land, zeitzone) =>
  instanzASchreibt(srv, "UPDATE tenant SET country = $2, timezone = $3 WHERE id = $1", [TENANT, land, zeitzone]);

let auftragNr = 0;
async function rufeAn(srv, to) {
  auftragNr += 1;
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: `Auftrag ${auftragNr}`, opening_sentence: `Es geht um Folgendes: Auftrag ${auftragNr}.`, diagnostic: true }),
  });
  const body = await antwort.json();
  const call = body.callId ? (await srv.leseSpeicher()).calls.find((c) => c.id === body.callId) : null;
  return { status: antwort.status, body, call };
}

async function anrufeImSpeicher(srv) {
  const { rows } = await srv.sql("SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1", [TENANT]);
  return rows[0].anzahl;
}

test("eine Nummer, die A speichert, erkennt B als eigene, ohne die Kopie nachzuladen", async () => {
  await mitInstanzB({}, async (srv) => {
    await nummerAufA(srv, NUMMER_ALT);

    const ergebnis = await rufeAn(srv, NUMMER_ALT);

    assert.equal(ergebnis.status, HTTP_OK, JSON.stringify(ergebnis.body));
    assert.equal(ergebnis.call.calleeIsOwner, true);
    assert.equal(ergebnis.call.diagnostic, true);
  });
});

test("aendert A die eigene Nummer, beginnt ein Anruf auf B an die alte Nummer mit dem vollen Offenlegungssatz, an die neue als Eigenanruf", async () => {
  await mitInstanzB({ privateNumber: NUMMER_ALT }, async (srv) => {
    await nummerAufA(srv, NUMMER_NEU);

    const alt = await rufeAn(srv, NUMMER_ALT);
    const neu = await rufeAn(srv, NUMMER_NEU);

    assert.equal(alt.status, HTTP_OK, JSON.stringify(alt.body));
    assert.equal(alt.call.calleeIsOwner, false, "an die alte Nummer gilt der volle Offenlegungssatz");
    assert.equal(alt.call.diagnostic, false);
    assert.equal(neu.status, HTTP_OK, JSON.stringify(neu.body));
    assert.equal(neu.call.calleeIsOwner, true, "an die neue Nummer spricht der Agent den Kunden direkt an");
  });
});

test("loescht A die eigene Nummer, ist die alte Nummer auf B kein Eigentuemer mehr", async () => {
  await mitInstanzB({ privateNumber: NUMMER_ALT }, async (srv) => {
    await nummerAufA(srv, null);

    const ergebnis = await rufeAn(srv, NUMMER_ALT);

    assert.equal(ergebnis.status, HTTP_OK, JSON.stringify(ergebnis.body));
    assert.equal(ergebnis.call.calleeIsOwner, false);
  });
});

test("aendert A die eigene Nummer, gilt auf B die Ziel-Grenze wieder fuer die alte Nummer und nicht mehr fuer die neue", async () => {
  await mitInstanzB({ privateNumber: NUMMER_ALT, anbieterLehntAb: true, env: { PER_TARGET_CALL_CAP: "1" } }, async (srv) => {
    for (const ziel of [NUMMER_ALT, NUMMER_NEU]) {
      const frueher = await rufeAn(srv, ziel);
      assert.equal(frueher.status, HTTP_TORE_PASSIERT, `Ausgangslage: ein frueherer Anruf an ${ziel}: ${JSON.stringify(frueher.body)}`);
    }
    await nummerAufA(srv, NUMMER_NEU);
    const anrufeVorher = await anrufeImSpeicher(srv);

    const alt = await rufeAn(srv, NUMMER_ALT);
    const anrufeNachAlt = await anrufeImSpeicher(srv);
    const neu = await rufeAn(srv, NUMMER_NEU);

    assert.equal(alt.status, HTTP_TOO_MANY_REQUESTS, `erhalten ${alt.status} ${JSON.stringify(alt.body)}`);
    assert.equal(alt.body.reason, "ziel_limit");
    assert.equal(anrufeNachAlt, anrufeVorher, "fuer die alte Nummer entsteht kein neuer Anruf-Datensatz, also wird nicht gewaehlt");
    assert.equal(neu.status, HTTP_TORE_PASSIERT, `die neue eigene Nummer ist von der Ziel-Grenze ausgenommen: ${JSON.stringify(neu.body)}`);
  });
});

test("aendert A das Land, ergaenzt B eine Nummer ohne Laendervorwahl mit der Vorwahl des neuen Landes", async () => {
  await mitInstanzB({ country: "DE", env: { ALLOWED_COUNTRY_CODES: "+1,+49" } }, async (srv) => {
    await landAufA(srv, "US", "America/New_York");

    const ergebnis = await rufeAn(srv, US_ZIEL_OHNE_VORWAHL);

    assert.equal(ergebnis.status, HTTP_OK, `erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
    assert.equal(ergebnis.call.to, US_ZIEL);
  });
});

test("ist die Kundenzeile auf B nicht lesbar, wird nicht gewaehlt: 503 gate_error mit Audit", async () => {
  await mitInstanzB({ privateNumber: NUMMER_ALT }, async (srv) => {
    await srv.stoeren.mitFehler(KUNDE_LESEN);

    const ergebnis = await rufeAn(srv, NUMMER_ALT);
    await srv.stoeren.aufheben();

    assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE, `erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
    assert.equal(ergebnis.body.error, "gate_error");
    assert.equal(srv.stdout.match(GATE_ERROR)?.length, 1, srv.stdout);
    assert.equal(await anrufeImSpeicher(srv), 0, "es entsteht kein Anruf-Datensatz, also wird auch nicht gewaehlt");
  });
});

test("antwortet die Kundenzeile auf B nicht innerhalb der Frist, wird nicht gewaehlt: 503 gate_error mit Audit", async () => {
  await mitInstanzB({ privateNumber: NUMMER_ALT }, async (srv) => {
    await srv.stoeren.haengend(KUNDE_LESEN);

    let ergebnis;
    try {
      ergebnis = await rufeAn(srv, NUMMER_ALT);
    } finally {
      await srv.stoeren.aufheben();
    }

    assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE, `erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
    assert.equal(ergebnis.body.error, "gate_error");
    assert.equal(srv.stdout.match(GATE_ERROR)?.length, 1, srv.stdout);
    assert.equal(await anrufeImSpeicher(srv), 0, "es entsteht kein Anruf-Datensatz, also wird auch nicht gewaehlt");
  });
});

test("ein Mandant ausserhalb der Allowlist bleibt kein Eigentuemer, auch mit gleicher Nummer", async () => {
  await mitInstanzB({ erlaubt: "t_anderer" }, async (srv) => {
    await nummerAufA(srv, NUMMER_ALT);

    const ergebnis = await rufeAn(srv, NUMMER_ALT);

    assert.equal(ergebnis.status, HTTP_OK, JSON.stringify(ergebnis.body));
    assert.equal(ergebnis.call.calleeIsOwner, false);
  });
});

async function speicherInstanz(db) {
  const runner = { withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }) };
  const store = makePgStoreMitSperre(runner);
  const { zustandsFunktionen } = await import("../../src/store.js");
  Object.assign(store, zustandsFunktionen(store));
  await store.init();
  return store;
}

async function zweiSpeicher() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await speicherInstanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, ["T"]);
  await db.query(`INSERT INTO tenant (id, status, owner_name, first_name, country) VALUES ('T', 'active', 'Alice Beispiel', 'Alice', 'DE')`);
  return { a: await speicherInstanz(db), b: await speicherInstanz(db) };
}

test("A liest die eigene Nummer sofort nach dem bestaetigten Speichern, ohne auf die Schreibreihe zu warten", async () => {
  const { a } = await zweiSpeicher();

  await a.setPrivateNumber("T", NUMMER_ALT);

  assert.equal((await a.kunde("T")).privateNumber, NUMMER_ALT);
});

test("ein Mandant ohne Nummer liefert null", async () => {
  const { b } = await zweiSpeicher();

  assert.equal((await b.kunde("T")).privateNumber, null);
});
