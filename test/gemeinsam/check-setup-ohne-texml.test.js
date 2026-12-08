import { test } from "node:test";
import assert from "node:assert/strict";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { skriptLaufGegenPglite } from "./skript-lauf-pg.js";

test("npm run check nennt keine TeXML-Voice-Engine mehr", async () => {
  const { ausgabe } = await skriptLaufGegenPglite(await neueHermesDatenbank(), ["scripts/check-setup.js"]);
  assert.match(ausgabe, /Ergebnis:/);
  assert.doesNotMatch(ausgabe, /TeXML/);
  assert.doesNotMatch(ausgabe, /Voice-Engine: budget/);
});
