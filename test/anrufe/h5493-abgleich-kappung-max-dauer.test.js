import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";

import { hoechstdauerFaellig, mitHermesAufPostgres, neueAnrufe, postgresVorhanden, rufeAnMit } from "./hermes-mit-postgres.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const EL_PLAETZE = 4;
const GEHEIMNIS = "kappung-werkzeug-geheimnis";
const KENNUNG = "kappung";
const KONVERSATION = "conv_kappung";
const KONVERSATION_PFAD = `/v1/convai/conversations/${KONVERSATION}`;
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, now() + interval '1 hour')`;
const ANRUF_SQL = "SELECT to_e164, tenant_id FROM call WHERE id = $1";
const MARKER_SQL = "INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at) VALUES ($1, $2, now())";
const STATUS_SQL = "SELECT status, failure_reason, elevenlabs_conversation_id AS id FROM call WHERE id = $1";
const BETREIBER_HOECHSTDAUER_S = 7200;
const ABGEHOBEN_VOR_DER_HOECHSTDAUER_SQL = `UPDATE call SET answered_at = now() - make_interval(secs => $2 + 1), max_duration_s = $2,
  frist_hoechstdauer_at = now() - interval '1 second' WHERE id = $1 AND status = 'active' RETURNING id`;

const mandantenToken = (tenantId) => createHmac("sha256", GEHEIMNIS).update(`v1:${tenantId}`).digest("hex");

async function starteKonto(gespraech) {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = createServer((req, res) => {
    anfragen.push({ methode: req.method, url: req.url });
    ereignisse.emit("aenderung", "konto");
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (req.method === "DELETE") return res.end("{}");
    if (req.url.includes("?")) return res.end(JSON.stringify({ conversations: [{ conversation_id: KONVERSATION }], has_more: false }));
    res.end(JSON.stringify(gespraech()));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    anfragen,
    ereignisse,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

test("Abgleich-Anruf: nach der Uebernahme beendet der echte Fristen-Takt ihn mit max-duration-cap und der Anbieter bekommt das DELETE auf genau seine Konversation", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  let gespraech = null;
  const konto = await starteKonto(() => gespraech);
  t.after(() => konto.close());
  const attrappe = await starteAttrappe();
  t.after(() => attrappe.close());
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: KENNUNG }),
    ELEVENLABS_API_BASE: konto.url,
    ELEVENLABS_TOOL_TOKEN: GEHEIMNIS,
    ELEVENLABS_RESULT_POLL_MS: "60000",
    FRISTEN_TAKT_MS: "40",
  };
  await mitHermesAufPostgres(t, { env, aenderungen: true }, async ({ srv, sql, aenderungen, warteBis }) => {
    for (let index = 0; index < EL_PLAETZE; index += 1) await sql(PLATZ_SQL, [`voll_${index}`, `t_voll_${index}`]);
    const antwort = await rufeAnMit(srv, { to: neueAnrufe().ziel() });
    assert.equal(antwort.status, HTTP_OK);
    const { callId } = await antwort.json();
    const [{ to_e164: ziel, tenant_id: mandant }] = (await sql(ANRUF_SQL, [callId])).rows;
    gespraech = {
      conversation_initiation_client_data: { dynamic_variables: { callee: ziel, tenant_token: mandantenToken(mandant) } },
    };
    await sql(MARKER_SQL, [callId, mandant]);
    await sql("DELETE FROM leitungsplatz");
    await warteBis(t, async () => (await sql(STATUS_SQL, [callId])).rows[0]?.id);
    assert.equal((await sql(ABGEHOBEN_VOR_DER_HOECHSTDAUER_SQL, [callId, BETREIBER_HOECHSTDAUER_S])).rows.length, 1);
    await hoechstdauerFaellig(sql, ziel, { t, aenderungen });
    const [ende] = await warteBis(t, async () => {
      const zeilen = (await sql(STATUS_SQL, [callId])).rows;
      return zeilen[0]?.status === "completed" || zeilen[0]?.status === "failed" ? zeilen : null;
    });
    assert.deepEqual(
      { status: ende.status, failure_reason: ende.failure_reason },
      { status: "completed", failure_reason: "max-duration-cap" },
    );
    assert.equal(ende.id, KONVERSATION);
    assert.equal(attrappe.pfade.filter((pfad) => pfad === "/v2/calls").length, 0);
    await warteBis(t, () => konto.anfragen.some((anfrage) => anfrage.methode === "DELETE"), [konto.ereignisse]);
    const loeschungen = konto.anfragen.filter((anfrage) => anfrage.methode === "DELETE");
    assert.deepEqual(loeschungen[0], { methode: "DELETE", url: KONVERSATION_PFAD });
  });
});
