import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const WENIGE_KUNDEN = 10;
const VIELE_KUNDEN = 200;
const ABSENDER = "+4930555000418";
const ZIEL = "+4915112349418";
const KONVERSATION = "conv_schluessel_speicher_gebunden";
const NEUE_KONVERSATION = "conv_schluessel_speicher_neu";
const ANDERE_KONVERSATION = "conv_schluessel_speicher_andere";
const NEUE_MIGRATION = "0054_anruf_schluessel_suche";
const BEENDET = "2026-01-01T09:05:00.000Z";

const kundeNr = (nr) => `t_schluessel_speicher_${String(nr).padStart(3, "0")}`;
const ANRUF_KUNDE = kundeNr(7);
const ANDERER_KUNDE = kundeNr(3);

async function mitschneidendeInstanz(runner) {
  const mitschnitt = [];
  const mitschneidend = {
    withClient: (fn) =>
      runner.withClient((client) =>
        fn({
          query: (text, werte) => {
            mitschnitt.push({ text, werte: werte ?? [] });
            return client.query(text, werte);
          },
          exec: (sql) => client.exec(sql),
        }),
      ),
  };
  const store = makePgStore(mitschneidend);
  await store.init();
  mitschnitt.length = 0;
  return { store, mitschnitt };
}

async function legeAnrufAn(store, ueber = {}, kunde = ANRUF_KUNDE) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: kunde, provider: "telnyx" });
  Object.assign(call, ueber);
  await store.persistCall(call.id);
  return call;
}

const gebundenerAnruf = () => ({ elevenlabsConversationId: KONVERSATION });

const NULLZEICHEN = "\u0000";
const KONVERSATIONEN = ["el_konversation"];
const NUMMERN = ["nummer_von", "nummer_an"];
const ALLE_ARTEN = [...KONVERSATIONEN, ...NUMMERN, "stream_token"];
const ohneNebentabelle = (db, arten) => db.query("DELETE FROM anruf_schluessel WHERE art = ANY($1)", [arten]);

const UNBENUTZTE_NUMMER = "+4930555000498";
const UNBEKANNTER_ANRUF = "call_schluessel_speicher_unbekannt";

async function umgebungOhneSuperuser(anzahlKunden) {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  await makePgStore(runner).init();
  for (let nr = 0; nr < anzahlKunden; nr += 1) {
    await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [kundeNr(nr)]);
    await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [kundeNr(nr)]);
  }
  const anleger = makePgStore(runner);
  await anleger.init();
  return { anleger, runner, db };
}

async function speicherAbfragenBei(anzahlKunden, { anlegen, geleert }, lauf) {
  const { anleger, runner, db } = await umgebungOhneSuperuser(anzahlKunden);
  const call = await anlegen(anleger, kundeNr(anzahlKunden - 1));
  await ohneNebentabelle(db, geleert);
  const { store, mitschnitt } = await mitschneidendeInstanz(runner);
  await lauf(store, call);
  await store.schreibvorgaengeAbwarten();
  return mitschnitt.length;
}

async function gleichVieleAbfragen({ geleert = [] }, lauf) {
  const anlegen = (anleger, letzterKunde) => legeAnrufAn(anleger, gebundenerAnruf(), letzterKunde);
  const bei10 = await speicherAbfragenBei(WENIGE_KUNDEN, { anlegen, geleert }, (store, call) => lauf(store, call, WENIGE_KUNDEN));
  const bei200 = await speicherAbfragenBei(VIELE_KUNDEN, { anlegen, geleert }, (store, call) => lauf(store, call, VIELE_KUNDEN));
  assert.equal(bei200, bei10, "die Zahl der Abfragen haengt nicht von der Zahl der Kunden ab");
}

async function beendeAnruf(store, call) {
  await store.endCallRecord(call.id);
}

const LOKALER_KONTEXT = /set_config\(\s*'app\.current_tenant'\s*,\s*[^,]+,\s*true\s*\)/i;

function kontextVerstoesse(mitschnitt) {
  const verstoesse = [];
  let inTransaktion = false;
  for (const { text, werte } of mitschnitt) {
    const befehl = text.trim().toUpperCase();
    if (befehl.startsWith("BEGIN")) inTransaktion = true;
    else if (befehl.startsWith("COMMIT") || befehl.startsWith("ROLLBACK")) inTransaktion = false;
    else if (text.includes("app.current_tenant") && text.includes("set_config")) {
      if (!LOKALER_KONTEXT.test(text) || !inTransaktion) verstoesse.push({ text, werte, inTransaktion });
    }
  }
  return verstoesse;
}

