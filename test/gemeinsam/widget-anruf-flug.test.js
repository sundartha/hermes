import assert from "node:assert/strict";
import { test } from "node:test";

import { spieleAnrufeAb } from "../helpers/anrufkarte-ablauf.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const IM_BROWSER = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 120000 };
const KARTE = (await ausgelieferteWidgets()).call;

const GESTARTET = { to: "+492115550142", recipient_name: "Praxis Weber", objective: "Termin am Freitag", status: "dialing", answered_at: null, duration_s: 0 };
const ABGEHOBEN = "2026-12-24T10:00:00.000Z";
const NACH_SECHS_SEKUNDEN = "2026-12-24T10:00:06.000Z";
const SPRICHT = { status: "in_progress", answered_at: ABGEHOBEN, server_time: NACH_SECHS_SEKUNDEN };
const BEENDET = { status: "completed", answered_at: ABGEHOBEN, duration_s: 42 };
const NICHT_ERREICHT = { status: "failed", failure_reason: "no-answer", answered_at: null, duration_s: 0 };
const ABGEBROCHEN = { status: "cancelled", answered_at: null, duration_s: 0 };
const EIN_BILD_MS = 10;
const HINFLUG_MS = 1500;
const NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS = 3000;
const NAECHSTE_ABFRAGE_IM_GESPRAECH_MS = 5000;
const GERADE_PX = 10;
const HOECHSTENS_JE_BILD_PX = 8;
const WURZEL_GENAU_PX = 1;

const LINKS_OHNE_LINIE = { fluegel: "links", linie: "keine" };
const BEI_DER_BUESTE = { fluegel: "bei der Büste", linie: "voll" };

const spieleAb = (...anrufe) => spieleAnrufeAb(chrome, KARTE, anrufe);
const nur = (gesehen, felder) => Object.fromEntries(felder.map((feld) => [feld, gesehen[feld]]));
const lage = (gesehen) => nur(gesehen, ["fluegel", "linie"]);

test("Der Flügel ruht nach dem Start des Anrufs links und gleitet erst zur Büste, wenn die Abfrage das Wählen bestätigt; die Linie wächst mit", IM_BROWSER, async () => {
  const [{ gestartet, unterwegs, angekommen }] = await spieleAb({
    ablauf: [["placeCall", GESTARTET], ["warte", 2000], ["schau", "gestartet"], ["antwort", { status: "dialing" }], ["warte", 730], ["schau", "unterwegs"], ["warte", HINFLUG_MS], ["schau", "angekommen"]],
  });
  assert.deepEqual({ ...lage(gestartet), weg: gestartet.weg }, { ...LINKS_OHNE_LINIE, weg: ["links"] }, "vor der Antwort");
  assert.equal(unterwegs.fluegel, "unterwegs", "0,73 s nach der Antwort");
  assert.ok(!["keine", "voll"].includes(unterwegs.linie), `Die Linie ist unterwegs erst zum Teil da, gesehen: ${unterwegs.linie}`);
  assert.deepEqual({ ...lage(angekommen), weg: angekommen.weg }, { ...BEI_DER_BUESTE, weg: ["links", "unterwegs", "bei der Büste"] }, "nach dem Flug");
});

