import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const MAIL = "ada@anmeldename.invalid";
const NAME_LESEN = "SELECT t.first_name, t.owner_name FROM tenant t JOIN account a ON a.tenant_id = t.id WHERE a.email = $1";

async function starteAnmeldedienst(t) {
  const dienst = { nutzer: null };
  const server = createServer((anfrage, antwort) => {
    anfrage.resume();
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ user: dienst.nutzer }));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  dienst.url = `http://127.0.0.1:${server.address().port}`;
  return dienst;
}

async function anmelden(srv) {
  const start = await abrufMitFrist(`${srv.localUrl}/auth/login`, { redirect: "manual" });
  const ziel = new URL(start.headers.get("location"));
  const state = ziel.searchParams.get("state");
  const gesetzt = start.headers.getSetCookie();
  const cookie = gesetzt.map((zeile) => zeile.split(";")[0]).join("; ");
  const rueckruf = await abrufMitFrist(`${srv.localUrl}/auth/callback?code=code_name&state=${encodeURIComponent(state)}`, { redirect: "manual", headers: { cookie } });
  assert.equal(rueckruf.status, HTTP_FOUND, await rueckruf.text());
}

test("Anmeldung: der Name aus der ersten Anmeldung steht in der Kundenzeile, eine spaetere Anmeldung mit anderem Namen aendert ihn nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const dienst = await starteAnmeldedienst(t);
  const srv = await starteHermesAufTestdatenbank({ env: { MULTI_TENANT: "true", SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS, WORKOS_API_BASE: dienst.url } });
  const gespeicherterName = async () => (await srv.sql(NAME_LESEN, [MAIL])).rows.map((zeile) => ({ ...zeile }));
  try {
    dienst.nutzer = { id: "user_anmeldename", email: MAIL, email_verified: true, first_name: "Ada", last_name: "Lovelace" };
    await anmelden(srv);
    assert.deepEqual(await gespeicherterName(), [{ first_name: "Ada", owner_name: "Ada Lovelace" }]);

    dienst.nutzer = { ...dienst.nutzer, first_name: "Berta", last_name: "Neu" };
    await anmelden(srv);
    assert.deepEqual(await gespeicherterName(), [{ first_name: "Ada", owner_name: "Ada Lovelace" }]);
  } finally {
    await srv.stop();
  }
});
