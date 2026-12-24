import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BEOBACHTER = fileURLToPath(new URL("../helpers/netz-beobachter.cjs", import.meta.url));

function leseProtokoll(protokoll) {
  if (!fs.existsSync(protokoll)) return [];
  const zeilen = fs.readFileSync(protokoll, "utf8").split("\n");
  return zeilen.filter(Boolean).map((zeile) => JSON.parse(zeile));
}

export function beobachterUmgebung() {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "netz-"));
  const protokoll = path.join(ordner, "netz.jsonl");
  const env = {
    NODE_OPTIONS: `--require "${BEOBACHTER}"`,
    NETZ_BEOBACHTER_LOG: protokoll,
  };
  return { env, ordner, eintraege: () => leseProtokoll(protokoll) };
}

export function pruefeNurLokal(eintraege) {
  assert.ok(
    eintraege.some((eintrag) => eintrag.art === "start"),
    "Beobachter im Server nicht geladen",
  );
  assert.deepEqual(
    eintraege.filter((eintrag) => eintrag.extern),
    [],
    "Ziel ausserhalb dieses Rechners angesprochen",
  );
  assert.deepEqual(
    eintraege.filter((eintrag) => eintrag.art === "env-datei"),
    [],
    "Server hat versucht, eine .env zu lesen",
  );
}
