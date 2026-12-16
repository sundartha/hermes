import assert from "node:assert/strict";
import { test } from "node:test";

const MODUL = "src/ui/widgets/gemeinsam/fluegel-zeitachse.ts";
const GENAUIGKEIT = 1e-12;
const KANAELE = ["beat", "flap", "bend", "compression", "tipLag", "lift"];
const RUHE = { beat: 0, flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0 };
const MITTEN_IM_SCHLAG = { beat: 0.2, flap: 0.6, bend: 0.5, compression: 0.4, tipLag: -0.3, lift: 0.7 };
const PAUSE_SEKUNDEN = 0.1;

const EASING_STELLEN = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
const EASING_WERTE = [
  ["power1.in", [0, 0.01, 0.0625, 0.25, 0.5625, 0.81, 1]],
  ["power1.out", [0, 0.19, 0.4375, 0.75, 0.9375, 0.99, 1]],
  ["power1.inOut", [0, 0.02, 0.125, 0.5, 0.875, 0.98, 1]],
  ["power2.in", [0, 0.001, 0.015625, 0.125, 0.421875, 0.729, 1]],
  ["power2.out", [0, 0.271, 0.578125, 0.875, 0.984375, 0.999, 1]],
  ["power2.inOut", [0, 0.004, 0.0625, 0.5, 0.9375, 0.996, 1]],
  ["power3.in", [0, 0.0001, 0.00390625, 0.0625, 0.31640625, 0.6561, 1]],
  ["power3.out", [0, 0.3439, 0.68359375, 0.9375, 0.99609375, 0.9999, 1]],
  ["power3.inOut", [0, 0.0008, 0.03125, 0.5, 0.96875, 0.9992, 1]],
  ["power4.in", [0, 0.00001, 0.0009765625, 0.03125, 0.2373046875, 0.59049, 1]],
  ["power4.out", [0, 0.40951, 0.7626953125, 0.96875, 0.9990234375, 0.99999, 1]],
  ["power4.inOut", [0, 0.00016, 0.015625, 0.5, 0.984375, 0.99984, 1]],
  ["sine.in", [0, 0.012311659405, 0.076120467489, 0.292893218813, 0.617316567635, 0.84356553496, 1]],
  ["sine.out", [0, 0.15643446504, 0.382683432365, 0.707106781187, 0.923879532511, 0.987688340595, 1]],
  ["sine.inOut", [0, 0.024471741852, 0.146446609407, 0.5, 0.853553390593, 0.975528258148, 1]],
  ["power2", [0, 0.271, 0.578125, 0.875, 0.984375, 0.999, 1]],
  ["sine", [0, 0.15643446504, 0.382683432365, 0.707106781187, 0.923879532511, 0.987688340595, 1]],
  ["elastic.out(1,0.4)", [0, 1, 1.125, 1, 0.99609375, 1, 1]],
  ["elastic.out(1.5,0.3)", [0, 1.734122918276, 0.740448353131, 0.985367317608, 1.005524271728, 0.998046875, 1]],
  ["elastic.out(0.5,0.4)", [0, 1, 1.125, 1, 0.99609375, 1, 1]],
  ["elastic.out", [0, 1.25, 0.911611652352, 1.015625, 1.005524271728, 0.998046875, 1]],
];
const EASINGS_OHNE_WIRKUNG = ["mystery.out", "linear", "", undefined];

