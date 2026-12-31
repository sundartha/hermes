import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RENDER_YAML = fs.readFileSync(path.join(REPO_ROOT, "render.yaml"), "utf8");

const ENV_BEGINN = /\n(?= {6}- key: )/;
const ALARM_SMS_SCHLUESSEL = "PLATFORM_ALERT_SMS_TO";
const ALARM_MAIL_SCHLUESSEL = "PLATFORM_ALERT_MAIL_TO";
const GEHEIMER_EINTRAG = "sync: false";

function envEintrag(schluessel) {
  const eintraege = RENDER_YAML.split(ENV_BEGINN).filter((teil) =>
    teil.startsWith(`      - key: ${schluessel}\n`),
  );
  assert.equal(eintraege.length, 1, `${schluessel} muss genau einmal in render.yaml stehen`);
  const folgezeilen = eintraege[0].split("\n").slice(1);
  return folgezeilen
    .map((zeile) => zeile.trim())
    .filter((zeile) => zeile !== "" && !zeile.startsWith("#"));
}

test("Blueprint (B11): die Alarm-SMS-Nummer ist ein Geheimnis ohne Wert im Repo", () => {
  assert.deepEqual(envEintrag(ALARM_SMS_SCHLUESSEL), [GEHEIMER_EINTRAG]);
});

test("Blueprint (B11): die Alarm-Mail steht ohne Wert im Repo", () => {
  assert.deepEqual(envEintrag(ALARM_MAIL_SCHLUESSEL), [GEHEIMER_EINTRAG]);
});
