import { test, after } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV } from "../helpers.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";

const ANGENOMMEN_AM = "2026-12-10T12:00:00.000Z";
const NACHLAUF_AM = "2026-12-10T12:05:00.000Z";
const FRUEHWARNUNG_UM = "2026-12-10T13:00:00.000Z";
const HOECHSTDAUER_S = 3600;
const ZIEL = "+4915799990172";
const ANRUFER = "+4915799990173";
const AKTIVE_ANRUFE_SQL = "status = 'active' ORDER BY seq ASC";
const EINGANGSTARIF_CENT_JE_MINUTE = 20;
const GESPRAECHSMINUTEN_BISHER = 10;
const DECKE_CENT = 100;
const BUDGET_EINSTELLUNG = Object.freeze({ platformSpendCapCents: 100_000, defaultTenantBudgetCents: 0, budgetMonthEnabled: false });
const TARIF_UND_SPRECHZEIT_FELDER = ["direction", "to", "from", "costProfile", "startedAt", "answeredAt", "elNachlaufStartedAt"];

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://rueckfall-kostendecke-attrappe.invalid/hermes"), {
    SESSION_SECRET: "rueckfall-kostendecke-signierwert",
    BUDGET_WATCHDOG_INTERVAL_MS: "0",
    VOICE_TARIFF_INBOUND_CENTS: String(EINGANGSTARIF_CENT_JE_MINUTE),
  });
}

const stoerung = { aktiveLesen: null, loslassen: () => {}, anhalten: () => {} };

function aktiveAnrufeStoerbar(db) {
  let angehalten = Promise.resolve();
  stoerung.anhalten = () => {
    angehalten = new Promise((weiter) => {
      stoerung.loslassen = weiter;
    });
  };
  return {
    query: (text, params) => {
      const istAktiveLesen = String(text).includes(AKTIVE_ANRUFE_SQL);
      if (istAktiveLesen && stoerung.aktiveLesen === "wirft") return Promise.reject(new Error("aktive Anrufe nicht lesbar (Test)"));
      if (istAktiveLesen && stoerung.aktiveLesen === "haengt") return angehalten.then(() => db.query(text, params));
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE rueckfall_kostendecke_app NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE, USAGE ON SCHEMA public TO rueckfall_kostendecke_app;
    SET ROLE rueckfall_kostendecke_app;`);
  poolAufPglite(aktiveAnrufeStoerbar(db));
  return db;
}

async function mandantAnlegen(speicher, { id, nummer }) {
  speicher.load().tenants.push({ id, status: "active", kycLevel: "card", ownerName: "Rückfall Kostendecke" });
  speicher.load().numbers.push({
    id: `num_${id}`,
    tenantId: id,
    e164: nummer,
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_${id}`,
    country: "DE",
    language: "de",
    paymentIntentId: null,
  });
  speicher.save();
  await speicher.drainFlushes();
}

const MANDANTEN = {
  decke: { id: "t_rk_decke", nummer: "+4915799990181" },
  nachlauf: { id: "t_rk_nachlauf", nummer: "+4915799990182" },
  eingang: { id: "t_rk_eingang", nummer: "+4915799990183" },
  fremd: { id: "t_rk_fremd", nummer: "+4915799990184" },
  fremdGemerkt: { id: "t_rk_fremd_gemerkt", nummer: "+4915799990185" },
  warnung: { id: "t_rk_warnung", nummer: "+4915799990186" },
  eigenesEnde: { id: "t_rk_eigenes_ende", nummer: "+4915799990187" },
  suche: { id: "t_rk_suche", nummer: "+4915799990188" },
  posteingang: { id: "t_rk_posteingang", nummer: "+4915799990189" },
  deckeMitAnruf: { id: "t_rk_decke_mit_anruf", nummer: "+4915799990190" },
  deckeOhneAnruf: { id: "t_rk_decke_ohne_anruf", nummer: "+4915799990191" },
};