const ABLAEUFE = [
  {
    ablauf: "classic",
    bauer: "classicCycle",
    start: RUHE,
    pause: PAUSE_SEKUNDEN,
    dauerSekunden: 1.12,
    schrittSekunden: 0.04,
    werteNachSchritten: [
      [0, [0, 0, 0, 0, 0, 0]],
      [2, [0, -0.28962962963, 0.102222222222, 0, 0, -0.068148148148]],
      [4, [0, 0.735308641975, 0.537283950617, 0.401234567901, 0, -0.08]],
      [6, [0, 1, 0.64, 0.5, 0.4312, 0.4688]],
      [8, [0, 1, 0.64, 0.5, 0.5456, 0.6144]],
      [10, [0, 0.715299050387, 0.526119620155, 0.391296001057, 0.183643876784, 0.640705523608]],
      [12, [0, 0.222182540695, 0.328873016278, 0.203015151902, -0.183929376409, 0.676568542495]],
      [14, [0, -0.062518408918, 0.214992636433, 0.094311152959, -0.259391435011, 0.697274066103]],
      [16, [0, -0.0625, 0.20875, 0.08875, 0.0175, 0.68125]],
      [18, [0, 0.4625, 0.33125, 0.21125, 0.2125, 0.41875]],
      [20, [0, 0.484923155196, 0.329747745534, 0.213366188286, 0.213366188286, 0.387938524157]],
      [22, [0, 0.375, 0.255, 0.165, 0.165, 0.3]],
      [24, [0, 0.206587955583, 0.140479809797, 0.090898700457, 0.090898700457, 0.165270364467]],
      [26, [0, 0.05848888922, 0.03977244467, 0.025735111257, 0.025735111257, 0.046791111376]],
      [28, [0, 0, 0, 0, 0, 0]],
      [30, [0, 0, 0, 0, 0, 0]],
      [32, [0, -0.17, 0.06, 0, 0, -0.04]],
      [34, [0, 0.353780864198, 0.389228395062, 0.25887345679, 0, -0.08]],
      [36, [0, 0.998966049383, 0.639598765432, 0.499614197531, 0.36135, 0.3799]],
      [38, [0, 1, 0.64, 0.5, 0.53515, 0.6011]],
      [40, [0, 0.856421188558, 0.582568475423, 0.445178999268, 0.34856498873, 0.630442095378]],
    ],
  },
  {
    ablauf: "olympian",
    bauer: "olympianCycle",
    start: RUHE,
    pause: PAUSE_SEKUNDEN,
    dauerSekunden: 0.98,
    schrittSekunden: 0.04,
    werteNachSchritten: [
      [0, [0, 0, 0, 0, 0, 0]],
      [2, [-0.413175911167, -0.02479055467, 0.041317591117, 0.09916221868, 0, -0.02479055467]],
      [4, [-0.969846310393, -0.058190778624, 0.096984631039, 0.232763114494, 0, -0.058190778624]],
      [6, [-0.0908203125, 0.2134375, 0.31875, 0.0759375, 0, 0.391171875]],
      [8, [0.289912712191, 0.32794367284, 0.410354938272, 0.007233796296, 0, 0.580107060185]],
      [10, [0.32993586034, 0.339980709877, 0.419984567901, 0.000011574074, 0.630954169797, 0.743333374638]],
      [12, [0.33, 0.34, 0.42, 0, 0.832757325319, 0.795539361852]],
      [14, [0.32375, 0.33765625, 0.41828125, 0.0009375, 0.810036754568, 0.7978125]],
      [16, [-0.30125, 0.10328125, 0.24640625, 0.0946875, 0.124091198008, 0.5790625]],
      [18, [-0.464108059363, 0.039498558244, 0.197492791218, 0.118495674731, -0.197492791218, 0.513481257167]],
      [20, [-0.336962678693, 0.028677674782, 0.143388373912, 0.086033024347, -0.143388373912, 0.372809772171]],
      [22, [-0.133037321307, 0.011322325218, 0.056611626088, 0.033966975653, -0.056611626088, 0.147190227829]],
      [24, [-0.005891940637, 0.000501441756, 0.002507208782, 0.001504325269, -0.002507208782, 0.006518742833]],
      [26, [0, 0, 0, 0, 0, 0]],
      [28, [-0.116977778441, -0.007018666706, 0.011697777844, 0.028074666826, 0, -0.007018666706]],
      [30, [-0.75, -0.045, 0.075, 0.18, 0, -0.045]],
      [32, [-0.60906876929, 0.057573302469, 0.194058641975, 0.169456018519, 0, 0.133995949074]],
      [34, [0.176000675154, 0.29368441358, 0.382947530864, 0.027789351852, 0, 0.523579282407]],
      [36, [0.3248046875, 0.3384375, 0.41875, 0.0009375, 0.384447783621, 0.679562770004]],
    ],
  },
  {
    ablauf: "idle",
    bauer: "buildIdle",
    start: MITTEN_IM_SCHLAG,
    dauerSekunden: 0.3,
    schrittSekunden: 0.1,
    werteNachSchritten: [
      [0, [0.2, 0.6, 0.5, 0.4, -0.3, 0.7]],
      [3, [0.2, 0, 0, 0, 0, 0]],
      [6, [0.2, 0.005242400249, 0.004493485928, 0, 0, 0.01647611507]],
      [9, [0.2, 0.019399157548, 0.016627849327, 0, 0, 0.060968780865]],
      [12, [0.2, 0.038229392581, 0.032768050784, 0, 0, 0.120149519541]],
      [15, [0.2, 0.056092212273, 0.048079039091, 0, 0, 0.176289810002]],
      [18, [0.2, 0.067636528029, 0.057974166882, 0, 0, 0.212571945234]],
      [21, [0.2, 0.069404058489, 0.059489192991, 0, 0, 0.218127040965]],
      [24, [0.2, 0.060865312103, 0.052170267517, 0, 0, 0.191290980894]],
      [27, [0.2, 0.044578204653, 0.038209889702, 0, 0, 0.140102928908]],
      [30, [0.2, 0.025421795347, 0.021790110298, 0, 0, 0.079897071092]],
      [33, [0.2, 0.009134687897, 0.007829732483, 0, 0, 0.028709019106]],
      [36, [0.2, 0.000595941511, 0.000510807009, 0, 0, 0.001872959035]],
      [39, [0.2, 0.002363471971, 0.002025833118, 0, 0, 0.007428054766]],
      [42, [0.2, 0.013907787727, 0.011920960909, 0, 0, 0.043710189998]],
      [45, [0.2, 0.031770607419, 0.027231949216, 0, 0, 0.099850480459]],
    ],
  },
  {
    ablauf: "connecting",
    bauer: "buildConnecting",
    start: MITTEN_IM_SCHLAG,
    dauerSekunden: 1.77,
    schrittSekunden: 0.05,
    werteNachSchritten: [
      [0, [0.2, 0, 0, 0, 0, 0]],
      [2, [0.2, 0.4, 0.25, 0.16, 0, 0.2]],
      [4, [0.2, 0.217933545744, 0.158966772872, 0.09627674101, 0, 0.131725079654]],
      [6, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [8, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [10, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [12, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [14, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [16, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [18, [0.2, 0.3996, 0.2498, 0.15986, 0, 0.19985]],
      [20, [0.2, 0.267273554848, 0.183636777424, 0.113545744197, 0, 0.150227583068]],
      [22, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [24, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [26, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [28, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [30, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [32, [0.2, 0, 0.05, 0.02, 0, 0.05]],
      [34, [0.2, 0, 0.005081481481, 0.002032592593, 0, 0.005081481481]],
      [36, [0.2, 0, 0, 0, 0, 0]],
      [38, [0.2, 0, 0, 0, 0, 0]],
    ],
  },
  {
    ablauf: "success",
    bauer: "buildSuccess",
    start: MITTEN_IM_SCHLAG,
    dauerSekunden: 0.6,
    schrittSekunden: 0.04,
    werteNachSchritten: [
      [0, [0.2, 0, 0, 0, 0, 0]],
      [1, [0.2, 0.92224, 0.46112, 0.368896, 0.46112, 0.783904]],
      [2, [0.2, 0.99968, 0.49984, 0.399872, 0.49984, 0.849728]],
      [3, [0.2, 0.613120230481, 0.306560115241, 0.245248092193, 0.306560115241, 0.521152195909]],
      [4, [0.2, -0.134507459261, -0.06725372963, -0.053802983704, -0.06725372963, -0.114331340372]],
      [5, [0.2, -0.25, -0.125, -0.1, -0.125, -0.2125]],
      [6, [0.2, -0.044370914138, -0.022185457069, -0.017748365655, -0.022185457069, -0.037715277017]],
      [7, [0.2, 0.066719020252, 0.033359510126, 0.026687608101, 0.033359510126, 0.056711167214]],
      [8, [0.2, 0.038320014405, 0.019160007203, 0.015328005762, 0.019160007203, 0.032572012244]],
      [9, [0.2, -0.008406716204, -0.004203358102, -0.003362686482, -0.004203358102, -0.007145708773]],
      [10, [0.2, -0.015625, -0.0078125, -0.00625, -0.0078125, -0.01328125]],
      [11, [0.2, -0.002773182134, -0.001386591067, -0.001109272853, -0.001386591067, -0.002357204814]],
      [12, [0.2, 0.004169938766, 0.002084969383, 0.001667975506, 0.002084969383, 0.003544447951]],
      [13, [0.2, 0.0023950009, 0.00119750045, 0.00095800036, 0.00119750045, 0.002035750765]],
      [14, [0.2, -0.000525419763, -0.000262709881, -0.000210167905, -0.000262709881, -0.000446606798]],
      [15, [0.2, 0, 0, 0, 0, 0]],
      [16, [0.2, 0, 0, 0, 0, 0]],
    ],
  },
  {
    ablauf: "error",
    bauer: "buildError",
    start: MITTEN_IM_SCHLAG,
    dauerSekunden: 0.45,
    schrittSekunden: 0.03,
    werteNachSchritten: [
      [0, [0.2, 0, 0, 0, 0, 0]],
      [1, [0.2, 0.168, 0, 0, 0, 0]],
      [2, [0.2, 0.176, 0, 0, 0, 0]],
      [3, [0.2, -0.076, 0, 0, 0, 0]],
      [4, [0.2, -0.0296, 0, 0, 0, 0]],
      [5, [0.2, 0.12, 0, 0, 0, 0]],
      [6, [0.2, -0.016, 0, 0, 0, 0]],
      [7, [0.2, -0.08922112, 0.01383168, 0.00922112, 0, -0.02074752]],
      [8, [0.2, -0.11258368, 0.04887552, 0.03258368, 0, -0.07331328]],
      [9, [0.2, -0.13014016, 0.07521024, 0.05014016, 0, -0.11281536]],
      [10, [0.2, -0.14272, 0.09408, 0.06272, 0, -0.14112]],
      [11, [0.2, -0.15115264, 0.10672896, 0.07115264, 0, -0.16009344]],
      [12, [0.2, -0.15626752, 0.11440128, 0.07626752, 0, -0.17160192]],
      [13, [0.2, -0.15889408, 0.11834112, 0.07889408, 0, -0.17751168]],
      [14, [0.2, -0.15986176, 0.11979264, 0.07986176, 0, -0.17968896]],
      [15, [0.2, -0.16, 0.12, 0.08, 0, -0.18]],
      [16, [0.2, -0.16, 0.12, 0.08, 0, -0.18]],
    ],
  },
];

async function ausModul(name) {
  const modul = await import("../../src/ui/widgets/gemeinsam/fluegel-zeitachse.ts").catch(() => ({}));
  assert.notEqual(modul[name], undefined, `${MODUL} stellt ${name} bereit, den Teil der Flügel-Animation mit den Werten der bisherigen Engine`);
  return modul[name];
}

function gleicheWerte(ist, soll, wo) {
  assert.equal(ist.length, soll.length, wo);
  soll.forEach((erwartet, stelle) => {
    const abweichung = Math.abs(ist[stelle] - erwartet);
    assert.ok(abweichung <= GENAUIGKEIT, `${wo}, Stelle ${stelle}: ${ist[stelle]} statt ${erwartet}`);
  });
}

async function laufendeAchse(optionen) {
  const timeline = await ausModul("timeline");
  return timeline(optionen).play(0);
}

function wertNach(achse, ziel, sekunden) {
  achse.play(0);
  achse.step(sekunden);
  return ziel.x;
}

for (const [name, werte] of EASING_WERTE) {
  test(`Easing ${name} liefert die Werte der bisherigen Engine`, async () => {
    const parseEase = await ausModul("parseEase");
    gleicheWerte(EASING_STELLEN.map(parseEase(name)), werte, name);
  });
}

for (const name of EASINGS_OHNE_WIRKUNG) {
  test(`Easing ${name === "" ? "leer" : name} lässt den Fortschritt unverändert`, async () => {
    const parseEase = await ausModul("parseEase");
    assert.deepEqual(EASING_STELLEN.map(parseEase(name)), EASING_STELLEN);
  });
}

test("Der Ruhezustand hat alle Kanäle auf 0, Stärke und Tempo auf 1 und ist jedes Mal ein neues Objekt", async () => {
  const restState = await ausModul("restState");
  assert.deepEqual(restState(), { ...RUHE, rootRotation: 0, intensity: 1, speed: 1 });
  assert.notEqual(restState(), restState());
});

test("Ein Statuswechsel setzt flap, bend, compression, tipLag und lift auf 0 zurück, beat nicht", async () => {
  const kanaele = await ausModul("REST_CHANNELS");
  assert.deepEqual({ ...kanaele }, { flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0 });
});

const POSITIONEN = [
  { position: undefined, beginn: 2, name: "ohne Angabe am Ende des bisherigen Ablaufs" },
  { position: 5, beginn: 5, name: "Zahl 5 bei 5 s" },
  { position: 0, beginn: 0, name: "Zahl 0 bei 0 s" },
  { position: "<", beginn: 0.5, name: "< am Beginn des vorigen Schritts" },
  { position: "-=0.75", beginn: 1.25, name: "-=0.75 vor dem Ende" },
  { position: "+=0.75", beginn: 2.75, name: "+=0.75 nach dem Ende" },
  { position: "0.75", beginn: 0.75, name: "Zahl als Text bei 0,75 s" },
  { position: "irgendwo", beginn: 2, name: "unbekannter Text am Ende" },
];

for (const { position, beginn, name } of POSITIONEN) {
  test(`Position eines Schritts, dessen Vorgänger von 0,5 s bis 2 s läuft: ${name}`, async () => {
    const ziel = { x: 0, vorher: 0 };
    const achse = await laufendeAchse();
    achse.to(ziel, { vorher: 1, duration: 1.5 }, 0.5).to(ziel, { x: 10, duration: 1 }, position);
    assert.equal(achse.iterationDuration(), Math.max(2, beginn + 1));
    achse.step(beginn);
    assert.equal(ziel.x, 0, "zu Beginn des Schritts noch am Anfang");
    achse.step(0.5);
    assert.equal(ziel.x, 5, "nach der halben Dauer auf halbem Weg");
    achse.step(0.5);
    assert.equal(ziel.x, 10, "nach der ganzen Dauer am Ziel");
  });
}

test("set wirkt ab seiner Position sofort und ohne Zwischenwerte", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.set(ziel, { x: 5 }).set(ziel, { x: 8 }, 1);
  achse.step(0);
  assert.equal(ziel.x, 5);
  achse.step(0.75);
  assert.equal(ziel.x, 5, "vor der Position des zweiten set");
  achse.step(0.25);
  assert.equal(ziel.x, 8, "an der Position des zweiten set");
});

test("to ohne Dauer braucht 0,5 s", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 10 });
  assert.equal(achse.iterationDuration(), 0.5);
  assert.equal(wertNach(achse, ziel, 0.25), 5);
});

test("to wendet das genannte Easing an und ändert nur die genannten Werte", async () => {
  const ziel = { x: 0, y: 3 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 8, duration: 1, ease: "power1.in" });
  achse.step(0.5);
  assert.deepEqual(ziel, { x: 2, y: 3 });
});

test("to startet bei dem Wert, den das Ziel beim Beginn des Schritts hat", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 10, duration: 1 }, 1);
  achse.step(0.5);
  ziel.x = 4;
  achse.step(0.5);
  achse.step(0.5);
  assert.equal(ziel.x, 7, "Mitte zwischen 4 und 10");
});

test("Schritte wirken in der Reihenfolge ihres Beginns, nicht der Aufrufe", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.set(ziel, { x: 9 }, 1).set(ziel, { x: 3 }, 0);
  achse.step(1);
  assert.equal(ziel.x, 9);
});

const EINMAL_WIEDERHOLT_MIT_PAUSE = { repeat: 1, repeatDelay: 0.5 };
const ZWEIMAL_HIN_UND_HER = { repeat: 2, yoyo: true };
const WIEDERHOLTE_SCHRITTE = [
  { name: "repeat 2", angaben: { repeat: 2 }, nach: [[0.5, 5], [1.25, 2.5], [2.5, 5], [3, 10], [4.5, 10]] },
  { name: "repeat 2 mit yoyo", angaben: ZWEIMAL_HIN_UND_HER, nach: [[0.25, 2.5], [1, 10], [1.25, 7.5], [2, 0], [2.25, 2.5], [4.5, 10]] },
  { name: "repeat 1 mit yoyo", angaben: { repeat: 1, yoyo: true }, nach: [[0.75, 7.5], [1.75, 2.5], [5, 0]] },
  { name: "repeat 1 mit 0,5 s Pause", angaben: EINMAL_WIEDERHOLT_MIT_PAUSE, nach: [[1.25, 10], [1.5, 0], [1.75, 2.5], [4, 10]] },
  { name: "repeat -1 mit yoyo", angaben: { repeat: -1, yoyo: true }, nach: [[100.25, 2.5], [101.25, 7.5]] },
];

for (const { name, angaben, nach } of WIEDERHOLTE_SCHRITTE) {
  test(`Ein Schritt von 0 auf 10 in 1 s mit ${name} hat je Durchgang den richtigen Fortschritt`, async () => {
    for (const [sekunden, erwartet] of nach) {
      const ziel = { x: 0 };
      const achse = await laufendeAchse();
      achse.to(ziel, { x: 10, duration: 1, ...angaben });
      assert.equal(wertNach(achse, ziel, sekunden), erwartet, `nach ${sekunden} s`);
    }
  });
}

test("Ein wiederholter Schritt zählt nicht zur Dauer eines Durchgangs", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 1, duration: 0.25 }).to(ziel, { x: 2, duration: 3, repeat: -1 });
  assert.equal(achse.iterationDuration(), 0.25);
});

