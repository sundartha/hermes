import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

const lies = (datei) => parse(readFileSync(new URL(`../../${datei}`, import.meta.url), "utf8"));

test("render-staging.yaml überschreibt keine Variable bei Render mit einem leeren Wert", () => {
  const staging = lies("render-staging.yaml");
  const leere = staging.services
    .flatMap((dienst) => (dienst.envVars ?? []).map((variable) => ({ dienst: dienst.name, ...variable })))
    .filter((variable) => {
      if (variable.fromGroup) return false;
      if (variable.sync === false) return false;
      if (variable.fromDatabase) return false;
      return variable.value === undefined || variable.value === null || variable.value === "";
    });
  assert.deepEqual(leere, []);
});

test("render-staging.yaml trifft die bestehende Staging-Datenbank und schaltet dort nur den Verbindungsverteiler ein: Render ordnet nach Namen zu, ein anderer Name legt eine zweite, kostenpflichtige Datenbank an", () => {
  assert.deepEqual(lies("render-staging.yaml").databases, [
    {
      name: "hermes-staging-db-last",
      plan: "0.5c-1g",
      region: "frankfurt",
      postgresMajorVersion: "16",
      connectionPool: "pgbouncer",
    },
  ]);
});

test("Auf Staging bekommt nur Hermes eine Adresse aus einer Datenbank von Render: die des Verbindungsverteilers der Staging-Datenbank, nie die der Produktion", () => {
  const ausDatenbank = lies("render-staging.yaml").services.flatMap((dienst) =>
    dienst.envVars.filter(({ fromDatabase }) => fromDatabase).map((eintrag) => ({ dienst: dienst.name, ...eintrag })),
  );
  assert.deepEqual(ausDatenbank, [
    {
      dienst: "hermes-staging",
      key: "DATABASE_POOLER_URL",
      fromDatabase: { name: "hermes-staging-db-last", property: "connectionPoolString" },
    },
  ]);
});

test("kein Dienst steht in render.yaml und render-staging.yaml zugleich: Render ordnet nach Namen zu, ein Dienst in zwei Blueprints verhält sich unvorhersehbar", () => {
  const produktion = new Set(lies("render.yaml").services.map((dienst) => dienst.name));
  const staging = lies("render-staging.yaml").services.map((dienst) => dienst.name);
  assert.deepEqual(
    staging.filter((name) => produktion.has(name)),
    [],
  );
});

const APP_PRODUKTION = "https://app.sundartha.com";
const APP_STAGING = "https://hermes-staging-erpv.onrender.com";

function website(datei, name) {
  const dienst = lies(datei).services.find((eintrag) => eintrag.name === name);
  assert.ok(dienst, `${datei} hat keinen Dienst ${name}`);
  return {
    gateway: dienst.envVars.find(({ key }) => key === "PUBLIC_GATEWAY_URL")?.value,
    richtlinie: dienst.headers.find((kopf) => kopf.name === "Content-Security-Policy")?.value,
  };
}

test("Die Staging-Website spricht mit dem Staging-Server, nicht mit der Produktion", () => {
  assert.equal(website("render-staging.yaml", "hermes-web-staging").gateway, APP_STAGING);
});

test("Die Staging-Website hat dieselbe Inhaltsrichtlinie wie die Produktion, nur mit der Adresse des Staging-Servers: Was der Browser auf Staging erlaubt, erlaubt er auch live", () => {
  const live = website("render.yaml", "hermes-web").richtlinie;
  assert.ok(live?.includes(APP_PRODUKTION), "Testaufbau: Die Richtlinie der Produktion nennt die App");
  assert.equal(
    website("render-staging.yaml", "hermes-web-staging").richtlinie,
    live.replaceAll(APP_PRODUKTION, APP_STAGING),
  );
});

function variable(datei, name, key) {
  const dienst = lies(datei).services.find((eintrag) => eintrag.name === name);
  assert.ok(dienst, `${datei} hat keinen Dienst ${name}`);
  return dienst.envVars.find((eintrag) => eintrag.key === key);
}

test("Auf Staging und in der Produktion wählt ElevenLabs die ausgehenden Anrufe", () => {
  assert.deepEqual(
    {
      staging: variable("render-staging.yaml", "hermes-staging", "OUTBOUND_WEG")?.value,
      produktion: variable("render.yaml", "Hermes", "OUTBOUND_WEG")?.value,
    },
    { staging: "elevenlabs", produktion: "elevenlabs" },
  );
});

for (const [datei, name] of [
  ["render-staging.yaml", "hermes-staging"],
  ["render-staging.yaml", "hermes-ersatz"],
  ["render.yaml", "Hermes"],
]) {
  test(`${datei} nennt für ${name} die Verbindung, über die ElevenLabs wählt, und lässt den bei Render eingetragenen Wert stehen`, () => {
    assert.deepEqual(variable(datei, name, "TELNYX_SIP_TRUNK_CONNECTION_ID"), { key: "TELNYX_SIP_TRUNK_CONNECTION_ID", sync: false });
  });
}

test("Auf Staging hat jeder Preis dieselben Minuten wie in der Produktion: neue Kunden mit Starter 20, Plus 50, Pro 100, dahinter die Minuten der Bestandskunden", () => {
  const minuten = (name) => variable("render-staging.yaml", "hermes-staging", name)?.value;
  assert.deepEqual(
    { starter: minuten("MINUTEN_STARTER"), plus: minuten("MINUTEN_PLUS"), pro: minuten("MINUTEN_PRO") },
    { starter: "20,25,30", plus: "50,60", pro: "100,120" },
  );
});
