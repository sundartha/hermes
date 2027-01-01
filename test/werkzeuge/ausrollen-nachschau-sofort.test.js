import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { alteVersion, echtAusgerollt, IN_ORDNUNG, mitLink, nachschauMitTestuhr, neueVersion, NEUE_FEHLER, NICHT_GEPRUEFT, ohneLink, serverfehler, SOFORT, um } from "../helpers/nachschau-welt.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const ABO = "GET /api/self-service/billing/subscription";
const ABO_ZEILE = "- /api/self-service/billing/subscription";
const GESTOERT = Object.freeze({ status: 500, text: "{}" });

let alt;
let neu;
let ausgaben;
before(async () => {
  ({ alt, neu, ausgaben } = await echtAusgerollt({ after }));
});

const nachschauen = (t, { fehler, ...angaben }) => nachschauMitTestuhr(t, { ausgaben, reihen: [...alteVersion(alt), ...neueVersion(neu), ...fehler], ...angaben });
const beiNeuerVersion = (...angaben) => neueVersion(neu, serverfehler(...angaben));
const uhrzeit = (ms) => new Date(ms).toISOString().slice(11, 19);

function kamZwischen(eingangMs, fruehestens, spaetestens) {
  const kam = uhrzeit(eingangMs);
  assert.ok(kam >= fruehestens && kam <= spaetestens, `Sofortmeldung erwartet zwischen ${fruehestens} und ${spaetestens}, angekommen um ${kam}`);
}

test("Ein neuer Serverfehler in Minute 10 steht bis Minute 13 in Slack, 30 weitere auf derselben Adresse nur in der Anzahl der Abschlussmeldung", ZEITGRENZE, async (t) => {
  const fehler = neueVersion(neu, {
    ...serverfehler(ABO),
    aufrufe: [
      { umMs: um("04:20:20"), anzahl: 1, ms: 5 },
      { umMs: um("04:35:10"), anzahl: 30, ms: 5 },
    ],
  });
  const { nachrichten, eingangMs } = await nachschauen(t, { fehler });
  assert.deepEqual(nachrichten, [mitLink(neu, SOFORT, `${ABO_ZEILE}: 1`), mitLink(neu, NEUE_FEHLER, `${ABO_ZEILE}: 31`)]);
  kamZwischen(eingangMs[0], "04:20:20", "04:23:20");
});

test("Kam der neue Serverfehler schon vor Beginn der Nachschau, steht er bis Minute 3 in Slack", ZEITGRENZE, async (t) => {
  const { nachrichten, eingangMs } = await nachschauen(t, { fehler: beiNeuerVersion(ABO, um("04:04:10")) });
  assert.equal(nachrichten[0], mitLink(neu, SOFORT, `${ABO_ZEILE}: 1`));
  kamZwischen(eingangMs[0], "04:10:20", "04:13:20");
});

test("Drei Adressen mit neuen Serverfehlern in derselben Minute stehen in einer Nachricht, eine vierte 20 Minuten später in einer eigenen", ZEITGRENZE, async (t) => {
  const fehler = [
    ...beiNeuerVersion("GET /api/calls", um("04:20:20")),
    ...beiNeuerVersion("GET /api/plans", um("04:20:20"), 2),
    ...beiNeuerVersion(ABO, um("04:20:20")),
    ...beiNeuerVersion("GET /api/transcripts", um("04:40:20")),
  ];
  const { nachrichten, eingangMs } = await nachschauen(t, { fehler });
  const ersteDrei = ["- /api/calls: 1", "- /api/plans: 2", `${ABO_ZEILE}: 1`];
  assert.deepEqual(nachrichten, [
    mitLink(neu, SOFORT, ...ersteDrei),
    mitLink(neu, SOFORT, "- /api/transcripts: 1"),
    mitLink(neu, NEUE_FEHLER, ...ersteDrei, "- /api/transcripts: 1"),
  ]);
  kamZwischen(eingangMs[1], "04:40:20", "04:43:20");
});

test("Sind die Messwerte fünf Minuten lang nicht lesbar, meldet Slack das nicht, und ein Serverfehler aus dieser Zeit kommt danach", ZEITGRENZE, async (t) => {
  const stoerung = ({ jetztMs }) => (jetztMs >= um("04:20:00") && jetztMs < um("04:25:00") ? GESTOERT : undefined);
  const { nachrichten, eingangMs } = await nachschauen(t, { fehler: beiNeuerVersion(ABO, um("04:22:10")), stoerung });
  assert.deepEqual(nachrichten, [mitLink(neu, SOFORT, `${ABO_ZEILE}: 1`), mitLink(neu, NEUE_FEHLER, `${ABO_ZEILE}: 1`)]);
  kamZwischen(eingangMs[0], "04:25:00", "04:28:00");
});

