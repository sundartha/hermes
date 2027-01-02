import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { externalIp, ROOT } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { makeDeployInfoRoutes, DEPLOY_INFO_PATH } from "../../src/betrieb/routen/api-deploy-info.ts";
import { SECURITY_TXT_PATH, SECURITY_CONTACT } from "../../src/app.ts";
import { configFingerprint } from "../../src/utils/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const EXTERNAL_IP = externalIp();
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const GRENZE = Object.freeze({ timeout: 120_000 });

let hermes;

before(async () => {
  hermes = await starteHermesAufTestdatenbank();
}, GRENZE);

after(() => hermes?.stop(), GRENZE);

const DEPLOY_INFO_CONFIG = withConfigNamespaces({
  deployedCommit: "p10b-test-commit",
  allowedCountryCodes: ["+49"],
  maxCallsPerHour: 20,
  multiTenant: true,
  paymentCurrency: "eur",
});

async function startDeployInfoApp() {
  const app = express();
  app.use(makeDeployInfoRoutes({ config: DEPLOY_INFO_CONFIG, operatorAuth: operatorAuthPassThrough() }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("deploy-info nennt dem Betreiber genau Commit und Fingerabdruck", async () => {
  const app = await startDeployInfoApp();
  try {
    const res = await abrufMitFrist(`${app.base}${DEPLOY_INFO_PATH}`);
    assert.equal(res.status, HTTP_OK);
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), ["commit", "configHash"]);
    assert.equal(body.commit, "p10b-test-commit");
    assert.match(body.configHash, /^[a-f0-9]{64}$/);
    assert.equal(body.configHash, configFingerprint(DEPLOY_INFO_CONFIG));
  } finally {
    await app.close();
  }
});

test(
  "P10b: ohne Admin-Sitzungs-Infra ist deploy-info nicht gemountet (404)",
  { ...GRENZE, skip: !EXTERNAL_IP && "keine externe Interface-IP" },
  async () => {
    const res = await abrufMitFrist(`${hermes.externalUrl}${DEPLOY_INFO_PATH}`);
    assert.equal(res.status, HTTP_NOT_FOUND);
    const raw = await res.text();
    assert.ok(!raw.includes("configHash"), "configHash darf ohne Admin-Sitzung nicht auftauchen");
  },
);

test("P10b: security.txt liefert 200 text/plain mit Contact und Expires", GRENZE, async () => {
  const res = await abrufMitFrist(`${hermes.localUrl}${SECURITY_TXT_PATH}`);
  assert.equal(res.status, HTTP_OK);
  const contentType = res.headers.get("content-type");
  assert.ok(contentType.startsWith("text/plain"));
  assert.ok(contentType.includes("charset=utf-8"));
  const body = await res.text();
  assert.match(body, new RegExp(`^Contact: ${SECURITY_CONTACT}$`, "m"));
  const expiresMatch = body.match(/^Expires: (.+)$/m);
  assert.ok(expiresMatch, "Expires-Zeile fehlt");
  assert.ok(!Number.isNaN(Date.parse(expiresMatch[1])), "Expires ist kein gueltiges Datum");
  assert.match(expiresMatch[1], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, "Expires ist nicht ISO-8601 mit Z");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("P10b: security.txt-Kontakt ist die im Impressum veroeffentlichte Adresse", () => {
  const imprintPath = path.join(ROOT, "apps/web/src/data/legal/imprint.de.json");
  const imprint = fs.readFileSync(imprintPath, "utf8");
  const bareAddress = SECURITY_CONTACT.replace(/^mailto:/, "");
  assert.ok(
    imprint.includes(bareAddress),
    `Kontaktadresse '${bareAddress}' steht nicht (mehr) im Impressum - security.txt zeigt ` +
      "sonst auf eine tote Adresse.",
  );
});
