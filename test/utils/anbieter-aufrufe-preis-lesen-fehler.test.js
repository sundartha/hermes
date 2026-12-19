import { test, mock, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitTelemetrie } from "../gemeinsam/anbieter-messung-export.mjs";

const HTTP_FEHLER = 500;
const PREIS_STARTER = "price_fehler_starter";
const PREIS_BUSINESS = "price_fehler_business";
const FEHLERTEXT_MIT_429 = "interner Fehler 429 fuer kunde-preis@example.test";
const JSON_KOPF = { "content-type": "application/json" };
const PREIS_PFAD = "/v1/prices";

let preisAufrufe = 0;
let antwortenFreigeben;
const antwortenFrei = new Promise((frei) => {
  antwortenFreigeben = frei;
});
const stripeStub = http.createServer(async (req, res) => {
  req.resume();
  if (req.url.startsWith(PREIS_PFAD)) preisAufrufe += 1;
  await antwortenFrei;
  res.writeHead(HTTP_FEHLER, JSON_KOPF).end(JSON.stringify({ error: { message: FEHLERTEXT_MIT_429 } }));
});
await new Promise((bereit) => stripeStub.listen(0, "127.0.0.1", bereit));

Object.assign(process.env, {
  STRIPE_API_BASE: `http://127.0.0.1:${stripeStub.address().port}`,
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_STARTER_PRICE_ID: PREIS_STARTER,
  STRIPE_BUSINESS_PRICE_ID: PREIS_BUSINESS,
  PAYMENT_ENABLED: "true",
  NUMBER_SETUP_FEE_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "0",
});

const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");

after(async () => {
  await new Promise((fertig) => stripeStub.close(fertig));
});

const PREISPROBE_ZEILE = "[price-drift]";

function erfasseKonsole() {
  const logzeilen = [];
  const warnzeilen = [];
  const fehlerzeilen = [];
  const preisprobe = new Promise((fertig, scheitert) => {
    mock.method(console, "log", (...teile) => {
      const zeile = teile.join(" ");
      logzeilen.push(zeile);
      if (zeile.startsWith(PREISPROBE_ZEILE)) fertig();
    });
    mock.method(console, "warn", (...teile) => warnzeilen.push(teile.join(" ")));
    mock.method(console, "error", (...teile) => {
      const zeile = teile.join(" ");
      fehlerzeilen.push(zeile);
      if (zeile.startsWith(PREISPROBE_ZEILE)) {
        scheitert(new Error(`Preisprobe ohne Logzeile, console.error: ${fehlerzeilen.join("|")}, bisherige Logzeilen: ${logzeilen.join("|")}`));
      }
    });
  });
  preisprobe.catch(() => {});
  return { logzeilen, warnzeilen, fehlerzeilen, preisprobe };
}

const boot = await mitTelemetrie(starteTelemetrie, async ({ telemetrie }) => {
  const erfasst = [];
  mock.method(telemetrie, "messeAnbieter", (aufruf) => {
    erfasst.push(aufruf);
    throw new Error("Erfassen kaputt kunde-preis@example.test");
  });
  const { logzeilen, warnzeilen, preisprobe } = erfasseKonsole();
  await starteHermesMitPglite({ alarmPostfach: "" });
  const probeVorFreigabe = logzeilen.some((zeile) => zeile.startsWith(PREISPROBE_ZEILE));
  antwortenFreigeben();
  await preisprobe;
  mock.restoreAll();
  return { erfasst, logzeilen, warnzeilen, probeVorFreigabe };
});

test("preis-lesen: Stripe 500 mit 429 im Text wird als fehler gemessen", () => {
  assert.equal(preisAufrufe, 2, "beim Boot liest Stripe genau die zwei Preise starter und business");
  assert.deepEqual(
    boot.erfasst.map((aufruf) => [aufruf.anbieter, aufruf.vorgang, aufruf.ergebnis]),
    [
      ["stripe", "preis-lesen", "fehler"],
      ["stripe", "preis-lesen", "fehler"],
    ],
  );
  assert.ok(boot.erfasst.every((aufruf) => aufruf.dauerMs >= 0));
  assert.ok(!JSON.stringify(boot.erfasst).includes("kunde-preis@example.test"));
});

test("preis-lesen: wirft das Erfassen, laeuft die Preisprobe weiter und die Logzeilen nennen nur anbieter und vorgang", () => {
  assert.ok(boot.logzeilen.includes("[price-drift] anlass=boot geprueft=2 abweichungen=0 unbekannt=2"), boot.logzeilen.join("|"));
  const messzeilen = boot.warnzeilen.filter((zeile) => zeile.startsWith("[anbieter-messung]"));
  assert.deepEqual(messzeilen, [
    "[anbieter-messung] Erfassen fehlgeschlagen anbieter=stripe vorgang=preis-lesen",
    "[anbieter-messung] Erfassen fehlgeschlagen anbieter=stripe vorgang=preis-lesen",
  ]);
});

test("preis-lesen: antwortet Stripe erst nach dem Boot, wartet der Test auf die Logzeile statt auf eine Frist", () => {
  assert.equal(boot.probeVorFreigabe, false);
  assert.ok(boot.logzeilen.some((zeile) => zeile.startsWith(PREISPROBE_ZEILE)));
});

test("preis-lesen: scheitert die Preisprobe, nennt die Meldung console.error und die bisherigen Logzeilen", async () => {
  const konsole = erfasseKonsole();
  console.log("[boot] bereit");
  console.error("[price-drift]", "Speicher weg");
  mock.restoreAll();
  await assert.rejects(
    konsole.preisprobe,
    (fehler) => fehler.message === "Preisprobe ohne Logzeile, console.error: [price-drift] Speicher weg, bisherige Logzeilen: [boot] bereit",
  );
  assert.deepEqual(konsole.fehlerzeilen, ["[price-drift] Speicher weg"]);
});