let store = null;
umgebungSetzen();
const db = await datenbankAnlegen(() => store);
store = await import("../../src/store.js");
await store.oeffneSpeicher();
for (const mandant of Object.values(MANDANTEN)) await mandantAnlegen(store, mandant);
const { macheFruehwarnung } = await import("../../src/routes/intern-anrufe-laufend.js");
after(() => {
  stoerung.aktiveLesen = null;
  stoerung.loslassen();
});

const kennungenImRueckfall = (tenantId) => store.activeCallsFor(tenantId).map((call) => call.id);
const tarifUndSprechzeit = (call) => Object.fromEntries(TARIF_UND_SPRECHZEIT_FELDER.map((feld) => [feld, call[feld] ?? null]));

async function pruefeRueckfallWieZeile(tenantId, callId, erwartet) {
  const eintraege = store.activeCallsFor(tenantId).filter((call) => call.id === callId);
  assert.equal(eintraege.length, 1, `der eigene laufende Anruf ${callId} zählt im Rückfall der Kostendecke genau einmal`);
  assert.deepEqual(tarifUndSprechzeit(eintraege[0]), erwartet, "der Rückfall rechnet mit Richtung, Nummern, Kostenprofil und Sprechzeit wie geschrieben");
}

async function eigenerAngenommenerAnruf(mandant, { direction }) {
  const richtung = direction === "inbound" ? { from: ANRUFER, to: mandant.nummer } : { from: mandant.nummer, to: ZIEL };
  const call = store.createCall({ direction, ...richtung, goal: "Test", tenantId: mandant.id, provider: "telnyx", maxDurationS: HOECHSTDAUER_S });
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  await setzeAbgehobenUm(mandant, call.id, ANGENOMMEN_AM);
  call.answeredAt = ANGENOMMEN_AM;
  return call;
}

async function setzeAbgehobenUm(mandant, callId, abgehobenUm) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [mandant.id]);
    await tx.query("UPDATE call SET answered_at = $2 WHERE id = $1", [callId, abgehobenUm]);
  });
  for (const kopie of store.activeCallsFor(mandant.id)) if (kopie.id === callId) kopie.answeredAt = abgehobenUm;
}

async function geschriebeneFelder(callId) {
  return tarifUndSprechzeit(await store.leseCall(callId));
}

async function fremderAngenommenerAnruf(mandant, id) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [mandant.id]);
    await tx.query(
      `INSERT INTO call (id, tenant_id, stream_token, twilio_sid, direction, status, started_at, answered_at,
         provider, max_duration_s, frist_hoechstdauer_at)
       VALUES ($1, $2, $3, $4, 'inbound', 'active', $5, $5, 'telnyx', $6, now() + interval '1 hour')`,
      [id, mandant.id, `tok_${id}`, `CA_${id}`, ANGENOMMEN_AM, HOECHSTDAUER_S],
    );
  });
}

async function mitStoerung(art, pruefung) {
  stoerung.aktiveLesen = art;
  try {
    return await pruefung();
  } finally {
    stoerung.aktiveLesen = null;
  }
}

test("Rückfall Kostendecke (1): wirft das Lesen der laufenden Anrufe, zählt der Rückfall den eigenen laufenden Anruf mit Tarif- und Sprechzeit-Feldern wie geschrieben", async () => {
  const call = await eigenerAngenommenerAnruf(MANDANTEN.decke, { direction: "outbound" });
  const erwartet = await geschriebeneFelder(call.id);
  assert.equal(erwartet.answeredAt, ANGENOMMEN_AM);
  await mitStoerung("wirft", async () => {
    await assert.rejects(store.activeCallsForSql(MANDANTEN.decke.id));
    await pruefeRueckfallWieZeile(MANDANTEN.decke.id, call.id, erwartet);
  });
  await store.endCallRecord(call.id);
  assert.deepEqual(kennungenImRueckfall(MANDANTEN.decke.id), [], "ein hier beendeter Anruf zählt im Rückfall nicht mehr");
});

