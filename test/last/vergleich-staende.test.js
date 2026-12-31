import assert from "node:assert/strict";
import test from "node:test";

import { commitAusAntwort, loeseAuf } from "../../scripts/last/vergleich.mjs";
import { dockerMitschrift } from "./nachbau-hilfe.js";
import { git, meldet, npmAufBeidenSeiten, PAKET_FEHLT, pruefeAufgeraeumt, pruefeEndeVorDemAufbau, pruefeGrundBeiSeite, standDesLaufs, STARTET_CONTAINER, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 120_000;
const KURZ = 10;
const HTTP_OK = 200;
const HTTP_UMLEITUNG = 302;
const HTTP_SERVERFEHLER = 500;
const PRODUKTION_HEALTHZ = "https://app.sundartha.com/healthz";
const ZWEIG = "probe/nur-auf-github";
const TAG = "probe-tag";
const UNBEKANNT = "0123456789abcdef0123456789abcdef01234567";
const NICHT_GEFUNDEN = /auffindbar|gefunden|gibt es nicht/i;

const { repo, commit: LAUF } = standDesLaufs();
const ALT = weitererCommit(repo, "alter Stand");
const NEU = weitererCommit(repo, "neuer Stand");
git(repo, "update-ref", `refs/remotes/origin/${ZWEIG}`, ALT);
git(repo, "tag", TAG, NEU);
git(repo, "update-ref", "--no-deref", "refs/remotes/origin/HEAD", ALT);

for (const [fall, angabe, commit] of [
  ["ein Zweig, den es nur auf GitHub gibt", ZWEIG, ALT],
  ["ein Tag", TAG, NEU],
  ["ein langer Commit", ALT, ALT],
  ["ein kurzer Commit", NEU.slice(0, KURZ), NEU],
  ["HEAD, also der ausgecheckte Commit, nicht der Hauptzweig auf GitHub", "HEAD", LAUF],
]) {
  test(`Stand für den Lasttest: ${fall} wird gefunden`, () => {
    assert.equal(loeseAuf(angabe, repo), commit);
  });
}

for (const [fall, angabe] of [
  ["ein unbekannter Name", "gibts-hier-nie"],
  ["ein unbekannter Commit", UNBEKANNT],
  ["eine Angabe, die aussieht wie ein Schalter von Git,", "--help"],
]) {
  test(`Stand für den Lasttest: ${fall} ist nicht auffindbar, die Meldung nennt die Eingabe`, () => {
    assert.throws(() => loeseAuf(angabe, repo), { message: `Der Stand „${angabe}“ ist nicht auffindbar: Es gibt im Repo keinen Zweig, keinen Tag und keinen Commit auf einem Zweig oder Tag, der so heißt` });
  });
}

const healthz = (commit, status = HTTP_OK) => new Response(JSON.stringify({ ok: true, commit }), { status });

test("Stand der Produktion: antwortet sie mit einem ganzen Commit, gilt der", async () => {
  assert.equal(await commitAusAntwort(healthz(ALT)), ALT);
});

for (const [fall, antwort, meldung] of [
  ["antwortet sie mit HTTP 500", healthz(ALT, HTTP_SERVERFEHLER), /^HTTP 500$/],
  ["leitet sie um", healthz(ALT, HTTP_UMLEITUNG), /^HTTP 302$/],
  ["meldet sie keinen Commit", healthz(undefined), /^die Antwort nennt keinen vollständigen Commit$/],
  ["meldet sie nur einen gekürzten Commit", healthz(ALT.slice(0, KURZ)), /^die Antwort nennt keinen vollständigen Commit$/],
  ["meldet sie statt eines Commits den Namen eines Tags", healthz(TAG), /^die Antwort nennt keinen vollständigen Commit$/],
  ["antwortet sie mit einer Webseite", new Response("<html></html>", { status: HTTP_OK }), /JSON/],
]) {
  test(`Stand der Produktion: ${fall}, ist ihr Stand nicht lesbar`, async () => {
    await assert.rejects(commitAusAntwort(antwort), { message: meldung });
  });
}

test("Lasttest mit leeren Angaben, wie GitHub sie bei leeren Feldern übergibt: Produktion gegen Stand des Laufs, und scheitert die Installation des alten Stands, nennt der Lauf diese Seite und startet nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const docker = dockerMitschrift();
  const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: PAKET_FEHLT });
  const lauf = await vergleiche(t, { repo, staende: ["--alt=", "--neu="], produktion: meldet(ALT), pfad: npm.pfad });
  assert.deepEqual(npm.installiert(), [ALT, LAUF].sort(), `installiert werden genau die beiden gewünschten Stände:\n${lauf.ausgabe}`);
  assert.deepEqual(lauf.fragtProduktion, [PRODUKTION_HEALTHZ]);
  assert.deepEqual(lauf.fragtGithub, [], "ohne Bestand sucht der Vergleich bei GitHub kein Abbild");
  pruefeGrundBeiSeite(lauf, { seite: "alt", andere: "neu", grund: /npm|install/i });
  assert.ok(lauf.ausgabe.includes("Probe: Paket fehlt"), `das Protokoll zeigt die Meldung von npm:\n${lauf.ausgabe}`);
  assert.doesNotMatch(docker.aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  pruefeAufgeraeumt(lauf);
});

test("Lasttest: alt ist ein unbekannter Name, der Lauf endet vor dem ersten Aufbau und nennt Eingabe und Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: ["--alt=gibts-hier-nie", `--neu=${NEU}`], nennt: [/gibts-hier-nie/, NICHT_GEFUNDEN] });
});

test("Lasttest: der Rechner hat nur 3 Kerne, der Lauf endet vor dem ersten Aufbau und sagt, dass er 4 braucht", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (process.platform !== "linux") return t.skip("Kerne zuweisen kann nur Linux, das prüft die CI");
  await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: [`--alt=${ALT}`, `--neu=${NEU}`], davor: ["taskset", "--cpu-list", "0-2"], nennt: [/\bKerne?n?\b/, /\b(4|vier)\b/i] });
});

for (const [fall, produktion] of [
  ["ist nicht erreichbar", "antwortet nicht"],
  ["nimmt die Anfrage an und bleibt stumm", "bleibt stumm"],
]) {
  test(`Lasttest: die Produktion ${fall}, der Lauf endet vor dem ersten Aufbau und nennt die Produktion`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await pruefeEndeVorDemAufbau(t, { repo, commit: ALT, staende: [], produktion, nennt: [/Produktion/] });
  });
}
