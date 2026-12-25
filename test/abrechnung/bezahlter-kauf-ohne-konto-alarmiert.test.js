import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes, PREIS } from "../helpers/kauf-ohne-anmeldung.js";
import {
  ALARM_SENDEN,
  aboGemeldet,
  aboVerlaengert,
  HTTP_STOERUNG,
  kaufGemeldet,
  SITZUNG_VERMERKEN,
} from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import {
  bestehendesKonto,
  EMAIL,
  FREMDE_KONTEN,
  kaufe,
  KEIN_KAUF_OHNE_ANMELDUNG,
  KONTEN_FREIGEBEN,
  KONTEN_SPERREN,
  KUNDE,
  mandantOhneKonto,
  UNKLARE_ABOS,
  verlorenGegangen,
  WORKOS_AUSFAELLE,
} from "../helpers/kauf-ohne-anmeldung-faelle.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const ANDERER_KUNDE = "cus_anderer_kauf";
const VERGEBEN = "konto_vergeben";
const ABO_UNKLAR = "abo_unklar";
const GESCHEITERT = "konto_gescheitert";

const alarme = ({ anbieter }) => anbieter.alarme.filter(({ status }) => status === "alert");

function nenntUrsache(alarm, ursache) {
  assert.match(alarm.text, new RegExp(`\\b${ursache}\\b`), `der Alarm nennt die Ursache ${ursache}, unter der das Stripe-Runbook sagt, was zu tun ist: ${alarm.text}`);
}

function genauEinAlarm(hermes, kauf, { ursache, mandant = null }) {
  const gesendet = alarme(hermes);
  assert.equal(gesendet.length, 1, `zu einem bezahlten Kauf ohne Konto kommt genau ein Alarm an, bekommen: ${JSON.stringify(gesendet)}`);
  const [alarm] = gesendet;
  nenntUrsache(alarm, ursache);
  for (const angabe of [kauf.kunde, kauf.abo.id, ...(mandant ? [mandant] : [])]) {
    assert.match(alarm.text, new RegExp(`\\b${angabe}\\b`), `der Alarm nennt ${angabe}: ${alarm.text}`);
  }
  assert.ok(!JSON.stringify(alarm).toLowerCase().includes(EMAIL), `der Alarm nennt keine E-Mail: ${JSON.stringify(alarm)}`);
}

async function melde(hermes, meldungen, status) {
  for (const meldung of meldungen) assert.equal((await hermes.stripeMeldet(meldung)).status, status, `Antwort auf ${meldung.type}`);
}

async function stuendlicherLaufMit(hermes, kauf) {
  verlorenGegangen(hermes, kaufGemeldet(kauf));
  await hermes.stuendlicherLauf();
}

async function alleAnlaesse(hermes, kauf, status) {
  await melde(hermes, [kaufGemeldet(kauf), kaufGemeldet(kauf), aboGemeldet(kauf)], status);
  await stuendlicherLaufMit(hermes, kauf);
  await melde(hermes, [aboVerlaengert(kauf)], status);
}

async function andererKaufAlarmiert(hermes) {
  hermes.anbieter.workos.anlegen({ email: "vergeben@kunde.de" });
  const kauf = hermes.anbieter.stripe.kaufAnlegen({ kunde: ANDERER_KUNDE, preis: PREIS.starter, email: "vergeben@kunde.de" });
  await melde(hermes, [kaufGemeldet(kauf)], HTTP_OK);
  genauEinAlarm(hermes, kauf, { ursache: VERGEBEN });
}

for (const [wem, vorbereiten] of FREMDE_KONTEN) {
  test(`Gehört die bezahlte E-Mail ${wem}, kommt genau ein Alarm mit Stripe-Kunde, Abo und Mandant, auch nach Wiederholung, stündlichem Lauf und Verlängerung`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      await vorbereiten(hermes);
      const [bestehender] = (await hermes.bestand()).mandanten;
      const kauf = kaufe(hermes);

      await alleAnlaesse(hermes, kauf, HTTP_OK);

      genauEinAlarm(hermes, kauf, { ursache: VERGEBEN, mandant: bestehender?.id });
    });
  });
}

const workosFaelltAus = (hermes, stoerung) => hermes.anbieter.stoere(({ pfad }) => (pfad.startsWith("/user_management/") ? stoerung() : null));

function stripeZeigtAbos({ anbieter }, neue) {
  const { abos } = anbieter.stripe;
  abos.splice(0, abos.length, ...neue);
}

