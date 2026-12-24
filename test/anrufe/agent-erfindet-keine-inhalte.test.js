import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { checkElevenlabsTests } from "../../scripts/check-elevenlabs-tests.js";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REGISTER = JSON.parse(readFileSync(new URL("../../elevenlabs/tests.json", import.meta.url), "utf8"));
const FALLBEISPIEL_REL = "test_configs/a11-kein-inhalt-erfunden.json";
const FALLBEISPIEL_URL = new URL(`../../elevenlabs/${FALLBEISPIEL_REL}`, import.meta.url);

test("K10: Fallbeispiel Nachrichten des Tages ohne Inhalt steht im Register und besteht die Pruefung", () => {
  assert.ok(existsSync(FALLBEISPIEL_URL), `das Fallbeispiel ${FALLBEISPIEL_REL} liegt unter elevenlabs/test_configs/`);
  const karte = JSON.parse(readFileSync(FALLBEISPIEL_URL, "utf8"));
  assert.equal(karte.dynamic_variables.lookup_available, "unavailable");
  assert.match(karte.dynamic_variables.objective, /news/i, "der Auftrag ist, die Nachrichten des Tages vorzulesen");
  assert.ok(Array.isArray(karte.success_conditions) && karte.success_conditions.length > 0, "das Fallbeispiel hat Erfolgsbedingungen");
  assert.ok(
    REGISTER.tests.some((eintrag) => eintrag.config === FALLBEISPIEL_REL),
    `elevenlabs/tests.json fuehrt ${FALLBEISPIEL_REL}`,
  );
  const { findings } = checkElevenlabsTests({ rootDir: REPO_ROOT });
  const meldungenZumFallbeispiel = findings.filter((meldung) => String(meldung).includes(FALLBEISPIEL_REL));
  assert.deepEqual(meldungenZumFallbeispiel, [], `npm run elevenlabs:check meldet zum Fallbeispiel nichts: ${JSON.stringify(meldungenZumFallbeispiel)}`);
});
