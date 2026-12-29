import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { baueAb, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { legeBestandAb } from "./bestand-ablegen.js";
import { fuelleBestand, gibJedemKundenEineNummer } from "./bestand-fuellen.mjs";
import { artefakt } from "./github-artefakte.js";
import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";
import { commitMitStartbefehl, git, npmMitPaketenDesLaufs, pruefeAufgeraeumt, pruefeGrundBeiSeite, standDesLaufs, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 1_200_000;
const RUNDEN = [1, 2, 3];
const KUNDEN = 1000;
const COMMIT_DES_ABBILDS = "0123456789abcdef0123456789abcdef01234567";
const LINK = "https://github.com/sundartha/hermes/commit/";
const FRIST_S = 90;
const LAST_BEGINNT = "/last-beginnt";
const AUS_WELCHEM_HERMES = /^\/(?<commit>[0-9a-f]+)\/(?<port>\d+)(?<pfad>\/.*)$/;
const NUMMERN_PFAD = /^\/v1\/convai\/phone-numbers(?:\/phnum_bestand_\d+)?$/;
const NUMMERNLISTE = "/v1/convai/phone-numbers";
const WEITERGELEITETE_KOEPFE = ["xi-api-key", "content-type"];
const JEDE_KUNDENNUMMER_HAT_EINEN_BELEG_SQL = "UPDATE number SET el_inbound_trunk_belegt_at = now(), el_inbound_trunk_zugang_fp = 'beim Aufbau des Abbilds' WHERE provider_agent_phone_number_id IS NOT NULL";
const EIN_BELEG_BRAUCHT_LANGE_SQL = `CREATE FUNCTION probe_langsam() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(25); RETURN NEW; END $$;
  CREATE TRIGGER probe_langsam BEFORE UPDATE OF el_inbound_trunk_belegt_at ON number FOR EACH ROW WHEN (OLD.id = 'nummer-999') EXECUTE FUNCTION probe_langsam()`;
const HERMES_GLEICHT_NIE_AB = `node -e "require('node:http').createServer((anfrage, antwort) => antwort.end('ok')).listen(process.env.PORT, '127.0.0.1')"`;
const HERMES_GLEICHT_ENDLOS_AB = `node -e "
  require('node:http').createServer((anfrage, antwort) => antwort.end('ok')).listen(process.env.PORT, '127.0.0.1');
  setInterval(() => fetch(process.env.ELEVENLABS_API_BASE + '/v1/convai/phone-numbers/phnum_bestand_1').catch(() => undefined), 500);
"`.replaceAll("\n", " ");
const HERMES_GLEICHT_MIT_EINER_LISTE_AB = `node -e "
  require('node:http').createServer((anfrage, antwort) => antwort.end('ok')).listen(process.env.PORT, '127.0.0.1');
  fetch(process.env.ELEVENLABS_API_BASE + '/v1/convai/phone-numbers');
"`.replaceAll("\n", " ");

async function legeBestandAn(t) {
  const aufbau = await starteAufbau({ verzeichnis: ROOT, ohneCpuGrenze: true });
  t.after(() => baueAb(aufbau));
  await mitVerbindung(aufbau.datenbank, async (verbindung) => {
    await fuelleBestand(verbindung);
    await gibJedemKundenEineNummer(verbindung);
    await verbindung.query(JEDE_KUNDENNUMMER_HAT_EINEN_BELEG_SQL);
    await verbindung.query(EIN_BELEG_BRAUCHT_LANGE_SQL);
  });
  const { inhalt, ordner, erstellt } = await legeBestandAb(aufbau, { stufe: "S1", commit: COMMIT_DES_ABBILDS, alterTage: 3 });
  return { inhalt, github: { artefakte: [artefakt({ lauf: 1, erstellt })], ordner } };
}

async function leiteWeiter(anfrage, antwort, adresse) {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  const headers = Object.fromEntries(WEITERGELEITETE_KOEPFE.filter((name) => anfrage.headers[name]).map((name) => [name, anfrage.headers[name]]));
  try {
    const weiter = await abrufMitFrist(adresse, { method: anfrage.method, headers, body: teile.length > 0 ? Buffer.concat(teile) : undefined });
    const inhalt = Buffer.from(await weiter.arrayBuffer());
    antwort.writeHead(weiter.status, { "content-type": weiter.headers.get("content-type") ?? "application/json" }).end(inhalt);
  } catch {
    antwort.destroy();
  }
}

async function beobachteAbgleich(t) {
  const verlauf = [];
  const server = await starteAttrappe((anfrage, antwort) => {
    if (anfrage.url === LAST_BEGINNT) {
      verlauf.push({ was: LAST_BEGINNT });
      return antwort.end();
    }
    const { commit, port, pfad } = AUS_WELCHEM_HERMES.exec(anfrage.url).groups;
    if (NUMMERN_PFAD.test(pfad)) verlauf.push({ was: "abfrage", commit, pfad });
    return leiteWeiter(anfrage, antwort, `http://127.0.0.1:${port}${pfad}`);
  });
  t.after(() => server.close());
  const umgeleitet = `"run "*" node:"*)
  for wort in "$@"; do case "$wort" in RENDER_GIT_COMMIT=*) commit="\${wort#*=}" ;; esac; done
  for wort in "$@"; do shift; case "$wort" in ELEVENLABS_API_BASE=*) wort="ELEVENLABS_API_BASE=${server.url}/$commit/\${wort##*:}" ;; esac; set -- "$@" "$wort"; done ;;`;
  return { docker: echtesDockerMitEingriff(t, () => umgeleitet), verlauf, meldetBeginnAn: `${server.url}${LAST_BEGINNT}` };
}

function pruefeAbgleichVorDerLast(verlauf, commits) {
  const ersteLast = verlauf.findIndex(({ was }) => was === LAST_BEGINNT);
  for (const commit of commits) {
    const abfragen = (liste) => liste.filter((eintrag) => eintrag.was === "abfrage" && eintrag.commit === commit).map(({ pfad }) => pfad);
    assert.deepEqual(abfragen(verlauf.slice(0, ersteLast)), [NUMMERNLISTE], "Hermes hat vor der ersten Last alle Nummern des Abbilds mit einer Listenabfrage abgeglichen");
    assert.deepEqual(abfragen(verlauf.slice(ersteLast)), [], "nach dem Beginn der ersten Last fragt Hermes keine Nummern mehr ab");
  }
}

function checkeAus(repo, commit) {
  const verzeichnis = join(neuerTempOrdner(), "stand");
  git(repo, "worktree", "add", "--quiet", "--detach", verzeichnis, commit);
  return verzeichnis;
}

test("Lasttest mit Bestand S1", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const { repo } = standDesLaufs();
  const alt = weitererCommit(repo, "alter Stand");
  const neu = weitererCommit(repo, "neuer Stand");
  const { inhalt, github } = await legeBestandAn(t);

  await t.test("misst beide Seiten auf demselben Abbild mit dessen Kunden, und der Bericht nennt es", async (t2) => {
    const { docker, verlauf, meldetBeginnAn } = await beobachteAbgleich(t2);
    const last = { [alt]: { ms: 1000, meldetBeginnAn }, [neu]: { ms: 500, meldetBeginnAn } };
    const lauf = await vergleiche(t2, { repo, staende: [`--alt=${alt}`, `--neu=${neu}`, "--bestand=S1"], pfad: npmMitPaketenDesLaufs(docker.pfad), last, github });
    assert.equal(lauf.status, 0, `der Vergleich endet mit 0:\n${lauf.ausgabe}`);
    const beginn = (runde, commit) => lauf.protokoll.find((eintrag) => eintrag.was === "beginn" && eintrag.runde === runde && eintrag.commit === commit);

    for (const commit of [alt, neu]) assert.deepEqual(beginn(1, commit).inhalt, inhalt, "die erste Last beginnt mit genau den Kunden und Anrufen des Abbilds");
    pruefeAbgleichVorDerLast(verlauf, [alt, neu]);
    for (const commit of [alt, neu]) assert.equal(beginn(1, commit).nummernMitBeleg, 0, "vor der ersten Last hat Hermes das Ergebnis des Abgleichs für jede Nummer gespeichert");

    for (const runde of RUNDEN) {
      const [links, rechts] = [alt, neu].map((commit) => beginn(runde, commit).bestandskunden);
      assert.deepEqual(links?.bereiche, [{ ab: 0, kunden: KUNDEN }], `in Runde ${runde} kennt der Lasttreiber alle Kunden des Abbilds`);
      assert.ok(Number.isInteger(links.start), `in Runde ${runde} hat der Lasttreiber einen Startpunkt`);
      assert.deepEqual(rechts, links, `in Runde ${runde} rufen auf beiden Seiten dieselben Kunden an`);
      for (const seite of ["alt", "neu"]) {
        const { kundenwege } = JSON.parse(lauf.lies(`runde-${runde}-${seite}.json`));
        assert.ok(kundenwege.bestandskunden > kundenwege.neukunden, `runde-${runde}-${seite}.json: die meisten Kundenwege kommen von Bestandskunden: ${JSON.stringify(kundenwege)}`);
      }
    }

    const zeilen = lauf.zusammenfassung.split("\n");
    const kopf = zeilen.slice(0, zeilen.findIndex((zeile) => zeile.startsWith("|")));
    const nenntAbbild = [/Bestand/, /\bS1\b/, /\b3 Tage\b/, new RegExp(`${LINK}${COMMIT_DES_ABBILDS}`)];
    assert.ok(kopf.some((zeile) => nenntAbbild.every((muster) => muster.test(zeile))), `der Kopf nennt Stufe, Alter und verlinkten Commit des Abbilds:\n${kopf.join("\n")}`);
    pruefeAufgeraeumt(lauf, docker);
  });

  await t.test("ist bereit für die Last, wenn Hermes alle Nummern mit einer einzigen Listenabfrage abgleicht", async (t2) => {
    const verzeichnis = checkeAus(repo, commitMitStartbefehl(repo, "gleicht mit einer Liste ab", HERMES_GLEICHT_MIT_EINER_LISTE_AB));
    const abbild = join(github.ordner, "bestand.dump");
    await assert.doesNotReject(async () => {
      const aufbau = await starteAufbau({ verzeichnis, abbild, ohneCpuGrenze: true, startabgleichFristS: FRIST_S });
      t2.after(() => baueAb(aufbau));
    }, "nach der einen Abfrage und der Ruhezeit gilt der Abgleich als fertig");
  });

  for (const [fall, startbefehl] of Object.entries({ "nicht aufhört, Nummern abzugleichen": HERMES_GLEICHT_ENDLOS_AB, "keine einzige Nummer abgleicht": HERMES_GLEICHT_NIE_AB })) {
    await t.test(`endet rot und nennt die Seite, wenn Hermes dort ${fall}`, async (t2) => {
      const gestoert = commitMitStartbefehl(repo, fall, startbefehl);
      const docker = echtesDockerMitEingriff(t2);
      const staende = [`--alt=${alt}`, `--neu=${gestoert}`, "--bestand=S1", `--startabgleich-frist-s=${FRIST_S}`];
      const lauf = await vergleiche(t2, { repo, staende, pfad: npmMitPaketenDesLaufs(docker.pfad), github });
      pruefeGrundBeiSeite(lauf, { seite: "neu", andere: "alt", grund: /Nummern/ });
      assert.deepEqual(lauf.protokoll, [], "ohne fertigen Abgleich beginnt keine Last");
      pruefeAufgeraeumt(lauf, docker);
    });
  }
});
