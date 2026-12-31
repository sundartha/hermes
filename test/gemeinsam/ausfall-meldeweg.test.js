import test, { afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { meldeBetreiberAlarm, meldeVollBefund, reportSystematicOutage, runOutageRecoverySweep } from "../../src/anrufe/eingang.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { ausfallSpeicher, liestAnrufe } from "./ausfall-speicher.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";

const FENSTER_MS = 3600000;
const EINGANG_URL = "https://eingang.example.test/geheimer-eingang-q7x9";
const echtesFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = echtesFetch;
});
const CONFIG = Object.freeze({
  billing: {
    outageAlertWindowMs: FENSTER_MS,
    outageAlertMinFailures: 3,
    outageAlertMinAttempts: 20,
    outageAlertFailSharePercent: 20,
    outageAlertDebounceMs: 21600000,
    outageAlertRetryMs: 900000,
    platformAlertSmsTo: "+12025550143",
    betterstackAlertUrl: EINGANG_URL,
  },
  mail: { platformAlertMailTo: "ops@example.test" },
});
const CONFIG_KEIN_EINGANG = Object.freeze({
  billing: { ...CONFIG.billing, betterstackAlertUrl: "" },
  mail: CONFIG.mail,
});
const BUCKET = "not-placed:invite-403";
const NOW_ISO = "2026-08-27T16:45:00Z";

function makeStore({ calls = [], outageAlerts = [] } = {}) {
  return ausfallSpeicher({ calls, outageAlerts });
}

function callRow({ id, tenantId, endedAt, failureReason = `${BUCKET}-D51`, answeredAt = null }) {
  return {
    id, tenantId, direction: "outbound", endedAt, answeredAt, failureReason,
    to: "+12025550199",
  };
}

function alarmCalls() {
  return [
    callRow({ id: "call_a", tenantId: "t_user_01ABC", endedAt: "2026-08-27T16:43:00Z" }),
    callRow({ id: "call_b", tenantId: "t_user_01ABC", endedAt: "2026-08-27T16:44:00Z" }),
    callRow({ id: "call_c", tenantId: "t_user_01ABC", endedAt: "2026-08-27T16:45:00Z" }),
  ];
}

function offeneMarke(code = BUCKET) {
  return [{
    id: "otg_1", code, firstSeenAt: "2026-08-27T16:00:00Z", lastSeenAt: "2026-08-27T16:00:00Z",
    lastAttemptAt: null, reportedAt: null, deliveredChannels: null, closedAt: null,
  }];
}

function makeSpies({ eingang = "annehmen", vorVersand = async () => {} } = {}) {
  const vorfaelle = [];
  const auditCalls = [];
  const audit = (action, req, detail) => { auditCalls.push({ action, detail }); };
  let versuche = 0;
  globalThis.fetch = async (adresse, anfrage) => {
    await vorVersand(versuche);
    versuche += 1;
    if (eingang === "wirft") throw new TypeError("fetch failed");
    const koerper = JSON.parse(anfrage.body);
    vorfaelle.push({ adresse, id: koerper.incident.id, status: koerper.incident.status, text: koerper.text });
    return new Response(null, { status: eingang === "lehnt-ab" ? 500 : 200 });
  };
  return { vorfaelle, auditCalls, audit, versuche: () => versuche };
}

const melde = ({ store, spies, call = alarmCalls()[2], config = CONFIG }) => reportSystematicOutage({ store, config, call, audit: spies.audit });

const gemeldet = {};

before(async () => {
  const zeilen = [];
  const { warn, error } = console;
  console.warn = (...teile) => zeilen.push(teile.map(String).join(" "));
  console.error = console.warn;
  try {
    gemeldet.spies = makeSpies();
    const { store, marken } = await makeStore({ calls: alarmCalls(), outageAlerts: offeneMarke() });
    await melde({ store, spies: gemeldet.spies });
    gemeldet.marken = await marken();
  } finally {
    Object.assign(console, { warn, error });
    globalThis.fetch = echtesFetch;
  }
  gemeldet.protokoll = zeilen.join("\n") + JSON.stringify(gemeldet.spies.auditCalls);
});

