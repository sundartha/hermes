import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const OHNE_TYPESCRIPT_PROJEKT = { languageOptions: { parserOptions: { projectService: false } } };

export function regelMeldungen(regel, eintrag, optionen) {
  const eslint = new ESLint({
    cwd: WURZEL,
    ruleFilter: ({ ruleId }) => ruleId === regel,
    overrideConfig: [OHNE_TYPESCRIPT_PROJEKT, ...(optionen === undefined ? [] : [{ rules: { [regel]: ["error", optionen] } }])],
  });
  return async (datei, quelltext) => {
    const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
    assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], `${datei}: ${quelltext}`);
    return ergebnis.messages.filter(
      (meldung) => meldung.ruleId === regel && (eintrag === undefined || meldung.message.startsWith(`${eintrag}:`)),
    );
  };
}
