import assert from "node:assert/strict";
import { test } from "node:test";

import { fristImKindUmgebung } from "./frist-im-kind.mjs";
import { skriptLauf } from "./skript-lauf.js";

const HILFE = new URL("./frist-im-kind.mjs", import.meta.url).href;

function kind(quelltext) {
  const skript = `import { lasseFristAblaufen } from ${JSON.stringify(HILFE)};\n${quelltext}`;
  const env = { PATH: process.env.PATH, ...fristImKindUmgebung(600_000) };
  return skriptLauf("Kind, dessen Frist auf ein Signal abläuft", [process.execPath, "--input-type=module", "-e", skript], { env });
}

test("Auf das Signal läuft genau die genannte Frist sofort ab, andere Wecker gehen wie gewohnt", async () => {
  const { status, ausgabe } = await kind(`
    setTimeout((wert) => console.log(wert), 600_000, "Frist von 10 Minuten");
    setTimeout(() => console.log("Frist von 11 Minuten"), 660_000).unref();
    setTimeout(() => {
      console.log("kurzer Wecker");
      lasseFristAblaufen(process.pid);
    }, 1);
  `);
  assert.equal(ausgabe, "kurzer Wecker\nFrist von 10 Minuten\n");
  assert.equal(status, 0);
});

test("Ist die Frist nicht gestellt oder schon gelöscht, endet das Kind beim Signal rot und nennt die fehlende Frist", async () => {
  const { status, ausgabe } = await kind(`
    clearTimeout(setTimeout(() => console.log("gelöschte Frist"), 600_000));
    setInterval(() => {}, 1000);
    lasseFristAblaufen(process.pid);
  `);
  assert.equal(ausgabe, "Die Frist sollte ablaufen, aber es ist kein Wecker mit 600000 ms gestellt\n");
  assert.equal(status, 1);
});