test("Scheitern drei Anrufe aus demselben Grund, bekommt der Betreiber genau einen Vorfall an seine Better-Stack-Adresse, und die Störung gilt als gemeldet", () => {
  assert.deepEqual(
    gemeldet.spies.vorfaelle.map(({ adresse, id, status }) => ({ adresse, id, status })),
    [{ adresse: EINGANG_URL, id: BUCKET, status: "alert" }],
  );
  const [marker] = gemeldet.marken;
  assert.equal(marker.deliveredChannels, "better-stack");
  assert.ok(marker.reportedAt, "die Störung gilt als gemeldet");
});

test("Das Protokoll einer Ausfallmeldung nennt weder Mailadresse noch SMS-Nummer noch die geheime Better-Stack-Adresse", () => {
  assert.ok(gemeldet.protokoll.includes(BUCKET), `das Protokoll der Meldung wurde mitgelesen: ${gemeldet.protokoll}`);
  for (const geheim of [CONFIG.mail.platformAlertMailTo, CONFIG.billing.platformAlertSmsTo, new URL(EINGANG_URL).host, "geheimer-eingang-q7x9"]) {
    assert.ok(!gemeldet.protokoll.includes(geheim), `${geheim} steht im Protokoll: ${gemeldet.protokoll}`);
  }
});

test("Der Text der Ausfallmeldung nennt Zahlen, aber keine Rufnummer, keinen Kunden, keinen Anruf und keinen Rohtext des Anbieters", () => {
  const [{ text }] = gemeldet.spies.vorfaelle;
  for (const persoenlich of [/\+?\d{7,}/, /t_user_/, /call_/, /D51/]) assert.doesNotMatch(text, persoenlich);
  for (const angabe of ["klasse=", "fehler=", "versuche=", "tenants=", "fenster_min="]) assert.ok(text.includes(angabe), `${angabe} fehlt: ${text}`);
});

for (const { fall, eingang } of [
  { fall: "lehnt mit 500 ab", eingang: "lehnt-ab" },
  { fall: "ist nicht erreichbar", eingang: "wirft" },
]) {
  test(`Better Stack ${fall}: Der Melder bricht nicht ab, die Störung gilt nicht als gemeldet, der Versuch ist vermerkt`, async () => {
    const spies = makeSpies({ eingang });
    const { store, marken } = await makeStore({ calls: alarmCalls(), outageAlerts: offeneMarke() });
    await melde({ store, spies });
    const [marker] = await marken();
    assert.equal(marker.reportedAt, null, "nicht als gemeldet vermerkt");
    assert.equal(marker.lastAttemptAt, "2026-08-27T16:45:00.000Z", "der Versuch steht mit seinem Zeitpunkt an der Störung");
  });
}

test("Ohne eingetragene Better-Stack-Adresse geht nichts hinaus, und die Störung gilt nicht als gemeldet", async () => {
  const spies = makeSpies();
  const { store, marken } = await makeStore({ calls: alarmCalls(), outageAlerts: offeneMarke() });
  await melde({ store, spies, config: CONFIG_KEIN_EINGANG });
  assert.equal(spies.versuche(), 0);
  const [marker] = await marken();
  assert.equal(marker.reportedAt, null, "nichts zugestellt, also nichts als gemeldet vermerkt");
});

test("Ein einzelner gescheiterter Anruf wird festgehalten, aber nicht gemeldet", async () => {
  const spies = makeSpies();
  const call = callRow({ id: "call_first", tenantId: "t_user_01ABC", endedAt: NOW_ISO });
  const { store } = await makeStore({ calls: [call] });
  await melde({ store, spies, call });
  assert.equal(spies.vorfaelle.length, 0);
  assert.deepEqual(spies.auditCalls.map(({ action }) => action), ["outage_detected"]);
});

const ERFOLGREICHER_ANRUF = callRow({
  id: "call_ok", tenantId: "t_user_01ABC", endedAt: "2026-08-27T16:44:00Z",
  answeredAt: "2026-08-27T16:43:50Z", failureReason: null,
});

const raeumeAuf = ({ store, spies, config = CONFIG }) => runOutageRecoverySweep({ store, config, audit: spies.audit, nowMs: Date.parse(NOW_ISO) });

