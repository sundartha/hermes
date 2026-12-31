import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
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

async function startePartei(t, { zustand = {}, token, anrufe = "gesperrt", statuscode = 200, koerper }) {
  const anfragen = [];
  const server = createServer((req, res) => {
    anfragen.push(`${req.method} ${req.url}`);
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(statuscode, { "content-type": "application/json", "x-hermes-anrufe": anrufe });
    res.end(koerper ?? JSON.stringify({ ...GRUNDZUSTAND, ...zustand, kontakt: NUMMER }));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => server.close());
  return { eingabe: { basis: `http://127.0.0.1:${server.address().port}`, statusToken: token }, anfragen };
}

async function startePaar(t, { links, rechts } = {}) {
  return {
    links: await startePartei(t, { token: VERGLEICH_LINKS_STATUS_TOKEN, ...links }),
    rechts: await startePartei(t, { token: VERGLEICH_RECHTS_STATUS_TOKEN, ...rechts }),
  };
}

const vergleichePaar = ({ links, rechts }, eingabeRechts = {}) =>
  vergleicheUmgebungen({ links: links.eingabe, rechts: { ...rechts.eingabe, ...eingabeRechts } });

function befehl(eingabe) {
  return new Promise((fertig) => {
    const kind = execFile(process.execPath, [SKRIPT], { cwd: REPO, env: { PATH: process.env.PATH }, encoding: "utf8" }, (fehler, stdout, stderr) => {
      fertig({ status: fehler ? fehler.code : 0, stdout, stderr });
    });
    kind.stdin.end(eingabe);
  });
}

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
  it("verschiedener Commit: genau eine Zeile auf der Ausgabe, Exit 1", async (t) => {
    const { links, rechts } = await startePaar(t, { rechts: { zustand: { commit: "bbbbbbb" } } });
    const ergebnis = await befehl(JSON.stringify({ links: links.eingabe, rechts: rechts.eingabe }));
    assert.deepEqual(ergebnis, { status: 1, stdout: "commit: links=aaaaaaa rechts=bbbbbbb\n", stderr: "" });
  });

  it("Eingabe ohne lesbares JSON: beide Seiten auf der Fehlerausgabe genannt, Exit 2", async () => {
    assert.deepEqual(await befehl("kein json"), { status: 2, stdout: "", stderr: "links: links.basis fehlt\nrechts: rechts.basis fehlt\n" });
  });
});

describe("staging-live-vergleich: Ergebnis des Vergleichs", () => {
  it("gleiche Seiten: keine Abweichung, und jede Seite bekommt nur ein GET auf /intern/status", async (t) => {
    const paar = await startePaar(t);
    assert.deepEqual(await vergleichePaar(paar), { status: 0, stdout: "keine Abweichung", stderr: "" });
    assert.deepEqual(paar.links.anfragen, ["GET /intern/status"]);
    assert.deepEqual(paar.rechts.anfragen, ["GET /intern/status"]);
  });

  for (const [name, seiten, zeile] of [
    ["die Anruflage aus dem Antwortkopf wird mitverglichen", { links: { anrufe: "echt" }, rechts: { anrufe: "gesperrt" } }, "anrufe: links=echt rechts=gesperrt"],
    ["Zustand 503 mit Inhalt wird verglichen statt als Ausfall gemeldet", { rechts: { zustand: { datenbank: false }, statuscode: 503 } }, "datenbank: links=true rechts=false"],
    [
      "keine Zeile enthaelt Token oder Telefonnummern",
      { links: { zustand: { commit: VERGLEICH_LINKS_STATUS_TOKEN } }, rechts: { zustand: { commit: `${VERGLEICH_RECHTS_STATUS_TOKEN} ${NUMMER}` } } },
      "commit: links=<geheim> rechts=<geheim> <nummer>",
    ],
  ]) {
    it(name, async (t) => {
      assert.deepEqual(await vergleichePaar(await startePaar(t, seiten)), { status: 1, stdout: zeile, stderr: "" });
    });
  }

  it("ein Schraegstrich am Ende der Basis aendert den Pfad nicht", async (t) => {
    const paar = await startePaar(t);
    await vergleichePaar(paar, { basis: `${paar.rechts.eingabe.basis}//` });
    assert.deepEqual(paar.rechts.anfragen, ["GET /intern/status"]);
  });
});

describe("staging-live-vergleich: Fehlerwege nennen die Seite und enden mit Exit 2", () => {
  const fehler = (stderr) => ({ status: 2, stdout: "", stderr });

  it("falsches Token", async (t) => {
    const paar = await startePaar(t);
    assert.deepEqual(await vergleichePaar(paar, { statusToken: VERGLEICH_LINKS_STATUS_TOKEN }), fehler("rechts: Antwort 401"));
  });

  it("Seite antwortet nicht innerhalb von 10 Sekunden: nur diese Seite genannt", async (t) => {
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
    assert.deepEqual(ergebnis, fehler("rechts: nicht erreichbar innerhalb von 10000 ms"));
    assert.deepEqual(fristen, [10_000, 10_000], "jede der beiden Seiten hat 10 Sekunden Zeit");
  });

  for (const [name, eingabe, meldung] of [
    ["fehlende Adresse", { basis: undefined }, "rechts: rechts.basis fehlt"],
    ["fehlendes Token", { statusToken: undefined }, "rechts: rechts.statusToken fehlt"],
  ]) {
    it(`${name}: keine Seite wird gefragt`, async (t) => {
      const paar = await startePaar(t);
      assert.deepEqual(await vergleichePaar(paar, eingabe), fehler(meldung));
      assert.deepEqual([...paar.links.anfragen, ...paar.rechts.anfragen], []);
    });
  }

  it("Antwort ohne lesbaren Inhalt", async (t) => {
    const paar = await startePaar(t, { rechts: { koerper: "<html>" } });
    assert.deepEqual(await vergleichePaar(paar), fehler("rechts: Antwort 200 ohne lesbaren Inhalt"));
  });
});
