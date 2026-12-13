import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";
import { anweisungenBisZurueck, anspruchsabschnitteErkannt, transaktionenBeendet } from "./anspruchsverbindung-abschnitt.js";
import { starteAnweisungsMitschnitt } from "./anweisungs-mitschnitt.js";
import { starteDatenbankRelais } from "./datenbank-relais.js";
import { postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "./hermes-mit-postgres.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";

const HTTP_OK = 200;
const ANRUF = "call_nachlauf1";
const ANRUF_OFFEN = "call_nachlauf2";
const KONVERSATION = "conv_nachlauf1";
const NACHLAUF_LOG = "[el-inbound] nachlauf gestartet";
const EINMAL = 1;
const ZEITGRENZE_MS = 120_000;
const ANRUF_ZAUN = "call_zaun_";
const ANRUF_SEKUNDEN = 600;
const MARKER_SQL = "SELECT el_nachlauf_started_at FROM call WHERE id = $1";
const SEED_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
  started_at, answered_at, max_duration_s, provider, cost_profile, elevenlabs_conversation_id, el_bound_at)
  VALUES ($1, $2, $3, 'inbound', 'active', '+491701111111', (SELECT e164 FROM number WHERE tenant_id = $2),
  'Testziel', $4, $8, $5, 'telnyx', 'telnyx_inbound_el_convai', $6, $7)`;
const ANGENOMMEN_SQL = "SELECT answered_at FROM call WHERE id = $1";
const SPERRE_SQL = `CREATE FUNCTION nachlauf_sperre() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER nachlauf_sperre BEFORE UPDATE OF el_nachlauf_started_at ON call FOR EACH ROW
  WHEN (OLD.el_nachlauf_started_at IS NULL AND NEW.el_nachlauf_started_at IS NOT NULL)
  EXECUTE FUNCTION nachlauf_sperre()`;
const OFFENE_TRANSAKTIONEN_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND state LIKE 'idle in transaction%'`;
const ANSPRUCH_SPERRE_SQL = `CREATE FUNCTION anspruch_sperre() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'gesperrt'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER anspruch_sperre BEFORE UPDATE ON call FOR EACH STATEMENT EXECUTE FUNCTION anspruch_sperre()`;
const GRUND_FRIST = "[webhook-zustellung] nachlauf_anspruch grund=frist";
const GRUND_FEHLER = "[webhook-zustellung] nachlauf_anspruch grund=fehler";
const EL_UMGEBUNG = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_AGENT_ID: "agent_pg",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_pg",
  ELEVENLABS_API_KEY: "el-pg-schluessel",
  ELEVENLABS_RESULT_POLL_MS: "60000",
};

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