test("Gelingt wieder ein Anruf, schließt der Aufräumlauf die Störung ohne neue Meldung", async () => {
  const spies = makeSpies();
  const { store, marken } = await makeStore({ calls: [ERFOLGREICHER_ANRUF], outageAlerts: offeneMarke() });
  await raeumeAuf({ store, spies });
  assert.equal(spies.vorfaelle.length, 0);
  assert.deepEqual(spies.auditCalls.map(({ action }) => action), ["outage_recovered"]);
  const [marker] = await marken();
  assert.ok(marker.closedAt, "die Störung ist geschlossen");
});

test("Ist der Ausfall-Wächter abgeschaltet (Fenster 0), schließt der Aufräumlauf keine Störung", async () => {
  const spies = makeSpies();
  const { store, marken } = await makeStore({ calls: [ERFOLGREICHER_ANRUF], outageAlerts: offeneMarke() });
  await raeumeAuf({ store, spies, config: { ...CONFIG, billing: { ...CONFIG.billing, outageAlertWindowMs: 0 } } });
  assert.deepEqual(spies.auditCalls, []);
  const [marker] = await marken();
  assert.equal(marker.closedAt, null, "die Störung bleibt offen");
});

test("Ist der Angerufene nicht erreichbar, ist das keine Störung: nichts wird festgehalten, nichts gemeldet", async () => {
  const spies = makeSpies();
  const call = callRow({ id: "call_ur", tenantId: "t_user_01ABC", endedAt: NOW_ISO, failureReason: "unreachable:invite-404-D11" });
  const { store } = await makeStore({ calls: [call] });
  await melde({ store, spies, call });
  assert.deepEqual(spies.auditCalls, []);
  assert.equal(spies.vorfaelle.length, 0);
});

const CONFIG_BEIDE_RICHTUNGEN = Object.freeze({
  billing: {
    ...CONFIG.billing,
    inboundOutageAlertWindowMs: 21600000,
    inboundOutageAlertMinFailures: 2,
    inboundOutageAlertMinAttempts: 20,
    inboundOutageAlertFailSharePercent: 10,
  },
  mail: CONFIG.mail,
});

function uebergabeGescheitert({ id, tenantId, endedAt }) {
  return {
    id, tenantId, endedAt, direction: "inbound", costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
    answeredAt: "2026-08-27T16:40:00Z", elFallbackAt: "2026-08-27T16:41:00Z", failureReason: "el_uebergabe_gescheitert",
  };
}

async function speicherDerErstWeitermachtWennAlleGelesenHaben({ calls, anzahl }) {
  const alleFertig = Promise.withResolvers();
  let zaehlt = false;
  let gelesen = 0;
  const umRunner = (runner) => ({
    withClient: async (arbeit) => {
      let anrufe = false;
      const ergebnis = await runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, werte) => {
            anrufe ||= zaehlt && liestAnrufe(text);
            return client.query(text, werte);
          },
        }),
      );
      if (!anrufe) return ergebnis;
      gelesen += 1;
      if (gelesen === anzahl) alleFertig.resolve();
      await alleFertig.promise;
      return ergebnis;
    },
  });
  const { store } = await ausfallSpeicher({ calls, umRunner });
  zaehlt = true;
  return { store, gelesen: () => gelesen };
}

for (const { name, anruf, anzahl, erwartet } of [
  { name: "3 ausgehende: genau eine Meldung", anruf: callRow, anzahl: 3, erwartet: [BUCKET] },
  { name: "2 eingehende: genau eine Meldung", anruf: uebergabeGescheitert, anzahl: 2, erwartet: ["inbound-el:uebergabe"] },
  { name: "2 ausgehende, unter der Schwelle: keine Meldung", anruf: callRow, anzahl: 2, erwartet: [] },
  { name: "1 eingehender, unter der Schwelle: keine Meldung", anruf: uebergabeGescheitert, anzahl: 1, erwartet: [] },
]) {
  test(`Gleichzeitig gescheiterte Anrufe, alle gelesen bevor ein Marker steht - ${name}`, async () => {
    const spies = makeSpies();
    const calls = Array.from({ length: anzahl }, (_, i) =>
      anruf({ id: `call_gleich_${i}`, tenantId: "t_user_01ABC", endedAt: `2026-08-27T16:45:00.00${i}Z` }),
    );
    const { store, gelesen } = await speicherDerErstWeitermachtWennAlleGelesenHaben({ calls, anzahl });
    await Promise.all(calls.map((call) =>
      reportSystematicOutage({ store, config: CONFIG_BEIDE_RICHTUNGEN, call, audit: spies.audit }),
    ));
    assert.equal(gelesen(), anzahl, "jeder Melder hat die Anrufe gelesen, bevor einer urteilt");
    assert.deepEqual(spies.vorfaelle.map(({ id }) => id), erwartet);
    assert.ok(spies.auditCalls.length > 0, "der Melder hat die Anrufe beurteilt");
  });
}

