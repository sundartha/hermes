import { test } from "node:test";
import assert from "node:assert/strict";
import { withStoreLock } from "../../src/store/eingang.ts";
import { ohneZuWarten } from "./speicher-mit-haltestellen.js";

const verschachtelt = () =>
  withStoreLock(async () => {
    await Promise.resolve();
    return withStoreLock(() => "unerreichbar");
  });

test("Ein Schreibschritt, der in sich einen zweiten beginnt, bekommt sofort einen Fehler, statt ewig zu warten", async () => {
  await assert.rejects(ohneZuWarten(verschachtelt(), "der verschachtelte Schreibschritt wartet auf sich selbst"), /reentrant/i);
});

test("Nach diesem Fehler läuft der nächste Schreibschritt normal", async () => {
  await ohneZuWarten(verschachtelt(), "der verschachtelte Schreibschritt wartet auf sich selbst").catch(() => {});
  assert.equal(await ohneZuWarten(withStoreLock(() => "ok"), "der nächste Schreibschritt kommt nie dran"), "ok");
});

test("Zwei gleichzeitig begonnene Schreibschritte laufen nacheinander und vollständig", async () => {
  const ablauf = [];
  const schritt = (name) => async () => {
    ablauf.push(`${name}-start`);
    await Promise.resolve();
    ablauf.push(`${name}-end`);
  };
  await ohneZuWarten(Promise.all([withStoreLock(schritt("A")), withStoreLock(schritt("B"))]), "die zwei Schreibschritte enden nicht");
  assert.deepEqual(ablauf, ["A-start", "A-end", "B-start", "B-end"]);
});
