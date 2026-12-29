import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { leerePreisliste, saeeFestePreisliste } from "../gemeinsam/preisliste-saat.js";
import { captureToolHandlers } from "../gemeinsam/werkzeug-registrierung.js";
import { ANBIETER_WIRD_GEWAEHLT, aufbau, mitServer, neueAnrufe, rufe, wahlenBeimAnbieter } from "../helpers/ausgehende-sperren.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { withFetch } from "../helpers.js";

const GRENZE = Object.freeze({ timeout: 120_000 });
const ITALIENISCHES_HANDY = "+393331234567";
const KEIN_PREIS = Object.freeze({ status: 403, body: { error: "kein_preis", reason: "kein_preis" } });
const PRUEFUNG_GESCHEITERT = Object.freeze({ status: 503, body: { error: "gate_error", reason: "gate_error" } });
const KEINE_ANRUFE = "preisliste:anruf";
const LADEN_GESCHEITERT = Object.freeze({ id: "preisliste:laden", status: "alert" });
const ALARM = Object.freeze({ id: KEINE_ANRUFE, status: "alert" });
const ENTWARNUNG = Object.freeze({ id: KEINE_ANRUFE, status: "resolved" });
const KUNDEN = [
  { name: "kunde", tenant: kontingentSaat() },
  { name: "ohneminuten", tenant: { ...kontingentSaat(), stripeCurrentPeriodStart: null } },
];

async function mitHermes(t, lauf, attrappe = {}) {
  const betterStack = await starteBetterStackAttrappe(attrappe);
  t.after(() => betterStack.close());
  const env = { ...ANBIETER_WIRD_GEWAEHLT, BETTERSTACK_ALERT_URL: betterStack.url };
  await mitServer({ env, seed: aufbau(KUNDEN) }, async (srv) => {
    await srv.hintergrund.abwarten();
    await srv.hintergrund.anhalten();
    await srv.uhr.anhalten();
    await lauf({ srv, betterStack });
  });
}

const nichtsGewaehlt = async (srv) => ({ wahlen: wahlenBeimAnbieter(srv), anrufe: (await neueAnrufe(srv)).length });
const vorfaelle = ({ meldungen }) => meldungen.map(({ id, status }) => ({ id, status }));
const vorfallKeineAnrufe = (betterStack) => vorfaelle(betterStack).filter(({ id }) => id === KEINE_ANRUFE);
const stuendlicherLauf = (srv) => Promise.allSettled([srv.hintergrund.starte("preisliste")]);

test("Steht das Ziel nicht in der geladenen Preisliste, startet kein Anruf: 403 kein_preis, keine Wahl, kein gespeicherter Anruf, keine Meldung an den Betreiber", GRENZE, async (t) => {
  await mitHermes(t, async ({ srv, betterStack }) => {
    await srv.sql("DELETE FROM telnyx_preis WHERE zielvorwahl IN ('3', '39333')");

    assert.deepEqual(await rufe(srv, "kunde", { to: ITALIENISCHES_HANDY }), KEIN_PREIS);

    await srv.hintergrund.abwarten();
    assert.deepEqual(await nichtsGewaehlt(srv), { wahlen: 0, anrufe: 0 });
    assert.deepEqual(vorfaelle(betterStack), []);
  });
});

const AUSFAELLE = [
  { was: "leer", falleAus: (srv) => leerePreisliste(srv.sql), behebe: (srv) => saeeFestePreisliste(srv.sql) },
  {
    was: "nicht lesbar",
    falleAus: (srv) => srv.sql("ALTER TABLE telnyx_preis RENAME TO telnyx_preis_nicht_lesbar"),
    behebe: (srv) => srv.sql("ALTER TABLE telnyx_preis_nicht_lesbar RENAME TO telnyx_preis"),
  },
];

for (const { was, falleAus } of AUSFAELLE) {
  test(`Ist die Preisliste ${was}, startet kein Anruf, und der Betreiber erfährt, dass deshalb keine Anrufe starten`, GRENZE, async (t) => {
    await mitHermes(t, async ({ srv, betterStack }) => {
      await falleAus(srv);

      assert.deepEqual(await rufe(srv, "kunde"), PRUEFUNG_GESCHEITERT);

      await srv.hintergrund.abwarten();
      assert.deepEqual(await nichtsGewaehlt(srv), { wahlen: 0, anrufe: 0 });
      assert.deepEqual(vorfaelle(betterStack), [ALARM]);
      assert.match(betterStack.meldungen[0].text, /Preisliste[^]*keine Anrufe/);
    });
  });
}

test("Fünf abgelehnte Anrufe bei leerer Preisliste ergeben eine Meldung an den Betreiber, nicht fünf", GRENZE, async (t) => {
  await mitHermes(t, async ({ srv, betterStack }) => {
    await leerePreisliste(srv.sql);

    const stati = [];
    for (let anruf = 0; anruf < 5; anruf += 1) stati.push((await rufe(srv, "kunde")).status);

    await srv.hintergrund.abwarten();
    assert.deepEqual(stati, [503, 503, 503, 503, 503]);
    assert.deepEqual(vorfaelle(betterStack), [ALARM]);
  });
});

