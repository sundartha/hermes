import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";

import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  OWNER_TEST_FIRST_NAME,
  makeTelnyxSigner,
  nowSeconds,
  seedCall,
  seedState,
} from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { serverUhrUmgebung, serverUhrVersatzMs, stelleServerUhrVor } from "../helpers/server-uhr.mjs";

const TENANT_ID = seedCall().tenantId;
const HTTP_OK = 200;
const HTTP_ANGENOMMEN = new Set([200, 201, 202]);
const ABGELEHNT_KOSTENDECKE = 402;
const GRUND_KOSTENDECKE = "budget_tenant";
const UHR_SCHRITT_MS = 30_000;
const MS_PRO_SEKUNDE = 1_000;
const MS_PRO_MINUTE = 60_000;
const WIEDERGABE_FRIST_MS = UHR_SCHRITT_MS;
const EL_FRIST_MS = 2 * UHR_SCHRITT_MS;
const EINMAL = 1;
const NIE = 0;
const TARIF_CENTS = 7;
const RESERVE_MINUTEN = 2;
const DECKE_CENTS = TARIF_CENTS * RESERVE_MINUTEN;
const NUMMER_PRAEFIX = "+4915112396";
const AUDIO_BYTES = 200_000;
const FEHLVERSUCHE_IM_TAKT = 3;
const TAKTE_BIS_NACHGEHOLT = 10;

const TAKT_MS = 200;
const ZEITGRENZE_MS = 120_000;
const TAKT_MELDUNG = "[test-takt] lauf=";
const TAKT_VORLADEN = [
  "const echt = globalThis.setInterval;",
  "let laeufe = 0;",
  "globalThis.setInterval = (funktion, ms, ...rest) => {",
  `  if (ms !== ${TAKT_MS}) return echt(funktion, ms, ...rest);`,
  "  return echt((...args) => {",
  "    const ergebnis = funktion(...args);",
  `    setImmediate(() => { laeufe += 1; console.log("${TAKT_MELDUNG}" + laeufe); });`,
  "    return ergebnis;",
  "  }, ms, ...rest);",
  "};",
].join("\n");
const uhrUndTaktUmgebung = () => {
  const uhr = serverUhrUmgebung(UHR_SCHRITT_MS, { nurDateNow: true });
  return {
    ...uhr,
    NODE_OPTIONS: `${uhr.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(TAKT_VORLADEN)}`,
  };
};

const SPERRE_ALLES_ANLEGEN = `CREATE FUNCTION test_speicher_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE alt jsonb; neu jsonb; schluessel text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    alt := to_jsonb(OLD); neu := to_jsonb(NEW);
    FOR schluessel IN SELECT jsonb_object_keys(neu) LOOP
      IF schluessel LIKE 'frist\\_%' THEN alt := alt - schluessel; neu := neu - schluessel; END IF;
    END LOOP;
    IF alt = neu THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'speicher gesperrt';
END $$`;
const SPERRE_ALLES_ANHAENGEN = `DO $$
DECLARE tabelle text;
BEGIN
  FOR tabelle IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'vorspann_zustand' LOOP
    EXECUTE format('CREATE TRIGGER test_speicher_gesperrt BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt()', tabelle);
  END LOOP;
END $$`;
const SPERRE_ABRECHNUNG_ANLEGEN = `CREATE FUNCTION test_speicher_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'call' THEN
    IF to_jsonb(NEW) -> 'billed_at' IS NOT DISTINCT FROM to_jsonb(OLD) -> 'billed_at'
      AND to_jsonb(NEW) -> 'estimated_cost_cents' IS NOT DISTINCT FROM to_jsonb(OLD) -> 'estimated_cost_cents' THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'speicher gesperrt';
END $$`;
const SPERRE_ABRECHNUNG_ANHAENGEN = `DO $$
DECLARE tabelle text;
BEGIN
  FOR tabelle IN SELECT unnest(ARRAY['usage', 'usage_event']) LOOP
    EXECUTE format('CREATE TRIGGER test_speicher_gesperrt BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt()', tabelle);
  END LOOP;
  CREATE TRIGGER test_speicher_gesperrt BEFORE UPDATE ON public.call FOR EACH ROW EXECUTE FUNCTION test_speicher_gesperrt();
END $$`;
const SPERRE_ENTFERNEN = `DO $$
DECLARE tabelle text;
BEGIN
  FOR tabelle IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS test_speicher_gesperrt ON public.%I', tabelle);
  END LOOP;
END $$`;
const SPERRFUNKTION_ENTFERNEN = "DROP FUNCTION IF EXISTS test_speicher_gesperrt()";
const SPERRE_ALLES = [SPERRE_ALLES_ANLEGEN, SPERRE_ALLES_ANHAENGEN];
const SPERRE_ABRECHNUNG = [SPERRE_ABRECHNUNG_ANLEGEN, SPERRE_ABRECHNUNG_ANHAENGEN];