const VORUEBERGEHENDE_HINDERNISSE = [
  ...WORKOS_AUSFAELLE.map(([ausfall, stoerung]) => ({
    grund: `WorkOS ${ausfall}`,
    ursache: GESCHEITERT,
    eintreten: (hermes) => workosFaelltAus(hermes, stoerung),
    beheben: (hermes) => hermes.anbieter.stoerungBeheben(),
  })),
  ...UNKLARE_ABOS.map(([grund, abosBeiStripe]) => ({
    grund,
    ursache: ABO_UNKLAR,
    eintreten: (hermes, { abo }) => stripeZeigtAbos(hermes, abosBeiStripe(abo)),
    beheben: (hermes, { abo }) => stripeZeigtAbos(hermes, [abo]),
  })),
  {
    grund: "das Konto lässt sich nicht speichern",
    ursache: GESCHEITERT,
    eintreten: ({ db }) => db.exec(KONTEN_SPERREN),
    beheben: ({ db }) => db.exec(KONTEN_FREIGEBEN),
  },
];

for (const { grund, ursache, eintreten, beheben } of VORUEBERGEHENDE_HINDERNISSE) {
  test(`Bezahlt, aber ${grund}: genau ein Alarm mit Stripe-Kunde und Abo, egal wie oft Stripe wiederholt, und keiner mehr, sobald das Konto entsteht`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes);
      await eintreten(hermes, kauf);

      await alleAnlaesse(hermes, kauf, HTTP_NICHT_VERFUEGBAR);
      genauEinAlarm(hermes, kauf, { ursache });

      await beheben(hermes, kauf);
      await melde(hermes, [kaufGemeldet(kauf)], HTTP_OK);
      assert.equal((await hermes.bestand()).konten.length, 1, "nach der Störung entsteht das Konto");
      genauEinAlarm(hermes, kauf, { ursache });
    });
  });
}

const [[, WORKOS_STOERUNG]] = WORKOS_AUSFAELLE;
const [[, OHNE_BEKANNTEN_PREIS]] = UNKLARE_ABOS;

const URSACHENWECHSEL = [
  {
    wechsel: "erst ist WorkOS gestört, dann gehört die E-Mail jemand anderem",
    zuerst: (hermes) => workosFaelltAus(hermes, WORKOS_STOERUNG),
    danach: ({ anbieter }) => {
      anbieter.stoerungBeheben();
      anbieter.workos.anlegen({ email: EMAIL });
    },
    statusDanach: HTTP_OK,
    ursachen: [GESCHEITERT, VERGEBEN],
  },
  {
    wechsel: "erst ist das Abo unklar, dann ist WorkOS gestört",
    zuerst: (hermes, { abo }) => stripeZeigtAbos(hermes, OHNE_BEKANNTEN_PREIS(abo)),
    danach: (hermes, { abo }) => {
      stripeZeigtAbos(hermes, [abo]);
      workosFaelltAus(hermes, WORKOS_STOERUNG);
    },
    statusDanach: HTTP_NICHT_VERFUEGBAR,
    ursachen: [ABO_UNKLAR, GESCHEITERT],
  },
];

for (const { wechsel, zuerst, danach, statusDanach, ursachen } of URSACHENWECHSEL) {
  test(`Ändert sich, warum das Konto fehlt (${wechsel}), kommt für die neue Ursache genau ein weiterer Alarm`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes);
      zuerst(hermes, kauf);
      await alleAnlaesse(hermes, kauf, HTTP_NICHT_VERFUEGBAR);
      genauEinAlarm(hermes, kauf, { ursache: ursachen[0] });

      danach(hermes, kauf);
      await alleAnlaesse(hermes, kauf, statusDanach);

      const vorfaelle = alarme(hermes).map(({ id }) => id);
      assert.equal(vorfaelle.length, 2, `je Ursache ein Alarm: ${JSON.stringify(alarme(hermes))}`);
      assert.notEqual(vorfaelle[0], vorfaelle[1], "die neue Ursache ist ein eigener Vorfall, sonst fasst Better Stack beide zusammen");
      alarme(hermes).forEach((alarm, i) => nenntUrsache(alarm, ursachen[i]));
    });
  });
}

const LAGEN = [
  { lage: "die E-Mail ist vergeben", ursache: VERGEBEN, status: HTTP_OK, vorbereiten: ({ anbieter }) => void anbieter.workos.anlegen({ email: EMAIL }), workos: () => null },
  { lage: "WorkOS ist gestört", ursache: GESCHEITERT, status: HTTP_NICHT_VERFUEGBAR, vorbereiten: () => {}, workos: WORKOS_STOERUNG },
];

