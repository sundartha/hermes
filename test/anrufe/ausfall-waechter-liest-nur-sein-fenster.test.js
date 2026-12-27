import assert from "node:assert/strict";
import { test } from "node:test";

import { reportSystematicOutage, runOutageRecoverySweep } from "../../src/anrufe/eingang.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { anrufLesungenBeobachten, ausfallSpeicher } from "../gemeinsam/ausfall-speicher.js";
import { EINGANG_URL, fangeVorfaelle } from "../gemeinsam/vorfall-fang.js";
import { makePgTestStore } from "../pg-helpers.js";

const STUNDE_MS = 3_600_000;
const AUSGEHEND_FENSTER_MS = STUNDE_MS;
const EINGEHEND_FENSTER_MS = 6 * STUNDE_MS;
const JETZT_MS = Date.parse("2026-09-17T12:00:00.000Z");
const AUSGEHEND = "not-placed:invite-403";
const EINGEHEND = "inbound-el:uebergabe";
const CONFIG = Object.freeze({
  billing: Object.freeze({
    outageAlertWindowMs: AUSGEHEND_FENSTER_MS,
    outageAlertMinFailures: 3,
    outageAlertMinAttempts: 20,
    outageAlertFailSharePercent: 20,
    outageAlertDebounceMs: 6 * STUNDE_MS,
    outageAlertRetryMs: STUNDE_MS / 4,
    inboundOutageAlertWindowMs: EINGEHEND_FENSTER_MS,
    inboundOutageAlertMinFailures: 2,
    inboundOutageAlertMinAttempts: 20,
    inboundOutageAlertFailSharePercent: 10,
    betterstackAlertUrl: EINGANG_URL,
  }),
});
const AUSGEWERTETE_SPALTEN = Object.freeze([
  "answered_at", "cost_profile", "direction", "el_fallback_at", "elevenlabs_conversation_id", "ended_at", "failure_reason", "tenant_id",
]);

const um = (abstandMs) => new Date(JETZT_MS + abstandMs).toISOString();
const alsSpalte = (feld) => feld.replace(/[A-Z]/g, (gross) => `_${gross.toLowerCase()}`);

function anruf(felder, abstandMs, tenantId = "t_eins") {
  return { id: `call_${tenantId}_${abstandMs}`, tenantId, startedAt: um(abstandMs), endedAt: um(abstandMs), ...felder };
}

const KLASSEN = [
  {
    name: "ausgehend",
    code: AUSGEHEND,
    fensterMs: AUSGEHEND_FENSTER_MS,
    schwelle: CONFIG.billing.outageAlertMinFailures,
    gescheitert: (abstandMs, tenantId) => anruf({ direction: "outbound", failureReason: `${AUSGEHEND}-D51` }, abstandMs, tenantId),
    erfolgreich: (abstandMs, tenantId) => anruf({ direction: "outbound", answeredAt: um(abstandMs) }, abstandMs, tenantId),
  },
  {
    name: "eingehend",
    code: EINGEHEND,
    fensterMs: EINGEHEND_FENSTER_MS,
    schwelle: CONFIG.billing.inboundOutageAlertMinFailures,
    gescheitert: (abstandMs, tenantId) =>
      anruf({ direction: "inbound", costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI, answeredAt: um(abstandMs), elFallbackAt: um(abstandMs) }, abstandMs, tenantId),
    erfolgreich: (abstandMs, tenantId) =>
      anruf({ direction: "inbound", costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI, answeredAt: um(abstandMs), elevenlabsConversationId: `conv_${abstandMs}` }, abstandMs, tenantId),
  },
];
const [AUSGEHENDE, EINGEHENDE] = KLASSEN;

const gemeldeterAusfall = (code) => ({ code, firstSeenAt: um(-STUNDE_MS), lastAttemptAt: um(-STUNDE_MS), reportedAt: um(-STUNDE_MS), deliveredChannels: "better-stack" });

