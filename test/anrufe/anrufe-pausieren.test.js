import { test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
  mcpPost,
  toolCall,
  readToolResult,
  makeTelnyxSigner,
  nowSeconds,
} from "../helpers.js";
import { starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { makePgTestStore, BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_SERVICE_UNAVAILABLE = 503;
const DEPLOY_TOKEN = "v6-anrufpause-deploy-token-mindestens-32";
const FALSCHES_TOKEN = "v6-anrufpause-falsches-token-mindestens-32";
const TELNYX_NR = "+13125550100";
const ZIEL = "+4917312345678";
const EL_BEIN_ENDUNG = "-el";
const RUFNUMMER_ABGLEICH_PFAD = "/v1/convai/phone-numbers/";
const PAUSE_PFAD = "/intern/anrufpause";
const LAUFEND_PFAD = "/intern/anrufe-laufend";
const ZWEI_MINUTEN_MS = 120_000;
const PAUSENTEXT =
  "Outbound calls are temporarily paused by the Hermes operator. No call was placed. Please try again later.";
const AUFTRAG = { to: ZIEL, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") };
const PAUSE_TABELLE_WEG = "ALTER TABLE platform_anrufpause RENAME TO platform_anrufpause_weg";
const PAUSE_TABELLE_ZURUECK = "ALTER TABLE platform_anrufpause_weg RENAME TO platform_anrufpause";
const REST_PAUSENFEHLER = { error: "Ausgehende Anrufe sind pausiert (Anrufpause).", reason: "frozen" };

const telnyxEnv = (attrappe) => ({
  ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "pause" }),
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN,
});

const TELNYX_OWNER = { e164: TELNYX_NR, provider: "telnyx", providerAgentPhoneNumberId: "phnum_v6_pause" };

async function starteTelnyxAttrappe() {
  const attrappe = await starteAttrappe();
  const starts = () => attrappe.waehlbefehle.filter((befehl) => !befehl.endsWith(EL_BEIN_ENDUNG)).length;
  return { ...attrappe, starts, schliesse: attrappe.close };
}

function pauseAnfrage(srv, { methode = "GET", token = DEPLOY_TOKEN, koerper } = {}) {
  return abrufMitFrist(`${srv.localUrl}${PAUSE_PFAD}`, {
    method: methode,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(koerper === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(koerper === undefined ? {} : { body: koerper }),
  });
}

async function pauseLesen(srv) {
  const res = await pauseAnfrage(srv);
  assert.equal(res.status, HTTP_OK);
  assert.equal(res.headers.get("cache-control"), "no-store");
  return (await res.json()).an;
}

async function pauseSetzen(srv, an) {
  const res = await pauseAnfrage(srv, { methode: "POST", koerper: JSON.stringify({ an }) });
  assert.equal(res.status, HTTP_OK);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { an });
  assert.equal((await srv.leseSpeicher()).anrufpause, an, "die Antwort kommt erst nach dem Schreiben");
}

async function placeCallUeberMcp(srv) {
  const res = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", { ...AUFTRAG, language: "de" }));
  return readToolResult(res);
}

function assertPausiert(result) {
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, PAUSENTEXT, "der Pausentext an die KI ist auch bei deutschem Auftrag englisch");
}

async function mitTelnyx(lauf) {
  const attrappe = await starteTelnyxAttrappe();
  const servers = [];
  const starte = async (optionen = {}) => {
    const srv = await starteHermesAufPglite({ env: telnyxEnv(attrappe), ownerNumber: TELNYX_OWNER, ...optionen });
    servers.push(srv);
    return srv;
  };
  const neustarten = async (srv) => {
    const neu = await srv.neustart();
    servers.splice(servers.indexOf(srv), 1, neu);
    return neu;
  };
  try {
    await lauf({ attrappe, starte, neustarten });
  } finally {
    for (const srv of servers) await srv.stop();
    await attrappe.schliesse();
  }
}

test("V6 Anrufpause: an sperrt place_call vor dem Anbieter, aus laesst genau einen Start durch", async () => {
  await mitTelnyx(async ({ attrappe, starte }) => {
    const srv = await starte();
    assert.equal(await pauseLesen(srv), false, "Standard ist aus");
    await pauseSetzen(srv, true);
    assert.equal(await pauseLesen(srv), true);
    const vorher = (await srv.leseSpeicher()).calls.length;
    assertPausiert(await placeCallUeberMcp(srv));
    assert.equal(attrappe.starts(), 0, "kein Anrufstart beim Anbieter");
    assert.equal((await srv.leseSpeicher()).calls.length, vorher, "kein Anruf-Datensatz");
    await pauseSetzen(srv, false);
    const erlaubt = await placeCallUeberMcp(srv);
    assert.notEqual(erlaubt.isError, true, JSON.stringify(erlaubt));
    assert.equal(attrappe.starts(), 1, "genau ein Anrufstart beim Anbieter");
    assert.equal((await srv.leseSpeicher()).calls.length, vorher + 1);
  });
});

