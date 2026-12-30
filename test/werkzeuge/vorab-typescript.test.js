import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { testlaufMessen } from "../helpers/abdeckung-im-plan.mjs";
import { legeAn, ZEITGRENZE } from "../helpers/mutation-probe.mjs";
import { mitVorabProbe, vonNodeUmgewandelt } from "../helpers/vorab-probe.mjs";

const WERT_1 = "export const wert = (): number => 1;\n";
const WERT_2 = "export const wert = (): number => 2;\n";
const ZEIGT_WERT = 'import { wert } from "./src/wert.ts";\nconsole.log(JSON.stringify(wert()));\n';

const BYTE_ORDER_MARK = "\uFEFF";
const MIT_TYPEN = `type Gruß = {
  anrede: string;
  größe?: number;
};

export function grüße(gast: Gruß): string {
  return \`Schönen Tag, \${gast.anrede as string} 👋\`;
}
`;
const ZEIGT_AUSGEFUEHRTEN_TEXT = `import { Session } from "node:inspector";
import { createRequire } from "node:module";
const sitzung = new Session();
const skripte = [];
const texte = {};
sitzung.connect();
sitzung.on("Debugger.scriptParsed", ({ params }) => skripte.push(params));
sitzung.post("Debugger.enable");
await import("./src/a/gruss.ts");
await import("./src/b/gruss.ts");
await import("./src/a/gruss.ts?x=1");
await import("./src/mit-bom.ts");
createRequire(import.meta.url)("./src/per-require.ts");
for (const { scriptId, url } of skripte.filter(({ url }) => url.includes("/src/"))) {
  sitzung.post("Debugger.getScriptSource", { scriptId }, (fehler, { scriptSource }) => { texte[url.slice(url.indexOf("/src/") + 1)] = scriptSource; });
}
console.log(JSON.stringify(texte));
`;

const WIRFT_IN_ZEILE_6 = `type Auftrag = {
  nummer: string;
};

export function starte(auftrag: Auftrag): never {
  const nummer: string = auftrag.nummer; throw new Error(nummer);
}
`;
const ZEIGT_FEHLERSTELLEN = `import { starte as a } from "./src/a/auftrag.ts";
import { starte as b } from "./src/b/auftrag.ts";
const stelle = (starte) => {
  try {
    starte({ nummer: "7" });
  } catch (fehler) {
    return fehler.stack.split("\\n")[1].replace(/^.*\\/src\\//, "src/").replace(")", "");
  }
};
console.log(JSON.stringify([stelle(a), stelle(b)]));
`;

const NICHT_UMWANDELBAR = "export enum Farbe { Rot }\n";
const ZEIGT_LADEFEHLER = `const { code, message } = await import("./src/farbe.ts").catch((fehler) => fehler);
console.log(JSON.stringify({ code, message }));
`;

const QUELLE_VORHER = "export {};\n";
const QUELLE_NACHHER = `type Betrag = {
  cent: number;
};

export const hinweise: string[] = [];
if (hinweise.length > 0) {
  hinweise.push("diese Zeile läuft in keinem Test");
}

export function rabatt(betrag: Betrag): number {
  if (betrag.cent > 1000) {
    return betrag.cent - 100;
  }
  return betrag.cent;
}

export function ungenutzt(betrag: Betrag): number {
  return betrag.cent;
}
`;
const TEST_LAEDT_SELBST = `import assert from "node:assert/strict";
import { test } from "node:test";
import { rabatt } from "../src/rabatt.ts";
test("kleiner Betrag", () => assert.equal(rabatt({ cent: 500 }), 500));
`;
const TEST_LAEDT_IM_KIND = `import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
test("großer Betrag im Kindprozess", () => {
  const kind = spawnSync(process.execPath, ["zeigt-rabatt.mjs"], { encoding: "utf8" });
  assert.equal(kind.stdout, "1900\\n", kind.stderr);
});
`;
const ZEIGT_RABATT = 'import { rabatt } from "./src/rabatt.ts";\nconsole.log(JSON.stringify(rabatt({ cent: 2000 })));\n';
const GEMESSENE_TESTS = ["test/selbst.test.js", "test/im-kind.test.js"];

test("Nach dem Vorab-Schritt wandelt Node beim Start keine TypeScript-Datei mehr selbst um", async () => {
  const vorher = {
    "src/wert.ts": 'import { basis } from "./tief/basis.ts";\nexport const wert = (): number => basis;\n',
    "src/tief/basis.ts": "export const basis: number = 1;\n",
    "test/hilfe.ts": "export const hilfe: number = 2;\n",
    "start.mjs": 'import { wert } from "./src/wert.ts";\nimport { hilfe } from "./test/hilfe.ts";\nconsole.log(JSON.stringify([wert(), hilfe]));\n',
  };
  await mitVorabProbe({ vorher }, async (probe) => {
    await probe.vorabUmwandeln();
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: [1, 2], vonNode: [] });
  });
});

test("Ohne Vorab-Schritt wandelt Node jede TypeScript-Datei wie bisher selbst um, auch mit gesetztem Vorladen", async () => {
  await mitVorabProbe({ vorher: { "src/wert.ts": WERT_1, "start.mjs": ZEIGT_WERT } }, async (probe) => {
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: 1, vonNode: ["src/wert.ts"] });
  });
});

