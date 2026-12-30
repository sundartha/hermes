import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { erfundeneWebsite, KAUFSEITEN_UND_DATEIEN } from "./erfundene-website.js";
import { WERTE_DER_LASTLAEUFE } from "./ersatz-attrappe.js";
import { dockerMitschrift, echtesDockerMitEingriff, mitBeobachter, nachbauBisZumEnde, ohneDocker } from "./nachbau-hilfe.js";
import { ressourcenTabelle } from "./ressourcen-welt.js";

const PROGRAMM = join(ROOT, "scripts/last/ansturm.mjs");
const ZEITGRENZE_MS = 900_000;
const START_DES_LETZTEN_KAEUFERS_MS = 40_000;
const ANKUNFT_FRIST_MS = 60_000;
const NUMMER_FRIST_MS = 3_600_000;
const STARTET_CONTAINER = /^(run|create|start)\b/m;
const STAPELZEILE = /^\s+at .+:\d+:\d+\)?$/m;
const ABBAU_SCHEITERT = `"rm "*) echo "Container lässt sich nicht entfernen" >&2; exit 1 ;;`;
const ERLAUBTER_BEREICH = /\b1\b.*\b5\.?000\b/;
const BAUBEFEHL = /npm (?=.*apps\/web).*\brun build\b/;

const MIB = 1024 * 1024;
const HOECHSTENS_PROZENT = 110;
const GROESSE_DER_PRODUKTION = Object.freeze({ server: { anzahl: 2, cpu: 0.5, speicherMb: 512 }, datenbank: { cpu: 0.1, speicherMb: 256 } });
const ZWEI_SERVER = Object.freeze({ server: { anzahl: 2, cpu: 0.5, speicherMb: 512 }, datenbank: { cpu: 0.5, speicherMb: 1024 } });

const gelesen = (datei) => (existsSync(datei) ? readFileSync(datei, "utf8") : "");