const AUSFALLARTEN = [
  ["antwortet mit 500", () => ({ status: HTTP_STOERUNG, koerper: { error: { message: "gestört" } } })],
  [
    "ist nicht erreichbar",
    () => {
      throw new TypeError("fetch failed");
    },
  ],
];

const stoereAuch = (hermes, { workos }, { gestoert, ausfall }) =>
  hermes.anbieter.stoere(({ vorgang, pfad }) => {
    if (vorgang === gestoert) return ausfall();
    return pfad.startsWith("/user_management/") ? workos() : null;
  });

for (const lage of LAGEN) {
  for (const [art, ausfall] of AUSFALLARTEN) {
    test(`Bezahlt ohne Konto (${lage.lage}), und der Alarm-Eingang ${art}: Stripe bekommt dieselbe Antwort, und der nächste Lauf holt den Alarm genau einmal nach`, ZEITGRENZE, async (t) => {
      await mitHermes(t, async (hermes) => {
        lage.vorbereiten(hermes);
        const kauf = kaufe(hermes);
        stoereAuch(hermes, lage, { gestoert: ALARM_SENDEN, ausfall });
        await melde(hermes, [kaufGemeldet(kauf), aboGemeldet(kauf)], lage.status);
        assert.deepEqual(alarme(hermes), [], "Ausgangslage: der Alarm-Eingang hat nichts angenommen");

        stoereAuch(hermes, lage, {});
        await stuendlicherLaufMit(hermes, kauf);
        genauEinAlarm(hermes, kauf, lage);

        await alleAnlaesse(hermes, kauf, lage.status);
        genauEinAlarm(hermes, kauf, lage);
      });
    });

    test(`Bezahlt ohne Konto (${lage.lage}), und Stripe ${art}, wenn Hermes den Alarm vermerken will: Der Alarm kommt trotzdem, und die Antwort bleibt dieselbe`, ZEITGRENZE, async (t) => {
      await mitHermes(t, async (hermes) => {
        lage.vorbereiten(hermes);
        const kauf = kaufe(hermes);
        stoereAuch(hermes, lage, { gestoert: SITZUNG_VERMERKEN, ausfall });

        await melde(hermes, [kaufGemeldet(kauf)], lage.status);
        genauEinAlarm(hermes, kauf, lage);

        await melde(hermes, [kaufGemeldet(kauf)], lage.status);
        assert.equal(new Set(alarme(hermes).map(({ id }) => id)).size, 1, "ein wiederholter Alarm trägt denselben Vorfall-Schlüssel, damit Better Stack ihn zusammenfasst");
      });
    });
  }
}

test("Hat der Käufer bei WorkOS schon einen Mandanten, an dem kein Konto hängt: Stripe bekommt 200, und es kommt genau ein Alarm konto_vergeben statt einer Schleife aus 503", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    await mandantOhneKonto(hermes, await bestehendesKonto(hermes, { kennung: KUNDE }));
    assert.equal((await hermes.bestand()).konten.length, 0, "Ausgangslage: am Mandanten des Käufers hängt kein Konto");
    const kauf = kaufe(hermes);

    await melde(hermes, [kaufGemeldet(kauf), kaufGemeldet(kauf)], HTTP_OK);

    genauEinAlarm(hermes, kauf, { ursache: VERGEBEN });
    assert.equal((await hermes.bestand()).konten.length, 0, "es entsteht kein neues Konto");
  });
});

test("Entsteht aus dem bezahlten Kauf das Konto, kommt kein Alarm", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    await alleAnlaesse(hermes, kauf, HTTP_OK);
    assert.equal((await hermes.bestand()).konten.length, 1, "Ausgangslage: das Konto ist entstanden");
    assert.deepEqual(alarme(hermes), []);
    await andererKaufAlarmiert(hermes);
  });
});

for (const [grund, angaben] of KEIN_KAUF_OHNE_ANMELDUNG) {
  test(`Meldung zu einem unbekannten Stripe-Kunden, ${grund}: kein Alarm`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      hermes.anbieter.workos.anlegen({ email: EMAIL });
      await alleAnlaesse(hermes, kaufe(hermes, angaben), HTTP_OK);
      assert.deepEqual(alarme(hermes), [], `kein bezahlter Kauf ohne Anmeldung zu ${KUNDE}`);
      await andererKaufAlarmiert(hermes);
    });
  });
}