async function kontextAufVerbindung(db) {
  const { rows } = await db.query(`SELECT current_setting('app.current_tenant', true) AS kontext`);
  return rows[0].kontext;
}

test("Wiederanbinden: eine zweite Instanz findet den laufenden Anruf ueber seine ID bei 10 und bei 200 Kunden mit gleich vielen Datenbankabfragen", async () => {
  await gleichVieleAbfragen(
    { geleert: ALLE_ARTEN },
    async (store, call, kunden) => {
      const angebunden = await store.attachActiveCall(call.id);
      assert.equal(angebunden?.id, call.id, `${kunden} Kunden`);
      assert.equal(angebunden.status, "active", `${kunden} Kunden`);
    },
  );
});

test("Wiederanbinden: fuer einen beendeten oder unbekannten Anruf kommt null", async () => {
  const { anleger, runner } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  const beendet = await legeAnrufAn(anleger, { ...gebundenerAnruf(), status: "completed", endedAt: BEENDET });
  const { store } = await mitschneidendeInstanz(runner);
  assert.equal(await store.attachActiveCall(beendet.id), null);
  assert.equal(await store.attachActiveCall(UNBEKANNTER_ANRUF), null);
});

test("Doppelte Konversationskennung: die Pruefung braucht bei 10 und bei 200 Kunden gleich viele Datenbankabfragen", async () => {
  await gleichVieleAbfragen(
    { geleert: KONVERSATIONEN },
    async (store, _call, kunden) => {
      assert.equal(await store.anderesAnrufMitKonversation(UNBEKANNTER_ANRUF, KONVERSATION), true, `${kunden} Kunden`);
    },
  );
});

test("Doppelte Konversationskennung: wahr fuer die Kennung eines anderen Anrufs, auch eines beendeten oder eines anderen Kunden, falsch fuer den eigenen Anruf, eine freie Kennung und eine mit Nullzeichen", async () => {
  const { anleger, runner, db } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  const gebunden = await legeAnrufAn(anleger, gebundenerAnruf());
  await legeAnrufAn(anleger, { status: "completed", endedAt: BEENDET, elevenlabsConversationId: ANDERE_KONVERSATION });
  const beimAnderenKunden = await legeAnrufAn(anleger, {}, ANDERER_KUNDE);
  await ohneNebentabelle(db, KONVERSATIONEN);
  const { store } = await mitschneidendeInstanz(runner);
  assert.equal(await store.anderesAnrufMitKonversation(UNBEKANNTER_ANRUF, KONVERSATION), true, "anderer laufender Anruf");
  assert.equal(await store.anderesAnrufMitKonversation(gebunden.id, ANDERE_KONVERSATION), true, "anderer beendeter Anruf");
  assert.equal(await store.anderesAnrufMitKonversation(beimAnderenKunden.id, KONVERSATION), true, "Anruf eines anderen Kunden");
  assert.equal(await store.anderesAnrufMitKonversation(gebunden.id, KONVERSATION), false, "eigener Anruf");
  assert.equal(await store.anderesAnrufMitKonversation(gebunden.id, NEUE_KONVERSATION), false, "freie Kennung");
  assert.equal(await store.anderesAnrufMitKonversation(UNBEKANNTER_ANRUF, `${KONVERSATION}${NULLZEICHEN}`), false, "Kennung mit Nullzeichen");
});

test("Nummer im Anruf: die Pruefung braucht bei 10 und bei 200 Kunden gleich viele Datenbankabfragen", async () => {
  await gleichVieleAbfragen(
    { geleert: NUMMERN },
    async (store, _call, kunden) => {
      assert.equal(await store.numberHasActiveCall(ZIEL), true, `${kunden} Kunden`);
    },
  );
});

test("Nummer im Anruf: wahr fuer Absender und Ziel eines laufenden Anrufs, falsch nach dessen Ende, fuer eine unbenutzte Nummer und eine mit Nullzeichen", async () => {
  const { anleger, runner, db } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  const call = await legeAnrufAn(anleger, gebundenerAnruf());
  await ohneNebentabelle(db, NUMMERN);
  const { store } = await mitschneidendeInstanz(runner);
  assert.equal(await store.numberHasActiveCall(ABSENDER), true, "Absender");
  assert.equal(await store.numberHasActiveCall(ZIEL), true, "Ziel");
  assert.equal(await store.numberHasActiveCall(UNBENUTZTE_NUMMER), false, "unbenutzte Nummer");
  assert.equal(await store.numberHasActiveCall(`${ZIEL}${NULLZEICHEN}`), false, "Nummer mit Nullzeichen");
  await beendeAnruf(anleger, call);
  assert.equal(await store.numberHasActiveCall(ABSENDER), false, "Absender nach dem Ende");
  assert.equal(await store.numberHasActiveCall(ZIEL), false, "Ziel nach dem Ende");
});