test("Rückfall Kostendecke (1): hängt das Lesen der laufenden Anrufe, zählt der Rückfall den eigenen laufenden Anruf wie geschrieben", async () => {
  const call = await eigenerAngenommenerAnruf(MANDANTEN.decke, { direction: "outbound" });
  const erwartet = await geschriebeneFelder(call.id);
  stoerung.anhalten();
  let laufendesLesen;
  try {
    laufendesLesen = await mitStoerung("haengt", async () => {
      const lesen = store.activeCallsForSql(MANDANTEN.decke.id);
      await pruefeRueckfallWieZeile(MANDANTEN.decke.id, call.id, erwartet);
      return { lesen };
    });
  } finally {
    stoerung.loslassen();
  }
  await laufendesLesen.lesen;
  await store.endCallRecord(call.id);
});

test("Rückfall Kostendecke (2): nach dem Nachlauf-Anspruch über beanspruecheInboundElNachlauf und nach markInboundElNachlaufStarted trägt der Rückfall elNachlaufStartedAt, sodass keine Sprechminute darüber hinaus zählt", async () => {
  const beansprucht = await eigenerAngenommenerAnruf(MANDANTEN.nachlauf, { direction: "inbound" });
  const markiert = await eigenerAngenommenerAnruf(MANDANTEN.nachlauf, { direction: "inbound" });
  await store.beanspruecheInboundElNachlauf(beansprucht.id, NACHLAUF_AM);
  await store.markInboundElNachlaufStarted(markiert.id, NACHLAUF_AM);
  const ohneAnspruchsfeld = (felder) => ({ ...felder, elNachlaufStartedAt: NACHLAUF_AM });
  const erwartetBeansprucht = ohneAnspruchsfeld(await geschriebeneFelder(beansprucht.id));
  const erwartetMarkiert = ohneAnspruchsfeld(await geschriebeneFelder(markiert.id));
  await mitStoerung("wirft", async () => {
    await assert.rejects(store.activeCallsForSql(MANDANTEN.nachlauf.id));
    const imRueckfall = store.activeCallsFor(MANDANTEN.nachlauf.id);
    const nachlaufImRueckfall = (id) => imRueckfall.find((call) => call.id === id)?.elNachlaufStartedAt;
    assert.equal(nachlaufImRueckfall(beansprucht.id), NACHLAUF_AM, "nach gewonnenem Nachlauf-Anspruch endet die gezählte Sprechzeit im Rückfall bei elNachlaufStartedAt");
    assert.equal(nachlaufImRueckfall(markiert.id), NACHLAUF_AM, "nach markInboundElNachlaufStarted endet die gezählte Sprechzeit im Rückfall bei elNachlaufStartedAt");
    await pruefeRueckfallWieZeile(MANDANTEN.nachlauf.id, beansprucht.id, erwartetBeansprucht);
    await pruefeRueckfallWieZeile(MANDANTEN.nachlauf.id, markiert.id, erwartetMarkiert);
  });
  await store.endCallRecord(beansprucht.id);
  await store.endCallRecord(markiert.id);
});

test("Rückfall Kostendecke (3): ein eingehender eigener Anruf zählt im Rückfall als eingehend mit seinem Kostenprofil, also mit dem Eingangstarif", async () => {
  const call = await eigenerAngenommenerAnruf(MANDANTEN.eingang, { direction: "inbound" });
  const erwartet = await geschriebeneFelder(call.id);
  assert.equal(erwartet.direction, "inbound");
  await mitStoerung("wirft", async () => {
    await assert.rejects(store.activeCallsForSql(MANDANTEN.eingang.id));
    await pruefeRueckfallWieZeile(MANDANTEN.eingang.id, call.id, erwartet);
  });
  await store.endCallRecord(call.id);
});