async function aufbauen(t, { calls, outageAlerts = [] }) {
  t.mock.method(console, "warn", () => {});
  const beobachtet = anrufLesungenBeobachten((await makePgTestStore()).db);
  const { store, marken } = await ausfallSpeicher({ calls, outageAlerts, db: beobachtet.db });
  beobachtet.vonVorn();
  const vorfaelle = fangeVorfaelle();
  return {
    ...beobachtet,
    marken,
    vorfaelle,
    meldungen: () => vorfaelle.map(({ id, status }) => [id, status]),
    anrufendeMelden: (call) => reportSystematicOutage({ store, config: CONFIG, call, audit: () => {} }),
    stuendlicherLauf: () => runOutageRecoverySweep({ store, config: CONFIG, audit: () => {}, nowMs: JETZT_MS }),
  };
}

for (const { name, code, fensterMs, schwelle, gescheitert } of KLASSEN) {
  for (const { lage, abstandMs, zaehltMit } of [
    { lage: "genau am Fensterbeginn", abstandMs: -fensterMs, zaehltMit: true },
    { lage: "eine Millisekunde vor dem Fenster", abstandMs: -fensterMs - 1, zaehltMit: false },
    { lage: "genau am Fensterende", abstandMs: fensterMs, zaehltMit: true },
    { lage: "eine Millisekunde nach dem Fenster", abstandMs: fensterMs + 1, zaehltMit: false },
  ]) {
    test(`Ausfallmeldung, ${name}: der zur Schwelle fehlende Anruf endete ${lage} und zählt ${zaehltMit ? "mit" : "nicht mit"}`, async (t) => {
      const imFenster = Array.from({ length: schwelle - 1 }, (_, i) => gescheitert(-i));
      const welt = await aufbauen(t, { calls: [...imFenster, gescheitert(abstandMs)] });
      await welt.anrufendeMelden(imFenster[0]);
      assert.deepEqual(welt.meldungen(), zaehltMit ? [[code, "alert"]] : []);
    });
  }
}

test("Ausfallmeldung: gescheiterte Anrufe verschiedener Kunden zählen zusammen, und die Meldung nennt die Zahl der Kunden", async (t) => {
  const { gescheitert } = AUSGEHENDE;
  const calls = [gescheitert(0, "t_eins"), gescheitert(-1, "t_eins"), gescheitert(-2, "t_zwei")];
  const welt = await aufbauen(t, { calls });
  await welt.anrufendeMelden(calls[0]);
  assert.deepEqual(welt.meldungen(), [[AUSGEHEND, "alert"]]);
  assert.match(welt.vorfaelle[0].text, /fehler=3 versuche=3 erfolge=0 tenants=2 /);
});

for (const { lage, abstandMs, erholt } of [
  { lage: "genau am Fensterbeginn", abstandMs: -AUSGEHEND_FENSTER_MS, erholt: true },
  { lage: "eine Millisekunde vor dem Fenster", abstandMs: -AUSGEHEND_FENSTER_MS - 1, erholt: false },
]) {
  test(`Stündlicher Lauf: endete der einzige erfolgreiche Anruf ${lage}, ${erholt ? "geht genau ein resolved raus" : "bleibt der Ausfall offen"}`, async (t) => {
    const welt = await aufbauen(t, { calls: [AUSGEHENDE.erfolgreich(abstandMs)], outageAlerts: [gemeldeterAusfall(AUSGEHEND)] });
    await welt.stuendlicherLauf();
    await welt.stuendlicherLauf();
    assert.deepEqual(welt.meldungen(), erholt ? [[AUSGEHEND, "resolved"]] : []);
    assert.equal(Boolean((await welt.marken())[0].closedAt), erholt);
  });
}