test("Ansturm im Nachbau: 3 Käufer kaufen bei zwei Hermes und einer Datenbank in der Größe der Produktion", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const ergebnisse = neuerTempOrdner();
  const zusammenfassung = join(neuerTempOrdner(), "zusammenfassung.md");
  const docker = echtesDockerMitEingriff(t);
  const { k6Befehl, beobachtung: leseBeobachtung } = mitBeobachter("kauf");
  const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "3", `--groesse=${JSON.stringify(GROESSE_DER_PRODUKTION)}`, "--website", erfundeneWebsite(), "--ergebnisse", ergebnisse, "--", ...k6Befehl], { pfad: docker.pfad, programm: PROGRAMM, umgebung: { GITHUB_STEP_SUMMARY: zusammenfassung } });
  const beobachtung = leseBeobachtung(lauf);
  assert.equal(lauf.status, 0, `der Ansturm endet mit 0:\n${lauf.ausgabe}`);
  const ergebnis = JSON.parse(readFileSync(join(ergebnisse, "ergebnis.json"), "utf8"));

  await t.test("es laufen zwei Hermes mit je 0,5 CPU und 512 MB und eine Datenbank mit 0,1 CPU und 256 MB", () => {
    const { server, container } = beobachtung;
    const hermes = { nanoCpus: 500_000_000, speicher: 512 * MIB, speicherMitAuslagerung: 512 * MIB };
    assert.deepEqual({ server: server.map(({ grenzen }) => grenzen), datenbank: container.postgres.grenzen }, { server: [hermes, hermes], datenbank: { nanoCpus: 100_000_000, speicher: 256 * MIB, speicherMitAuslagerung: 256 * MIB } });
  });

  await t.test("das Ergebnis nennt die gemessene Größe", () => {
    assert.deepEqual(ergebnis.groesse, GROESSE_DER_PRODUKTION);
  });

  await t.test("unter der Adresse der Käufer antworten beide Server, und der Ersatz-Server schickt seine Meldungen an dieselbe Adresse", () => {
    const { instanzen, ersatzKenntHermesUnterDerselbenAdresse } = beobachtung;
    assert.deepEqual({ antwortende: instanzen.length, ersatzKenntHermesUnterDerselbenAdresse }, { antwortende: 2, ersatzKenntHermesUnterDerselbenAdresse: true }, `/healthz nannte die Instanzen ${instanzen.join(", ")}`);
  });

  await t.test("beide Server wissen, dass sie zu zweit sind, und teilen sich wie in der Produktion eine Warteschlange in der Datenbank", () => {
    const einstellungen = beobachtung.server.map(({ umgebung: { SERVER_INSTANCES, QUEUE_BACKEND } }) => ({ SERVER_INSTANCES, QUEUE_BACKEND }));
    assert.deepEqual(einstellungen, [{ SERVER_INSTANCES: "2", QUEUE_BACKEND: "pgboss" }, { SERVER_INSTANCES: "2", QUEUE_BACKEND: "pgboss" }]);
  });

  await t.test("alle 3 kommen in ihrem Konto an, und weder Hermes noch der Ersatz-Server weist dabei etwas ab", () => {
    const { kaeufer, angekommen, abgewieseneStripeMeldungen, abgewieseneStripeAufrufe } = ergebnis;
    assert.deepEqual({ kaeufer, angekommen, abgewieseneStripeMeldungen, abgewieseneStripeAufrufe }, { kaeufer: 3, angekommen: 3, abgewieseneStripeMeldungen: 0, abgewieseneStripeAufrufe: 0 }, lauf.ausgabe);
  });

  await t.test("das Ergebnis nennt Durchschnitt und p95 der Wartezeit nach dem Bezahlen", () => {
    const { durchschnitt, p95 } = ergebnis.wartezeitMs;
    assert.ok(durchschnitt > 0 && durchschnitt <= p95 && p95 <= ANKUNFT_FRIST_MS, `beide liegen zwischen 0 und 60 Sekunden, waren ${durchschnitt} und ${p95} ms`);
  });

  await t.test("das Ergebnis nennt die Zeit ab Beginn der Last, bis alle 3 eine Rufnummer haben", () => {
    const { anzahl, alleNachMs } = ergebnis.rufnummern;
    assert.equal(anzahl, 3);
    assert.ok(alleNachMs > START_DES_LETZTEN_KAEUFERS_MS && alleNachMs <= NUMMER_FRIST_MS, `der letzte Käufer beginnt erst nach 40 Sekunden, alle hatten eine Nummer nach ${alleNachMs} ms`);
  });

  await t.test("jeder Käufer lädt die ganze Website ohne Fehler, und ihre 3 Dateien unter /_astro/ zählen als aus dem Zwischenspeicher geladen", () => {
    const { dateienJeKaeufer, dateienAusZwischenspeicher, gescheiterteLadevorgaenge } = ergebnis;
    assert.deepEqual({ dateienJeKaeufer, dateienAusZwischenspeicher, gescheiterteLadevorgaenge }, { dateienJeKaeufer: KAUFSEITEN_UND_DATEIEN.length, dateienAusZwischenspeicher: 3, gescheiterteLadevorgaenge: 0 });
  });

  await t.test("das Ergebnis nennt CPU und Speicher beider Server und der Datenbank in Prozent ihrer Grenze", () => {
    const { server, datenbank } = ergebnis.ressourcen;
    for (const [name, wert] of Object.entries({ serverCpu: server.cpu, serverSpeicher: server.speicher, datenbankCpu: datenbank.cpu, datenbankSpeicher: datenbank.speicher })) {
      const { durchschnittProzent, hoechstProzent } = wert;
      assert.ok(durchschnittProzent > 0 && hoechstProzent >= durchschnittProzent && hoechstProzent <= HOECHSTENS_PROZENT, `${name} liegt zwischen 0 und ${HOECHSTENS_PROZENT} %, war ${JSON.stringify(wert)}`);
    }
  });

  await t.test("die Server melden Ereignisschleife, wartende Datenbankzugriffe und Warteschlange, und die Datenbank Verbindungen, Sperren, Abbrüche und Deadlocks", () => {
    const { server, datenbank } = ergebnis.ressourcen;
    const { eventloopP99Ms, dbPoolWartend, warteschlangeAlterS } = server;
    const { verbindungenOffen, verbindungenWartend, abgebrocheneTransaktionen, deadlocks } = datenbank;
    const werte = { eventloopP99Ms, dbPoolWartend, warteschlangeAlterS, verbindungenOffen, verbindungenWartend, abgebrocheneTransaktionen, deadlocks };
    const fehlend = Object.entries(werte).filter(([, wert]) => !((wert?.hoechst ?? wert?.wert) >= 0));
    assert.deepEqual(fehlend, []);
    assert.ok(eventloopP99Ms.hoechst > 0 && verbindungenOffen.hoechst >= 1, `gemessen ist das laufende Hermes, war ${JSON.stringify(werte)}`);
  });

  await t.test("der Ersatz-Server rechnet seine CPU auf den einen Kern um, den er nutzen kann", () => {
    assert.deepEqual(ergebnis.ressourcen.ersatz.cpuAnzahl, { wert: 1 });
  });

  await t.test("die Seite des Laufs zeigt die Tabelle mit den Messwerten", () => {
    const tabelle = ressourcenTabelle(gelesen(zusammenfassung));
    assert.match(tabelle.server().auslastung, /CPU: höchstens .+ %, im Durchschnitt .+ %/);
    assert.match(tabelle.datenbank().auslastung, /CPU: höchstens .+ %, im Durchschnitt .+ %/);
  });

  await t.test("die Seite des Laufs sagt, wie viele ankamen", () => {
    assert.match(gelesen(zusammenfassung), /3 von 3 Käufern kamen angemeldet in ihrem Konto an/);
  });

  await t.test("jeder Käufer bekommt genau eine Bestellbestätigung mit PDF im Anhang", () => {
    const empfaenger = beobachtung.mailsMitPdf.map((adresse) => adresse.replace(/^k6-.+-kaeufer-/, "kaeufer-"));
    assert.deepEqual(empfaenger.sort(), ["kaeufer-0@last.invalid", "kaeufer-1@last.invalid", "kaeufer-2@last.invalid"]);
  });

  await t.test("Hermes bremst wie in der Produktion, und die Anbieter antworten so langsam wie echte und ohne Fehler", () => {
    const { RATE_LIMIT_PER_MIN, LOGIN_RATE_LIMIT_PER_MIN } = beobachtung.container.hermes.umgebung;
    assert.deepEqual({ RATE_LIMIT_PER_MIN, LOGIN_RATE_LIMIT_PER_MIN }, { RATE_LIMIT_PER_MIN: undefined, LOGIN_RATE_LIMIT_PER_MIN: undefined }, "ohne eigene Werte gelten die Standardbremsen des Codes");
    assert.deepEqual(beobachtung.ersatzWerte, WERTE_DER_LASTLAEUFE);
  });

  await t.test("während der Käufe begrenzt der Ersatz-Server die Aufrufe wie Stripe", () => {
    assert.equal(beobachtung.stripeGrenzen, "echt");
  });

  await t.test("danach läuft kein Container und kein Prozess des Aufbaus mehr", () => {
    assert.deepEqual({ container: docker.uebrig(), prozesse: lauf.uebrigeProzesse }, { container: [], prozesse: [] });
  });
});