test("Ist das Laden der Preisliste schon als gescheitert gemeldet, erfährt der Betreiber beim ersten abgelehnten Anruf trotzdem, dass keine Anrufe starten", GRENZE, async (t) => {
  await mitHermes(t, async ({ srv, betterStack }) => {
    await leerePreisliste(srv.sql);
    await stuendlicherLauf(srv);
    assert.deepEqual(vorfaelle(betterStack), [LADEN_GESCHEITERT], "Vorbedingung: das Laden ist gescheitert und gemeldet");

    assert.deepEqual(await rufe(srv, "kunde"), PRUEFUNG_GESCHEITERT);

    await srv.hintergrund.abwarten();
    assert.deepEqual(vorfaelle(betterStack), [LADEN_GESCHEITERT, ALARM]);
    assert.match(betterStack.meldungen[1].text, /Preisliste[^]*keine Anrufe/);
  });
});

for (const { was, falleAus, behebe } of AUSFAELLE) {
  test(`War die Preisliste ${was}, meldet der stündliche Lauf den Vorfall „keine Anrufe“ erst als behoben, wenn die Preise wieder da sind und Anrufe starten`, GRENZE, async (t) => {
    await mitHermes(t, async ({ srv, betterStack }) => {
      await falleAus(srv);
      await rufe(srv, "kunde");
      await srv.hintergrund.abwarten();

      await stuendlicherLauf(srv);
      assert.deepEqual(vorfallKeineAnrufe(betterStack), [ALARM], `die Preisliste ist noch ${was}`);

      await behebe(srv);
      await stuendlicherLauf(srv);
      assert.deepEqual(vorfallKeineAnrufe(betterStack), [ALARM, ENTWARNUNG], "die Preisliste ist wieder da");
      assert.equal((await rufe(srv, "kunde")).status, 200);
    });
  });
}

test("Antwortet Better Stack nicht auf die Meldung zur Preisliste, bekommt der Aufrufer trotzdem sofort seine Ablehnung", GRENZE, async (t) => {
  const haengend = { halten: true };
  await mitHermes(
    t,
    async ({ srv, betterStack }) => {
      await leerePreisliste(srv.sql);

      assert.deepEqual(await rufe(srv, "kunde"), PRUEFUNG_GESCHEITERT);

      await betterStack.aufMeldungen(1);
      betterStack.freigeben();
    },
    haengend,
  );
});

test("Lässt sich die Meldung zur Preisliste nicht speichern, bekommt der Aufrufer trotzdem seine Ablehnung, und Hermes läuft weiter", GRENZE, async (t) => {
  await mitHermes(t, async ({ srv }) => {
    await leerePreisliste(srv.sql);
    await srv.sql("ALTER TABLE outage_alert RENAME TO outage_alert_nicht_lesbar");

    assert.deepEqual(await rufe(srv, "kunde"), PRUEFUNG_GESCHEITERT);

    await srv.hintergrund.abwarten();
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
  });
});

test("Hat der Kunde keine Restminuten, bleibt der Grund minutes, auch wenn die Preisliste leer ist", GRENZE, async (t) => {
  await mitHermes(t, async ({ srv }) => {
    await leerePreisliste(srv.sql);

    assert.deepEqual(await rufe(srv, "ohneminuten"), { status: 402, body: { error: "minutes", reason: "minutes" } });
  });
});

const ABLEHNUNGEN_VOR_DER_PREISABFRAGE = [
  { was: "eine Bezahlnummer", to: "+19005551234", antwort: { status: 403, body: { error: "denylist", reason: "denylist" } } },
  { was: "der Notruf", to: "112", antwort: { status: 400, body: { error: "invalid_e164", reason: "format" } } },
];

for (const { was, to, antwort } of ABLEHNUNGEN_VOR_DER_PREISABFRAGE) {
  test(`Bei leerer Preisliste wird ${was} (${to}) wegen der Nummer abgelehnt, ohne Preisabfrage: keine Wahl, keine Meldung an den Betreiber`, GRENZE, async (t) => {
    await mitHermes(t, async ({ srv, betterStack }) => {
      await leerePreisliste(srv.sql);

      assert.deepEqual(await rufe(srv, "kunde", { to }), antwort);

      await srv.hintergrund.abwarten();
      assert.deepEqual(await nichtsGewaehlt(srv), { wahlen: 0, anrufe: 0 });
      assert.deepEqual(vorfaelle(betterStack), []);
    });
  });
}

test("Das Betreiberkonto ruft auch bei leerer Preisliste an", GRENZE, async (t) => {
  await mitHermes(t, async ({ srv }) => {
    await leerePreisliste(srv.sql);

    const { status, body } = await rufe(srv, null);

    assert.equal(status, 200, JSON.stringify(body));
    await srv.warteBis(t, () => wahlenBeimAnbieter(srv) === 1, [srv.vorspannAttrappe.ereignisse]);
  });
});

test("place_call sagt bei einem Ziel ohne Preis, dass Hermes diese Nummer nicht anrufen kann und nicht angerufen hat", async () => {
  const placeCall = captureToolHandlers(mitTexterzeugung({ scopedTenant: "t_en", language: "en", consultAllowed: true })).get("place_call");
  const abgelehnt = async () => Response.json(KEIN_PREIS.body, { status: KEIN_PREIS.status });
  const auftrag = { to: ITALIENISCHES_HANDY, objective: "Book a table", opening_sentence: "I am calling to book a table for two.", language: "en" };

  const ergebnis = await withFetch(abgelehnt, () => placeCall(auftrag));

  assert.deepEqual({ isError: ergebnis.isError, content: ergebnis.content }, { isError: true, content: [{ type: "text", text: "Hermes cannot call this number. No call was placed." }] });
});