const VOLL_BEFUND = Object.freeze({
  bucket: "price-drift:test",
  aktion: "price_drift",
  zeile: "Hermes Betriebsmeldung\nKatalogpreis weicht ab",
});
const VOLL_BEFUND_JETZT_MS = Date.parse(NOW_ISO);

function meldeVoll({ store, spies }) {
  return meldeVollBefund({
    store, config: CONFIG, audit: spies.audit, ...VOLL_BEFUND, nowMs: VOLL_BEFUND_JETZT_MS,
  });
}

function bekannterMarker({ code = VOLL_BEFUND.bucket, lastAttemptAt, reportedAt = null }) {
  return {
    id: `otg_${code}`, code, firstSeenAt: "2026-08-27T01:00:00Z", lastSeenAt: lastAttemptAt,
    lastAttemptAt, reportedAt, deliveredChannels: reportedAt ? "better-stack" : null, closedAt: null,
  };
}

test("Zwei gleichzeitige Befunde zur selben Sache ergeben genau eine Meldung, der zweite bleibt eine Notiz", async () => {
  const spies = makeSpies();
  const { store, marken } = await makeStore();
  await Promise.all([meldeVoll({ store, spies }), meldeVoll({ store, spies })]);
  assert.equal(spies.vorfaelle.length, 1, "genau ein Vorfall");
  assert.deepEqual(spies.auditCalls.map(({ action }) => action).sort(), ["price_drift", "price_drift_entprellt"]);
  const [marker] = await marken();
  assert.ok(marker.reportedAt, "zugestellt und als gemeldet vermerkt");
});

test("Liegt die letzte Meldung länger als die Ruhezeit zurück, ergeben zwei gleichzeitige Befunde genau eine neue Meldung", async () => {
  const spies = makeSpies();
  const alt = "2026-08-27T08:00:00Z";
  const { store } = await makeStore({ outageAlerts: [bekannterMarker({ lastAttemptAt: alt, reportedAt: alt })] });
  await Promise.all([meldeVoll({ store, spies }), meldeVoll({ store, spies })]);
  assert.equal(spies.vorfaelle.length, 1);
});

test("Innerhalb der Ruhezeit nach einer Meldung bleibt ein neuer Befund eine Notiz ohne Versand", async () => {
  const spies = makeSpies();
  const zuletzt = "2026-08-27T15:00:00Z";
  const { store } = await makeStore({ outageAlerts: [bekannterMarker({ lastAttemptAt: zuletzt, reportedAt: zuletzt })] });
  await meldeVoll({ store, spies });
  assert.equal(spies.vorfaelle.length, 0);
  assert.deepEqual(spies.auditCalls.map(({ action }) => action), ["price_drift_entprellt"]);
});

test("Ohne reservierten Sendeplatz geht nichts hinaus: Ein anderer Befund zur selben Zeit und ein älterer Versuch zum selben Befund reservieren ihn nicht", async () => {
  const spies = makeSpies();
  const { store } = await makeStore({
    outageAlerts: [
      bekannterMarker({ code: "price-drift:anderer", lastAttemptAt: "2026-08-27T16:45:00.000Z" }),
      bekannterMarker({ lastAttemptAt: "2026-08-27T16:00:00.000Z" }),
    ],
  });
  await assert.rejects(
    meldeBetreiberAlarm({ store, config: CONFIG, audit: spies.audit, ...VOLL_BEFUND, nowMs: VOLL_BEFUND_JETZT_MS }),
    /nicht reserviert/,
  );
  assert.equal(spies.versuche(), 0, "kein Vorfall");
  assert.deepEqual(spies.auditCalls, []);
});