test("V6 Anrufpause: ohne, mit falschem oder zu kurzem Token 401 und der Wert bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitTelnyx(async ({ starte }) => {
    const srv = await starte();
    const koerper = JSON.stringify({ an: true });
    for (const token of [null, FALSCHES_TOKEN, DEPLOY_TOKEN.slice(1)]) {
      for (const methode of ["GET", "POST"]) {
        const res = await pauseAnfrage(srv, { methode, token, koerper: methode === "POST" ? koerper : undefined });
        assert.equal(res.status, HTTP_UNAUTHORIZED, `${methode} mit ${token}`);
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.deepEqual(await res.json(), { error: "unauthorized" });
      }
    }
    assert.equal(await pauseLesen(srv), false);
    await srv.warteBis(t, () => /\[audit\] auth_failed .*path=\/intern\/anrufpause grund=deploy_token/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /anrufpause_gesetzt/);
  });
});

test("V6 Anrufpause: ungueltiger Koerper 400 und der Wert bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitTelnyx(async ({ starte }) => {
    const srv = await starte();
    await pauseSetzen(srv, true);
    const ungueltig = [
      undefined,
      "",
      "null",
      "[]",
      "{}",
      JSON.stringify({ an: "false" }),
      JSON.stringify({ an: 0 }),
      JSON.stringify({ an: null }),
      JSON.stringify({ an: false, grund: "x" }),
      JSON.stringify({ aus: true }),
    ];
    for (const koerper of ungueltig) {
      const res = await pauseAnfrage(srv, { methode: "POST", koerper });
      assert.equal(res.status, HTTP_BAD_REQUEST, `Koerper ${koerper}`);
    }
    assert.equal(await pauseLesen(srv), true);
    await srv.warteBis(t, () => /\[audit\] anrufpause_gesetzt ip=system an=true/.test(srv.stdout));
  });
});

test("V6 Anrufpause: die Pause uebersteht einen Neustart mit demselben Datenordner", async () => {
  await mitTelnyx(async ({ attrappe, starte, neustarten }) => {
    const erster = await starte();
    await pauseSetzen(erster, true);
    const zweiter = await neustarten(erster);
    assert.equal(await pauseLesen(zweiter), true);
    assertPausiert(await placeCallUeberMcp(zweiter));
    assert.equal(attrappe.starts(), 0);
    assert.equal((await zweiter.leseSpeicher()).calls.length, 0);
  });
});

function auflegenMelden(srv, signer, callId) {
  const zeitstempel = String(nowSeconds());
  const rumpf = new URLSearchParams({ CallSid: "tnx_v6_laufend", CallStatus: "completed" }).toString();
  return abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: rumpf,
    headers: {
      "telnyx-timestamp": zeitstempel,
      "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
}

test("V6 Anrufpause: ein laufender Anruf bleibt unberuehrt und sein Auflegen wird verarbeitet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const laufender = {
    id: "call_v6_laufend",
    tenantId: BOOTSTRAP_TENANT_ID,
    direction: "outbound",
    provider: "telnyx",
    twilioSid: "tnx_v6_laufend",
    from: TELNYX_NR,
    to: ZIEL,
    status: "active",
    startedAt: new Date(Date.now() - ZWEI_MINUTEN_MS).toISOString(),
  };
  const signer = makeTelnyxSigner();
  await mitTelnyx(async ({ attrappe, starte }) => {
    const srv = await starte({
      seed: seedState({ calls: [laufender] }),
      env: {
        ...telnyxEnv(attrappe),
        SKIP_TWILIO_SIGNATURE_CHECK: "false",
        TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
      },
    });
    const laufend = () =>
      abrufMitFrist(`${srv.localUrl}${LAUFEND_PFAD}`, { headers: { Authorization: `Bearer ${DEPLOY_TOKEN}` } }).then(
        (antwort) => antwort.json(),
      );
    assert.deepEqual(await laufend(), { laufend: 1 });
    const umschaltAnfragen = () => attrappe.anfragen.filter((anfrage) => !(anfrage.methode === "GET" && anfrage.pfad.startsWith(RUFNUMMER_ABGLEICH_PFAD))).length;
    const anfragenVorher = umschaltAnfragen();
    await pauseSetzen(srv, true);
    assert.deepEqual(await laufend(), { laufend: 1 });
    const call = (await srv.leseSpeicher()).calls.find((anruf) => anruf.id === laufender.id);
    assert.equal(call.status, "active");
    assert.equal(umschaltAnfragen(), anfragenVorher, "kein Anbieteraufruf beim Umschalten");
    const res = await auflegenMelden(srv, signer, laufender.id);
    assert.equal(res.status, HTTP_OK);
    const nachher = await srv.warteBis(t, async () => {
      const zustand = await srv.leseSpeicher();
      return zustand.calls.some((anruf) => anruf.id === laufender.id && anruf.status === "completed") && zustand;
    });
    assert.ok(nachher.calls.find((anruf) => anruf.id === laufender.id).endedAt, "Ende vermerkt");
    assert.deepEqual(await laufend(), { laufend: 0 });
    assert.equal(await pauseLesen(srv), true, "die Pause bleibt nach dem Auflegen an");
  });
});

