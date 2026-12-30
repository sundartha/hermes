import assert from "node:assert/strict";
import { test } from "node:test";

import { commitAll, probeRepository, runIn, writeFiles } from "../gemeinsam/umgebung.mjs";
import { jsonAttrappe, lockfile, werkzeugLaufen } from "./werkzeug-probe.js";

const PAKET = "frisch-veroeffentlicht";
const VERSION = "1.0.0";
const MS_PRO_STUNDE = 3_600_000;
const EXIT_OK = 0;
const EXIT_BEFUND = 1;

async function neueVersionPruefen(context, alterStunden) {
  const verzeichnis = probeRepository(context, {
    "package-lock.json": lockfile({}),
    "ausnahmen.json": "[]",
  });
  const basis = runIn(verzeichnis, "git", ["rev-parse", "HEAD"]).stdout.trim();
  const veroeffentlicht = new Date(Date.now() - alterStunden * MS_PRO_STUNDE).toISOString();
  const registry = await jsonAttrappe(context, () => ({ time: { [VERSION]: veroeffentlicht } }));
  const resolved = `${registry}/${PAKET}/-/${PAKET}-${VERSION}.tgz`;
  writeFiles(verzeichnis, {
    "package-lock.json": lockfile({ [`node_modules/${PAKET}`]: { version: VERSION, resolved } }),
  });
  commitAll(verzeichnis, "Neue Version");
  const argumente = ["--basis", basis, "--registry", registry, "--ausnahmen", "ausnahmen.json"];
  return werkzeugLaufen("lockfile-alter.mjs", argumente, { cwd: verzeichnis });
}

test("SG-19 Lockfile mit einer neuen Version wird abgelehnt, solange sie keine 7 Tage (168 Stunden) veröffentlicht ist", async (context) => {
  const abgelagert = await neueVersionPruefen(context, 169);
  assert.equal(abgelagert.status, EXIT_OK, abgelagert.ausgabe);
  const frisch = await neueVersionPruefen(context, 167);
  assert.equal(frisch.status, EXIT_BEFUND, frisch.ausgabe);
  assert.match(frisch.ausgabe, new RegExp(`${PAKET}@${VERSION}: `));
});