function signierterEndstatus(signer, marke, { callId = ANRUF, status = "completed" } = {}) {
  const rumpf = new URLSearchParams({ CallStatus: status, CallSid: `CA_${callId}`, Marke: marke }).toString();
  const zeitstempel = String(nowSeconds());
  return {
    pfad: `/voice/status?callId=${callId}`,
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

const senden = async (instanz, zustellung) => {
  const antwort = await abrufMitFrist(`${instanz.localUrl}${zustellung.pfad}`, zustellung.optionen);
  return antwort.status;
};

const ANRUF_LESEN = "SELECT * FROM call WHERE id = $1";
const LESUNGEN_BIS_ZUM_ANSPRUCH = 2;

function anspruchAnhalten(relais) {
  const zustand = { scharf: false, lesungen: 0, verbindung: null };
  return {
    scharf() {
      Object.assign(zustand, { scharf: true, lesungen: 0, verbindung: null });
    },
    vorWeitergabe(text, nr) {
      if (!zustand.scharf) return;
      if (text === ANRUF_LESEN && (zustand.lesungen += 1) === LESUNGEN_BIS_ZUM_ANSPRUCH) zustand.verbindung = nr;
      if (text !== "BEGIN" || nr !== zustand.verbindung) return;
      zustand.scharf = false;
      relais.anhalten();
    },
  };
}

const anspruchsUmgebung = (signer, anbieter) => ({
  ...EL_UMGEBUNG,
  ELEVENLABS_API_BASE: anbieter.url,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
  WEBHOOK_ZUSTELLUNG_SECRET,
});

const nachlaufZeilen = (instanz) => instanz.stdout.split("\n").filter((zeile) => zeile.includes(NACHLAUF_LOG));

async function nachlaufImLog(t, instanzen) {
  const quellen = instanzen.map((instanz) => instanz.ereignisse);
  await warteBis(t, { quellen }, () => instanzen.some((instanz) => instanz.stdout.includes(NACHLAUF_LOG)));
  return () => instanzen.reduce((summe, instanz) => summe + nachlaufZeilen(instanz).length, 0);
}

const wertAusDatenbank = ({ t, aenderungen }, lies) => warteBis(t, { quellen: [aenderungen] }, lies);

async function zaun({ warten, sql, signer }, instanzen) {
  for (const [nr, instanz] of instanzen.entries()) {
    const id = `${ANRUF_ZAUN}${nr}`;
    await senden(instanz, signierterEndstatus(signer, id, { callId: id, status: "in-progress" }));
    await wertAusDatenbank(warten, async () => (await sql(ANGENOMMEN_SQL, [id])).rows[0].answered_at);
  }
}

async function mitGebundenemAnruf(t, { ueberRelais = false }, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const db = await echteDatenbankMitRolle(t);
  const relais = ueberRelais ? await starteDatenbankRelais(db.adresse) : null;
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const signer = makeTelnyxSigner();
  const anbieter = await starteAnrufstartAttrappe({ t });
  const adresse = relais ? relais.adresse : db.adresse;
  const umgebung = {
    ...EL_UMGEBUNG,
    ELEVENLABS_API_BASE: anbieter.url,
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    WEBHOOK_ZUSTELLUNG_SECRET,
  };
  const gestartet = [];
  const starte = async () => {
    const instanz = await starteHermesAufEchtemPostgres(adresse, umgebung);
    gestartet.push(instanz);
    return instanz;
  };
  let aenderungen;
  let sperren;
  try {
    await (await starte()).stop();
    aenderungen = await postgresAenderungen(t, db.adresse);
    sperren = await sperrAenderungen(t, db.adresse);
    const beginn = new Date().toISOString();
    for (const [id, angenommen] of [[ANRUF, beginn], [ANRUF_OFFEN, null], [`${ANRUF_ZAUN}0`, null], [`${ANRUF_ZAUN}1`, null]]) {
      await sql(SEED_SQL, [id, BOOTSTRAP_TENANT_ID, `tok_${id}`, beginn, ANRUF_SEKUNDEN, `${KONVERSATION}_${id}`, new Date(), angenommen]);
    }
    return await lauf({ sql, signer, starte, relais, warten: { t, aenderungen, sperren } });
  } finally {
    relais?.fortsetzen();
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await relais?.schliessen();
    await anbieter.schliessen();
    await aenderungen?.schliessen();
    await sperren?.schliessen();
    await verwaltung.end();
  }
}

test("Verschiedene Endstatus-Zustellungen eines gebundenen Anrufs an zwei Instanzen: der Nachlauf startet genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, {}, async ({ sql, signer, starte, warten }) => {
    const [a, b] = [await starte(), await starte()];
    const stati = await Promise.all([
      senden(a, signierterEndstatus(signer, "a")),
      senden(b, signierterEndstatus(signer, "b")),
    ]);
    assert.deepEqual(stati, [HTTP_OK, HTTP_OK]);
    const zaehle = await nachlaufImLog(t, [a, b]);
    await zaun({ warten, sql, signer }, [a, b]);
    assert.equal(zaehle(), EINMAL);
    const marker = await wertAusDatenbank(warten, async () => (await sql(MARKER_SQL, [ANRUF])).rows[0].el_nachlauf_started_at);
    assert.ok(marker instanceof Date);
  });
});

test("Zweite Zustellung nach dem Start auf der anderen Instanz startet keinen zweiten Nachlauf und löscht den Marker nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, {}, async ({ sql, signer, starte, warten }) => {
    const [a, b] = [await starte(), await starte()];
    await senden(a, signierterEndstatus(signer, "a"));
    const zaehle = await nachlaufImLog(t, [a, b]);
    const vorher = (await sql(MARKER_SQL, [ANRUF])).rows[0].el_nachlauf_started_at;
    assert.ok(vorher instanceof Date);
    await senden(b, signierterEndstatus(signer, "b"));
    await senden(b, signierterEndstatus(signer, "c", { callId: ANRUF_OFFEN, status: "in-progress" }));
    await wertAusDatenbank(warten, async () => (await sql(ANGENOMMEN_SQL, [ANRUF_OFFEN])).rows[0].answered_at);
    await zaun({ warten, sql, signer }, [a, b]);
    assert.equal(zaehle(), EINMAL);
    assert.deepEqual((await sql(MARKER_SQL, [ANRUF])).rows[0].el_nachlauf_started_at, vorher);
  });
});

