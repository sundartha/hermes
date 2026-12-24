import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSite, removeBuild } from "./gebaute-seite.js";

const PNG_SIGNATUR = "89504e470d0a1a0a";
const BILDER = [
  "bueste-alexander",
  "bueste-aphrodite",
  "bueste-caesar",
  "bueste-marcus",
  "bueste-napoleon",
  "bueste-socrates",
  "fliesen",
  "fluegel",
];

describe("Bilder der Kundenmails auf der gebauten Website", () => {
  let build;

  before(() => {
    build = buildSite(".mail-bilder-", "dist");
  });

  after(() => removeBuild(build?.workDir));

  for (const name of BILDER) {
    test(`/mail/${name}.png ist ein PNG`, () => {
      const datei = join(build.distDir, "mail", `${name}.png`);
      assert.ok(existsSync(datei), `/mail/${name}.png fehlt auf der Website, Kundenmails zeigen dort kein Bild`);
      assert.ok(
        readFileSync(datei).toString("hex").startsWith(PNG_SIGNATUR),
        `/mail/${name}.png ist kein PNG, Mailprogramme können es nicht anzeigen`,
      );
    });
  }
});
