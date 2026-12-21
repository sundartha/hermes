import assert from "node:assert/strict";
import { test } from "node:test";

import { SLACK_WEBHOOK_ADRESSE } from "../gemeinsam/erfundene-geheimnisse.js";

const ladeKoerper = () =>
  import("../../src/anrufe/vorfall-koerper.ts").catch((fehler) =>
    assert.fail(`src/anrufe/vorfall-koerper.ts mit vorfallKoerper fehlt: ${fehler.message}`),
  );

const MELDEZEILE_MAX_ZEICHEN = 1000;
const BETTER_STACK_ADRESSE = "https://uptime.betteruptime.com/api/v1/incoming-webhook/erfunden";
const LOOPBACK_ADRESSE = "http://127.0.0.1:4711/erfunden";
const LANGE_MELDEZEILE = `${"a".repeat(MELDEZEILE_MAX_ZEICHEN - 1)}<${"b".repeat(500)}`;

const FAELLE = [
  {
    name: "Slack, Alarm: Text beginnt mit Alarm und dem Schluessel",
    eingabe: { adresse: SLACK_WEBHOOK_ADRESSE, schluessel: "s1", status: "alert", meldezeile: "Ausfall X" },
    koerper: { text: "Alarm s1: Ausfall X" },
  },
  {
    name: "Slack, behoben: Text beginnt mit Behoben und dem Schluessel",
    eingabe: { adresse: SLACK_WEBHOOK_ADRESSE, schluessel: "s1", status: "resolved", meldezeile: "wieder ok" },
    koerper: { text: "Behoben s1: wieder ok" },
  },
  {
    name: "Slack: Kanal-Ping, Und-Zeichen und Link der Meldezeile werden maskiert",
    eingabe: { adresse: SLACK_WEBHOOK_ADRESSE, schluessel: "s1", status: "alert", meldezeile: "a <!channel> & <https://x|y> b" },
    koerper: { text: "Alarm s1: a &lt;!channel&gt; &amp; &lt;https://x|y&gt; b" },
  },
  {
    name: "Slack: Meldezeile mit 1500 Zeichen wird auf 1000 gekuerzt, bevor maskiert wird",
    eingabe: { adresse: SLACK_WEBHOOK_ADRESSE, schluessel: "s1", status: "alert", meldezeile: LANGE_MELDEZEILE },
    koerper: { text: `Alarm s1: ${"a".repeat(MELDEZEILE_MAX_ZEICHEN - 1)}&lt;` },
  },
  {
    name: "Better Stack: Vorfall-Koerper mit incident und auf 1000 Zeichen gekuerztem Text",
    eingabe: { adresse: BETTER_STACK_ADRESSE, schluessel: "s1", status: "alert", meldezeile: LANGE_MELDEZEILE },
    koerper: { incident: { id: "s1", status: "alert" }, text: LANGE_MELDEZEILE.slice(0, MELDEZEILE_MAX_ZEICHEN) },
  },
  {
    name: "Loopback: Vorfall-Koerper mit incident, Meldezeile unmaskiert",
    eingabe: { adresse: LOOPBACK_ADRESSE, schluessel: "s1", status: "resolved", meldezeile: "a <!channel> b" },
    koerper: { incident: { id: "s1", status: "resolved" }, text: "a <!channel> b" },
  },
];

for (const { name, eingabe, koerper } of FAELLE) {
  test(`vorfallKoerper: ${name}`, async () => {
    const { vorfallKoerper } = await ladeKoerper();
    assert.equal(typeof vorfallKoerper, "function", "src/anrufe/vorfall-koerper.ts fuehrt vorfallKoerper aus");
    assert.deepEqual(vorfallKoerper(eingabe), koerper, `der Koerper fuer ${name} entspricht dem erwarteten Format`);
  });
}
