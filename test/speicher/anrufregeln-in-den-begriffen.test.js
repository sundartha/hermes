import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import * as begriffeEingang from "../../src/begriffe/eingang.ts";
import * as fassade from "../../src/store.js";
import { ROOT } from "../helpers.js";

const ZUSTANDSFUNKTIONEN = "src/store/state-ops.js";
const EINGANG = "../begriffe/eingang.ts";

const BEGRIFFSDATEIEN = {
  anrufdauer: {
    datei: "src/begriffe/anrufdauer.ts",
    laden: () => import("../../src/begriffe/anrufdauer.ts"),
    namen: [
      "callStartAnchorMs",
      "remainingMaxDurationMs",
      "classifyCallTime",
      "cappedEndedAtMs",
      "carrierEndMsOf",
    ],
  },
  ausgehenderAnruf: {
    datei: "src/begriffe/ausgehender-anruf.ts",
    laden: () => import("../../src/begriffe/ausgehender-anruf.ts"),
    namen: ["FROM_SOURCE", "openingLineHash"],
  },
  rueckfrage: {
    datei: "src/begriffe/rueckfrage.ts",
    laden: () => import("../../src/begriffe/rueckfrage.ts"),
    namen: ["istKlingelRueckfrage"],
  },
};

const JETZT_MS = Date.parse("2026-12-01T10:00:00.000Z");
const VOR_10_S = "2026-12-01T09:59:50.000Z";
const VOR_30_S = "2026-12-01T09:59:30.000Z";
const VOR_90_S = "2026-12-01T09:58:30.000Z";
const VOR_120_S = "2026-12-01T09:58:00.000Z";
const STANDARD_HOECHSTDAUER_S = 600;

async function begriffe(schluessel) {
  const { datei, laden } = BEGRIFFSDATEIEN[schluessel];
  return laden().catch((fehler) =>
    assert.fail(`erwartet: ${datei} existiert und lädt (${fehler.message})`),
  );
}

function befund(art, name) {
  return `${art}:${name}`;
}

function regelnFuer(namen) {
  return namen.flatMap((name) => [
    {
      selector: `:matches(FunctionDeclaration, VariableDeclarator, ClassDeclaration)[id.name="${name}"]`,
      message: befund("definiert", name),
    },
    {
      selector: `ExportNamedDeclaration[source.value="${EINGANG}"] > ExportSpecifier[exported.name="${name}"]`,
      message: befund("reicht-weiter", name),
    },
    {
      selector: `ImportDeclaration[source.value="${EINGANG}"] > ImportSpecifier[imported.name="${name}"]`,
      message: befund("importiert", name),
    },
    {
      selector: `ExportNamedDeclaration[source=null] > ExportSpecifier[exported.name="${name}"]`,
      message: befund("exportiert", name),
    },
  ]);
}

async function befundeInZustandsfunktionen(namen) {
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js"],
        languageOptions: { parser: tseslint.parser, sourceType: "module" },
        rules: { "no-restricted-syntax": ["error", ...regelnFuer(namen)] },
      },
    ],
  });
  const [ergebnis] = await eslint.lintFiles([ZUSTANDSFUNKTIONEN]);
  assert.deepEqual(
    ergebnis.messages.filter((meldung) => meldung.fatal),
    [],
    `${ZUSTANDSFUNKTIONEN} ließ sich nicht lesen`,
  );
  return ergebnis.messages.map((meldung) => meldung.message);
}

for (const [schluessel, { datei, namen }] of Object.entries(BEGRIFFSDATEIEN)) {
  test(`anrufregeln-in-den-begriffen: ${datei} liefert ${namen.join(", ")}`, async () => {
    const modul = await begriffe(schluessel);
    for (const name of namen) {
      assert.notEqual(modul[name], undefined, `erwartet: ${datei} exportiert ${name}`);
    }
  });

  test(`anrufregeln-in-den-begriffen: state-ops.js definiert ${namen.join(", ")} nicht selbst, sondern reicht sie über den Eingang der Begriffe aus ${datei} weiter`, async () => {
    const modul = await begriffe(schluessel);
    const befunde = await befundeInZustandsfunktionen(namen);
    for (const name of namen) {
      assert.ok(
        !befunde.includes(befund("definiert", name)),
        `erwartet: ${name} ist nur in ${datei} definiert, nicht in state-ops.js`,
      );
      const reichtWeiter = befunde.includes(befund("reicht-weiter", name));
      const importiertUndExportiert =
        befunde.includes(befund("importiert", name)) &&
        befunde.includes(befund("exportiert", name));
      assert.ok(
        reichtWeiter || importiertUndExportiert,
        `erwartet: state-ops.js exportiert ${name} aus ${EINGANG} weiter`,
      );
      assert.equal(
        begriffeEingang[name],
        modul[name],
        `erwartet: der Eingang der Begriffe liefert ${name} aus ${datei}`,
      );
    }
  });
}

test("anrufregeln-in-den-begriffen: store.js reicht classifyCallTime weiter als dieselbe Funktion wie die Begriffe", async () => {
  const { classifyCallTime } = await begriffe("anrufdauer");
  assert.equal(
    fassade.classifyCallTime,
    classifyCallTime,
    "erwartet: src/store.js liefert classifyCallTime aus src/begriffe/anrufdauer.ts",
  );
});

