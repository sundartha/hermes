type Kanal = "beat" | "flap" | "bend" | "compression" | "tipLag" | "lift";
export type FluegelZustand = Record<Kanal | "rootRotation" | "intensity" | "speed", number>;

type Easing = (fortschritt: number) => number;
type Ziel = Record<string, number>;
type Position = number | string | undefined;

interface Steuerung {
  duration?: number;
  ease?: string;
  repeat?: number;
  yoyo?: boolean;
  repeatDelay?: number;
}
type Angaben = Steuerung & Record<string, number | string | boolean | undefined>;

interface Wiederholung {
  repeat?: number;
  repeatDelay?: number;
}

interface Schritt {
  target: Ziel;
  start: number;
  duration: number;
  props: { name: string; end: number }[];
  ease: Easing;
  repeat: number;
  yoyo: boolean;
  repeatDelay: number;
  from: Ziel | null;
}

const HALB = 0.5;
const DOPPELT = 2;
const ELASTIK_ABKLINGEN = -10;
const ELASTIK_PERIODE = 0.3;
const ELASTIK_MUSTER = /\(([^,]+),([^)]+)\)/;
const POTENZEN: Readonly<Record<string, number | undefined>> = { power1: 2, power2: 3, power3: 4, power4: 5 };
const STEUERUNG = new Set(["duration", "ease", "repeat", "yoyo", "repeatDelay"]);
const STANDARD_DAUER = 0.5;
const AUSKLING_SEKUNDEN = 0.3;
const VERBINDEN_SCHLAEGE = 2;

const unveraendert: Easing = (fortschritt) => fortschritt;

function powerEase(exponent: number, art: string): Easing {
  if (art === "in") return (fortschritt) => Math.pow(fortschritt, exponent);
  if (art === "inOut") {
    return (fortschritt) =>
      fortschritt < HALB
        ? Math.pow(DOPPELT * fortschritt, exponent) / DOPPELT
        : 1 - Math.pow(DOPPELT * (1 - fortschritt), exponent) / DOPPELT;
  }
  return (fortschritt) => 1 - Math.pow(1 - fortschritt, exponent);
}

function sineEase(art: string): Easing {
  if (art === "in") return (fortschritt) => 1 - Math.cos((fortschritt * Math.PI) / DOPPELT);
  if (art === "inOut") return (fortschritt) => -(Math.cos(Math.PI * fortschritt) - 1) / DOPPELT;
  return (fortschritt) => Math.sin((fortschritt * Math.PI) / DOPPELT);
}

function elasticOut(amplitude: number, periode: number): Easing {
  const hoehe = amplitude >= 1 ? amplitude : 1;
  const laenge = periode || ELASTIK_PERIODE;
  const versatz = (laenge / (Math.PI * DOPPELT)) * Math.asin(1 / hoehe);
  return (zeit) => {
    if (zeit === 0 || zeit === 1) return zeit;
    return (
      hoehe * Math.pow(DOPPELT, ELASTIK_ABKLINGEN * zeit) * Math.sin(((zeit - versatz) * (Math.PI * DOPPELT)) / laenge) + 1
    );
  };
}

export function parseEase(name: string | undefined): Easing {
  if (!name) return unveraendert;
  if (name.startsWith("elastic")) {
    const [, amplitude = "1", periode = String(ELASTIK_PERIODE)] = ELASTIK_MUSTER.exec(name) ?? [];
    return elasticOut(Number.parseFloat(amplitude), Number.parseFloat(periode));
  }
  const [familie = "", art = "out"] = name.split(".");
  const exponent = POTENZEN[familie];
  if (exponent) return powerEase(exponent, art);
  if (familie === "sine") return sineEase(art);
  return unveraendert;
}

export function restState(): FluegelZustand {
  return { beat: 0, flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0, rootRotation: 0, intensity: 1, speed: 1 };
}

export const REST_CHANNELS = { flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0 };

function schrittFortschritt(schritt: Schritt, lokal: number): number {
  if (schritt.repeat === 0) return Math.min(1, Math.max(0, lokal / schritt.duration));
  const periode = schritt.duration + schritt.repeatDelay;
  let durchgang = Math.floor(lokal / periode);
  if (schritt.repeat > 0 && durchgang > schritt.repeat) durchgang = schritt.repeat;
  let imDurchgang = lokal - durchgang * periode;
  if (imDurchgang > schritt.duration) imDurchgang = schritt.duration;
  const fortschritt = Math.min(1, Math.max(0, imDurchgang / schritt.duration));
  return schritt.yoyo && durchgang % DOPPELT === 1 ? 1 - fortschritt : fortschritt;
}