for (const { fall, lastAttemptAt, meldungen } of [
  { fall: "genau 15 Minuten her: der Befund wird wieder gemeldet", lastAttemptAt: "2026-08-27T16:30:00.000Z", meldungen: 1 },
  { fall: "eine Millisekunde weniger her: der Befund wird nicht gemeldet", lastAttemptAt: "2026-08-27T16:30:00.001Z", meldungen: 0 },
]) {
  test(`Letzter Versuch ${fall}`, async () => {
    const spies = makeSpies();
    const { store } = await makeStore({ outageAlerts: [bekannterMarker({ lastAttemptAt, reportedAt: "2026-08-27T08:00:00Z" })] });
    await meldeVoll({ store, spies });
    assert.equal(spies.vorfaelle.length, meldungen);
  });
}

test("Schlägt die Zustellung fehl, wiederholt der nächste Befund sie nicht sofort, und nichts gilt als gemeldet", async () => {
  const spies = makeSpies({ eingang: "lehnt-ab" });
  const { store, marken } = await makeStore();
  await meldeVoll({ store, spies });
  await meldeVoll({ store, spies });
  assert.equal(spies.versuche(), 1, "nur der erste Befund wurde verschickt");
  const [marker] = await marken();
  assert.equal(marker.reportedAt, null, "nicht als gemeldet vermerkt");
  assert.ok(marker.lastAttemptAt, "Versuch vermerkt");
});

test("Der Sendeplatz ist gespeichert, bevor die erste Meldung hinausgeht", async () => {
  const { store, marken } = await makeStore();
  const beimVersand = [];
  const spies = makeSpies({
    vorVersand: async (versucheDavor) => {
      const [marke] = await marken();
      beimVersand.push({ versucheDavor, reserviert: Boolean(marke?.lastAttemptAt) });
    },
  });
  await meldeVoll({ store, spies });
  assert.deepEqual(beimVersand, [{ versucheDavor: 0, reserviert: true }]);
});

const KAPAZITAET = "at-capacity:invite-403";

test("Drei Anrufe, die an ausgelasteten Leitungen scheitern, werden gemeldet wie andere gescheiterte Anrufe", async () => {
  const spies = makeSpies();
  const calls = alarmCalls().map((anruf) => ({ ...anruf, failureReason: `${KAPAZITAET}-D51` }));
  const { store, marken } = await makeStore({ calls, outageAlerts: offeneMarke(KAPAZITAET) });
  await melde({ store, spies, call: calls[2] });
  assert.deepEqual(spies.vorfaelle.map(({ id }) => id), [KAPAZITAET]);
  const [marker] = await marken();
  assert.ok(marker.reportedAt);
});

test("Gelingt wieder ein Anruf, schließt der Aufräumlauf auch eine Störung wegen ausgelasteter Leitungen", async () => {
  const spies = makeSpies();
  const { store, marken } = await makeStore({ calls: [ERFOLGREICHER_ANRUF], outageAlerts: offeneMarke(KAPAZITAET) });
  await raeumeAuf({ store, spies });
  const [marker] = await marken();
  assert.ok(marker.closedAt);
  assert.equal(spies.auditCalls[0].action, "outage_recovered");
});

test("Lässt sich eine Störung nicht speichern, geht nichts hinaus und der Melder bricht nicht ab; danach wird sie genau einmal gemeldet", async (t) => {
  const spies = makeSpies();
  const { store, db } = await makeStore({ calls: alarmCalls(), outageAlerts: offeneMarke() });
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "outage_alert", bei: "UPDATE" });
  await melde({ store, spies });
  assert.equal(spies.versuche(), 0, "ohne gespeicherte Störung geht nichts hinaus");

  await stoerung.beheben();
  await melde({ store, spies });
  assert.equal(spies.vorfaelle.length, 1, "danach wird dieselbe Störung gemeldet");
});

test("Gelingt wieder ein Anruf, schließt schon das nächste Anrufende die Störung", async () => {
  const spies = makeSpies();
  const { store, marken } = await makeStore({ calls: [ERFOLGREICHER_ANRUF], outageAlerts: offeneMarke() });
  await melde({ store, spies, call: callRow({ id: "call_ende", tenantId: "t_user_01ABC", endedAt: NOW_ISO }) });
  assert.deepEqual(spies.auditCalls.map(({ action }) => action), ["outage_recovered"]);
  const [marker] = await marken();
  assert.ok(marker.closedAt, "die Störung ist geschlossen");
});
