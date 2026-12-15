import { test } from "node:test";
import assert from "node:assert/strict";
import * as geheimnisse from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../../scripts/ausfallproben/hermes-kind.mjs";

const UMGEBUNG = kindUmgebung({
  weicheUrl: "http://127.0.0.1:1",
  datenVerzeichnis: "/tmp/ausfallprobe-daten",
  port: 4000,
  datenbankUrl: "postgres://ausfallprobe@127.0.0.1:5432/ausfallprobe_platzhalter",
});

test("Ausfallprobe-Kind: Anbieter-Schluessel kommen aus der Sammlung erfundener Geheimnisse", () => {
  const wert = geheimnisse.AUSFALLPROBE_SCHLUESSEL;
  assert.equal(wert, "ausfallprobe-erfunden-nicht-echt");
  for (const name of ["ANTHROPIC_API_KEY", "TELNYX_API_KEY", "ELEVENLABS_API_KEY", "ELEVENLABS_INBOUND_SIP_PASSWORD"]) {
    assert.equal(UMGEBUNG[name], wert, name);
  }
  assert.equal(UMGEBUNG.SESSION_SECRET, wert + wert);
  assert.equal(UMGEBUNG.ELEVENLABS_INIT_WEBHOOK_TOKEN, wert + wert);
  assert.ok(UMGEBUNG.SESSION_SECRET.length >= 32);
});

test("Ausfallprobe-Kind: der gestrichene Schalter ELEVENLABS_INBOUND_ENABLED steht nicht in der Umgebung", () => {
  assert.equal(Object.hasOwn(UMGEBUNG, "ELEVENLABS_INBOUND_ENABLED"), false);
});

test("Ausfallprobe-Kind: die Umgebung nennt alle Zahlungswerte, ohne die der Start verweigert wird", () => {
  const pflicht = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_STARTER_PRICE_ID", "STRIPE_BUSINESS_PRICE_ID"];
  const fehlend = pflicht.filter((name) => !UMGEBUNG[name]);
  assert.deepEqual(fehlend, [], "ohne diese Werte startet das Hermes-Kind nicht");
  assert.match(UMGEBUNG.NUMBER_SETUP_FEE_CENTS, /^[1-9]\d*$/, "die Einrichtungsgebuehr ist ganzzahlig und groesser 0");
});