function ausgangswerte(schritt: Schritt): Ziel {
  return Object.fromEntries(schritt.props.map(({ name }) => [name, Number(schritt.target[name])]));
}

function werteZwischen(schritt: Schritt, von: Ziel, anteil: number): Ziel {
  return Object.fromEntries(
    schritt.props.map(({ name, end }) => {
      const beginn = Number(von[name]);
      return [name, beginn + (end - beginn) * anteil];
    }),
  );
}

function zielwerte(schritt: Schritt): Ziel {
  return Object.fromEntries(schritt.props.map(({ name, end }) => [name, end]));
}

class Timeline {
  time = 0;
  repeat: number;
  repeatDelay: number;
  private tweens: Schritt[] = [];
  private cursor = 0;
  private prevStart = 0;
  private tempo = 1;
  private paused = true;
  private durchgangsDauer: number | null = null;
  private durchgang = 0;

  constructor(angaben: Wiederholung = {}) {
    this.repeat = angaben.repeat ?? 0;
    this.repeatDelay = angaben.repeatDelay ?? 0;
  }

  set(target: Ziel, angaben: Angaben, position?: Position): this {
    return this.anfuegen(target, angaben, { duration: 0, position });
  }

  to(target: Ziel, angaben: Angaben, position?: Position): this {
    return this.anfuegen(target, angaben, { duration: angaben.duration ?? STANDARD_DAUER, position });
  }

  timeScale(tempo: number): this {
    this.tempo = tempo;
    return this;
  }

  iterationDuration(): number {
    if (this.durchgangsDauer !== null) return this.durchgangsDauer;
    let dauer = 0;
    for (const schritt of this.tweens) {
      if (schritt.repeat === 0) dauer = Math.max(dauer, schritt.start + schritt.duration);
    }
    this.tweens.sort((links, rechts) => links.start - rechts.start);
    this.durchgangsDauer = dauer;
    return dauer;
  }

  play(von?: number): this {
    if (von !== undefined) {
      this.time = von;
      this.durchgang = 0;
      this.ausgangswerteVergessen();
    }
    this.paused = false;
    return this;
  }

  kill(): void {
    this.paused = true;
    this.tweens = [];
  }

  step(sekunden: number): void {
    if (this.paused) return;
    this.time += sekunden * this.tempo;
    const dauer = this.iterationDuration();
    let lokal = this.time;
    if (this.repeat !== 0 && dauer > 0) {
      const periode = dauer + this.repeatDelay;
      const durchgang = Math.floor(this.time / periode);
      if (durchgang !== this.durchgang) {
        this.durchgang = durchgang;
        this.ausgangswerteVergessen();
      }
      lokal = Math.min(this.time - durchgang * periode, dauer);
    }
    this.anwenden(lokal);
  }

  private beginnAn(position: Position): number {
    if (position === undefined) return this.cursor;
    if (typeof position === "number") return position;
    if (position === "<") return this.prevStart;
    if (position.startsWith("-=")) return this.cursor - Number.parseFloat(position.slice("-=".length));
    if (position.startsWith("+=")) return this.cursor + Number.parseFloat(position.slice("+=".length));
    return Number.parseFloat(position) || this.cursor;
  }

  private anfuegen(target: Ziel, angaben: Angaben, { duration, position }: { duration: number; position: Position }): this {
    const start = this.beginnAn(position);
    this.tweens.push({
      target,
      start,
      duration,
      props: Object.entries(angaben)
        .filter(([name]) => !STEUERUNG.has(name))
        .map(([name, end]) => ({ name, end: Number(end) })),
      ease: parseEase(angaben.ease),
      repeat: angaben.repeat ?? 0,
      yoyo: angaben.yoyo ?? false,
      repeatDelay: angaben.repeatDelay ?? 0,
      from: null,
    });
    this.prevStart = start;
    this.cursor = Math.max(this.cursor, start + duration);
    this.durchgangsDauer = null;
    return this;
  }

  private ausgangswerteVergessen(): void {
    for (const schritt of this.tweens) schritt.from = null;
  }

  private anwenden(zeit: number): void {
    for (const schritt of this.tweens) {
      const lokal = zeit - schritt.start;
      if (lokal < 0) continue;
      if (schritt.duration === 0) {
        Object.assign(schritt.target, zielwerte(schritt));
        continue;
      }
      schritt.from ??= ausgangswerte(schritt);
      const anteil = schritt.ease(schrittFortschritt(schritt, lokal));
      Object.assign(schritt.target, werteZwischen(schritt, schritt.from, anteil));
    }
  }
}

export function timeline(angaben?: Wiederholung): Timeline {
  return new Timeline(angaben);
}

