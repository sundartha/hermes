import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { SLACK_WEBHOOK_ADRESSE, SLACK_WEBHOOK_GEHEIMER_TEIL, SLACK_WEBHOOK_PFAD } from "../gemeinsam/erfundene-geheimnisse.js";

const FRIST = { timeout: 30_000 };
const SKRIPT = [
  "import { config } from './src/config.ts';",
  "const gelesen = config.billing.betterstackAlertUrl;",
  "const art = gelesen === '' ? 'leer' : gelesen === process.env.BETTERSTACK_ALERT_URL ? 'gleich' : 'anders';",
  "console.log('ADRESSE=' + art);",
].join(" ");

function lade(adresse) {
  const lauf = spawnSync(process.execPath, ["--input-type=module", "-e", SKRIPT], {
    env: { ...process.env, BETTERSTACK_ALERT_URL: adresse },
    encoding: "utf8",
  });
  const treffer = /ADRESSE=(leer|gleich|anders)/.exec(lauf.stdout);
  return { gelesen: treffer?.[1], ausgabe: `${lauf.stdout}${lauf.stderr}` };
}

const lesbar = (adresse) => adresse.replace(SLACK_WEBHOOK_GEHEIMER_TEIL, "…");

const VERWORFEN = [
  `http://hooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com.evil.example/services/${SLACK_WEBHOOK_PFAD}`,
  `https://evilhooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://x.hooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com@evil.example/services/${SLACK_WEBHOOK_PFAD}`,
  `https://nutzer:pw@hooks.slack.com/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com:8443/services/${SLACK_WEBHOOK_PFAD}`,
  `https://hooks.slack.com/triggers/${SLACK_WEBHOOK_PFAD}`,
  `https://slack.com/services/${SLACK_WEBHOOK_PFAD}`,
];

test("Slack-Webhook-Adresse unter hooks.slack.com/services gilt als Alarm-Eingang", FRIST, () => {
  const { gelesen, ausgabe } = lade(SLACK_WEBHOOK_ADRESSE);
  assert.equal(gelesen, "gleich", "eine Slack-Webhook-Adresse bleibt als Alarm-Eingang erhalten");
  assert.doesNotMatch(ausgabe, /zeigt nicht auf/, "beim Laden der Slack-Adresse erscheint keine Verwerfungszeile");
  assert.equal(ausgabe.includes(SLACK_WEBHOOK_GEHEIMER_TEIL), false, "der geheime Pfadteil erscheint nie in der Ausgabe");
});

for (const eingabe of VERWORFEN) {
  test(`Adresse, die nicht genau ein Slack-Webhook ist, gilt als fehlend: ${lesbar(eingabe)}`, FRIST, () => {
    const { gelesen, ausgabe } = lade(eingabe);
    assert.equal(gelesen, "leer", "die Adresse gilt als fehlend");
    assert.match(
      ausgabe,
      /BETTERSTACK_ALERT_URL zeigt nicht auf Better Stack .* oder Slack .*und gilt als fehlend/,
      "die Verwerfungszeile nennt Better Stack und Slack als erlaubte Eingaenge",
    );
    assert.equal(ausgabe.includes(SLACK_WEBHOOK_GEHEIMER_TEIL), false, "der geheime Pfadteil erscheint nie in der Ausgabe");
  });
}
