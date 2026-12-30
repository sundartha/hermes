import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { describe, it, after } from "node:test";
import { fileURLToPath } from "node:url";

import { VERGLEICH_LINKS_STATUS_TOKEN, VERGLEICH_RECHTS_STATUS_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { vergleiche, vergleicheUmgebungen } from "../../scripts/staging-live-vergleich.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKRIPT = join(REPO, "scripts", "staging-live-vergleich.mjs");
const NUMMER = "+4915112345678";

const GRUNDZUSTAND = {
  datenbank: true,
  commit: "aaaaaaa",
  telnyxSignaturSchluessel: "ok",
  webhooksAbgewiesen: 0,
  anrufeUeberHoechstdauer: 0,
};

const offeneServer = [];

function startePartei({ zustand, token, anrufe = "gesperrt", statuscode = 200, koerper }) {
  const anfragen = [];
  const server = createServer((req, res) => {
    anfragen.push({ methode: req.method, pfad: req.url, autorisierung: req.headers.authorization });
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(statuscode, { "content-type": "application/json", "x-hermes-anrufe": anrufe });
    res.end(koerper ?? JSON.stringify({ ...zustand, kontakt: NUMMER }));
  });
  offeneServer.push(server);
  return new Promise((fertig) => {
    server.listen(0, "127.0.0.1", () => fertig({ basis: `http://127.0.0.1:${server.address().port}`, anfragen, token }));
  });
}

function lauf(links, rechts, zusatz = {}) {
  const eingabe = {
    links: { basis: links?.basis, statusToken: links?.token, agentId: links?.agentId },
    rechts: { basis: rechts?.basis, statusToken: rechts?.token, agentId: rechts?.agentId },
    ...zusatz,
  };
  return new Promise((fertig) => {
    const kind = execFile(process.execPath, [SKRIPT], { cwd: REPO, env: { PATH: process.env.PATH }, encoding: "utf8" }, (fehler, stdout, stderr) => {
      fertig({ status: fehler ? fehler.code : 0, stdout, stderr });
    });
    kind.stdin.end(typeof zusatz.roh === "string" ? zusatz.roh : JSON.stringify(eingabe));
  });
}

after(() => {
  for (const server of offeneServer) server.close();
});

describe("vergleiche (reine Fachlogik)", () => {
  const faelle = [
    ["gleich: keine Abweichung", { a: 1, b: "x" }, { a: 1, b: "x" }, []],
    ["verschieden: ein Eintrag je Feld", { a: 1, b: "x" }, { a: 2, b: "y" }, [
      { feld: "a", links: 1, rechts: 2 },
      { feld: "b", links: "x", rechts: "y" },
    ]],
    ["Feld fehlt rechts", { a: 1 }, {}, [{ feld: "a", links: 1, rechts: "fehlt" }]],
    ["Feld fehlt links", {}, { a: 1 }, [{ feld: "a", links: "fehlt", rechts: 1 }]],
    ["falsch gegen 0 ist verschieden", { a: false }, { a: 0 }, [{ feld: "a", links: false, rechts: 0 }]],
  ];
  for (const [name, links, rechts, erwartet] of faelle) {
    it(name, () => assert.deepEqual(vergleiche(links, rechts), erwartet));
  }
});

describe("staging-live-vergleich als Befehl", () => {
  it("gleiche Seiten: keine Abweichung, Exit 0, nur GET auf /intern/status", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const rechts = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_RECHTS_STATUS_TOKEN });
    const ergebnis = await lauf(links, rechts);
    assert.equal(ergebnis.status, 0);
    assert.match(ergebnis.stdout, /keine Abweichung/);
    for (const partei of [links, rechts]) {
      assert.deepEqual(partei.anfragen.map((a) => `${a.methode} ${a.pfad}`), ["GET /intern/status"]);
      assert.equal(partei.anfragen[0].autorisierung, `Bearer ${partei.token}`);
    }
  });

  it("verschiedener Commit: genau eine Zeile, Exit 1", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const rechts = await startePartei({ zustand: { ...GRUNDZUSTAND, commit: "bbbbbbb" }, token: VERGLEICH_RECHTS_STATUS_TOKEN });
    const ergebnis = await lauf(links, rechts);
    assert.equal(ergebnis.status, 1);
    assert.deepEqual(ergebnis.stdout.trim().split("\n"), ["commit: links=aaaaaaa rechts=bbbbbbb"]);
  });

  it("die Anruflage aus dem Antwortkopf wird mitverglichen", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN, anrufe: "echt" });
    const rechts = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_RECHTS_STATUS_TOKEN, anrufe: "gesperrt" });
    const ergebnis = await lauf(links, rechts);
    assert.equal(ergebnis.status, 1);
    assert.deepEqual(ergebnis.stdout.trim().split("\n"), ["anrufe: links=echt rechts=gesperrt"]);
  });

  it("Zustand 503 mit Inhalt wird verglichen statt als Ausfall gemeldet", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const rechts = await startePartei({
      zustand: { ...GRUNDZUSTAND, datenbank: false },
      token: VERGLEICH_RECHTS_STATUS_TOKEN,
      statuscode: 503,
    });
    const ergebnis = await lauf(links, rechts);
    assert.equal(ergebnis.status, 1);
    assert.deepEqual(ergebnis.stdout.trim().split("\n"), ["datenbank: links=true rechts=false"]);
  });

  it("keine Zeile enthaelt Token oder Telefonnummern", async () => {
    const links = await startePartei({
      zustand: { ...GRUNDZUSTAND, commit: VERGLEICH_LINKS_STATUS_TOKEN },
      token: VERGLEICH_LINKS_STATUS_TOKEN,
    });
    const rechts = await startePartei({
      zustand: { ...GRUNDZUSTAND, commit: `${VERGLEICH_RECHTS_STATUS_TOKEN} ${NUMMER}` },
      token: VERGLEICH_RECHTS_STATUS_TOKEN,
    });
    const ergebnis = await lauf(links, rechts);
    const alles = ergebnis.stdout + ergebnis.stderr;
    for (const geheim of [VERGLEICH_LINKS_STATUS_TOKEN, VERGLEICH_RECHTS_STATUS_TOKEN, NUMMER]) {
      assert.ok(!alles.includes(geheim), `ausgegeben: ${geheim}`);
    }
    assert.match(ergebnis.stdout, /commit: links=<geheim> rechts=<geheim> <nummer>/);
  });
});