export function classicCycle(state: FluegelZustand, pause: number): Timeline {
  const ablauf = timeline({ repeat: -1, repeatDelay: pause });
  ablauf.set(state, { beat: 0, flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0 });
  ablauf.to(state, { flap: -0.34, bend: 0.12, lift: -0.08, duration: 0.12, ease: "power2.inOut" });
  ablauf.to(state, { flap: 1, bend: 0.64, compression: 0.5, duration: 0.12, ease: "power3.out" });
  ablauf.to(state, { tipLag: 0.55, lift: 0.62, duration: 0.2, ease: "power2.out" }, "-=0.08");
  ablauf.to(state, { flap: -0.1, bend: 0.2, compression: 0.08, lift: 0.7, duration: 0.24, ease: "sine.out" });
  ablauf.to(state, { tipLag: -0.26, duration: 0.22, ease: "power2.out" }, "<");
  ablauf.to(state, { flap: 0.5, bend: 0.34, compression: 0.22, lift: 0.4, duration: 0.16, ease: "power2.inOut" });
  ablauf.to(state, { tipLag: 0.22, duration: 0.16, ease: "power2.out" }, "<");
  ablauf.to(state, { flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0, duration: 0.36, ease: "sine.inOut" });
  return ablauf;
}

export function olympianCycle(state: FluegelZustand, pause: number): Timeline {
  const ablauf = timeline({ repeat: -1, repeatDelay: pause });
  ablauf.set(state, { beat: 0, flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0 });
  ablauf.to(state, { beat: -1.0, flap: -0.06, bend: 0.1, compression: 0.24, lift: -0.06, duration: 0.18, ease: "sine.inOut" });
  ablauf.to(state, { beat: 0.33, flap: 0.34, bend: 0.42, compression: 0, lift: 0.6, duration: 0.24, ease: "power3.out" });
  ablauf.to(state, { tipLag: 0.85, lift: 0.8, duration: 0.22, ease: "power2.out" }, "-=0.1");
  ablauf.to(state, { beat: -0.47, flap: 0.04, bend: 0.2, compression: 0.12, lift: 0.52, duration: 0.16, ease: "power2.inOut" });
  ablauf.to(state, { tipLag: -0.2, duration: 0.16, ease: "sine.inOut" }, "<");
  ablauf.to(state, { beat: 0, flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0, duration: 0.28, ease: "sine.inOut" });
  return ablauf;
}

export function buildIdle(state: FluegelZustand): Timeline {
  const ablauf = timeline();
  ablauf.to(state, { flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0, duration: AUSKLING_SEKUNDEN, ease: "power2.out" });
  ablauf.to(state, { lift: 0.22, flap: 0.07, bend: 0.06, duration: 1.7, ease: "sine.inOut", repeat: -1, yoyo: true });
  return ablauf;
}

export function buildConnecting(state: FluegelZustand): Timeline {
  const ablauf = timeline().set(state, REST_CHANNELS);
  for (let i = 0; i < VERBINDEN_SCHLAEGE; i++) {
    ablauf.to(state, { flap: 0.4, bend: 0.25, compression: 0.16, lift: 0.2, duration: 0.1, ease: "power2.out" });
    ablauf.to(state, { flap: 0, bend: 0.05, compression: 0.02, lift: 0.05, duration: 0.13, ease: "power2.in" });
    ablauf.to(state, {}, "+=0.08");
  }
  return ablauf.to(state, { flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0, duration: 0.15, ease: "power2.out" });
}

export function buildSuccess(state: FluegelZustand): Timeline {
  const ablauf = timeline();
  ablauf.set(state, REST_CHANNELS);
  ablauf.to(state, { flap: 1, bend: 0.5, compression: 0.4, tipLag: 0.5, lift: 0.85, duration: 0.1, ease: "power4.out" });
  ablauf.to(state, { flap: 0, bend: 0, compression: 0, tipLag: 0, lift: 0, duration: 0.5, ease: "elastic.out(1,0.4)" });
  return ablauf;
}

export function buildError(state: FluegelZustand): Timeline {
  const ablauf = timeline();
  ablauf.set(state, REST_CHANNELS);
  ablauf.to(state, { flap: 0.2, duration: 0.05, ease: "power1.out" });
  ablauf.to(state, { flap: -0.1, duration: 0.05, ease: "power1.inOut" });
  ablauf.to(state, { flap: 0.12, duration: 0.05, ease: "power1.inOut" });
  ablauf.to(state, { flap: -0.08, duration: 0.05, ease: "power1.inOut" });
  ablauf.to(state, { flap: -0.16, bend: 0.12, compression: 0.08, lift: -0.18, duration: 0.25, ease: "power2.out" });
  return ablauf;
}