const serverUhrVorstellen = () => stelleServerUhrVor(umgebung.srv);
const koerper = (anfrage) => JSON.parse(anfrage.roh);
const istEl = (anfrage) => koerper(anfrage).command_id.endsWith("-el");
const calleeVon = (callId) => `cc_callee_${callId}`;
const elVon = (callId) => `cc_el_${callId}`;
const aktionen = (attrappe, bein, aktion) =>
  attrappe.anfragen.filter((anfrage) => anfrage.path === `/v2/calls/${bein}/actions/${aktion}`);
const aufleger = (attrappe, callId) => [
  aktionen(attrappe, calleeVon(callId), "hangup").length,
  aktionen(attrappe, elVon(callId), "hangup").length,
];
const vorkommen = (text, teil) => text.split(teil).length - EINMAL;
const zeilenMit = (text, teile) => text.split("\n").filter((zeile) => teile.every((teil) => zeile.includes(teil)));

function beantworte({ req, res }, anfrage) {
  if (req.url.startsWith("/v1/text-to-speech/")) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  if (req.url === "/v2/calls") {
    const kennung = koerper(anfrage)
      .command_id.replace(/^vorspann-/, "")
      .replace(/-el$/, "");
    return res.end(
      JSON.stringify({
        data: { call_control_id: istEl(anfrage) ? elVon(kennung) : calleeVon(kennung) },
      }),
    );
  }
  res.end(JSON.stringify({ data: { sid: "v3:ob-7775-nachholen", result: "ok" } }));
}

async function starteAttrappe() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", () => {
      const anfrage = { method: req.method, path: req.url, roh };
      anfragen.push(anfrage);
      ereignisse.emit("aenderung");
      beantworte({ req, res }, anfrage);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    anfragen,
    ereignisse,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const umgebung = { nummer: 0 };

const grundUmgebung = (signer, attrappe) => ({
  ...elInboundInitSpawnEnv("agent_7775_nachholen"),
  ...EL_INBOUND_ACCESS_BOOT_ENV,
  ...uhrUndTaktUmgebung(),
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  TELNYX_CALL_CONTROL_APP_ID: "cc_app_7775_nachholen",
  ELEVENLABS_API_KEY: "test-key-7775",
  ELEVENLABS_API_BASE: attrappe.url,
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_global_7775_nachholen",
  ELEVENLABS_RESULT_POLL_MS: "60000",
  TELNYX_API_BASE: attrappe.url,
  TELNYX_API_KEY: "KEYtest-7775",
  TELNYX_CONNECTION_ID: "conn_7775",
  TELNYX_ACCOUNT_SID: "acct_7775",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
  PUBLIC_URL: "https://agent.test",
  VOICE_TARIFF_DOMESTIC_CENTS: String(TARIF_CENTS),
  VOICE_TARIFF_DEFAULT_CENTS: String(TARIF_CENTS),
  VORSPANN_WIEDERGABE_FRIST_MS: String(WIEDERGABE_FRIST_MS),
  EL_BRIDGE_START_DEADLINE_MS: String(EL_FRIST_MS),
  FRISTEN_TAKT_MS: String(TAKT_MS),
});