test("Rückfall Kostendecke (4): ein nur über leseCall gelesener fremder Anruf zählt nach gelungenem Lesen der laufenden Anrufe nicht als laufender Anruf dieser Instanz", async () => {
  const id = "call_rk_fremd_gelesen";
  await fremderAngenommenerAnruf(MANDANTEN.fremd, id);
  assert.equal((await store.leseCall(id))?.id, id);
  assert.equal((await store.activeCallsForSql(MANDANTEN.fremd.id)).some((call) => call.id === id), true);
  assert.deepEqual(kennungenImRueckfall(MANDANTEN.fremd.id), [], "ein nur gelesener fremder Anruf zählt nach gelungenem Lesen nicht im Rückfall der Kostendecke");
});

test("Rückfall Kostendecke (4): bei laufendem oder gescheitertem letzten Lesen zählt ein fremder laufender Anruf aus dem letzten gelungenen Lesen wie heute", async () => {
  const id = "call_rk_fremd_gemerkt";
  const mandant = MANDANTEN.fremdGemerkt;
  await fremderAngenommenerAnruf(mandant, id);
  assert.equal((await store.activeCallsForSql(mandant.id)).some((call) => call.id === id), true);
  assert.deepEqual(kennungenImRueckfall(mandant.id), []);
  stoerung.anhalten();
  let laufendesLesen;
  try {
    laufendesLesen = await mitStoerung("haengt", async () => {
      const lesen = store.activeCallsForSql(mandant.id);
      assert.deepEqual(kennungenImRueckfall(mandant.id), [id], "während eines laufenden Lesens zählt der zuletzt gelesene fremde Anruf");
      return { lesen };
    });
  } finally {
    stoerung.loslassen();
  }
  await laufendesLesen.lesen;
  assert.deepEqual(kennungenImRueckfall(mandant.id), []);
  await mitStoerung("wirft", async () => {
    await assert.rejects(store.activeCallsForSql(mandant.id));
    assert.deepEqual(kennungenImRueckfall(mandant.id), [id], "nach gescheitertem Lesen zählt der zuletzt gelesene fremde Anruf");
  });
  assert.equal((await store.activeCallsForSql(mandant.id)).some((call) => call.id === id), true);
  assert.deepEqual(kennungenImRueckfall(mandant.id), [], "nach gescheitertem und danach gelungenem Lesen zählt der nur gelesene fremde Anruf nicht mehr im Rückfall");
});

test("Rückfall Kostendecke (4): ist der Stand der Frühwarnung nicht lesbar, meldet sie für einen nur gelesenen fremden Anruf keine Überschreitung der Höchstdauer, für den eigenen schon", async () => {
  const fremd = "call_rk_fremd_warnung";
  await fremderAngenommenerAnruf(MANDANTEN.warnung, fremd);
  assert.equal((await store.leseCall(fremd))?.id, fremd);
  const eigener = await eigenerAngenommenerAnruf(MANDANTEN.warnung, { direction: "outbound" });
  const fruehwarnung = macheFruehwarnung({ store, jetzt: () => Date.parse(FRUEHWARNUNG_UM) });
  const meldung = await mitStoerung("wirft", () => fruehwarnung());
  assert.equal(meldung.anrufeUeberHoechstdauer, 1, "die Frühwarnung zählt im Rückfall nur den eigenen Anruf, nicht den nur gelesenen fremden");
  await store.endCallRecord(eigener.id);
});

test("Rückfall Kostendecke (5): beendet diese Instanz einen eigenen Anruf, zählt ihn der Rückfall nach einem danach gescheiterten Lesen nicht aus dem zuletzt gelesenen Stand", async () => {
  const mandant = MANDANTEN.eigenesEnde;
  const eigener = await eigenerAngenommenerAnruf(mandant, { direction: "outbound" });
  assert.equal((await store.activeCallsForSql(mandant.id)).some((call) => call.id === eigener.id), true);
  await store.endCallRecord(eigener.id);
  await mitStoerung("wirft", async () => {
    await assert.rejects(store.activeCallsForSql(mandant.id));
    assert.deepEqual(kennungenImRueckfall(mandant.id), [], "ein hier beendeter eigener Anruf zählt auch aus dem zuletzt gelesenen Stand nicht mehr");
  });
});

