import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUTBOUND = existsSync(resolve(WURZEL, "src/elevenlabs/outbound.ts")) ? "src/elevenlabs/outbound.ts" : "src/elevenlabs/outbound.js";
const REGEL = "hermes/anruf-felder-nur-in";
const eslint = new ESLint({ cwd: WURZEL, ruleFilter: ({ ruleId }) => ruleId === REGEL });
const ROUTEN = ["src/routes/api-read.ts", "src/routes/api-calls.ts", "src/routes/voice.ts"];
const SPEICHER = ["src/store.js", "src/store/json.js", "src/store/pg.js", "src/store/state-ops.js", "src/store/anrufe.js"];
const TELEFONIE = ["src/telephony/anruf-abschluss.ts", "src/telephony/call-lifecycle.ts", "src/telephony/call-finish.ts"];
const ANBIETER = [OUTBOUND, "src/elevenlabs/vorspann-ablauf.ts", "src/claude.js"];
const heutigerPfad = (datei) => (existsSync(resolve(WURZEL, datei)) ? datei : datei.replace(/\.js$/, ".ts"));
const ANRUF_LESEN = heutigerPfad("src/mcp/anruf-lesen.js");
const ALLE_ORDNER = [...ROUTEN, ...SPEICHER, ...TELEFONIE, ...ANBIETER, ANRUF_LESEN, "src/llm/adapters/deepseek.ts"];
const SPEICHERDATEI = "src/store/anruf-ende.ts";
const FELDER = ["status", "endedAt", "summary"];
const FREIE_PAARE = [
  ["src/claude.js", "parsed"],
  ["src/llm/adapters/deepseek.ts", "Error"],
  [ANRUF_LESEN, "entry"],
  ["src/queue/adapters/memory/queue.ts", "job"],
  ["src/store/pg.js", "present"],
  ["src/store/pg.js", "raced"],
  ["src/store/state-ops.js", "consult"],
  ["src/store/zustand/listen.js", "match"],
  ["src/store/zustand/nummern.ts", "number"],
  ["src/store/zustand/nummern.ts", "job"],
].map(([datei, objekt]) => [heutigerPfad(datei), objekt]);

async function meldungen(datei, quelltext) {
  const [ergebnis] = await eslint.lintText(quelltext, { filePath: resolve(WURZEL, datei) });
  assert.deepEqual(ergebnis.messages.filter((meldung) => meldung.fatal), [], `${datei}: ${quelltext}`);
  return ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL);
}

const inFunktion = (anweisung) => `export const a = (call, alt, feld, entry, machWas, Foo) => {\n  ${anweisung};\n};\n`;

async function istRot(dateien, anweisung) {
  for (const datei of dateien) {
    const gefunden = await meldungen(datei, inFunktion(anweisung));
    assert.equal(gefunden.length, 1, `${datei}: ${anweisung}`);
    assert.match(gefunden[0].message, /nur src\/store\/anruf-ende\.ts/, `${datei}: ${anweisung}`);
  }
}

async function istGruen(dateien, anweisung) {
  for (const datei of dateien) assert.deepEqual(await meldungen(datei, inFunktion(anweisung)), [], `${datei}: ${anweisung}`);
}

async function jedesFeldIstRot(dateien, anweisungZu) {
  for (const feld of FELDER) await istRot(dateien, anweisungZu(feld));
}

test("anruf-felder: eine Punkt-Zuweisung in einer Route ist rot", async () => {
  await jedesFeldIstRot(ROUTEN, (feld) => `call.${feld} = "x"`);
});

test("anruf-felder: eine Punkt-Zuweisung in der Speicherschicht ist rot", async () => {
  await jedesFeldIstRot(SPEICHER, (feld) => `call.${feld} = "x"`);
});

test("anruf-felder: eine Punkt-Zuweisung in der Telefonie ist rot", async () => {
  await jedesFeldIstRot(TELEFONIE, (feld) => `call.${feld} = "x"`);
});

test("anruf-felder: eine Punkt-Zuweisung bei ElevenLabs und im Gespraech ist rot", async () => {
  await jedesFeldIstRot(ANBIETER, (feld) => `call.${feld} = "x"`);
});

test("anruf-felder: die Klammerschreibweise mit Zeichenkette ist rot", async () => {
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `call["${feld}"] = "x"`);
});

test("anruf-felder: die Klammerschreibweise mit festem Template ist rot", async () => {
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `call[\`${feld}\`] = "x"`);
});

test("anruf-felder: jede zusammengesetzte Zuweisung ist rot", async () => {
  for (const operator of ["+=", "||=", "??=", "&&="]) await jedesFeldIstRot(ALLE_ORDNER, (feld) => `call.${feld} ${operator} "x"`);
});

test("anruf-felder: ein Zugriff ueber mehrere Ebenen ist rot", async () => {
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `alt.call.${feld} = "x"`);
});

test("anruf-felder: Object.assign mit Objektliteral ist je Schluessel rot", async () => {
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `Object.assign(call, { ${feld}: "x" })`);
});

test("anruf-felder: Object.assign mit Kurzschreibweise ist rot", async () => {
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `const ${feld} = 1;\n  Object.assign(call, { ${feld} })`);
});

test("anruf-felder: Object.assign mit Schluessel als Zeichenkette oder festem Ausdruck ist rot", async () => {
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `Object.assign(call, { "${feld}": 1 })`);
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `Object.assign(call, { ["${feld}"]: 1 })`);
});

