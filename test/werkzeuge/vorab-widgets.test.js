import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { ZEITGRENZE } from "../helpers/mutation-probe.mjs";
import { mitVorabProbe } from "../helpers/vorab-probe.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");
const ESBUILD = createRequire(import.meta.resolve("esbuild")).resolve(`@esbuild/${process.platform}-${process.arch}/bin/esbuild`);
const WIDGETS = ["agent-status", "my-number", "calls", "call"];
const MARKE = "geändert-nach-dem-vorab-schritt";

const ZEIGT_WIDGETS = `const ergebnis = await import("./src/ui/widget-catalog.ts").then(
  ({ widgetHtml, widgetKennung }) => ({ seiten: Object.fromEntries(${JSON.stringify(WIDGETS)}.map((id) => [id, { html: widgetHtml(id), kennung: widgetKennung(id) }])) }),
  ({ message }) => ({ fehler: message }),
);
console.log(JSON.stringify(ergebnis));
`;

function widgetProbe(probe) {
  const { arbeit, repo } = probe;
  const protokoll = join(arbeit, "esbuild-starts.txt");
  const zaehlendesEsbuild = join(arbeit, "esbuild-zaehlt.sh");
  writeFileSync(zaehlendesEsbuild, `#!/bin/sh\necho start >> "${protokoll}"\nexec "${ESBUILD}" "$@"\n`);
  chmodSync(zaehlendesEsbuild, 0o755);
  cpSync(join(WURZEL, "src"), join(repo, "src"), { recursive: true });

  async function lade(starte) {
    rmSync(protokoll, { force: true });
    const { ergebnis } = await starte("start.mjs", { ESBUILD_BINARY_PATH: zaehlendesEsbuild, DOTENV_CONFIG_QUIET: "true" });
    return { ...ergebnis, esbuildStarts: existsSync(protokoll) ? readFileSync(protokoll, "utf8").trim().split("\n").length : 0 };
  }

  return {
    ...probe,
    ladeOhneVorladen: () => lade(probe.starteOhneVorladen),
    ladeMitVorladen: () => lade(probe.starteMitVorladen),
  };
}

function mitWidgetProbe(ablauf) {
  return mitVorabProbe({ vorher: { "start.mjs": ZEIGT_WIDGETS } }, (probe) => ablauf(widgetProbe(probe)));
}

function widgetsMitMarke({ seiten, fehler }) {
  assert.ok(seiten, `Die Widgets laden nicht: ${fehler}`);
  return WIDGETS.filter((id) => seiten[id].html.includes(MARKE));
}

test("Nach dem Vorab-Schritt lädt Hermes seine Widgets, ohne esbuild zu starten, und sie sind dieselben wie ohne", ZEITGRENZE, async () => {
  await mitWidgetProbe(async (probe) => {
    const heute = await probe.ladeOhneVorladen();
    assert.ok(heute.esbuildStarts > 0, `Ohne Vorab-Schritt baut esbuild die Widgets, gezählte Starts: ${heute.esbuildStarts}`);
    for (const id of WIDGETS) assert.match(heute.seiten[id].html, /<script>/, `${id} trägt ohne Vorab-Schritt seinen Code`);
    await probe.vorabUmwandeln();
    const { esbuildStarts, seiten } = await probe.ladeMitVorladen();
    assert.equal(esbuildStarts, 0, "Starts von esbuild nach dem Vorab-Schritt");
    assert.deepEqual(seiten, heute.seiten);
  });
});

test("Ohne Vorab-Schritt baut Hermes seine Widgets wie bisher selbst, auch mit gesetztem Vorladen", ZEITGRENZE, async () => {
  await mitWidgetProbe(async (probe) => {
    assert.deepEqual(await probe.ladeMitVorladen(), await probe.ladeOhneVorladen());
  });
});

for (const { was, datei, zusatz, betroffen } of [
  { was: "eine Datei des Widgets", datei: "src/ui/widgets/my-number/karte.ts", zusatz: `\nObject.assign(globalThis, { probe: "${MARKE}" });\n`, betroffen: ["my-number"] },
  { was: "ein gemeinsames Modul, das alle Widgets importieren", datei: "src/ui/widgets/gemeinsam/rufnummer.ts", zusatz: `\nObject.assign(globalThis, { probe: "${MARKE}" });\n`, betroffen: WIDGETS },
  { was: "das Aussehen des Widgets", datei: "src/ui/widgets/my-number/aussehen.css", zusatz: `\n.${MARKE}{color:red}\n`, betroffen: ["my-number"] },
]) {
  test(`Ändert sich nach dem Vorab-Schritt ${was}, zeigt die Seite die Änderung, und zurückgeändert wieder den alten Stand`, ZEITGRENZE, async () => {
    await mitWidgetProbe(async (probe) => {
      await probe.vorabUmwandeln();
      const unveraendert = await probe.ladeMitVorladen();
      assert.equal(unveraendert.esbuildStarts, 0, "Starts von esbuild vor der Änderung");
      const pfad = join(probe.repo, datei);
      const original = readFileSync(pfad, "utf8");
      writeFileSync(pfad, original + zusatz);
      assert.deepEqual(widgetsMitMarke(await probe.ladeMitVorladen()), betroffen, "Widgets mit der Änderung");
      writeFileSync(pfad, original);
      assert.deepEqual(await probe.ladeMitVorladen(), unveraendert, "zurückgeändert");
    });
  });
}

for (const { was, zerstoere } of [
  { was: "Hat eine Widget-Datei nach dem Vorab-Schritt einen Syntaxfehler", zerstoere: (pfad) => writeFileSync(pfad, "export const = ;\n") },
  { was: "Fehlt eine Widget-Datei nach dem Vorab-Schritt", zerstoere: (pfad) => rmSync(pfad) },
]) {
  test(`${was}, bricht Hermes mit derselben Meldung ab wie ohne ihn`, ZEITGRENZE, async () => {
    await mitWidgetProbe(async (probe) => {
      await probe.vorabUmwandeln();
      assert.equal((await probe.ladeMitVorladen()).esbuildStarts, 0, "Starts von esbuild vor dem Fehler");
      zerstoere(join(probe.repo, "src/ui/widgets/my-number/karte.ts"));
      const { fehler } = await probe.ladeMitVorladen();
      assert.match(String(fehler), /^Widget my-number lässt sich nicht bündeln: [^]*karte\.ts/);
      assert.equal(fehler, (await probe.ladeOhneVorladen()).fehler);
    });
  });
}