test("Speicher mit Wache-Register: die Suche nach den Anrufen eines Mandanten liefert seinen angelegten Anruf aus der Datenbank", async () => {
  const mandant = MANDANTEN.suche;
  const eigener = await eigenerAngenommenerAnruf(mandant, { direction: "outbound" });
  const gefunden = await store.anrufeDesMandanten(mandant.id);
  assert.deepEqual(gefunden.map((call) => call.id), [eigener.id], "anrufeDesMandanten liefert genau den angelegten Anruf des Mandanten");
  await store.endCallRecord(eigener.id);
});

test("Speicher mit Wache-Register: ein als Posteingangseintrag markierter Anruf wird beim Abrufen des Posteingangs geliefert und als gesehen markiert", async () => {
  const mandant = MANDANTEN.posteingang;
  const eigener = await eigenerAngenommenerAnruf(mandant, { direction: "outbound" });
  await store.endCallRecord(eigener.id);
  await store.markInboxEntry(eigener.id, true);
  const abruf = await store.takeInboxEntries(mandant.id, { limit: 10, includeSeen: false });
  assert.deepEqual(abruf.entries.map((eintrag) => eintrag.call_id), [eigener.id], "der Posteingang liefert genau den markierten Anruf");
  assert.equal(abruf.marked, 1, "der gelieferte Posteingangseintrag ist danach als gesehen markiert");
});

test("Rückfall Kostendecke (6): ist das Lesen der laufenden Anrufe gestört, zählt der eigene laufende Anruf von Mandant X nur bei X, sodass X über der Decke gesperrt bleibt und Y ohne eigenen Anruf nicht gesperrt wird", async () => {
  const mitAnruf = MANDANTEN.deckeMitAnruf;
  const ohneAnruf = MANDANTEN.deckeOhneAnruf;
  for (const mandant of [mitAnruf, ohneAnruf]) store.setTenantBudget(mandant.id, { budgetCents: DECKE_CENT, hardCapCents: DECKE_CENT });
  const call = await eigenerAngenommenerAnruf(mitAnruf, { direction: "inbound" });
  const erwartet = await geschriebeneFelder(call.id);
  const sprechkostenImRueckfall = (mandant) => kennungenImRueckfall(mandant.id).length * GESPRAECHSMINUTEN_BISHER * EINGANGSTARIF_CENT_JE_MINUTE;
  const gesperrt = (mandant) => store.liveBudgetExceeded(mandant.id, sprechkostenImRueckfall(mandant), BUDGET_EINSTELLUNG);
  const pruefeSperren = async (lage) => {
    assert.deepEqual(kennungenImRueckfall(ohneAnruf.id), [], `${lage}: der laufende Anruf von Mandant X zählt im Rückfall nicht bei Mandant Y`);
    await pruefeRueckfallWieZeile(mitAnruf.id, call.id, erwartet);
    assert.equal(gesperrt(ohneAnruf), false, `${lage}: Mandant Y ohne eigenen Anruf wird im Rückfall nicht wegen des Anrufs von X gesperrt`);
    assert.equal(gesperrt(mitAnruf), true, `${lage}: Mandant X mit seinem laufenden Anruf über der Decke bleibt im Rückfall gesperrt`);
  };
  await mitStoerung("wirft", async () => {
    await assert.rejects(store.activeCallsForSql(ohneAnruf.id));
    await assert.rejects(store.activeCallsForSql(mitAnruf.id));
    await pruefeSperren("Lesen gescheitert");
  });
  stoerung.anhalten();
  let laufendesLesen;
  try {
    laufendesLesen = await mitStoerung("haengt", async () => {
      const lesen = [store.activeCallsForSql(ohneAnruf.id), store.activeCallsForSql(mitAnruf.id)];
      await pruefeSperren("Lesen hängt");
      return { lesen };
    });
  } finally {
    stoerung.loslassen();
  }
  await Promise.all(laufendesLesen.lesen);
  await store.endCallRecord(call.id);
});