test("anruf-felder: Object.assign mit dem Objektliteral als spaeterem Argument ist rot", async () => {
  await jedesFeldIstRot(ALLE_ORDNER, (feld) => `Object.assign(call, alt, { failureReason: 1, ${feld}: 1 })`);
});

test("anruf-felder: Object.assign in Klammerschreibweise ist rot", async () => {
  await istRot(ALLE_ORDNER, `Object["assign"](call, { status: 1 })`);
});

test("anruf-felder: Object.assign auf ein Literal als Ziel ist rot", async () => {
  await istRot(ALLE_ORDNER, `Object.assign({}, call, { status: 1 })`);
  await istRot(ALLE_ORDNER, `Object.assign({ status: 1 }, call)`);
});

test("anruf-felder: entry.summary ausserhalb von src/mcp/anruf-lesen.js ist rot", async () => {
  await istRot(["src/routes/api-read.ts", "src/store/state-ops.js", "src/claude.js"], `entry.summary = "x"`);
});

test("anruf-felder: Object.assign auf einen neuen Error ausserhalb von deepseek.ts ist rot", async () => {
  await istRot(["src/llm/adapters/anthropic.ts", "src/routes/api-read.ts"], `Object.assign(new Error("x"), { status: 1 })`);
});

test("anruf-felder: Object.assign auf einen anderen Konstruktor in deepseek.ts ist rot", async () => {
  await istRot(["src/llm/adapters/deepseek.ts"], `Object.assign(new Foo(), { status: 1 })`);
});

test("anruf-felder: Object.assign auf das Ergebnis eines Aufrufs ist in jeder Datei rot", async () => {
  const dateien = [...ALLE_ORDNER, ...FREIE_PAARE.map(([datei]) => datei)];
  await istRot(dateien, `Object.assign(machWas(), { status: 1 })`);
});

test("anruf-felder: eine Zuweisung auf das Ergebnis eines Aufrufs ist in jeder Datei rot", async () => {
  await istRot(ALLE_ORDNER, `machWas().status = 1`);
});

test("anruf-felder: Object.assign mit Typangabe am Objektliteral ist rot", async () => {
  const typDateien = ALLE_ORDNER.filter((datei) => datei.endsWith(".ts"));
  await istRot(typDateien, `Object.assign(call, { status: 1 } as const)`);
});

test("anruf-felder: ein Konstruktor hinter einem Namensraum steht auf keinem Paar", async () => {
  await istRot(["src/llm/adapters/deepseek.ts"], `Object.assign(new alt.Error("x"), { status: 1 })`);
});

test("anruf-felder: call.status in src/mcp/anruf-lesen.js ist rot, das Paar gilt nur fuer entry", async () => {
  await istRot([ANRUF_LESEN], `call.status = "x"`);
});

test("anruf-felder: jedes Listenpaar erlaubt Zuweisung und Object.assign fuer genau seinen Namen", async () => {
  for (const [datei, objekt] of FREIE_PAARE) {
    const quelle = objekt === "Error" ? `new Error("x")` : objekt;
    await istGruen([datei], `Object.assign(${quelle}, { status: 1 })`);
    await istGruen([datei], `alt.${objekt}.summary = 1`);
    await istRot([datei], `call.endedAt = 1`);
  }
});

test("anruf-felder: ein Listenpaar gilt nicht in einer anderen Datei", async () => {
  for (const [, objekt] of FREIE_PAARE) await istRot(["src/routes/voice.ts"], `alt.${objekt}.status = 1`);
});

test("anruf-felder: die Speicherdatei darf alle drei Felder schreiben", async () => {
  for (const feld of FELDER) {
    await istGruen([SPEICHERDATEI], `call.${feld} = "x"`);
    await istGruen([SPEICHERDATEI], `Object.assign(call, { ${feld}: "x" })`);
  }
});

test("anruf-felder: Lesen, andere Felder, Kopien und dynamische Schreibwege bleiben erlaubt", async () => {
  const erlaubt = [
    `const gleich = call.status === "x"`,
    `alt.kopie = call.summary`,
    `call.statusText = "x"`,
    `call.failureReason = "x"`,
    `call[feld] = "x"`,
    `const status = "x";\n  call[status] = 1`,
    `const kopie = { ...call, status: "x" }`,
    `Object.assign(call, { failureReason: "x" })`,
    `Object.assign(call, alt)`,
    `Object.assign(call, { ...alt, failureReason: "x" })`,
    `alt.assign(call, { status: 1 })`,
    `Object.freeze({ status: 1 })`,
    `call.status("x")`,
  ];
  for (const anweisung of erlaubt) await istGruen(ALLE_ORDNER, anweisung);
});

test("anruf-felder: src schreibt die drei Felder nur ueber die Speicherdatei und die Listenpaare", async () => {
  const ergebnisse = await eslint.lintFiles(["src/**/*.{js,ts}"]);
  const treffer = ergebnisse.flatMap((ergebnis) =>
    ergebnis.messages.filter((meldung) => meldung.ruleId === REGEL).map((meldung) => `${ergebnis.filePath}:${meldung.line}`),
  );
  assert.ok(ergebnisse.length > 0);
  assert.deepEqual(treffer, []);
  const geprueft = await eslint.calculateConfigForFile(resolve(WURZEL, "src/claude.js"));
  assert.ok(geprueft.rules[REGEL]);
});