test("Vorab umgewandelte Dateien führen zeichengenau den Text aus, den Node selbst erzeugt", async () => {
  const vorher = {
    "src/a/gruss.ts": MIT_TYPEN,
    "src/b/gruss.ts": MIT_TYPEN,
    "src/mit-bom.ts": `${BYTE_ORDER_MARK}${MIT_TYPEN}`,
    "src/per-require.ts": `${MIT_TYPEN}export const perRequire: boolean = true;\n`,
    "start.mjs": ZEIGT_AUSGEFUEHRTEN_TEXT,
  };
  await mitVorabProbe({ vorher }, async (probe) => {
    const vonNode = await probe.starteOhneVorladen("start.mjs");
    assert.deepEqual(Object.keys(vonNode.ergebnis).sort(), ["src/a/gruss.ts", "src/a/gruss.ts?x=1", "src/b/gruss.ts", "src/mit-bom.ts", "src/per-require.ts"]);
    await probe.vorabUmwandeln();
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: vonNode.ergebnis, vonNode: [] });
  });
});

test("Ein Fehler in einer vorab umgewandelten Datei nennt Datei, Zeile und Spalte des Quellcodes, auch bei gleichem Inhalt an zwei Orten", async () => {
  const vorher = { "src/a/auftrag.ts": WIRFT_IN_ZEILE_6, "src/b/auftrag.ts": WIRFT_IN_ZEILE_6, "start.mjs": ZEIGT_FEHLERSTELLEN };
  await mitVorabProbe({ vorher }, async (probe) => {
    await probe.vorabUmwandeln();
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: ["src/a/auftrag.ts:6:48", "src/b/auftrag.ts:6:48"], vonNode: [] });
  });
});

test("Wird eine Datei nach dem Vorab-Schritt geändert und zurückgeändert, läuft immer ihre aktuelle Fassung", async () => {
  await mitVorabProbe({ vorher: { "src/wert.ts": WERT_1, "start.mjs": ZEIGT_WERT } }, async (probe) => {
    await probe.vorabUmwandeln();
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: 1, vonNode: [] }, "unverändert");
    legeAn(probe.repo, { "src/wert.ts": WERT_2 });
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: 2, vonNode: ["src/wert.ts"] }, "geändert");
    legeAn(probe.repo, { "src/wert.ts": WERT_1 });
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: 1, vonNode: [] }, "zurückgeändert");
  });
});

test("Eine nach dem Vorab-Schritt neu angelegte TypeScript-Datei lädt normal", async () => {
  await mitVorabProbe({ vorher: { "src/anderes.ts": WERT_1, "start.mjs": ZEIGT_WERT } }, async (probe) => {
    await probe.vorabUmwandeln();
    legeAn(probe.repo, { "src/wert.ts": WERT_2 });
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), { ergebnis: 2, vonNode: ["src/wert.ts"] });
  });
});

test("Eine Datei, die sich nicht umwandeln lässt, nennt der Vorab-Schritt, und beim Laden kommt der Fehler von Node", async () => {
  await mitVorabProbe({ vorher: { "src/farbe.ts": NICHT_UMWANDELBAR, "start.mjs": ZEIGT_LADEFEHLER } }, async (probe) => {
    const vonNode = await probe.starteOhneVorladen("start.mjs");
    assert.equal(vonNode.ergebnis.code, "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX");
    assert.match(await probe.vorabUmwandeln(), /src\/farbe\.ts/);
    assert.deepEqual(await probe.starteMitVorladen("start.mjs"), vonNode);
  });
});

test("Die Abdeckungsmessung ordnet Tests und Zeilen mit vorab umgewandelten Dateien genauso zu wie ohne", ZEITGRENZE, async () => {
  const vorher = { "src/rabatt.ts": QUELLE_VORHER, "test/selbst.test.js": TEST_LAEDT_SELBST, "test/im-kind.test.js": TEST_LAEDT_IM_KIND, "zeigt-rabatt.mjs": ZEIGT_RABATT };
  await mitVorabProbe({ vorher, nachher: { "src/rabatt.ts": QUELLE_NACHHER } }, async (probe) => {
    const messe = async (name, nodeOptionen) => {
      rmSync(probe.protokoll, { force: true });
      const lauf = await testlaufMessen({ repo: probe.repo, basis: probe.basis, dateien: GEMESSENE_TESTS, ablage: join(probe.ablage, name), umgebung: { NODE_OPTIONS: nodeOptionen } });
      assert.equal(lauf.status, 0, lauf.ausgabe);
      return { abdeckung: lauf.abdeckung, vonNode: vonNodeUmgewandelt(probe.protokoll) };
    };
    const { abdeckung } = await messe("ohne", probe.ohneVorladen);
    assert.match(JSON.stringify(abdeckung), /src\/rabatt\.ts/, "Schon ohne Vorladen misst der Lauf die geänderte Quelle");
    await probe.vorabUmwandeln();
    assert.deepEqual(await probe.starteMitVorladen("zeigt-rabatt.mjs"), { ergebnis: 1900, vonNode: [] }, "Start ohne Messung, der einen Zwischenspeicher füllen kann");
    assert.deepEqual(await messe("mit-1", probe.mitVorladen), { abdeckung, vonNode: [] }, "erster Lauf mit Vorladen");
    assert.deepEqual(await messe("mit-2", probe.mitVorladen), { abdeckung, vonNode: [] }, "zweiter Lauf mit Vorladen");
  });
});