test("Hängt die Datenbank beim Beanspruchen, startet der Nachlauf trotzdem und der Anruf bricht nicht ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, { ueberRelais: true }, async ({ signer, relais }) => {
    const anspruch = anspruchAnhalten(relais);
    const mitschnitt = await starteAnweisungsMitschnitt(relais.adresse, anspruch);
    const anbieter = await starteAnrufstartAttrappe({ t });
    const a = await starteHermesAufEchtemPostgres(mitschnitt.adresse, anspruchsUmgebung(signer, anbieter));
    try {
      anspruch.scharf();
      assert.equal(await senden(a, signierterEndstatus(signer, "a")), HTTP_OK);
      const zaehle = await nachlaufImLog(t, [a]);
      assert.equal(zaehle(), EINMAL);
      assert.ok(a.stdout.includes(GRUND_FRIST), a.stdout);
    } finally {
      relais.fortsetzen();
      await a.stop();
      await mitschnitt.schliessen();
      await anbieter.schliessen();
    }
  });
});

test("Schlägt das Beanspruchen in der Datenbank fehl, startet der Nachlauf trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, {}, async ({ sql, signer, starte }) => {
    const a = await starte();
    await sql(SPERRE_SQL);
    assert.equal(await senden(a, signierterEndstatus(signer, "a")), HTTP_OK);
    const zaehle = await nachlaufImLog(t, [a]);
    assert.equal(zaehle(), EINMAL);
    assert.ok(a.stdout.includes(GRUND_FEHLER), a.stdout);
  });
});

const keineOffeneTransaktion = ({ t, aenderungen }, instanz, sql) =>
  warteBis(t, { quellen: [aenderungen, instanz.ereignisse] }, async () => (await sql(OFFENE_TRANSAKTIONEN_SQL)).rows[0].anzahl === 0);

test("Eine einzelne Instanz startet den Nachlauf genau einmal, ohne in den Rückfall zu gehen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, {}, async ({ sql, signer, starte, warten }) => {
    const a = await starte();
    assert.equal(await senden(a, signierterEndstatus(signer, "a")), HTTP_OK);
    const zaehle = await nachlaufImLog(t, [a]);
    await zaun({ warten, sql, signer }, [a]);
    assert.equal(zaehle(), EINMAL);
    assert.ok(!a.stdout.includes("nachlauf_anspruch grund="), a.stdout);
  });
});

test("Nach fehlgeschlagenem Beanspruchen bleibt keine offene Transaktion zurück", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, {}, async ({ sql, signer, starte, warten }) => {
    const a = await starte();
    await sql(SPERRE_SQL);
    await senden(a, signierterEndstatus(signer, "a"));
    await nachlaufImLog(t, [a]);
    assert.ok(a.stdout.includes(GRUND_FEHLER), a.stdout);
    assert.ok(await keineOffeneTransaktion(warten, a, sql));
  });
});

test("Ist der Start in dieser Instanz schon vermerkt, fragt eine weitere Zustellung die Datenbank nicht noch einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, {}, async ({ sql, signer, starte }) => {
    const a = await starte();
    await senden(a, signierterEndstatus(signer, "a"));
    const zaehle = await nachlaufImLog(t, [a]);
    await sql(ANSPRUCH_SPERRE_SQL);
    await senden(a, signierterEndstatus(signer, "b"));
    await senden(a, signierterEndstatus(signer, "c"));
    assert.equal(zaehle(), EINMAL);
    assert.ok(!a.stdout.includes("nachlauf_anspruch grund="), a.stdout);
  });
});

const ANSPRUCH_ANWEISUNG = "UPDATE call SET el_nachlauf_started_at";
const ZEILEN_ANWEISUNG = "SELECT 1 FROM call";
const ABSCHLUSS = "COMMIT";
const BEGINN = "BEGIN";
const ZURUECK = "ROLLBACK";

const naechsteNachAnspruch = (anweisungen) => {
  const folgende = anweisungen.slice(anweisungen.findIndex((text) => text.includes(ANSPRUCH_ANWEISUNG)) + 1);
  return folgende.find((text) => !text.includes(ZEILEN_ANWEISUNG));
};

const gehalteneBeginne = (mitschnitt) =>
  mitschnitt.verbindungen().flatMap((anweisungen, nr) => (anweisungen.at(-1) === BEGINN ? [nr] : []));

async function poolVorwaermen(umgebung, instanz) {
  await Promise.all([zaun(umgebung, [instanz]), zaun(umgebung, [instanz])]);
}