test("Ein neuer Schritt verlängert die Dauer auch nach der ersten Abfrage", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 1, duration: 1 });
  assert.equal(achse.iterationDuration(), 1);
  achse.to(ziel, { x: 2, duration: 2 });
  assert.equal(achse.iterationDuration(), 3);
});

test("Eine wiederholte Zeitachse hält in der Pause die Endpose und beginnt dann beim aktuellen Wert neu", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse({ repeat: -1, repeatDelay: 0.5 });
  achse.to(ziel, { x: 10, duration: 1 });
  achse.step(1.25);
  assert.equal(ziel.x, 10, "in der Pause");
  ziel.x = 6;
  achse.step(0.75);
  assert.equal(ziel.x, 8, "halber Weg des zweiten Durchgangs von 6 auf 10");
});

test("Die Pause zwischen zwei Durchgängen lässt sich nachträglich setzen", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse({ repeat: -1 });
  achse.set(ziel, { x: 0 }).to(ziel, { x: 10, duration: 1 });
  achse.repeatDelay = 1;
  assert.equal(wertNach(achse, ziel, 1.75), 10, "noch in der Pause");
  assert.equal(wertNach(achse, ziel, 2.25), 2.5, "im zweiten Durchgang");
});

test("Eine Zeitachse ohne Wiederholung bleibt am Ende stehen und zählt die Zeit weiter", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 10, duration: 1 });
  achse.step(3);
  assert.equal(ziel.x, 10);
  assert.equal(achse.time, 3);
});

