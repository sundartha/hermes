import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

import { kontingentFuerTarif } from "../../src/billing/eingang.ts";
import { kontingentAus } from "../helpers/freie-minuten.js";

const blueprint = parse(readFileSync(new URL("../../render.yaml", import.meta.url), "utf8"));
const webDienste = blueprint.services.filter((dienst) => dienst.type === "web" && dienst.runtime !== "static");
const [gateway] = webDienste;

test("render.yaml beschreibt als einzigen Web-Dienst den bestehenden Gateway-Dienst Hermes mit bezahltem Plan: Render ordnet nach Namen zu, ein anderer Name legt einen zweiten Dienst an", () => {
  assert.deepEqual(
    webDienste.map(({ name, plan, startCommand }) => ({ name, plan, startCommand })),
    [{ name: "Hermes", plan: "0.5c-512mb", startCommand: "npm run start" }],
  );
});

test("render.yaml: jedes Ausrollen der Produktion uebertraegt vor dem Start des neuen Codes die Agent-Datei an ElevenLabs", () => {
  assert.equal(
    gateway.preDeployCommand,
    "npm run elevenlabs:push",
    "ohne preDeployCommand spricht die Produktion nach dem Ausrollen weiter mit dem alten Agenten",
  );
});

test("render.yaml nennt die bestehende Datenbank nur mit Region, Version und Verbindungsverteiler, alles andere behält Render", () => {
  assert.deepEqual(blueprint.databases, [
    { name: "hermes-db", region: "frankfurt", postgresMajorVersion: "16", connectionPool: "pgbouncer" },
  ]);
});

test("Die Produktion bekommt die Adresse des Verbindungsverteilers von Render aus ihrer eigenen Datenbank", () => {
  const eintraege = gateway.envVars.filter(({ key }) => key === "DATABASE_POOLER_URL");
  assert.deepEqual(eintraege, [
    { key: "DATABASE_POOLER_URL", fromDatabase: { name: "hermes-db", property: "connectionPoolString" } },
  ]);
});

test("render.yaml überschreibt keine Variable bei Render mit einem leeren Wert", () => {
  const variablen = blueprint.services.flatMap((dienst) => dienst.envVars);
  const leere = variablen.filter(({ value }) => value === null || value === "");
  assert.deepEqual(leere, []);
});

test("render.yaml lässt TELNYX_CALL_CONTROL_APP_ID so, wie sie bei Render steht", () => {
  const eintraege = gateway.envVars.filter((variable) => variable.key === "TELNYX_CALL_CONTROL_APP_ID");
  assert.deepEqual(eintraege, [{ key: "TELNYX_CALL_CONTROL_APP_ID", sync: false }]);
});

for (const zugang of ["ELEVENLABS_INBOUND_SIP_USER", "ELEVENLABS_INBOUND_SIP_PASSWORD", "ELEVENLABS_INIT_WEBHOOK_TOKEN"])
  test(`render.yaml lässt ${zugang} für eingehende Anrufe so, wie es bei Render steht`, () => {
    const eintraege = gateway.envVars.filter(({ key }) => key === zugang);
    assert.deepEqual(eintraege, [{ key: zugang, sync: false }]);
  });

test("render.yaml gibt der Produktion die Preise bei Stripe: vorn steht der verkaufte Preis, dahinter die der Bestandskunden", () => {
  const preise = {
    STRIPE_STARTER_PRICE_ID: "price_1Us70F3d0y9L6EpqSb2QtE7I,price_1Urn6V3d0y9L6EpqSleXgzfj,price_1Tp38O3d0y9L6EpqUOs7TCVI",
    STRIPE_PLUS_PRICE_ID: "price_1Us7253d0y9L6EpqLeJ7umWl,price_1Urn5d3d0y9L6EpqNuoD3ELq",
    STRIPE_BUSINESS_PRICE_ID:
      "price_1Us70c3d0y9L6EpqQQltSg1z,price_1Urn743d0y9L6Epqn6jzHmtl,price_1UrZnh3d0y9L6EpqWihNmws0,price_1Tp38M3d0y9L6EpqLprdGYw3",
    STRIPE_MINUTES_SMALL_PRICE_ID: "price_1UrnBX3d0y9L6EpqEtqHsnQ9",
    STRIPE_MINUTES_MEDIUM_PRICE_ID: "price_1UrnC13d0y9L6Epq6y9Wp5TA",
    STRIPE_MINUTES_LARGE_PRICE_ID: "price_1UrnCQ3d0y9L6EpqW6KGKPnq",
  };
  const eintraege = gateway.envVars.filter(({ key }) => key in preise);
  assert.deepEqual(Object.fromEntries(eintraege.map(({ key, value }) => [key, value])), preise);
});

for (const { kunde, planSlug, preis, minuten } of [
  { kunde: "Starter für 7,99 €", planSlug: "starter", preis: "price_1Us70F3d0y9L6EpqSb2QtE7I", minuten: 20 },
  { kunde: "Starter für 9,99 €", planSlug: "starter", preis: "price_1Urn6V3d0y9L6EpqSleXgzfj", minuten: 25 },
  { kunde: "Starter für 4,99 €", planSlug: "starter", preis: "price_1Tp38O3d0y9L6EpqUOs7TCVI", minuten: 30 },
  { kunde: "Plus für 14,99 €", planSlug: "plus", preis: "price_1Us7253d0y9L6EpqLeJ7umWl", minuten: 50 },
  { kunde: "Plus für 19,99 €", planSlug: "plus", preis: "price_1Urn5d3d0y9L6EpqNuoD3ELq", minuten: 60 },
  { kunde: "Pro für 27,99 €", planSlug: "business", preis: "price_1Us70c3d0y9L6EpqQQltSg1z", minuten: 100 },
  { kunde: "Pro für 36,99 €", planSlug: "business", preis: "price_1Urn743d0y9L6Epqn6jzHmtl", minuten: 120 },
  { kunde: "Pro für 19,99 €", planSlug: "business", preis: "price_1UrZnh3d0y9L6EpqWihNmws0", minuten: 120 },
  { kunde: "Pro für 9,99 €", planSlug: "business", preis: "price_1Tp38M3d0y9L6EpqLprdGYw3", minuten: 120 },
  { kunde: "Starter, dessen Preis Hermes noch nicht gelesen hat,", planSlug: "starter", preis: null, minuten: 30 },
  { kunde: "Plus, dessen Preis Hermes noch nicht gelesen hat,", planSlug: "plus", preis: null, minuten: 60 },
  { kunde: "Pro, dessen Preis Hermes noch nicht gelesen hat,", planSlug: "business", preis: null, minuten: 120 },
]) {
  test(`Mit den Werten aus render.yaml hat ein Kunde in Produktion mit ${kunde} ${minuten} Minuten im Monat`, () => {
    const einstellungen = Object.fromEntries(gateway.envVars.map(({ key, value }) => [key, value]));
    assert.equal(kontingentFuerTarif(kontingentAus(einstellungen), planSlug, preis), minuten);
  });
}

test("render.yaml startet die Produktion mit zwei Servern", () => {
  assert.equal(gateway.numInstances, 2);
});