test("Bestand: ein Anruf, der vor der neuen Migration angelegt wurde, wird danach ueber seine ID, seine Nummern und seine Konversationskennung gefunden", async () => {
  const { anleger, runner, db } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  const call = await legeAnrufAn(anleger, gebundenerAnruf());
  await db.query(`DELETE FROM anruf_schluessel WHERE call_id = $1`, [call.id]);
  await db.query(`DELETE FROM schema_migrations WHERE name = $1`, [NEUE_MIGRATION]);
  await anleger.init();
  const { store } = await mitschneidendeInstanz(runner);
  assert.equal((await store.attachActiveCall(call.id))?.id, call.id, "Anruf-ID");
  assert.equal(await store.numberHasActiveCall(ABSENDER), true, "Absender");
  assert.equal(await store.numberHasActiveCall(ZIEL), true, "Ziel");
  assert.equal(await store.anderesAnrufMitKonversation(UNBEKANNTER_ANRUF, KONVERSATION), true, "Konversationskennung");
});

test("Ist die Suche nach dem Anruf nicht lesbar, wirft das Wiederanbinden auch fuer einen unbekannten Anruf, nie null", async (t) => {
  t.mock.method(console, "error", () => {});
  const { anleger, runner, db } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  const call = await legeAnrufAn(anleger, gebundenerAnruf());
  const { store } = await mitschneidendeInstanz(runner);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  for (const id of [call.id, UNBEKANNTER_ANRUF]) await assert.rejects(store.attachActiveCall(id), { message: stoerung.meldung }, id);
  await stoerung.beheben();
});

test("Ist die Suche nach Anrufen nicht lesbar, werfen Doppelpruefung und Nummernpruefung auch fuer freie Kennungen und unbenutzte Nummern, nie falsch", async (t) => {
  t.mock.method(console, "error", () => {});
  const { anleger, runner, db } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  await legeAnrufAn(anleger, gebundenerAnruf());
  const { store } = await mitschneidendeInstanz(runner);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  const gestoert = { message: stoerung.meldung };
  for (const kennung of [KONVERSATION, NEUE_KONVERSATION]) {
    await assert.rejects(store.anderesAnrufMitKonversation(UNBEKANNTER_ANRUF, kennung), gestoert, kennung);
  }
  for (const nummer of [ZIEL, UNBENUTZTE_NUMMER]) await assert.rejects(store.numberHasActiveCall(nummer), gestoert, nummer);
  await stoerung.beheben();
});

test("Kundenkontext: Nummernpruefung, Doppelpruefung, Anrufe des Mandanten und Wiederanbinden setzen den Kontext nur innerhalb einer Transaktion und lassen die Verbindung ohne Kontext zurueck", async () => {
  const { anleger, runner, db } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  const call = await legeAnrufAn(anleger, gebundenerAnruf());
  const { store, mitschnitt } = await mitschneidendeInstanz(runner);
  await db.query(`SELECT set_config('app.current_tenant', '', false)`);
  assert.equal(await store.numberHasActiveCall(ZIEL), true);
  assert.equal(await store.anderesAnrufMitKonversation(UNBEKANNTER_ANRUF, KONVERSATION), true);
  assert.deepEqual((await store.exportTenantDataGelesen(ANRUF_KUNDE)).calls.map((anruf) => anruf.id), [call.id]);
  assert.equal((await store.attachActiveCall(call.id))?.id, call.id);
  assert.equal(await kontextAufVerbindung(db), "");
  assert.deepEqual(kontextVerstoesse(mitschnitt), []);
});

test("Wiederanbinden: den laufenden Anruf eines Kunden, der erst nach ihrem Start entstanden ist, uebernimmt und bewacht eine Instanz", async () => {
  const { runner, db } = await umgebungOhneSuperuser(WENIGE_KUNDEN);
  const { store } = await mitschneidendeInstanz(runner);
  const spaeterKunde = kundeNr(WENIGE_KUNDEN);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [spaeterKunde]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [spaeterKunde]);
  const anleger = makePgStore(runner);
  await anleger.init();
  const call = await legeAnrufAn(anleger, gebundenerAnruf(), spaeterKunde);
  assert.equal(store.anrufHierBewacht(call.id), false, "Ausgangslage: die Instanz bewacht den Anruf noch nicht");
  assert.equal((await store.attachActiveCall(call.id))?.id, call.id);
  assert.equal(store.anrufHierBewacht(call.id), true);
});