for (const kaeufer of ["0", "-1", "1,5", "abc", "5001"]) {
  test(`Ansturm im Nachbau: --kaeufer ${kaeufer} lehnt das Programm mit dem erlaubten Bereich ab, bevor ein Container startet`, async (t) => {
    const { pfad, aufrufe } = dockerMitschrift();
    const lauf = await nachbauBisZumEnde(t, ["--kaeufer", kaeufer, "--website", erfundeneWebsite(), "--ergebnisse", neuerTempOrdner()], { pfad, programm: PROGRAMM });
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.ausgabe, ERLAUBTER_BEREICH, `die Meldung nennt den Bereich von 1 bis 5000:\n${lauf.ausgabe}`);
    assert.doesNotMatch(lauf.ausgabe, STAPELZEILE, "die Meldung ist ein Satz und kein Absturz");
    assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  });
}

for (const [fall, groesse] of [
  ["leer, weil der Job davor keine Größe geliefert hat", ""],
  ["kein JSON", "0.5c-512mb"],
  ["ohne Datenbank", JSON.stringify({ server: GROESSE_DER_PRODUKTION.server })],
  ["mit 0 Servern", JSON.stringify({ ...GROESSE_DER_PRODUKTION, server: { anzahl: 0, cpu: 0.5, speicherMb: 512 } })],
  ["mit einer Datenbank ohne CPU", JSON.stringify({ ...GROESSE_DER_PRODUKTION, datenbank: { cpu: 0, speicherMb: 256 } })],
]) {
  test(`Ansturm im Nachbau: ist die Größe ${fall}, lehnt das Programm sie ab, statt still eine andere zu messen`, async (t) => {
    const { pfad, aufrufe } = dockerMitschrift();
    const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "3", `--groesse=${groesse}`, "--website", erfundeneWebsite(), "--ergebnisse", neuerTempOrdner()], { pfad, programm: PROGRAMM });
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.ausgabe, /--groesse braucht/, `die Meldung sagt, was --groesse braucht:\n${lauf.ausgabe}`);
    assert.doesNotMatch(lauf.ausgabe, STAPELZEILE, "die Meldung ist ein Satz und kein Absturz");
    assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  });
}

