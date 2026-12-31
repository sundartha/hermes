import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { SLACK_WEBHOOK_GEHEIMER_TEIL, SLACK_WEBHOOK_PFAD } from "../gemeinsam/erfundene-geheimnisse.js";

const FRIST = { timeout: 30_000 };
const SKRIPT = "import { config } from './src/config.ts'; console.log('ADRESSE=[' + config.billing.betterstackAlertUrl + ']');";

test("Eine Alarm-Adresse, die kein Slack-Webhook ist, gilt beim Start als fehlend, und ihr geheimer Teil steht nie in der Ausgabe", FRIST, () => {
  const lauf = spawnSync(process.execPath, ["--input-type=module", "-e", SKRIPT], {
    env: { ...process.env, BETTERSTACK_ALERT_URL: `https://hooks.slack.com.evil.example/services/${SLACK_WEBHOOK_PFAD}` },
    encoding: "utf8",
  });
  const ausgabe = `${lauf.stdout}${lauf.stderr}`;
  assert.match(ausgabe, /ADRESSE=\[\]/, "die Adresse gilt als fehlend");
  assert.equal(ausgabe.includes(SLACK_WEBHOOK_GEHEIMER_TEIL), false, "der geheime Pfadteil steht nie in der Ausgabe");
});