test("Der gewonnene Anspruch wird auf derselben Verbindung sofort abgeschlossen, die Sperre auf der Anrufzeile bleibt nicht liegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, { ueberRelais: true }, async ({ sql, signer, relais, warten }) => {
    const mitschnitt = await starteAnweisungsMitschnitt(relais.adresse);
    const anbieter = await starteAnrufstartAttrappe({ t });
    const umgebung = {
      ...EL_UMGEBUNG,
      ELEVENLABS_API_BASE: anbieter.url,
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
      WEBHOOK_ZUSTELLUNG_SECRET,
    };
    const [a, b] = [await starteHermesAufEchtemPostgres(mitschnitt.adresse, umgebung), await starteHermesAufEchtemPostgres(mitschnitt.adresse, umgebung)];
    try {
      await senden(a, signierterEndstatus(signer, "a"));
      await senden(b, signierterEndstatus(signer, "b"));
      const zaehle = await nachlaufImLog(t, [a, b]);
      await zaun({ warten, sql, signer }, [a, b]);
      assert.equal(zaehle(), EINMAL);
      assert.ok(!a.stdout.includes(GRUND_FEHLER), a.stdout);
      assert.ok(!b.stdout.includes(GRUND_FEHLER), b.stdout);
      const ansprueche = mitschnitt.verbindungen().filter((anweisungen) => anweisungen.some((text) => text.includes(ANSPRUCH_ANWEISUNG)));
      assert.ok(ansprueche.length >= EINMAL);
      for (const anweisungen of ansprueche) assert.equal(naechsteNachAnspruch(anweisungen), ABSCHLUSS);
    } finally {
      await Promise.all([a.stop(), b.stop()]);
      await mitschnitt.schliessen();
      await anbieter.schliessen();
    }
  });
});

test("Bekommt das Beanspruchen die Verbindung erst nach Ablauf der Frist, setzt es keine Anweisung mehr ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, { ueberRelais: true }, async ({ sql, signer, relais, warten }) => {
    const anspruch = anspruchAnhalten(relais);
    const mitschnitt = await starteAnweisungsMitschnitt(relais.adresse, anspruch);
    const anbieter = await starteAnrufstartAttrappe({ t });
    const a = await starteHermesAufEchtemPostgres(mitschnitt.adresse, anspruchsUmgebung(signer, anbieter));
    try {
      anspruch.scharf();
      assert.equal(await senden(a, signierterEndstatus(signer, "a")), HTTP_OK);
      await nachlaufImLog(t, [a]);
      assert.ok(a.stdout.includes(GRUND_FRIST), a.stdout);
      relais.fortsetzen();
      await relais.abwarten();
      await zaun({ warten, sql, signer }, [a]);
      const ansprueche = mitschnitt.verbindungen().flat().filter((text) => text.includes(ANSPRUCH_ANWEISUNG));
      assert.deepEqual(ansprueche, []);
    } finally {
      relais.fortsetzen();
      await a.stop();
      await mitschnitt.schliessen();
      await anbieter.schliessen();
    }
  });
});

async function pruefeOhneGehaltenesBegin({ warten, sql, signer, a, mitschnitt, vorher }) {
  await zaun({ warten, sql, signer }, [a]);
  const neue = mitschnitt.verbindungen().map((x, nr) => x.slice(vorher[nr] ?? 0));
  assert.deepEqual(
    neue.flat().filter((text) => text.includes(ANSPRUCH_ANWEISUNG)),
    [],
    "kein gehaltenes BEGIN beim Messpunkt: nach Fristablauf darf der Anspruch nicht mehr schreiben",
  );
}

const schritt = (t, name) => t.diagnostic(`Schritt: ${name}`);

async function nachFristEingeordnet(t, { sql, signer, relais, warten }, pruefe) {
  const mitschnitt = await starteAnweisungsMitschnitt(relais.adresse);
  const anbieter = await starteAnrufstartAttrappe({ t });
  const umgebung = {
    ...EL_UMGEBUNG,
    ELEVENLABS_API_BASE: anbieter.url,
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    WEBHOOK_ZUSTELLUNG_SECRET,
  };
  schritt(t, "Start");
  const a = await starteHermesAufEchtemPostgres(mitschnitt.adresse, umgebung);
  try {
    schritt(t, "Vorwärmen");
    await poolVorwaermen({ warten, sql, signer }, a);
    schritt(t, "Warmanruf");
    await waermeAnruf(t, signer, a);
    relais.anhalten();
    assert.equal(await senden(a, signierterEndstatus(signer, "a")), HTTP_OK);
    schritt(t, "Nachlauf im Log");
    await nachlaufImLog(t, [a]);
    assert.ok(a.stdout.includes(GRUND_FRIST), a.stdout);
    const vorher = mitschnitt.verbindungen().map((anweisungen) => anweisungen.length);
    const gehalten = gehalteneBeginne(mitschnitt);
    schritt(t, "Fortsetzen/Abwarten");
    relais.fortsetzen();
    await relais.abwarten();
    schritt(t, "Einordnen");
    const beanspruchend = await anspruchsabschnitteErkannt(t, mitschnitt, { vorher, gehalten });
    if (beanspruchend.length === 0) return await pruefeOhneGehaltenesBegin({ warten, sql, signer, a, mitschnitt, vorher });
    return await pruefe({ mitschnitt, vorher, beanspruchend });
  } finally {
    schritt(t, "Aufräumen");
    relais.fortsetzen();
    await a.stop();
    await mitschnitt.schliessen();
    await anbieter.schliessen();
  }
}

