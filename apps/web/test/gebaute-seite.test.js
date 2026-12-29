import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mitUmgebung } from "../../../test/helpers/pflicht-umgebung.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";

function emptyFolder(context) {
  const folder = mkdtempSync(join(tmpdir(), "website-dist-"));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test("Nennt WEBSITE_DIST eine gebaute Website, liest ein Website-Test genau diese, und nach seinem Aufräumen steht sie für die anderen Testdateien noch da", (context) => {
  const folder = emptyFolder(context);
  writeFileSync(join(folder, "index.html"), "vorab gebaut");

  const site = mitUmgebung({ WEBSITE_DIST: folder }, builtSite);
  removeBuild(site.workDir);

  assert.equal(site.distDir, folder);
  assert.equal(readFileSync(join(folder, "index.html"), "utf8"), "vorab gebaut");
});

test("Fehlt in WEBSITE_DIST die gebaute Website, bricht der Website-Test ab und nennt die Variable und den Ordner", (context) => {
  const folder = emptyFolder(context);

  assert.throws(() => mitUmgebung({ WEBSITE_DIST: folder }, builtSite), (error) => {
    assert.match(error.message, /WEBSITE_DIST/);
    assert.ok(error.message.includes(folder), `Die Meldung nennt ${folder} nicht: ${error.message}`);
    return true;
  });
});

test("Ohne WEBSITE_DIST baut ein Website-Test die Website selbst für die Live-Adresse und räumt sie danach weg", () => {
  const site = mitUmgebung({ WEBSITE_DIST: undefined }, builtSite);
  let homepage;
  try {
    homepage = readFileSync(join(site.distDir, "index.html"), "utf8");
  } finally {
    removeBuild(site.workDir);
  }

  assert.ok(homepage.includes('href="https://app.sundartha.com/auth/login"'), "Die Startseite verlinkt die Anmeldung nicht unter https://app.sundartha.com/auth/login");
  assert.equal(existsSync(site.distDir), false, `${site.distDir} steht nach dem Aufräumen noch da`);
});
