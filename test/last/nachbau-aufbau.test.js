import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";

import { baueAb, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { messeMitBeobachter, ohneDocker, starteNachbau, uebrigeContainer } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 480_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const AUSFUEHRBAR = 0o755;
const KUNDEN_MAIL = "kundin.nachbau@last.invalid";
const KONTEN_SQL = "SELECT count(*)::int AS zahl FROM account WHERE email = $1";

async function leiteWeiter(adresse, kopf = {}) {
  const antwort = await abrufMitFrist(adresse, { redirect: "manual", headers: kopf });
  await antwort.arrayBuffer();
  assert.equal(antwort.status, HTTP_WEITERLEITUNG, `${new URL(adresse).pathname} leitet beim Login weiter`);
  return antwort;
}

async function meldeKundenAn({ hermes }, email) {
  const start = await leiteWeiter(`${hermes}/auth/login`);
  const zumErsatz = new URL(start.headers.get("location"));
  zumErsatz.searchParams.set("login_hint", email);
  const zurueck = await leiteWeiter(zumErsatz.href);
  const cookies = start.headers.getSetCookie().map((eintrag) => eintrag.split(";")[0]);
  await leiteWeiter(zurueck.headers.get("location"), { cookie: cookies.join("; ") });
}

async function kontenMit({ datenbank }, email) {
  const { rows } = await mitVerbindung(datenbank, (verbindung) => verbindung.query(KONTEN_SQL, [email]));
  return rows[0].zahl;
}

async function starteZwei(t) {
  const starts = await Promise.allSettled([starteAufbau({ verzeichnis: ROOT }), starteAufbau({ verzeichnis: ROOT })]);
  const aufbauten = starts.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
  t.after(() => Promise.all(aufbauten.map((aufbau) => baueAb(aufbau))));
  assert.deepEqual(starts.filter(({ status }) => status === "rejected").map(({ reason }) => reason.message), [], "beide Aufbauten starten");
  return aufbauten;
}

function dockerMitschrift() {
  const ordner = neuerTempOrdner();
  const mitschrift = join(ordner, "aufrufe");
  writeFileSync(join(ordner, "docker"), `#!/bin/sh\necho "$@" >> '${mitschrift}'\n`, { mode: AUSFUEHRBAR });
  return { pfad: `${ordner}${delimiter}${process.env.PATH}`, aufrufe: () => (existsSync(mitschrift) ? readFileSync(mitschrift, "utf8") : "") };
}

test("Nachbau: zwei gleichzeitig gestartete Aufbauten sind beide erreichbar und teilen weder Adressen noch Container noch Kunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const [erster, zweiter] = await starteZwei(t);

  for (const { hermes } of [erster, zweiter]) assert.equal((await abrufMitFrist(`${hermes}/healthz`)).status, HTTP_OK, `Hermes antwortet unter ${hermes}`);
  const eigenes = ({ hermes, ersatz, datenbank, container }) => [hermes, ersatz, datenbank, container.hermes, container.postgres];
  const alles = [...eigenes(erster), ...eigenes(zweiter)];
  assert.equal(new Set(alles).size, alles.length, `jede Adresse und jeder Containername kommt nur einmal vor: ${alles.join(", ")}`);

  await meldeKundenAn(erster, KUNDEN_MAIL);
  assert.equal(await kontenMit(erster, KUNDEN_MAIL), 1, "der Kunde steht in der Datenbank des ersten Aufbaus");
  assert.equal(await kontenMit(zweiter, KUNDEN_MAIL), 0, "der Kunde des ersten Aufbaus fehlt im zweiten");
});

test("Nachbau: scheitert die Last, endet das Programm nicht mit 0 und lässt keinen Container zurück", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const { lauf, beobachtung } = await messeMitBeobachter(t, { verzeichnis: ROOT, last: "scheitert" });
  assert.notEqual(lauf.status, 0, `eine gescheiterte Last ist kein Erfolg:\n${lauf.ausgabe}`);
  assert.deepEqual(uebrigeContainer(beobachtung), [], "auch nach einer gescheiterten Last gibt es keinen Container des Aufbaus mehr");
});

test("Nachbau: eine unbekannte Art endet mit art_unbekannt, bevor ein Container startet", async () => {
  const { pfad, aufrufe } = dockerMitschrift();
  const lauf = await starteNachbau(["--verzeichnis", ROOT, "--art", "Vergleich", "--ergebnis", join(neuerTempOrdner(), "ergebnis.json")], { PATH: pfad });
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.ausgabe, /art_unbekannt/);
  assert.doesNotMatch(aufrufe(), /\b(run|create|start)\b/, "Docker startet keinen Container");
});
