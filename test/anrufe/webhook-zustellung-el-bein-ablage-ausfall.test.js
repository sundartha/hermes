import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_GAP10_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { nowSeconds } from "../helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { WEBHOOK_ZUSTELLUNG_SECRET, mitDatenbankVorDemStart } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const FRIST_FAELLIG_SQL = "UPDATE anruf_frist SET faellig_um = now() WHERE call_id = $1 AND art = 'uebergabe'";
const ABLAGE_TABELLE = "webhook_zustellung";
const KONTO = "acct_beinaus";
const KOSTENPROFIL_SQL =
  "UPDATE call SET cost_profile = 'telnyx_outbound_el_convai', twilio_sid = $2, answered_at = now()::text WHERE id = $1";

const sidVon = (anruf) => `tnx_${anruf}`;
const umleitungsPfad = (anruf) => `/v2/texml/Accounts/${KONTO}/Calls/${sidVon(anruf)}`;

function signierterBeinStatus(signer, anruf) {
  const rumpf = new URLSearchParams({
    CallStatus: "in-progress",
    CallSid: sidVon(anruf),
  }).toString();
  const zeitstempel = String(nowSeconds());
  return {
    pfad: `/voice/el-bein?callId=${anruf}`,
    optionen: {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
        "telnyx-timestamp": zeitstempel,
      },
      body: rumpf,
    },
  };
}

function starteTelnyxAttrappe(anruf, umleitungen) {
  return starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      if (anfrage.url === umleitungsPfad(anruf)) umleitungen.push(anfrage.url);
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end("{}");
    });
  });
}

async function mitBeinAnruf(t, anruf, lauf) {
  const umleitungen = [];
  const telnyx = await starteTelnyxAttrappe(anruf, umleitungen);
  t.after(() => telnyx.close());
  const env = {
    TELNYX_API_BASE: telnyx.url,
    TELNYX_API_KEY: TELNYX_GAP10_SCHLUESSEL,
    TELNYX_ACCOUNT_SID: KONTO,
    WEBHOOK_ZUSTELLUNG_SECRET,
  };
  await mitDatenbankVorDemStart(t, { anrufe: [anruf], env }, async ({ sql, adresse, signer, starte }) => {
    await sql(KOSTENPROFIL_SQL, [anruf, sidVon(anruf)]);
    await lauf({
      anruf,
      sql,
      adresse,
      instanz: await starte(),
      zustellung: signierterBeinStatus(signer, anruf),
      umleitungen,
    });
  });
}

async function leitetEinmalUm({ sql, anruf, instanz, zustellung, umleitungen }) {
  const antwort = await abrufMitFrist(`${instanz.localUrl}${zustellung.pfad}`, zustellung.optionen);
  assert.equal(antwort.status, HTTP_OK);
  await instanz.hintergrund.abwarten();
  assert.equal((await sql(FRIST_FAELLIG_SQL, [anruf])).rowCount, 1);
  await instanz.hintergrund.starte("fristen");
  assert.equal(umleitungen.length, 1);
}

test("Haengt die Erkennung wiederholter Zustellungen, antwortet das EL-Bein trotzdem mit 200 und leitet genau einmal in den Rueckfall um", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitBeinAnruf(t, "call_beinfrist", async (ctx) => {
    await mitVerbindung(ctx.adresse, async (sperre) => {
      await sperre.query("BEGIN");
      await sperre.query(`LOCK TABLE ${ABLAGE_TABELLE} IN ACCESS EXCLUSIVE MODE`);
      await leitetEinmalUm(ctx);
    });
  });
});

test("Scheitert die Erkennung wiederholter Zustellungen, antwortet das EL-Bein trotzdem mit 200 und leitet genau einmal in den Rueckfall um", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitBeinAnruf(t, "call_beinfehler", async (ctx) => {
    await ctx.sql(`DROP TABLE ${ABLAGE_TABELLE}`);
    await leitetEinmalUm(ctx);
  });
});