test("Stündlicher Lauf: liegen die Erfolge drei Stunden zurück, endet nur der eingehende Ausfall mit seinem längeren Fenster", async (t) => {
  const welt = await aufbauen(t, {
    calls: KLASSEN.map(({ erfolgreich }, i) => erfolgreich(-3 * STUNDE_MS - i)),
    outageAlerts: [gemeldeterAusfall(AUSGEHEND), gemeldeterAusfall(EINGEHEND)],
  });
  await welt.stuendlicherLauf();
  assert.deepEqual(welt.meldungen(), [[EINGEHEND, "resolved"]]);
  const offen = (await welt.marken()).filter(({ closedAt }) => closedAt === null);
  assert.deepEqual(offen.map(({ code }) => code), [AUSGEHEND]);
});

for (const { lage, outageAlerts } of [
  { lage: "ist nichts gemeldet", outageAlerts: [] },
  {
    lage: "sind nur Selbsttest, wartende Rufnummer und Preisabweichung offen",
    outageAlerts: ["self-test:alert-channel", "hold:platform_number_in_use:n1", "price-drift:lauf"].map(gemeldeterAusfall),
  },
  { lage: "ist der einzige Ausfall schon beendet", outageAlerts: [{ ...gemeldeterAusfall(AUSGEHEND), closedAt: um(-1) }] },
]) {
  test(`Stündlicher Lauf ohne offenen Ausfall fragt keine Anrufe ab: es ${lage}`, async (t) => {
    const welt = await aufbauen(t, { calls: [AUSGEHENDE.erfolgreich(-1)], outageAlerts });
    await welt.stuendlicherLauf();
    assert.equal(welt.gesehen.abfragen, 0, "Abfragen auf die Tabelle call");
    assert.deepEqual(welt.meldungen(), []);
  });
}

for (const { name, code, fensterMs, gescheitert, erfolgreich } of KLASSEN) {
  for (const { weg, bau, outageAlerts, ausfuehren } of [
    { weg: "am Anrufende", bau: gescheitert, outageAlerts: [], ausfuehren: (welt, call) => welt.anrufendeMelden(call) },
    { weg: "im stündlichen Lauf", bau: erfolgreich, outageAlerts: [gemeldeterAusfall(code)], ausfuehren: (welt) => welt.stuendlicherLauf() },
  ]) {
    test(`Ausfall-Wächter ${weg}, ${name}: die Datenbank liefert nur Anrufe aus dem Fenster und nur die ausgewerteten Spalten`, async (t) => {
      const drin = [bau(0, "t_eins"), bau(-fensterMs, "t_zwei")];
      const draussen = [bau(-fensterMs - 1, "t_eins"), bau(-100 * STUNDE_MS, "t_zwei"), bau(-100 * STUNDE_MS, "t_drei"), bau(fensterMs + 1, "t_eins")];
      const welt = await aufbauen(t, { calls: [...drin, ...draussen], outageAlerts });
      await ausfuehren(welt, drin[0]);
      const zeilen = welt.gesehen.zeilen.map((zeile) => Object.fromEntries(Object.entries(zeile).map(([feld, wert]) => [alsSpalte(feld), wert])));
      assert.deepEqual(
        zeilen.map((zeile) => `${zeile.tenant_id} ${zeile.ended_at}`).sort(),
        drin.map((call) => `${call.tenantId} ${call.endedAt}`).sort(),
        "gelieferte Anrufe",
      );
      for (const zeile of zeilen) assert.deepEqual(Object.keys(zeile).sort(), AUSGEWERTETE_SPALTEN, "gelieferte Spalten");
    });
  }
}

test("Ausfallmeldung: sind die Anrufe nicht lesbar, geht keine Meldung raus, es entsteht keine Marke, und das Log nennt den Fehler", async (t) => {
  const fehler = t.mock.method(console, "error", () => {});
  const calls = [0, -1].map((abstandMs) => EINGEHENDE.gescheitert(abstandMs));
  const welt = await aufbauen(t, { calls });
  welt.stoeren();
  await welt.anrufendeMelden(calls[0]);
  assert.deepEqual(welt.meldungen(), []);
  assert.deepEqual(await welt.marken(), []);
  const zeilen = fehler.mock.calls.map(({ arguments: teile }) => teile.join(" "));
  assert.ok(zeilen.includes("[outage] Ausfall-Melder fehlgeschlagen: anrufe-lesen-ausgefallen"), zeilen.join("\n"));
});