describe("staging-live-vergleich: eine agentId aus alten Eingabedateien wird ignoriert, verglichen werden nur die Statusseiten", () => {
  const AGENT_ID = "agent_erfunden_fuer_vergleich";
  const faelle = [
    ["agentId nur links", { links: AGENT_ID }],
    ["agentId auf beiden Seiten", { links: AGENT_ID, rechts: AGENT_ID }],
  ];

  for (const [name, ids] of faelle) {
    it(`${name}, kein ElevenLabs-Schluessel: gleiche Seiten ergeben keine Abweichung und je Seite nur ein GET`, async () => {
      const links = { ...(await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN })), agentId: ids.links };
      const rechts = { ...(await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_RECHTS_STATUS_TOKEN })), agentId: ids.rechts };
      const ergebnis = await lauf(links, rechts);
      assert.equal(ergebnis.status, 0, ergebnis.stderr);
      assert.equal(ergebnis.stdout.trim(), "keine Abweichung");
      for (const partei of [links, rechts]) {
        assert.deepEqual(partei.anfragen.map((a) => `${a.methode} ${a.pfad}`), ["GET /intern/status"]);
      }
      const alles = ergebnis.stdout + ergebnis.stderr;
      assert.equal(ergebnis.stderr, "");
      for (const altText of ["Repo-Vorlage", "begruessungsversion", "agentId fehlt"]) assert.ok(!alles.includes(altText), altText);
    });

    it(`${name}, kein ElevenLabs-Schluessel: verschiedener Commit ergibt genau eine Zeile, Exit 1`, async () => {
      const links = { ...(await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN })), agentId: ids.links };
      const rechts = {
        ...(await startePartei({ zustand: { ...GRUNDZUSTAND, commit: "bbbbbbb" }, token: VERGLEICH_RECHTS_STATUS_TOKEN })),
        agentId: ids.rechts,
      };
      const ergebnis = await lauf(links, rechts);
      assert.equal(ergebnis.status, 1, ergebnis.stderr);
      assert.deepEqual(ergebnis.stdout.trim().split("\n"), ["commit: links=aaaaaaa rechts=bbbbbbb"]);
    });
  }
});