test("Nach Ablauf der Frist sendet die Anspruchsverbindung nach dem Fortsetzen nur noch ROLLBACK", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, { ueberRelais: true }, async ({ sql, signer, relais, warten }) => {
    const anspruch = anspruchAnhalten(relais);
    const mitschnitt = await starteAnweisungsMitschnitt(relais.adresse, anspruch);
    const anbieter = await starteAnrufstartAttrappe({ t });
    const a = await starteHermesAufEchtemPostgres(mitschnitt.adresse, anspruchsUmgebung(signer, anbieter));
    try {
      await poolVorwaermen({ warten, sql, signer }, a);
      anspruch.scharf();
      assert.equal(await senden(a, signierterEndstatus(signer, "a")), HTTP_OK);
      await nachlaufImLog(t, [a]);
      assert.ok(a.stdout.includes(GRUND_FRIST), a.stdout);
      const vorher = mitschnitt.verbindungen().map((anweisungen) => anweisungen.length);
      const gehalten = gehalteneBeginne(mitschnitt);
      relais.fortsetzen();
      await relais.abwarten();
      const beanspruchend = await anspruchsabschnitteErkannt(t, mitschnitt, { vorher, gehalten });
      if (beanspruchend.length === 0) return await pruefeOhneGehaltenesBegin({ warten, sql, signer, a, mitschnitt, vorher });
      const spaeter = beanspruchend.flatMap((nr) => anweisungenBisZurueck(mitschnitt, nr, vorher));
      assert.ok(beanspruchend.length >= EINMAL);
      assert.deepEqual(spaeter.filter((text) => text !== ZURUECK), []);
    }),
  );
});

test("Nach Ablauf der Frist kommt auf der wartenden Anspruchsverbindung nach dem Fortsetzen das ROLLBACK des Anspruchs an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitGebundenemAnruf(t, { ueberRelais: true }, async ({ sql, signer, relais, warten }) => {
    const anspruch = anspruchAnhalten(relais);
    const mitschnitt = await starteAnweisungsMitschnitt(relais.adresse, anspruch);
    const anbieter = await starteAnrufstartAttrappe({ t });
    const a = await starteHermesAufEchtemPostgres(mitschnitt.adresse, anspruchsUmgebung(signer, anbieter));
    try {
      await poolVorwaermen({ warten, sql, signer }, a);
      anspruch.scharf();
      assert.equal(await senden(a, signierterEndstatus(signer, "a")), HTTP_OK);
      await nachlaufImLog(t, [a]);
      assert.ok(a.stdout.includes(GRUND_FRIST), a.stdout);
      const vorher = mitschnitt.verbindungen().map((anweisungen) => anweisungen.length);
      const gehalten = gehalteneBeginne(mitschnitt);
      relais.fortsetzen();
      await relais.abwarten();
      const beanspruchend = await anspruchsabschnitteErkannt(t, mitschnitt, { vorher, gehalten });
      if (beanspruchend.length === 0) return await pruefeOhneGehaltenesBegin({ warten, sql, signer, a, mitschnitt, vorher });
      await mitschnitt.warteBis(t, () => beanspruchend.some((nr) => anweisungenBisZurueck(mitschnitt, nr, vorher).includes(ZURUECK)));
      assert.ok(beanspruchend.length >= EINMAL);
      for (const nr of beanspruchend) {
        const spaeter = anweisungenBisZurueck(mitschnitt, nr, vorher);
        assert.ok(spaeter.includes(ZURUECK), `auf der Anspruchsverbindung ${nr} muss nach dem Fortsetzen das ROLLBACK ankommen: ${JSON.stringify(spaeter)}`);
        assert.deepEqual(spaeter.filter((text) => text.includes(ANSPRUCH_ANWEISUNG)), [], `nach Fristablauf setzt die Anspruchsverbindung ${nr} keinen Anspruch mehr ab`);
      }
    }),
  );
});
