import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { ROOT } from "../helpers.js";
import { probeZaehltAlsJsonNutzer } from "../helpers/json-nutzung-probe.js";
import { anfrage } from "./zwei-prozesse.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const HILFE = "vorgaenger.js";
const NEUE_FASSUNGEN = ["vorgaengerStartenAufPostgres", "neuStartenAufPostgres", "neuUndVorgaengerAufPostgres"];
const ALTE_FASSUNGEN = ["vorgaengerStarten", "neuStarten", "neuUndVorgaenger"];
const ANRUFPAUSE = "/intern/anrufpause";
const COMMIT_KENNUNG = /^[0-9a-f]{40}$/;

async function neueFassungen() {
  const { vorgaengerStartenAufPostgres, neuStartenAufPostgres, neuUndVorgaengerAufPostgres } = await import(
    "./vorgaenger.js"
  );
  const fassungen = { vorgaengerStartenAufPostgres, neuStartenAufPostgres, neuUndVorgaengerAufPostgres };
  for (const name of NEUE_FASSUNGEN) {
    assert.equal(typeof fassungen[name], "function", `${HILFE} bietet ${name} an, die Hermes auf Postgres startet`);
  }
  return fassungen;
}

function liegtImRepo(verzeichnis) {
  const relativ = path.relative(ROOT, verzeichnis);
  return !relativ.startsWith("..") && !path.isAbsolute(relativ);
}

async function anrufpause(prozess, koerper) {
  const antwort = await anfrage(prozess, ANRUFPAUSE, koerper ? { methode: "POST", koerper } : {});
  assert.equal(antwort.status, HTTP_OK, `${ANRUFPAUSE} antwortet mit ${HTTP_OK}`);
  return (await antwort.json()).an;
}

test(
  "Vorgaenger auf echtem Postgres: was der Vorgaenger ueber HTTP anlegt, liest der Nachfolger ueber HTTP auf derselben Datenbank",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const { neuUndVorgaengerAufPostgres } = await neueFassungen();
    const prozesse = await neuUndVorgaengerAufPostgres(t);
    if (!prozesse) return;
    const { neu, vorgaenger } = prozesse;
    assert.equal(await anrufpause(neu, undefined), false, "vor dem Anlegen ist keine Anrufpause gesetzt");
    assert.equal(await anrufpause(vorgaenger, { an: true }), true, "der Vorgaenger legt die Anrufpause an");
    assert.equal(await anrufpause(neu, undefined), true, "der Nachfolger liest die Anrufpause des Vorgaengers");
  },
);

test(
  "Vorgaenger auf echtem Postgres: der Vorgaenger meldet seinen Commit und laeuft aus einem eigenen Wurzelverzeichnis ausserhalb des Repos",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const { neuStartenAufPostgres, vorgaengerStartenAufPostgres } = await neueFassungen();
    const neuer = await neuStartenAufPostgres(t);
    if (!neuer) return;
    const hooks = [];
    t.after(async () => {
      for (const hook of hooks.splice(0)) await hook();
    });
    const vorgaenger = await vorgaengerStartenAufPostgres(
      { after: (hook) => hooks.push(hook) },
      { adresse: neuer.db.adresse, env: {} },
    );
    assert.match(vorgaenger.commit, COMMIT_KENNUNG, "der Vorgaenger meldet seinen Commit");
    assert.equal(fs.existsSync(vorgaenger.wurzel), true, "das Wurzelverzeichnis besteht waehrend des Tests");
    assert.equal(liegtImRepo(vorgaenger.wurzel), false, "das Wurzelverzeichnis liegt ausserhalb des Repos");
    assert.equal((await (await anfrage(vorgaenger, "/healthz")).json()).ok, true, "der Vorgaenger antwortet");
    for (const hook of hooks.splice(0)) await hook();
    assert.equal(fs.existsSync(vorgaenger.wurzel), false, "nach dem Test ist das Wurzelverzeichnis entfernt");
  },
);

test("Vorgaenger-Hilfe: die Fassungen auf Postgres zaehlen fuer die JSON-Ratsche nicht als Nutzung, die alten weiter", async () => {
  await neueFassungen();
  assert.equal(probeZaehltAlsJsonNutzer(HILFE, NEUE_FASSUNGEN), false, "nur neue Fassungen: kein JSON-Nutzer");
  for (const name of ALTE_FASSUNGEN) {
    assert.equal(probeZaehltAlsJsonNutzer(HILFE, [name]), true, `${name} zaehlt weiter als JSON-Nutzer`);
  }
});