for (const { fall, last, groesse, genannt } of [
  { fall: "der zweite Server", last: "zweiter-server-endet", groesse: [`--groesse=${JSON.stringify(ZWEI_SERVER)}`], genannt: "Hermes 2" },
  { fall: "der Verteiler vor einem einzelnen Server", last: "verteiler-endet", groesse: [], genannt: "Verteiler" },
]) {
  test(`Ansturm im Nachbau: fällt während der Last ${fall} aus, endet der Lauf rot und nennt ihn mit seinen letzten Protokollzeilen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (ohneDocker(t)) return;
    const ergebnisse = neuerTempOrdner();
    const docker = echtesDockerMitEingriff(t);
    const { k6Befehl, beobachtung } = mitBeobachter(last);
    const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "1", ...groesse, "--website", erfundeneWebsite(), "--ergebnisse", ergebnisse, "--", ...k6Befehl], { pfad: docker.pfad, programm: PROGRAMM });
    const letzteZeile = beobachtung(lauf).protokoll.at(-1);
    assert.notEqual(lauf.status, 0, lauf.ausgabe);
    assert.match(gelesen(join(ergebnisse, "bericht.md")), new RegExp(`^Kein Ergebnis\\. ${genannt} ist während der Last ausgefallen`), lauf.ausgabe);
    assert.ok(letzteZeile && lauf.ausgabe.includes(letzteZeile), `die Meldung zeigt die letzte Protokollzeile (${letzteZeile}):\n${lauf.ausgabe}`);
    assert.ok(!existsSync(join(ergebnisse, "ergebnis.json")), "ohne alle Teile ist die Messung wertlos und wird nicht geschrieben");
    assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Aufbaus mehr");
  });
}

test("Ansturm im Nachbau: fehlt bei Hermes eine Datei unter /_astro/, endet der Lauf rot, bevor ein Käufer kommt, und nennt Datei und Status", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const ergebnisse = neuerTempOrdner();
  const lastBegann = join(neuerTempOrdner(), "last-begann");
  const website = erfundeneWebsite();
  appendFileSync(join(website, "app/index.html"), '<img src="/_astro/fehlt.webp" alt="">');
  const { pfad } = echtesDockerMitEingriff(t);
  const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "1", "--website", website, "--ergebnisse", ergebnisse, "--", "touch", lastBegann], { pfad, programm: PROGRAMM });
  assert.notEqual(lauf.status, 0, lauf.ausgabe);
  assert.match(gelesen(join(ergebnisse, "bericht.md")), /^Kein Ergebnis\. .*\/_astro\/fehlt\.webp.*\b404\b/, lauf.ausgabe);
  assert.ok(!existsSync(lastBegann), "der Lasttreiber startet nicht");
});

test("Ansturm im Nachbau: lässt sich nach der Messung ein Container nicht entfernen, endet das Programm rot, und nur der Bericht nennt noch Zahlen und Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const ergebnisse = neuerTempOrdner();
  const zusammenfassung = join(neuerTempOrdner(), "zusammenfassung.md");
  const { pfad } = echtesDockerMitEingriff(t, () => ABBAU_SCHEITERT);
  const { k6Befehl } = mitBeobachter("k6");
  const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "1", "--website", erfundeneWebsite(), "--ergebnisse", ergebnisse, "--", ...k6Befehl], { pfad, programm: PROGRAMM, umgebung: { GITHUB_STEP_SUMMARY: zusammenfassung } });
  assert.notEqual(lauf.status, 0, `ein gescheiterter Abbau ist kein Erfolg:\n${lauf.ausgabe}`);
  assert.match(lauf.ausgabe, /Container lässt sich nicht entfernen/, "die Meldung nennt den Grund von Docker");
  assert.ok(!existsSync(join(ergebnisse, "ergebnis.json")), "ergebnis.json gibt es nur, wenn der ganze Durchgang gelungen ist");
  const bericht = gelesen(join(ergebnisse, "bericht.md"));
  assert.match(bericht, /1 von 1 Käufern kamen angemeldet in ihrem Konto an/);
  assert.match(bericht.trimEnd().split("\n").at(-1), /^Die Messung ist fertig, danach ist der Lauf gescheitert\. .*Container lässt sich nicht entfernen/, "die letzte Zeile des Berichts nennt den Grund");
  assert.match(gelesen(zusammenfassung), /1 von 1 /, "auch die Seite des Laufs zeigt das Ergebnis");
});

test("Ansturm im Nachbau: lässt sich der Ergebnisordner nicht anlegen, endet das Programm mit dem Pfad, bevor ein Container startet", async (t) => {
  const belegt = join(neuerTempOrdner(), "ergebnisse");
  writeFileSync(belegt, "eine Datei, kein Ordner");
  const { pfad, aufrufe } = dockerMitschrift();
  const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "3", "--website", erfundeneWebsite(), "--ergebnisse", belegt], { pfad, programm: PROGRAMM });
  assert.notEqual(lauf.status, 0);
  assert.ok(lauf.ausgabe.includes(belegt), `die Meldung nennt den Pfad:\n${lauf.ausgabe}`);
  assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
});

test("Ansturm im Nachbau: scheitert die Messung, steht der Grund auch im Ergebnisordner, damit am roten Lauf ein Artefakt liegt", async (t) => {
  const ergebnisse = join(neuerTempOrdner(), "ergebnisse");
  const { pfad } = dockerMitschrift();
  const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "3", "--website", erfundeneWebsite(), "--ergebnisse", ergebnisse], { pfad, programm: PROGRAMM });
  assert.notEqual(lauf.status, 0, `ohne Postgres gibt es keine Messung:\n${lauf.ausgabe}`);
  assert.match(gelesen(join(ergebnisse, "bericht.md")), /^Kein Ergebnis\. .*Postgres/, "bericht.md nennt den Teil, der nicht gestartet ist");
  assert.ok(!existsSync(join(ergebnisse, "ergebnis.json")), "ohne Messung gibt es keine Zahlen");
});

test("Ansturm im Nachbau: ist die Website nicht gebaut, nennt das Programm den Befehl zum Bauen, bevor ein Container startet", async (t) => {
  const { pfad, aufrufe } = dockerMitschrift();
  const lauf = await nachbauBisZumEnde(t, ["--kaeufer", "3", "--website", neuerTempOrdner(), "--ergebnisse", neuerTempOrdner()], { pfad, programm: PROGRAMM });
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.ausgabe, BAUBEFEHL, `die Meldung nennt den Befehl:\n${lauf.ausgabe}`);
  assert.doesNotMatch(lauf.ausgabe, STAPELZEILE, "die Meldung ist ein Satz und kein Absturz");
  assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
});