test("Solange die Messwerte der Version davor nicht lesbar sind, wird kein Serverfehler als neu gemeldet, den sie schon hatte", ZEITGRENZE, async (t) => {
  const fehler = [
    ...alteVersion(alt, serverfehler("GET /api/plans", um("23:00:00", "2027-01-14"))),
    ...beiNeuerVersion("GET /api/plans", um("04:05:10")),
    ...beiNeuerVersion(ABO, um("04:05:10")),
  ];
  const stoerung = ({ frage, jetztMs }) => (frage.includes(alt) && jetztMs < um("04:15:00") ? GESTOERT : undefined);
  const { nachrichten, eingangMs } = await nachschauen(t, { fehler, stoerung });
  assert.deepEqual(nachrichten, [mitLink(neu, SOFORT, `${ABO_ZEILE}: 1`), mitLink(neu, NEUE_FEHLER, `${ABO_ZEILE}: 1`)]);
  kamZwischen(eingangMs[0], "04:15:00", "04:18:00");
});

test("Waren die Messwerte der Version davor einmal lesbar, stört ihr späterer Ausfall weder die Sofortmeldung noch die Abschlussmeldung", ZEITGRENZE, async (t) => {
  const stoerung = ({ frage, jetztMs }) => (frage.includes(alt) && jetztMs >= um("04:30:00") ? GESTOERT : undefined);
  const { nachrichten } = await nachschauen(t, { fehler: beiNeuerVersion(ABO, um("04:40:10")), stoerung });
  assert.deepEqual(nachrichten, [mitLink(neu, SOFORT, `${ABO_ZEILE}: 1`), mitLink(neu, NEUE_FEHLER, `${ABO_ZEILE}: 1`)]);
});

test("Sind die Messwerte am Ende der Stunde nicht lesbar, steht unter „Nicht geprüft“, welche Serverfehler bis dahin auffielen", ZEITGRENZE, async (t) => {
  const fehler = neueVersion(neu, {
    ...serverfehler(ABO),
    aufrufe: [
      { umMs: um("04:40:10"), anzahl: 1, ms: 5 },
      { umMs: um("04:50:10"), anzahl: 2, ms: 5 },
    ],
  });
  const stoerung = ({ jetztMs }) => (jetztMs >= um("05:00:00") ? GESTOERT : undefined);
  const { nachrichten, zugestellt } = await nachschauen(t, { fehler, stoerung });
  assert.deepEqual(nachrichten, [mitLink(neu, SOFORT, `${ABO_ZEILE}: 1`), mitLink(neu, NICHT_GEPRUEFT, `${ABO_ZEILE}: 3`)]);
  assert.equal(zugestellt, true, "die zugestellte Meldung „Nicht geprüft“ lässt den Job grün");
});

for (const [fall, antwort] of [
  ["lehnt Slack die Sofortmeldung mit 500 ab", 500],
  ["antwortet Slack auf die Sofortmeldung gar nicht", "gar nicht"],
]) {
  test(`Die Sofortmeldung wird nicht wiederholt und die Abschlussmeldung nennt die Adresse trotzdem: ${fall}`, ZEITGRENZE, async (t) => {
    const { nachrichten, zugestellt } = await nachschauen(t, { fehler: beiNeuerVersion(ABO, um("04:40:10")), slack: [antwort, 200] });
    assert.deepEqual(nachrichten, [mitLink(neu, SOFORT, `${ABO_ZEILE}: 1`), mitLink(neu, NEUE_FEHLER, `${ABO_ZEILE}: 1`)]);
    assert.equal(zugestellt, true, "die zugestellte Abschlussmeldung lässt den Job grün");
  });
}

test("Ein Serverfehler in der letzten Minute der Stunde steht in der Abschlussmeldung", ZEITGRENZE, async (t) => {
  const { nachrichten } = await nachschauen(t, { fehler: beiNeuerVersion(ABO, um("05:10:30")) });
  assert.equal(nachrichten.at(-1), mitLink(neu, NEUE_FEHLER, `${ABO_ZEILE}: 1`));
});

test("Ein Serverfehler nach dem Ende der Stunde löst keine Sofortmeldung aus, der die Abschlussmeldung widerspräche", ZEITGRENZE, async (t) => {
  const { nachrichten } = await nachschauen(t, { fehler: beiNeuerVersion(ABO, um("05:11:30")) });
  assert.deepEqual(nachrichten, [ohneLink(neu, IN_ORDNUNG)]);
});
