import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import { dateienDerSeite } from "../../../scripts/last/website-dateien.mjs";
import { builtSite, removeBuild } from "./gebaute-seite.js";

const { workDir, distDir } = builtSite();
after(() => removeBuild(workDir));

for (const seite of ["/", "/app/bezahlen", "/app"]) {
  test(`Der Lasttest findet zur Seite ${seite} der gebauten Website Skripte, Stylesheets, Schriften und Bilder, und jede dieser Dateien gibt es`, () => {
    const pfade = [...dateienDerSeite(distDir, seite)].map((datei) => datei.split("?")[0]);
    const gefunden = { Skripte: /\.js$/, Stylesheets: /\.css$/, Schriften: /\.(woff2|otf|ttf)$/, Bilder: /\.(png|webp|svg)$/ };
    const ohneTreffer = Object.keys(gefunden).filter((art) => !pfade.some((pfad) => gefunden[art].test(pfad)));
    assert.deepEqual(ohneTreffer, [], `gefunden wurden: ${pfade.join(", ")}`);
    assert.deepEqual(pfade.filter((pfad) => !existsSync(join(distDir, pfad))), [], "diese Dateien fehlen in der gebauten Website");
  });
}

test("Der Lasttest findet zur Startseite der gebauten Website auch das Skript desktop, das sie sofort nachlädt", () => {
  const skripte = dateienDerSeite(distDir, "/").filter((datei) => datei.endsWith(".js"));
  assert.ok(skripte.some((datei) => /^\/_astro\/desktop\.[^/]+\.js$/.test(datei)), `/_astro/desktop.<Prüfsumme>.js fehlt, gefunden wurden: ${skripte.join(", ")}`);
});