test("Eine Zeitachse läuft erst nach play", async () => {
  const timeline = await ausModul("timeline");
  const ziel = { x: 0 };
  const achse = timeline().to(ziel, { x: 10, duration: 1 });
  achse.step(0.5);
  assert.equal(ziel.x, 0, "vor play");
  achse.play();
  achse.step(0.5);
  assert.equal(ziel.x, 5, "nach play");
});

test("play ohne Zeitpunkt läuft weiter, play(0) beginnt beim aktuellen Wert von vorn", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 10, duration: 1 });
  achse.step(0.25);
  achse.play();
  achse.step(0.25);
  assert.equal(ziel.x, 5, "weiter gelaufen");
  achse.play(0);
  achse.step(0.5);
  assert.equal(ziel.x, 7.5, "halber Weg von 5 auf 10");
});

test("timeScale 2 lässt die Zeitachse doppelt so schnell laufen", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 10, duration: 1 }).timeScale(2);
  achse.step(0.25);
  assert.equal(ziel.x, 5);
});

test("Nach kill ändert die Zeitachse nichts mehr, auch nicht nach play", async () => {
  const ziel = { x: 0 };
  const achse = await laufendeAchse();
  achse.to(ziel, { x: 10, duration: 1 });
  achse.step(0.25);
  achse.kill();
  achse.step(0.25);
  assert.equal(ziel.x, 2.5);
  achse.play();
  achse.step(0.25);
  assert.equal(ziel.x, 2.5);
});

for (const { ablauf, bauer, start, pause, dauerSekunden, schrittSekunden, werteNachSchritten } of ABLAEUFE) {
  test(`Der Ablauf ${ablauf} bewegt die Kanäle zu jedem Zeitpunkt wie die bisherige Engine`, async () => {
    const ablaufBauen = await ausModul(bauer);
    const restState = await ausModul("restState");
    const zustand = { ...restState(), ...start };
    const achse = ablaufBauen(zustand, pause);
    gleicheWerte([achse.iterationDuration()], [dauerSekunden], "Dauer eines Durchgangs");
    achse.play(0);
    achse.step(0);
    let schritte = 0;
    for (const [nachSchritten, werte] of werteNachSchritten) {
      while (schritte < nachSchritten) {
        achse.step(schrittSekunden);
        schritte += 1;
      }
      gleicheWerte(KANAELE.map((kanal) => zustand[kanal]), werte, `${ablauf} nach ${nachSchritten} Schritten`);
    }
  });
}