describe("staging-live-vergleich: Fehlerwege", () => {
  it("falsches Token: Seite genannt, Exit 2", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const rechts = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_RECHTS_STATUS_TOKEN });
    const ergebnis = await lauf(links, { ...rechts, token: VERGLEICH_LINKS_STATUS_TOKEN });
    assert.equal(ergebnis.status, 2);
    assert.match(ergebnis.stderr, /rechts: .*401/);
    assert.equal(ergebnis.stdout, "");
  });

  it("Seite antwortet nicht innerhalb von 10 Sekunden: nur diese Seite genannt, Exit 2", async (t) => {
    t.mock.method(globalThis, "fetch", async (adresse, init) =>
      adresse.startsWith("https://links.example/") ? Response.json(GRUNDZUSTAND) : antwortetNie(adresse, init),
    );
    let ergebnis;
    const fristen = await mitKurzerFrist(async () => {
      ergebnis = await vergleicheUmgebungen({
        links: { basis: "https://links.example", statusToken: VERGLEICH_LINKS_STATUS_TOKEN },
        rechts: { basis: "https://rechts.example", statusToken: VERGLEICH_RECHTS_STATUS_TOKEN },
      });
    });
    assert.deepEqual(ergebnis, { status: 2, stdout: "", stderr: "rechts: nicht erreichbar innerhalb von 10000 ms" });
    assert.deepEqual(fristen, [10_000, 10_000], "jede der beiden Seiten hat 10 Sekunden Zeit");
  });

  it("fehlende Einstellung: Seite genannt, Exit 2, keine Anfrage", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const ergebnis = await lauf(links, { basis: undefined, token: VERGLEICH_RECHTS_STATUS_TOKEN });
    assert.equal(ergebnis.status, 2);
    assert.match(ergebnis.stderr, /rechts\.basis fehlt/);
    assert.equal(links.anfragen.length, 0);
  });

  it("ein Schraegstrich am Ende der Basis aendert den Pfad nicht", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const rechts = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_RECHTS_STATUS_TOKEN });
    const ergebnis = await lauf(links, { ...rechts, basis: `${rechts.basis}//` });
    assert.equal(ergebnis.status, 0);
    assert.equal(rechts.anfragen[0].pfad, "/intern/status");
  });

  it("Antwort ohne lesbaren Inhalt: Seite genannt, Exit 2", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const rechts = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_RECHTS_STATUS_TOKEN, koerper: "<html>" });
    const ergebnis = await lauf(links, rechts);
    assert.equal(ergebnis.status, 2);
    assert.equal(ergebnis.stderr.trim(), "rechts: Antwort 200 ohne lesbaren Inhalt");
  });

  it("Eingabe ohne lesbares JSON: beide Seiten genannt, Exit 2", async () => {
    const ergebnis = await lauf(undefined, undefined, { roh: "kein json" });
    assert.equal(ergebnis.status, 2);
    assert.deepEqual(ergebnis.stderr.trim().split("\n"), ["links: links.basis fehlt", "rechts: rechts.basis fehlt"]);
  });

  it("fehlendes Token: Seite genannt, Exit 2", async () => {
    const links = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_LINKS_STATUS_TOKEN });
    const rechts = await startePartei({ zustand: GRUNDZUSTAND, token: VERGLEICH_RECHTS_STATUS_TOKEN });
    const ergebnis = await lauf(links, { ...rechts, token: undefined });
    assert.equal(ergebnis.status, 2);
    assert.match(ergebnis.stderr, /rechts\.statusToken fehlt/);
  });
});