test("V6 Anrufpause: REST nennt die Anrufpause statt OUTBOUND_FROZEN, Audit mit quelle", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitTelnyx(async ({ attrappe, starte }) => {
    const srv = await starte();
    await pauseSetzen(srv, true);
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(AUFTRAG),
    });
    assert.equal(res.status, HTTP_FORBIDDEN);
    assert.deepEqual(await res.json(), REST_PAUSENFEHLER);
    assert.equal(attrappe.starts(), 0);
    await srv.warteBis(t, () => /\[audit\] place_call_denied ip=\S+ to=\S+ grund=frozen quelle=anrufpause/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /OUTBOUND_FROZEN\)/);
    assert.equal(srv.stdout.includes(ZIEL.slice(1)), false, "keine volle Nummer im Log");
  });
});

test("V6 Anrufpause: scheitert das Schreiben, 503 und der alte Wert gilt weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitTelnyx(async ({ attrappe, starte }) => {
    const srv = await starte();
    await pauseSetzen(srv, true);
    await srv.sql(PAUSE_TABELLE_WEG);
    let res;
    try {
      res = await pauseAnfrage(srv, { methode: "POST", koerper: JSON.stringify({ an: false }) });
    } finally {
      await srv.sql(PAUSE_TABELLE_ZURUECK);
    }
    assert.equal(res.status, HTTP_SERVICE_UNAVAILABLE);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { error: "persist_failed" });
    await srv.warteBis(t, () => /\[audit\] anrufpause_fehlgeschlagen ip=system an=false\n/.test(srv.stdout));
    assert.doesNotMatch(srv.stdout, /anrufpause_gesetzt ip=system an=false/);
    assert.equal(await pauseLesen(srv), true, "der Wert im Speicher ist zurueckgesetzt");
    assert.equal((await srv.leseSpeicher()).anrufpause, true);
    assertPausiert(await placeCallUeberMcp(srv));
    assert.equal(attrappe.starts(), 0, "place_call folgt dem alten Wert");
  });
});

test("V6 Anrufpause: pg-Store - ein Flush schreibt die Pause nicht, setzeAnrufpause schon", async () => {
  const { store } = await makePgTestStore();
  assert.equal(store.load().anrufpause, false);
  store.load().anrufpause = true;
  await store.save();
  await store.init();
  assert.equal(store.load().anrufpause, false, "der Flush hat die Kopie nicht geschrieben");
  await store.setzeAnrufpause(true);
  await store.init();
  assert.equal(store.load().anrufpause, true, "setzeAnrufpause hat in die DB geschrieben");
  store.load().anrufpause = false;
  await store.save();
  await store.init();
  assert.equal(store.load().anrufpause, true, "der Flush setzt die Pause nicht zurueck");
});

async function anrufpauseInDb(db) {
  const { rows } = await db.query("SELECT an FROM platform_anrufpause WHERE id = 1");
  return rows[0]?.an;
}

test("V6 Anrufpause: pg-Store - setzeAnrufpause kehrt erst nach dem Schreiben in die DB zurueck", async () => {
  const { store, db } = await makePgTestStore();
  for (const an of [true, false, true]) {
    assert.equal(await store.setzeAnrufpause(an), an);
    assert.equal(await anrufpauseInDb(db), an, `an=${an} steht ohne weiteres Warten in der DB`);
  }
});

test("V6 Anrufpause: pg-Store - scheitert das Schreiben, wirft setzeAnrufpause und der alte Wert bleibt", async () => {
  const { store, db } = await makePgTestStore();
  await db.exec("ALTER TABLE platform_anrufpause RENAME TO platform_anrufpause_weg");
  await assert.rejects(store.setzeAnrufpause(true), /platform_anrufpause/);
  assert.equal(store.load().anrufpause, false, "der Wert im Speicher ist zurueckgesetzt");
  await db.exec("ALTER TABLE platform_anrufpause_weg RENAME TO platform_anrufpause");
  await store.init();
  assert.equal(store.load().anrufpause, false, "der gescheiterte Flush hat nichts geschrieben");
});