const { outageAlertDebounceMs: ENTPRELLUNG_MS, outageAlertRetryMs: WIEDERHOLFRIST_MS } = CONFIG.billing;
const GEMELDET_VOR_MS = 10 * 60_000;

const offeneMarke = (code, felder) => ({ code, firstSeenAt: um(-10 * STUNDE_MS), ...felder });
const zugestelltVor = (code, ms) => offeneMarke(code, { lastAttemptAt: um(-ms), reportedAt: um(-ms), deliveredChannels: "better-stack" });
const vergeblichVersuchtVor = (code, ms) => offeneMarke(code, { lastAttemptAt: um(-ms) });

for (const { name, code, schwelle, gescheitert } of KLASSEN) {
  const andererGrund = code === AUSGEHEND ? "not-placed:invite-503" : AUSGEHEND;
  const genugFehler = () => Array.from({ length: schwelle }, (_, i) => gescheitert(-i));

  for (const { lage, marke } of [
    { lage: "vor zehn Minuten gemeldet", marke: zugestelltVor(code, GEMELDET_VOR_MS) },
    { lage: "gemeldet und die Entprellung läuft noch eine Millisekunde", marke: zugestelltVor(code, ENTPRELLUNG_MS - 1) },
    { lage: "vor zehn Minuten vergeblich gemeldet", marke: vergeblichVersuchtVor(code, GEMELDET_VOR_MS) },
    { lage: "vergeblich gemeldet und die Wiederholfrist läuft noch eine Millisekunde", marke: vergeblichVersuchtVor(code, WIEDERHOLFRIST_MS - 1) },
  ]) {
    test(`Ausfall-Wächter am Anrufende, ${name}: ist der Ausfall ${lage}, fragt ein weiterer gescheiterter Anruf keine Anrufe ab und meldet nichts`, async (t) => {
      const fehler = t.mock.method(console, "error", () => {});
      const calls = genugFehler();
      const welt = await aufbauen(t, { calls, outageAlerts: [marke] });
      await welt.anrufendeMelden(calls[0]);
      assert.equal(welt.gesehen.abfragen, 0, "Abfragen auf die Tabelle call");
      assert.deepEqual(welt.meldungen(), []);
      assert.deepEqual((await welt.marken()).map(({ code: offen, closedAt }) => [offen, closedAt]), [[code, null]]);
      assert.deepEqual(fehler.mock.calls.map(({ arguments: teile }) => teile.join(" ")), [], "Fehler im Log");
    });
  }

  for (const { lage, marke } of [
    { lage: "ist die Entprellung gerade abgelaufen", marke: zugestelltVor(code, ENTPRELLUNG_MS) },
    { lage: "ist die Wiederholfrist nach einem vergeblichen Versuch gerade abgelaufen", marke: vergeblichVersuchtVor(code, WIEDERHOLFRIST_MS) },
    { lage: "ist der Ausfall bemerkt, aber noch nicht gemeldet", marke: offeneMarke(code) },
    { lage: "ist nur ein anderer Grund gemeldet", marke: zugestelltVor(andererGrund, GEMELDET_VOR_MS) },
    { lage: "ist der letzte gemeldete Ausfall schon beendet", marke: { ...zugestelltVor(code, GEMELDET_VOR_MS), closedAt: um(-1) } },
  ]) {
    test(`Ausfall-Wächter am Anrufende, ${name}: ${lage}, geht ab der Schwelle genau eine Meldung raus`, async (t) => {
      const calls = genugFehler();
      const welt = await aufbauen(t, { calls, outageAlerts: [marke] });
      await welt.anrufendeMelden(calls[0]);
      assert.deepEqual(welt.meldungen(), [[code, "alert"]]);
    });
  }
}