const HOECHSTDAUER_FAELLE = [
  {
    name: "angenommen vor 30 s, Höchstdauer 60 s: 30 s Rest, nicht abgelaufen",
    anruf: { answeredAt: VOR_30_S, maxDurationS: 60 },
    erwartet: { remaining: 30_000, expired: false },
  },
  {
    name: "ohne answeredAt und startedAt: kein Rest, abgelaufen",
    anruf: { maxDurationS: 60 },
    erwartet: { remaining: 0, expired: true },
  },
  {
    name: "ohne maxDurationS gilt der Standardwert von 600 s",
    anruf: { answeredAt: VOR_30_S },
    erwartet: { remaining: 570_000, expired: false },
  },
  {
    name: "answeredAt zählt vor startedAt",
    anruf: { startedAt: VOR_90_S, answeredAt: VOR_30_S, maxDurationS: 60 },
    erwartet: { remaining: 30_000, expired: false },
  },
  {
    name: "gestartet vor 90 s, Höchstdauer 60 s: abgelaufen",
    anruf: { startedAt: VOR_90_S, maxDurationS: 60 },
    erwartet: { remaining: 0, expired: true },
  },
];

for (const fall of HOECHSTDAUER_FAELLE) {
  test(`anrufregeln-in-den-begriffen: classifyCallTime, ${fall.name}`, async () => {
    const { classifyCallTime, remainingMaxDurationMs } = await begriffe("anrufdauer");
    assert.deepEqual(
      classifyCallTime(fall.anruf, JETZT_MS, STANDARD_HOECHSTDAUER_S),
      fall.erwartet,
    );
    assert.equal(
      remainingMaxDurationMs(fall.anruf, JETZT_MS, STANDARD_HOECHSTDAUER_S),
      fall.erwartet.remaining,
    );
  });
}

test("anrufregeln-in-den-begriffen: callStartAnchorMs nimmt answeredAt vor startedAt, sonst startedAt", async () => {
  const { callStartAnchorMs } = await begriffe("anrufdauer");
  assert.equal(
    callStartAnchorMs({ startedAt: VOR_90_S, answeredAt: VOR_30_S }),
    Date.parse(VOR_30_S),
  );
  assert.equal(callStartAnchorMs({ startedAt: VOR_90_S }), Date.parse(VOR_90_S));
  assert.ok(Number.isNaN(callStartAnchorMs({})));
});

test("anrufregeln-in-den-begriffen: cappedEndedAtMs begrenzt auf Anfang plus Höchstdauer, 0 ohne Anfang", async () => {
  const { cappedEndedAtMs } = await begriffe("anrufdauer");
  assert.equal(
    cappedEndedAtMs({ answeredAt: VOR_90_S, maxDurationS: 60 }, JETZT_MS, STANDARD_HOECHSTDAUER_S),
    Date.parse(VOR_30_S),
  );
  assert.equal(
    cappedEndedAtMs({ answeredAt: VOR_30_S, maxDurationS: 60 }, JETZT_MS, STANDARD_HOECHSTDAUER_S),
    JETZT_MS,
  );
  assert.equal(
    cappedEndedAtMs({ startedAt: VOR_120_S }, JETZT_MS, 60),
    Date.parse(VOR_120_S) + 60_000,
  );
  assert.equal(cappedEndedAtMs({ maxDurationS: 60 }, JETZT_MS, STANDARD_HOECHSTDAUER_S), 0);
});

test("anrufregeln-in-den-begriffen: carrierEndMsOf ist nowMs ohne Nachlauf, sonst das frühere von beiden", async () => {
  const { carrierEndMsOf } = await begriffe("anrufdauer");
  assert.equal(carrierEndMsOf({}, JETZT_MS), JETZT_MS);
  assert.equal(carrierEndMsOf({ elNachlaufStartedAt: null }, JETZT_MS), JETZT_MS);
  assert.equal(carrierEndMsOf({ elNachlaufStartedAt: VOR_10_S }, JETZT_MS), Date.parse(VOR_10_S));
  assert.equal(
    carrierEndMsOf({ elNachlaufStartedAt: "2026-12-01T10:00:05.000Z" }, JETZT_MS),
    JETZT_MS,
  );
});

test("anrufregeln-in-den-begriffen: openingLineHash ist der SHA-256-Hex-Wert der Zeile in UTF-8", async () => {
  const { openingLineHash } = await begriffe("ausgehenderAnruf");
  assert.equal(
    openingLineHash("Hallo"),
    createHash("sha256").update("Hallo", "utf8").digest("hex"),
  );
  assert.equal(
    openingLineHash("Grüße"),
    createHash("sha256").update(Buffer.from("Grüße", "utf8")).digest("hex"),
  );
});

test("anrufregeln-in-den-begriffen: FROM_SOURCE ist eingefroren mit Mandanten-Nummer und gemessener Anbieter-Nummer", async () => {
  const { FROM_SOURCE } = await begriffe("ausgehenderAnruf");
  assert.deepEqual(FROM_SOURCE, {
    TENANT_DID: "tenant_did",
    PROVIDER_MEASURED: "provider_measured",
  });
  assert.ok(Object.isFrozen(FROM_SOURCE));
});

test("anrufregeln-in-den-begriffen: istKlingelRueckfrage ist wahr genau dann, wenn askedAt vor der Grenze liegt", async () => {
  const { istKlingelRueckfrage } = await begriffe("rueckfrage");
  assert.equal(istKlingelRueckfrage({ askedAt: VOR_30_S }, JETZT_MS), true);
  assert.equal(istKlingelRueckfrage({ askedAt: "2026-12-01T10:00:00.000Z" }, JETZT_MS), false);
  assert.equal(istKlingelRueckfrage({ askedAt: "2026-12-01T10:00:05.000Z" }, JETZT_MS), false);
});