async function starteHermes(zusatz = {}) {
  umgebung.env = { ...grundUmgebung(umgebung.signer, umgebung.attrappe), ...zusatz };
  umgebung.srv = await starteHermesAufPglite({
    env: umgebung.env,
    seed: seedState({
      tenants: [
        {
          id: TENANT_ID,
          status: "active",
          ownerName: "Jonas Beispiel",
          firstName: OWNER_TEST_FIRST_NAME,
        },
      ],
    }),
  });
}

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  umgebung.srv = null;
});

afterEach(async () => {
  await umgebung.srv?.stop();
  await umgebung.attrappe.close();
});

const ANRUF_SQL = `SELECT status, answered_at AS "answeredAt", ended_at AS "endedAt", billed_at AS "billedAt"
  FROM call WHERE id = $1`;
const KOSTEN_SQL = "SELECT round(cost_eur * 100)::int AS cent FROM usage WHERE tenant_id = $1";
const MINUTE_SQL = `SELECT occurred_at AS "occurredAt" FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'`;
const ersteZeile = async (text, werte) => {
  const { rows } = await umgebung.srv.sql(text, werte);
  return rows[0];
};
const anrufIn = (id) => ersteZeile(ANRUF_SQL, [id]);
const logZeileMit = (callId, aktion) => `[el-vorspann] ${aktion} fehlgeschlagen call=${callId}:`;
const abrechnungLog = (callId) =>
  `[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId}):`;
const ALTER_ABRECHNUNG_LOG = "[billing] settle:";
const NACHHOLEN_LOG = "[billing] nachholen:";
const kostenCents = async () => (await ersteZeile(KOSTEN_SQL, [TENANT_ID]))?.cent ?? 0;
const taktLaeufe = () => vorkommen(umgebung.srv.stdout, TAKT_MELDUNG);
const speicherBis = (t, bedingung) =>
  umgebung.srv.warteBis(t, bedingung, [umgebung.attrappe.ereignisse]);
const abrechnungGescheitert = (callId) => {
  const ausgabe = umgebung.srv.stdout;
  return ausgabe.includes(abrechnungLog(callId)) || ausgabe.includes(ALTER_ABRECHNUNG_LOG);
};

async function weitereTakte(t, anzahl) {
  const ziel = taktLaeufe() + anzahl;
  await speicherBis(t, () => taktLaeufe() >= ziel);
}

async function abgerechnetOderTakteVorbei(t, callId) {
  const ziel = taktLaeufe() + TAKTE_BIS_NACHGEHOLT;
  return speicherBis(t, async () => Boolean((await anrufIn(callId)).billedAt) || taktLaeufe() >= ziel);
}

function sende(callId, typ, { bein = calleeVon(callId), status = "completed" } = {}) {
  umgebung.nummer += EINMAL;
  const roh = JSON.stringify({
    data: {
      id: `evt-nachholen-${umgebung.nummer}`,
      event_type: typ,
      payload: { call_control_id: bein, status },
    },
  });
  const zeit = String(nowSeconds() + serverUhrVersatzMs(umgebung.srv) / MS_PRO_SEKUNDE);
  return abrufMitFrist(`${umgebung.srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh),
    },
    body: roh,
  });
}

function anrufAnfragen() {
  return abrufMitFrist(`${umgebung.srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: `${NUMMER_PRAEFIX}${String((umgebung.nummer += EINMAL)).padStart(3, "0")}`,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
    }),
  });
}

async function gewaehlterAnruf(t) {
  const antwort = await anrufAnfragen();
  assert.ok(HTTP_ANGENOMMEN.has(antwort.status), `Anruf angenommen, Status ${antwort.status}`);
  const { callId } = await antwort.json();
  const { attrappe } = umgebung;
  await speicherBis(t, () =>
    attrappe.anfragen.some((anfrage) => anfrage.path === "/v2/calls" && !istEl(anfrage) && anfrage.roh.includes(callId)),
  );
  return callId;
}

