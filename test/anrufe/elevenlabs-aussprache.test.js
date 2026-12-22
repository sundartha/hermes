import assert from "node:assert/strict";
import { test } from "node:test";

import { providerVoicemailMessage } from "../../src/anrufe/start/anrufstart.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const WOERTERBUCH_FELD = "pronunciation_dictionary_locators";

const LOCATOR_PFLICHTFELDER = ["pronunciation_dictionary_id", "version_id"];

const EROEFFNUNG_VARIABLE = "{{eroeffnung}}";

const OWNER_NAME_PROBE = "Ausspracheprobe Owner";
const OPENING_PROBE = "Ich rufe wegen einer Terminfrage an.";

const ttsBlock = (datei) => agentKonfig(datei).tts ?? {};
const agentSection = (datei) => agentKonfig(datei).agent ?? {};

function unvollstaendigeLocators(liste) {
  if (!Array.isArray(liste)) return [`${WOERTERBUCH_FELD} ist keine Liste`];
  return liste.flatMap((eintrag, stelle) => {
    const fehlend = LOCATOR_PFLICHTFELDER.filter((feld) => {
      const wert = eintrag?.[feld];
      return typeof wert !== "string" || wert.trim() === "";
    });
    return fehlend.length === 0 ? [] : [`Eintrag ${stelle}: ${fehlend.join(", ")} fehlt`];
  });
}

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: Aussprache: die Zuordnung der Aussprache-Woerterbuecher steht in der Agent-Datei und ist eine Liste`, () => {
    const tts = ttsBlock(datei);
    assert.ok(Object.hasOwn(tts, WOERTERBUCH_FELD), `${datei}: conversation_config.tts.${WOERTERBUCH_FELD} fehlt`);
    assert.ok(
      Array.isArray(tts[WOERTERBUCH_FELD]),
      "der Anbieter erwartet eine Liste von Zuordnungen; alles andere koennte kein Woerterbuch tragen",
    );
    assert.deepEqual(unvollstaendigeLocators(tts[WOERTERBUCH_FELD]), [], `${datei} traegt keine halbe Zuordnung`);
  });

  test(`${datei}: Aussprache: first_message traegt die Eroeffnung, in der der Name faellt`, () => {
    assert.ok(
      agentSection(datei).first_message?.includes(EROEFFNUNG_VARIABLE),
      `${datei}: first_message traegt ${EROEFFNUNG_VARIABLE} nicht mehr - dann faellt der Name woanders, und die Aussprache-Entscheidung zeigt ins Leere`,
    );
  });
}

test("Aussprache: jede eingetragene Woerterbuch-Zuordnung traegt beide Kennungen", async (ctx) => {
  await ctx.test("eine vollstaendige Zuordnung ist in Ordnung", () => {
    const vollstaendig = [{ pronunciation_dictionary_id: "pd_1", version_id: "v_1" }];
    assert.deepEqual(unvollstaendigeLocators(vollstaendig), []);
  });

  await ctx.test("eine Zuordnung ohne version_id wird gefunden", () => {
    const ohneVersion = [{ pronunciation_dictionary_id: "pd_1" }];
    const funde = unvollstaendigeLocators(ohneVersion);
    assert.equal(funde.length, 1);
    assert.match(funde[0], /version_id/);
  });

  await ctx.test("eine Zuordnung ohne Woerterbuch-Kennung wird gefunden", () => {
    const funde = unvollstaendigeLocators([{ version_id: "v_1" }]);
    assert.equal(funde.length, 1);
    assert.match(funde[0], /pronunciation_dictionary_id/);
  });
});

test("Aussprache: der Name wird an zwei Stellen gesprochen, die kein Modell erzeugt", () => {
  const gesprochen = providerVoicemailMessage({
    locale: LOCALES.en,
    ownerName: OWNER_NAME_PROBE,
    openingLine: OPENING_PROBE,
  });
  assert.ok(
    gesprochen.includes(OWNER_NAME_PROBE),
    "die Anrufbeantworter-Nachricht traegt den Auftraggeber-Namen nicht mehr unveraendert - " +
      "dieselbe Sache wie bei first_message, zweite Stelle",
  );
});