test("Der Flügel gleitet gerade zur Büste, nicht im Bogen, und ist dabei zu sehen", IM_BROWSER, async () => {
  const [{ unterwegs, angekommen }] = await spieleAb({ ablauf: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", 730], ["schau", "unterwegs"], ["warte", HINFLUG_MS], ["schau", "angekommen"]] });
  assert.deepEqual(nur(unterwegs, ["fluegel", "fluegelZuSehen"]), { fluegel: "unterwegs", fluegelZuSehen: true });
  assert.ok(angekommen.abweichungVonDerGeradenPx <= GERADE_PX, `Der Flügel weicht ${angekommen.abweichungVonDerGeradenPx} px von der Geraden ab, erlaubt sind ${GERADE_PX}`);
});

test("Ist der Flügel bei der Büste angekommen, ist genau ein Flügel zu sehen", IM_BROWSER, async () => {
  const [{ angekommen }] = await spieleAb({ ablauf: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", HINFLUG_MS], ["schau", "angekommen"]] });
  assert.deepEqual(nur(angekommen, ["fluegel", "sichtbareFluegel"]), { fluegel: "bei der Büste", sichtbareFluegel: 1 });
});

test("In der Warteschlange bleibt der Flügel links ohne Linie und fliegt genau einmal los, wenn gewählt wird", IM_BROWSER, async () => {
  const [{ wartet, gewaehlt }] = await spieleAb({
    ablauf: [
      ["placeCall", GESTARTET], ["antwort", { status: "queued" }], ["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS], ["schau", "wartet"],
      ["antwort", { status: "dialing" }], ["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS], ["antwort", { status: "dialing" }], ["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS], ["schau", "gewaehlt"],
    ],
  });
  assert.deepEqual({ ...lage(wartet), weg: wartet.weg, linienweg: wartet.linienweg }, { ...LINKS_OHNE_LINIE, weg: ["links"], linienweg: ["keine"] }, "in der Warteschlange");
  assert.deepEqual({ ...lage(gewaehlt), weg: gewaehlt.weg }, { ...BEI_DER_BUESTE, weg: ["links", "unterwegs", "bei der Büste"] }, "nach dem Wählen");
});

test("Beim Wählen klopft der Flügel nach der Ankunft an, und die Büste wackelt vom Stoß; hebt jemand ab, hört er damit auf", IM_BROWSER, async () => {
  const [{ klopft, spricht }] = await spieleAb({
    ablauf: [
      ["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", HINFLUG_MS], ["warte", 300], ["abHier"], ["warte", 1200], ["schau", "klopft"],
      ["antwort", SPRICHT], ["warte", 2500], ["abHier"], ["warte", 2500], ["schau", "spricht"],
    ],
  });
  assert.ok(klopft.fluegelSeitwaertsPx >= 6 && klopft.fluegelSeitwaertsPx <= 8, `Der Flügel rückt beim Klopfen ${klopft.fluegelSeitwaertsPx.toFixed(1)} px vor, erwartet sind 7`);
  assert.ok(klopft.buesteSchwankungGrad >= 5, `Die Büste wackelt beim Klopfen um ${klopft.buesteSchwankungGrad.toFixed(1)}°, erwartet sind mindestens 5°`);
  assert.ok(spricht.fluegelSeitwaertsPx <= 0.1 && spricht.buesteSchwankungGrad <= 0.1, `Nach dem Abheben rückt der Flügel noch ${spricht.fluegelSeitwaertsPx.toFixed(1)} px, die Büste wackelt um ${spricht.buesteSchwankungGrad.toFixed(1)}°`);
});

test("Fragt die Karte nach drei Fehlern nicht mehr nach, klopft der Flügel nicht weiter, sondern ruht bei der Büste", IM_BROWSER, async () => {
  const naechsterFehler = [["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS], ["antwort", "fehler"]];
  const [{ danach }] = await spieleAb({
    ablauf: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ...naechsterFehler, ...naechsterFehler, ...naechsterFehler, ["warte", 2500], ["abHier"], ["warte", 4000], ["schau", "danach"]],
  });
  assert.deepEqual(nur(danach, ["fluegel", "fach"]), { fluegel: "bei der Büste", fach: ["No longer updating"] });
  assert.ok(danach.fluegelSeitwaertsPx <= 0.1 && danach.buesteSchwankungGrad <= 0.1, `Der Flügel rückt noch ${danach.fluegelSeitwaertsPx.toFixed(1)} px vor, die Büste wackelt um ${danach.buesteSchwankungGrad.toFixed(1)}°, erwartet ist beides 0`);
});

for (const { bildschirm, bildMs, mindestens, hoechstens } of [
  { bildschirm: "Auf einem Bildschirm mit 125 Bildern je Sekunde zeichnet die Karte höchstens etwa 60 davon", bildMs: 8, mindestens: 40, hoechstens: 63 },
  { bildschirm: "Auf einem Bildschirm mit rund 60 Bildern je Sekunde lässt die Karte so gut wie keines aus", bildMs: 16, mindestens: 58, hoechstens: 63 },
]) {
  test(bildschirm, IM_BROWSER, async () => {
    const [{ imFlug }] = await spieleAb({ bildMs, ablauf: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", 220], ["abHier"], ["warte", 1000], ["schau", "imFlug"]] });
    const { bilderImFlug } = imFlug;
    assert.ok(bilderImFlug >= mindestens && bilderImFlug <= hoechstens, `In einer Sekunde Flug zeigt die Karte ${bilderImFlug} neue Bilder, erwartet sind ${mindestens} bis ${hoechstens}`);
  });
}

for (const { fall, stand, weg, erwartet } of [
  { fall: "läuft das Gespräch schon, steht der Flügel sofort bei der Büste", stand: SPRICHT, weg: ["links", "bei der Büste"], erwartet: BEI_DER_BUESTE },
  { fall: "ist das Gespräch schon vorbei, steht der Flügel links und die Linie ist voll", stand: BEENDET, weg: ["links"], erwartet: { fluegel: "links", linie: "voll" } },
  { fall: "hat niemand abgenommen, steht der Flügel links und die Linie ist eingezogen", stand: NICHT_ERREICHT, weg: ["links"], erwartet: { fluegel: "links", linie: "eingezogen" } },
  { fall: "wurde der Anruf abgebrochen, steht der Flügel links und die Linie ist eingezogen", stand: ABGEBROCHEN, weg: ["links"], erwartet: { fluegel: "links", linie: "eingezogen" } },
]) {
  test(`Wird die Karte später geöffnet, zeigt sie den Stand ohne Flug: ${fall}`, IM_BROWSER, async () => {
    const [{ sofort, spaeter }] = await spieleAb({ ablauf: [["placeCall", GESTARTET], ["antwort", stand], ["warte", EIN_BILD_MS], ["schau", "sofort"], ["warte", HINFLUG_MS], ["schau", "spaeter"]] });
    assert.deepEqual({ sofort: lage(sofort), weg: spaeter.weg }, { sofort: erwartet, weg });
  });
}

test("Hat niemand abgenommen, hängt der Flügel um 9° nach links geneigt an derselben Wurzel wie nach einem Gespräch", IM_BROWSER, async () => {
  const spaetGeoeffnet = (stand) => ({ ablauf: [["placeCall", GESTARTET], ["antwort", stand], ["warte", 3000], ["schau", "inRuhe"]] });
  const [{ inRuhe: haengt }, { inRuhe: gerade }] = await spieleAb(spaetGeoeffnet(NICHT_ERREICHT), spaetGeoeffnet(BEENDET));
  assert.deepEqual({ haengt: haengt.fluegelNeigungGrad, gerade: gerade.fluegelNeigungGrad }, { haengt: -9, gerade: 0 }, "Neigung in Grad");
  const abstand = Math.hypot(haengt.wurzelPx.x - gerade.wurzelPx.x, haengt.wurzelPx.y - gerade.wurzelPx.y);
  assert.ok(abstand <= WURZEL_GENAU_PX, `Die Wurzel des hängenden Flügels liegt ${abstand.toFixed(1)} px neben der des geraden, erlaubt ist ${WURZEL_GENAU_PX}`);
});

test("Lädt die Karte in einem verdeckten Browser-Reiter und wird dabei gewählt, steht der Flügel beim Öffnen des Reiters sofort bei der Büste", IM_BROWSER, async () => {
  const [{ geoeffnet }] = await spieleAb({
    reiter: "hidden",
    ablauf: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", 1000], ["reiter", "visible"], ["warte", HINFLUG_MS], ["schau", "geoeffnet"]],
  });
  assert.deepEqual({ ...lage(geoeffnet), weg: geoeffnet.weg }, { ...BEI_DER_BUESTE, weg: ["links", "bei der Büste"] });
});

for (const { fall, schritte } of [
  { fall: "Kommt auf die Abfrage keine Antwort", schritte: [["warte", 20000]] },
  { fall: "Kommen auf die Abfragen nur Fehler", schritte: [["antwort", "fehler"], ["warte", 3000], ["antwort", "fehler"], ["warte", 3000], ["antwort", "fehler"], ["warte", 3000]] },
]) {
  test(`${fall}, bleibt der Flügel links, und die Überschrift steht da`, IM_BROWSER, async () => {
    const [{ ohneStand }] = await spieleAb({ ablauf: [["placeCall", GESTARTET], ...schritte, ["schau", "ohneStand"]] });
    assert.deepEqual(
      { ...nur(ohneStand, ["fluegel", "linie", "weg", "ueberschrift", "bueste"]) },
      { ...LINKS_OHNE_LINIE, weg: ["links"], ueberschrift: "Hermes is calling Praxis Weber.", bueste: "7°, Deckkraft 0.5" },
    );
  });
}

for (const { fall, vorher, naechsteAbfrageMs, stand, nachKurzem, linie, bueste } of [
  { fall: "Wurde die Karte erst im Gespräch geöffnet, gleitet der Flügel nach dem Ende zurück, die Linie bleibt voll", vorher: SPRICHT, naechsteAbfrageMs: NAECHSTE_ABFRAGE_IM_GESPRAECH_MS, stand: BEENDET, nachKurzem: "links", linie: "voll", bueste: "0°, Deckkraft 1" },
  { fall: "Nach dem Gespräch gleitet der Flügel zurück, die Linie bleibt voll", vorher: { status: "dialing" }, naechsteAbfrageMs: NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS, stand: BEENDET, nachKurzem: "links", linie: "voll", bueste: "0°, Deckkraft 1" },
  { fall: "Nimmt niemand ab, gleitet der Flügel langsamer zurück, und die Linie zieht sich ein", vorher: { status: "dialing" }, naechsteAbfrageMs: NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS, stand: NICHT_ERREICHT, nachKurzem: "unterwegs", linie: "eingezogen", bueste: "7°, Deckkraft 0.5" },
  { fall: "Nach dem Abbrechen gleitet der Flügel langsamer zurück, und die Linie zieht sich ein", vorher: { status: "dialing" }, naechsteAbfrageMs: NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS, stand: ABGEBROCHEN, nachKurzem: "unterwegs", linie: "eingezogen", bueste: "7°, Deckkraft 0.5" },
]) {
  test(fall, IM_BROWSER, async () => {
    const [{ kurzDanach, amEnde }] = await spieleAb({
      ablauf: [
        ["placeCall", GESTARTET], ["antwort", vorher], ["warte", naechsteAbfrageMs], ["abHier"],
        ["antwort", stand], ["warte", 1300], ["schau", "kurzDanach"], ["warte", 3000], ["schau", "amEnde"],
      ],
    });
    assert.equal(kurzDanach.fluegel, nachKurzem, "1,3 s nach dem Ende");
    assert.deepEqual(nur(amEnde, ["fluegel", "linie", "bueste", "weg"]), { fluegel: "links", linie, bueste, weg: ["bei der Büste", "unterwegs", "links"] });
  });
}

test("Endet der Anruf mitten im Hinflug, kehrt der Flügel von dort um, ohne zu springen, und die Linie ist am Ende voll", IM_BROWSER, async () => {
  const [{ mitten, amEnde }] = await spieleAb({
    ablauf: [
      ["placeCall", GESTARTET], ["warte", 2300], ["antwort", { status: "dialing" }], ["warte", 730], ["schau", "mitten"],
      ["antwort", BEENDET], ["warte", 3000], ["schau", "amEnde"],
    ],
  });
  assert.equal(mitten.fluegel, "unterwegs", "Testaufbau: Der Anruf endet, während der Flügel unterwegs ist");
  assert.deepEqual(nur(amEnde, ["fluegel", "linie", "weg"]), { fluegel: "links", linie: "voll", weg: ["links", "unterwegs", "links"] });
  assert.ok(amEnde.groessterSprungPx <= HOECHSTENS_JE_BILD_PX, `Der Flügel springt um ${amEnde.groessterSprungPx} px von einem Bild zum nächsten, erlaubt sind ${HOECHSTENS_JE_BILD_PX}`);
});

test("Wird ein Anruf in der Warteschlange abgebrochen, entsteht nie eine Linie; wurde danach schon gewählt oder gesprochen, bleibt sie eingezogen stehen", IM_BROWSER, async () => {
  const warteschlange = [["placeCall", GESTARTET], ["antwort", { status: "queued" }], ["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS]];
  const abbruch = [["antwort", ABGEBROCHEN], ["warte", 3000], ["schau", "amEnde"]];
  const [direkt, nachDemWaehlen, imGespraech] = await spieleAb(
    { ablauf: [...warteschlange, ...abbruch] },
    { ablauf: [...warteschlange, ["antwort", { status: "dialing" }], ["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS], ...abbruch] },
    { ablauf: [...warteschlange, ["antwort", SPRICHT], ["warte", NAECHSTE_ABFRAGE_IM_GESPRAECH_MS], ...abbruch] },
  );
  assert.deepEqual(nur(direkt.amEnde, ["fluegel", "linie", "linienweg"]), { ...LINKS_OHNE_LINIE, linienweg: ["keine"] }, "direkt aus der Warteschlange");
  assert.deepEqual(lage(nachDemWaehlen.amEnde), { fluegel: "links", linie: "eingezogen" }, "nach dem Wählen");
  assert.deepEqual(lage(imGespraech.amEnde), { fluegel: "links", linie: "eingezogen" }, "aus der Warteschlange direkt ins Gespräch");
});

test("Meldet das Chat-Programm den Start des Anrufs während des Gesprächs noch einmal, bleibt die Karte beim Gespräch", IM_BROWSER, async () => {
  const [{ danach }] = await spieleAb({
    ablauf: [["placeCall", GESTARTET], ["antwort", SPRICHT], ["warte", HINFLUG_MS], ["abHier"], ["placeCall", GESTARTET], ["warte", HINFLUG_MS], ["schau", "danach"]],
  });
  assert.deepEqual(
    nur(danach, ["fluegel", "linie", "weg", "bueste", "ueberschrift"]),
    { ...BEI_DER_BUESTE, weg: ["bei der Büste"], bueste: "0°, Deckkraft 1", ueberschrift: "Hermes is speaking with Praxis Weber." },
  );
});

test("Bei „Bewegung reduzieren“ steht jeder Stand sofort da, und die Karte zeichnet keine Bewegung; nur die Dauer zählt weiter", IM_BROWSER, async () => {
  const sofort = (stand, name) => [["antwort", stand], ["warte", EIN_BILD_MS], ["schau", name]];
  const [{ waehlt, waehltWeiter, spricht, sprichtWeiter, beendet }] = await spieleAb({
    bewegung: "reduce",
    ablauf: [
      ["placeCall", GESTARTET], ...sofort({ status: "dialing" }, "waehlt"), ["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS], ["schau", "waehltWeiter"],
      ...sofort(SPRICHT, "spricht"), ["warte", NAECHSTE_ABFRAGE_IM_GESPRAECH_MS], ["schau", "sprichtWeiter"], ...sofort(BEENDET, "beendet"),
    ],
  });
  assert.deepEqual({ ...lage(waehlt), bueste: waehlt.bueste }, { ...BEI_DER_BUESTE, bueste: "7°, Deckkraft 0.5" }, "beim Wählen");
  assert.equal(waehltWeiter.angeforderteBilder, 0, "angeforderte Bilder beim Wählen");
  assert.deepEqual({ ...lage(spricht), bueste: spricht.bueste, dauer: spricht.dauer }, { ...BEI_DER_BUESTE, bueste: "0°, Deckkraft 1", dauer: "0:06" }, "im Gespräch");
  assert.equal(sprichtWeiter.dauer, "0:11", "Dauer 5 s später");
  assert.deepEqual({ ...lage(beendet), weg: beendet.weg }, { fluegel: "links", linie: "voll", weg: ["links", "bei der Büste", "links"] }, "nach dem Ende");
});

for (const { fall, weg, zurueck } of [
  { fall: "Ist die Karte aus dem Bild gescrollt", weg: ["ausDemBild"], zurueck: ["insBild"] },
  { fall: "Liegt der Browser-Reiter im Hintergrund", weg: ["reiter", "hidden"], zurueck: ["reiter", "visible"] },
]) {
  test(`${fall}, fordert sie keine Bilder an; endet der Anruf dabei, steht beim Zurückkommen sofort das Ende da`, IM_BROWSER, async () => {
    const [{ imGespraech, unsichtbar, zurueckgekommen }] = await spieleAb({
      ablauf: [
        ["placeCall", GESTARTET], ["antwort", SPRICHT], ["warte", 1000], ["schau", "imGespraech"], weg, ["warte", NAECHSTE_ABFRAGE_IM_GESPRAECH_MS], ["schau", "unsichtbar"],
        ["antwort", BEENDET], ["warte", 100], zurueck, ["abHier"], ["warte", HINFLUG_MS], ["schau", "zurueckgekommen"],
      ],
    });
    assert.ok(imGespraech.angeforderteBilder > 0, "Testaufbau: Solange die Karte zu sehen ist, fordert sie Bilder an");
    assert.equal(unsichtbar.angeforderteBilder, 0, "angeforderte Bilder, solange die Karte nicht zu sehen ist");
    assert.deepEqual(nur(zurueckgekommen, ["fluegel", "linie", "bueste", "weg", "dauer"]), { fluegel: "links", linie: "voll", bueste: "0°, Deckkraft 1", weg: ["links"], dauer: "0:42" });
  });
}

test("Kommt die Karte während des Gesprächs wieder ins Bild, stimmt die Dauer sofort", IM_BROWSER, async () => {
  const [{ vorher, zurueckgekommen }] = await spieleAb({
    ablauf: [["placeCall", GESTARTET], ["antwort", SPRICHT], ["warte", EIN_BILD_MS], ["schau", "vorher"], ["ausDemBild"], ["warte", 20000], ["insBild"], ["warte", EIN_BILD_MS], ["schau", "zurueckgekommen"]],
  });
  assert.deepEqual([vorher.dauer, zurueckgekommen.dauer], ["0:06", "0:26"]);
});

test("Ist beim Scrollen nur noch der untere Teil der Karte zu sehen, zählt die Dauer im Gespräch trotzdem jede Sekunde richtig weiter", IM_BROWSER, async () => {
  const sprichtUm = (serverZeit) => ({ ...SPRICHT, server_time: serverZeit });
  const [gesehen] = await spieleAb({
    ablauf: [
      ["placeCall", GESTARTET], ["antwort", SPRICHT], ["warte", EIN_BILD_MS], ["nurUntererTeilImBild"], ["schau", "beimScrollen"],
      ["warte", 1000], ["schau", "nach1s"], ["warte", 2000], ["schau", "nach3s"], ["warte", 2000], ["schau", "nach5s"],
      ["antwort", sprichtUm("2026-12-24T10:00:11.000Z")], ["warte", NAECHSTE_ABFRAGE_IM_GESPRAECH_MS], ["schau", "nach10s"],
      ["antwort", sprichtUm("2026-12-24T10:00:16.000Z")], ["warte", NAECHSTE_ABFRAGE_IM_GESPRAECH_MS], ["schau", "nach15s"],
    ],
  });
  const dauer = Object.fromEntries(Object.entries(gesehen).map(([wann, { dauer: gezeigt }]) => [wann, gezeigt]));
  assert.deepEqual(dauer, { beimScrollen: "0:06", nach1s: "0:07", nach3s: "0:09", nach5s: "0:11", nach10s: "0:16", nach15s: "0:21" });
});

test("Meldet der Browser beim schnellen Scrollen „weg“ und „wieder da“ auf einmal, zählt die Dauer im Gespräch weiter jede Sekunde", IM_BROWSER, async () => {
  const [{ danach, nach1s, nach3s }] = await spieleAb({
    ablauf: [
      ["placeCall", GESTARTET], ["antwort", SPRICHT], ["warte", EIN_BILD_MS], ["wegUndZurueckInEinerMeldung"], ["schau", "danach"],
      ["warte", 1000], ["schau", "nach1s"], ["warte", 2000], ["schau", "nach3s"],
    ],
  });
  assert.deepEqual([danach.dauer, nach1s.dauer, nach3s.dauer], ["0:06", "0:07", "0:09"]);
});

for (const { fall, bewegung } of [
  { fall: "Wird die Karte während des Wählens schmaler", bewegung: undefined },
  { fall: "Wird die Karte bei „Bewegung reduzieren“ während des Wählens schmaler", bewegung: "reduce" },
]) {
  test(`${fall}, bleibt der Flügel bei der Büste, und die Linie endet vor ihr`, IM_BROWSER, async () => {
    const [{ breit, schmal }] = await spieleAb({
      bewegung,
      ablauf: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", HINFLUG_MS], ["schau", "breit"], ["breite", 304], ["warte", HINFLUG_MS], ["schau", "schmal"]],
    });
    assert.deepEqual({ breit: lage(breit), schmal: lage(schmal) }, { breit: BEI_DER_BUESTE, schmal: BEI_DER_BUESTE });
  });
}

test("Kann der Browser nicht zeichnen, ruht das Flügelbild links, und Überschrift, Dauer und Büste stehen trotzdem da", IM_BROWSER, async () => {
  const [{ spricht }] = await spieleAb({ zeichenflaeche: false, ablauf: [["placeCall", GESTARTET], ["antwort", { status: "dialing" }], ["warte", NAECHSTE_ABFRAGE_BEIM_WAEHLEN_MS], ["antwort", SPRICHT], ["warte", HINFLUG_MS], ["schau", "spricht"]] });
  assert.deepEqual(
    nur(spricht, ["fluegel", "weg", "fluegelZuSehen", "bueste", "ueberschrift", "dauer"]),
    { fluegel: "links", weg: ["links"], fluegelZuSehen: true, bueste: "0°, Deckkraft 1", ueberschrift: "Hermes is speaking with Praxis Weber.", dauer: "0:07" },
  );
});