async function abgehobenerAnruf(t) {
  return hebtAb(t, await gewaehlterAnruf(t));
}

async function hebtAb(t, callId) {
  assert.equal((await sende(callId, "call.answered")).status, HTTP_OK);
  const { attrappe } = umgebung;
  await speicherBis(t, () =>
    attrappe.anfragen.some(
      (anfrage) => anfrage.path === "/v2/calls" && istEl(anfrage) && anfrage.roh.includes(callId),
    ),
  );
  await speicherBis(t, () => aktionen(attrappe, calleeVon(callId), "playback_start").length === EINMAL);
  return callId;
}

async function nachWiedergabeFrist(t) {
  const { attrappe } = umgebung;
  const callId = await abgehobenerAnruf(t);
  await serverUhrVorstellen();
  await speicherBis(t, () => aufleger(attrappe, callId).join() === [EINMAL, EINMAL].join());
  return callId;
}

async function sperren(anweisungen) {
  for (const anweisung of anweisungen) await umgebung.srv.sql(anweisung);
}

async function entsperren() {
  await umgebung.srv.sql(SPERRE_ENTFERNEN);
  await umgebung.srv.sql(SPERRFUNKTION_ENTFERNEN);
}

async function mitSperre(anweisungen, run) {
  try {
    await sperren(anweisungen);
    return await run();
  } finally {
    await entsperren();
  }
}

test("7775-K1/K2/K7/K3: scheitern Ende und Abrechnung beim Auflegen am gesperrten Speicher, wird der Anruf nach dem Entsperren im Fristen-Takt genau einmal mit Endstatus und Endzeit des Auflegens abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await starteHermes();
  const { srv } = umgebung;
  const callId = await nachWiedergabeFrist(t);
  const vorher = await kostenCents();
  await mitSperre(SPERRE_ALLES, async () => {
    const auflegen = sende(callId, "call.hangup");
    await speicherBis(t, () => srv.stdout.includes(logZeileMit(callId, "ende")));
    await speicherBis(t, () => abrechnungGescheitert(callId));
    await auflegen;
    await umgebung.srv.abschlussAbwarten();
    await serverUhrVorstellen();
    await serverUhrVorstellen();
    await weitereTakte(t, FEHLVERSUCHE_IM_TAKT);
  });
  assert.match(
    zeilenMit(srv.stdout, [logZeileMit(callId, "ende")]).join("\n"),
    /speicher gesperrt/,
    "beim Auflegen ist auch das Speichern des Endes gescheitert",
  );
  assert.equal(
    vorkommen(srv.stdout, abrechnungLog(callId)),
    EINMAL,
    "der Abrechnungsfehler steht genau einmal als [terminateAndBillCall]-Zeile im Log, auch nach gescheiterten Nachholversuchen",
  );
  assert.equal(vorkommen(srv.stdout, ALTER_ABRECHNUNG_LOG), NIE, "keine Zeile [billing] settle: mehr");
  assert.ok(
    zeilenMit(srv.stdout, [NACHHOLEN_LOG, callId]).length <= EINMAL,
    "das Nachholen schreibt je Anruf höchstens eine eigene Zeile [billing] nachholen:",
  );

  await abgerechnetOderTakteVorbei(t, callId);
  const anruf = await anrufIn(callId);
  assert.ok(anruf.billedAt, "nach dem Entsperren ist der Anruf ohne Neustart im Fristen-Takt abgerechnet");
  assert.equal((await kostenCents()) - vorher, TARIF_CENTS, "genau eine Minute zum Tarif gebucht");
  assert.equal(anruf.status, "failed", "Endstatus des Auflegens nach nicht abgespieltem Vorspann");
  assert.ok(
    Date.parse(anruf.endedAt) - Date.parse(anruf.answeredAt) < MS_PRO_MINUTE,
    `Endzeit des Auflegens, nicht des Nachholens: ${anruf.answeredAt} bis ${anruf.endedAt}`,
  );
  const { occurredAt } = await ersteZeile(MINUTE_SQL, [callId]);
  assert.equal(
    new Date(occurredAt).toISOString(),
    new Date(anruf.answeredAt).toISOString(),
    "die nachgeholte Minute traegt den Zeitpunkt des Abhebens, nicht das Ende des Anrufs",
  );

  const gebucht = await kostenCents();
  await abgehobenerAnruf(t);
  umgebung.srv = await srv.neustart();
  await abgehobenerAnruf(t);
  assert.equal(await kostenCents(), gebucht, "nach dem Neustart wird der nachgeholte Anruf nicht ein zweites Mal gebucht");
});

test("8136-K2: scheitert die Abrechnung eines nie abgehobenen Anrufs beim Auflegen am gesperrten Speicher, wird er nach dem Entsperren im Fristen-Takt als abgerechnet markiert, ohne Sprachminute und ohne Kosten", { timeout: ZEITGRENZE_MS }, async (t) => {
  await starteHermes();
  const { srv } = umgebung;
  const callId = await gewaehlterAnruf(t);
  const vorher = await kostenCents();
  await mitSperre(SPERRE_ALLES, async () => {
    const auflegen = sende(callId, "call.hangup");
    await speicherBis(t, () => abrechnungGescheitert(callId));
    await auflegen;
    await srv.abschlussAbwarten();
    assert.equal((await anrufIn(callId)).billedAt, null, "am gesperrten Speicher ist der Anruf noch nicht abgerechnet");
  });

  await abgerechnetOderTakteVorbei(t, callId);
  const anruf = await anrufIn(callId);
  assert.ok(anruf.billedAt, "nach dem Entsperren ist der nie abgehobene Anruf im Fristen-Takt als abgerechnet markiert");
  assert.equal(anruf.answeredAt, null, "der Anruf wurde nie abgehoben");
  assert.equal(await ersteZeile(MINUTE_SQL, [callId]), undefined, "für den nie abgehobenen Anruf ist keine Sprachminute gebucht");
  assert.equal(await kostenCents(), vorher, "der nie abgehobene Anruf kostet den Kunden nichts");
});

test("7775-K6: erst die nachgeholten 7 Cent erreichen die Kostendecke; danach lehnt POST /api/calls wie bei erreichter Kostendecke ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  await starteHermes({ DEFAULT_TENANT_BUDGET_CENTS: String(DECKE_CENTS) });
  const { srv } = umgebung;
  const callId = await nachWiedergabeFrist(t);
  const nachgeholt = [callId];
  const vorNachholen = await mitSperre(SPERRE_ABRECHNUNG, async () => {
    await sende(callId, "call.hangup");
    await speicherBis(t, () => abrechnungGescheitert(callId));
    await srv.abschlussAbwarten();
    return gewaehlterAnruf(t);
  });
  await hebtAb(t, vorNachholen);
  await mitSperre(SPERRE_ABRECHNUNG, async () => {
    await sende(vorNachholen, "call.hangup");
    await speicherBis(t, async () => (await anrufIn(vorNachholen)).status !== "active");
    await speicherBis(t, () => abrechnungGescheitert(vorNachholen));
    await srv.abschlussAbwarten();
    nachgeholt.push(vorNachholen);
  });
  for (const id of nachgeholt) await abgerechnetOderTakteVorbei(t, id);
  assert.equal(await kostenCents(), DECKE_CENTS, "erst die nachgeholten Anrufe zu je 7 Cent füllen die Kostendecke");
  const antwort = await anrufAnfragen();
  assert.equal(antwort.status, ABGELEHNT_KOSTENDECKE, "nach dem Nachholen ist die Kostendecke erreicht");
  assert.equal((await antwort.json()).reason, GRUND_KOSTENDECKE, "derselbe Fehlercode wie bei erreichter Kostendecke");
});
