import { jetztMs } from "../../src/utils/zeitquelle.ts";

const MS_PER_S = 1000;
const LAUFZEITEN = new Set(["not_started", "active"]);
const LEERE_WERTE = new Set(["", "null", "undefined", "NaN"]);
const ERLAUBT = [
  /^expand\[/,
  /^(end_behavior|proration_behavior)$/,
  /^default_settings\[(default_payment_method|automatic_tax\]\[enabled)\]$/,
  /^phases\[\d+\]\[(start_date|end_date|proration_behavior|default_payment_method)\]$/,
  /^phases\[\d+\]\[(duration\]\[(interval|interval_count)|automatic_tax\]\[enabled)\]$/,
  /^phases\[\d+\]\[items\]\[0\]\[(price|quantity)\]$/,
  /^phases\[\d+\]\[discounts\]\[\d+\]\[(discount|coupon|promotion_code)\]$/,
];

export const NEUER_ZEITPLAN = "sub_sched_neu_1";
export const OHNE_KUENDIGUNG = Object.freeze({ cancel_at_period_end: false, cancel_at: null, canceled_at: null });

export const jetztS = () => Math.floor(jetztMs() / MS_PER_S);

function einMonatNach(zeitpunkt) {
  const datum = new Date(zeitpunkt * MS_PER_S);
  return datum.setUTCMonth(datum.getUTCMonth() + 1) / MS_PER_S;
}

const wahrheitswert = (wert) => (wert === null ? null : { enabled: wert === "true" });
const zahl = (wert) => (wert === null ? null : Number(wert));

class Unzulaessig extends Error {}

function verlange(bedingung, meldung) {
  if (!bedingung) throw new Unzulaessig(meldung);
}

function rabatteAus(felder, basis) {
  const rabatte = [];
  for (const [name, wert] of felder) {
    const [, art] = name.startsWith(`${basis}[discounts]`) ? name.match(/\[(discount|coupon|promotion_code)\]$/) : [];
    if (art) rabatte.push({ coupon: null, discount: null, promotion_code: null, [art]: wert });
  }
  return rabatte;
}

function endeAus(angabe, beginn) {
  const ende = zahl(angabe("end_date"));
  const [einheit, anzahl] = [angabe("duration][interval"), angabe("duration][interval_count") ?? "1"];
  verlange((ende === null) !== (einheit === null), "Specify exactly one of end_date or duration for each phase.");
  if (ende !== null) return ende;
  verlange(einheit === "month" && anzahl === "1", "Testaufbau: die Attrappe kennt nur eine Dauer von einem Monat");
  return einMonatNach(beginn);
}

function phaseAus(felder, nummer, { vorige, hinterlegt }) {
  const basis = `phases[${nummer}]`;
  const angabe = (name) => felder.get(`${basis}[${name}]`);
  const beginn = zahl(angabe("start_date")) ?? vorige?.end_date;
  verlange(beginn !== undefined, "You must provide a start_date for the first phase.");
  verlange(!vorige || vorige.end_date === beginn, "The end_date of a phase must equal the start_date of the next phase.");
  const preis = angabe("items][0][price");
  verlange(hinterlegt.has(preis), `No such price: ${preis}`);
  const karte = angabe("default_payment_method");
  verlange(karte === null || hinterlegt.has(karte), `No such payment method: ${karte}`);
  const ende = endeAus(angabe, beginn);
  verlange(ende > beginn, "The end_date of a phase must be after its start_date.");
  return {
    start_date: beginn,
    end_date: ende,
    items: [{ price: preis, quantity: Number(angabe("items][0][quantity") ?? 1) }],
    discounts: rabatteAus(felder, basis),
    proration_behavior: angabe("proration_behavior") ?? "create_prorations",
    default_payment_method: karte,
    automatic_tax: wahrheitswert(angabe("automatic_tax][enabled")),
  };
}

function phasenAus(felder, hinterlegt) {
  const phasen = [];
  while ([...felder.keys()].some((name) => name.startsWith(`phases[${phasen.length}]`))) {
    phasen.push(phaseAus(felder, phasen.length, { vorige: phasen.at(-1), hinterlegt }));
  }
  return phasen;
}

function anwenden(abo, { zeitplan, phase, hinterlegt }) {
  const vorgabe = zeitplan.default_settings ?? {};
  const [[posten], [{ price }]] = [abo.items.data, phase.items];
  Object.assign(posten, { price: hinterlegt.get(price) });
  Object.assign(abo, {
    default_payment_method: phase.default_payment_method ?? vorgabe.default_payment_method ?? null,
    automatic_tax: phase.automatic_tax ?? vorgabe.automatic_tax ?? { enabled: false },
    discounts: (phase.discounts ?? []).map(({ discount, coupon, promotion_code }) => discount ?? coupon ?? promotion_code),
  });
}

function beantworten(ausfuehren) {
  try {
    return Response.json(ausfuehren());
  } catch (err) {
    if (!(err instanceof Unzulaessig)) throw err;
    return Response.json({ error: { type: "invalid_request_error", message: err.message } }, { status: 400 });
  }
}

export function zeitplanVerwaltung({ abos, hinterlegt, verrechnungen }) {
  const angelegt = [];
  const aboMit = (zeitplan) => abos.find((abo) => abo.schedule === zeitplan.id);

  function anlegen(felder) {
    const abo = abos.find(({ id }) => id === felder.get("from_subscription"));
    verlange(abo, "No such subscription");
    const weitere = [...felder.keys()].find((name) => name !== "from_subscription" && !name.startsWith("expand["));
    verlange(!weitere, `You cannot set ${weitere} if from_subscription is set.`);
    verlange(!abo.schedule, "You cannot migrate a subscription that is already attached to a schedule.");
    const [posten] = abo.items.data;
    const phase = {
      start_date: posten.current_period_start,
      end_date: abo.cancel_at ?? posten.current_period_end,
      items: [{ price: posten.price.id, quantity: posten.quantity }],
      discounts: abo.discounts.map((discount) => ({ coupon: null, discount, promotion_code: null })),
      proration_behavior: "create_prorations",
      default_payment_method: abo.default_payment_method,
      automatic_tax: abo.automatic_tax,
    };
    const zeitplan = {
      id: `sub_sched_neu_${angelegt.length + 1}`,
      object: "subscription_schedule",
      customer: abo.customer,
      subscription: abo.id,
      status: "active",
      end_behavior: abo.cancel_at === null ? "release" : "cancel",
      current_phase: { start_date: phase.start_date, end_date: phase.end_date },
      default_settings: { default_payment_method: null, automatic_tax: { enabled: false } },
      phases: [phase],
    };
    hinterlegt.set(zeitplan.id, zeitplan);
    angelegt.push(zeitplan);
    abo.schedule = zeitplan.id;
    return zeitplan;
  }

  function phasenErsetzen(zeitplan, abo, felder) {
    const gesendet = phasenAus(felder, hinterlegt);
    if (gesendet.length === 0) return;
    const { start_date: beginn } = zeitplan.current_phase;
    const stelle = gesendet.findIndex(({ start_date }) => start_date === beginn);
    verlange(stelle >= 0, "You can not modify the start date of the current phase.");
    const vergangene = zeitplan.phases.filter(({ start_date }) => start_date < beginn);
    const bekannt = ({ start_date }) => vergangene.some((phase) => phase.start_date === start_date);
    verlange(gesendet.slice(0, stelle).every(bekannt), "You can not add phases in the past.");
    const [laufende, ...kuenftige] = gesendet.slice(stelle);
    verlange(laufende.end_date > jetztS(), "You can not end the current phase in the past.");
    const [[{ price: bisher }], [{ price: neu }]] = [abo.items.data, laufende.items];
    const andererPreis = bisher.id !== neu;
    if (andererPreis && felder.get("proration_behavior") !== "none") verrechnungen.push(abo.id);
    Object.assign(zeitplan, { phases: [...vergangene, laufende, ...kuenftige], current_phase: { start_date: beginn, end_date: laufende.end_date } });
    anwenden(abo, { zeitplan, phase: laufende, hinterlegt });
    if (kuenftige.length > 0) Object.assign(abo, OHNE_KUENDIGUNG);
  }

  function aendern(zeitplan, felder) {
    verlange(LAUFZEITEN.has(zeitplan.status), `You cannot update a subscription schedule that is ${zeitplan.status}.`);
    for (const [name, wert] of felder) {
      verlange(ERLAUBT.some((muster) => muster.test(name)), `Received unknown parameter: ${name}`);
      verlange(!LEERE_WERTE.has(wert), `Invalid value for ${name}: ${wert}`);
    }
    const vorgabe = (name) => felder.get(`default_settings[${name}]`);
    const [karte, steuer] = [vorgabe("default_payment_method"), wahrheitswert(vorgabe("automatic_tax][enabled"))];
    verlange(karte === null || hinterlegt.has(karte), `No such payment method: ${karte}`);
    const vorgaben = { ...zeitplan.default_settings, ...(karte && { default_payment_method: karte }), ...(steuer && { automatic_tax: steuer }) };
    Object.assign(zeitplan, { default_settings: vorgaben, end_behavior: felder.get("end_behavior") ?? zeitplan.end_behavior });
    phasenErsetzen(zeitplan, aboMit(zeitplan), felder);
    return zeitplan;
  }

  function phaseBeginnen(abo, zeitplan, phase) {
    Object.assign(zeitplan, { current_phase: { start_date: phase.start_date, end_date: phase.end_date } });
    if ((phase.proration_behavior ?? "create_prorations") !== "none") verrechnungen.push(abo.id);
    anwenden(abo, { zeitplan, phase, hinterlegt });
    if (zeitplan.end_behavior === "cancel" && phase === zeitplan.phases.at(-1)) Object.assign(abo, { cancel_at: phase.end_date });
  }

  function naechstePeriode(abo) {
    const [posten] = abo.items.data;
    const beginn = posten.current_period_end;
    if (jetztS() < beginn) throw new Error("Testaufbau: der bezahlte Monat ist noch nicht vorbei");
    if (abo.cancel_at !== null && abo.cancel_at <= beginn) {
      Object.assign(abo, { status: "canceled", ended_at: beginn });
      return;
    }
    Object.assign(posten, { current_period_start: beginn, current_period_end: einMonatNach(beginn) });
    const zeitplan = hinterlegt.get(abo.schedule);
    const phase = zeitplan?.phases.find(({ start_date }) => start_date === beginn);
    if (phase) phaseBeginnen(abo, zeitplan, phase);
  }

  return {
    anlegen: (felder) => beantworten(() => anlegen(felder)),
    aendern: (zeitplan, felder) => beantworten(() => aendern(zeitplan, felder)),
    naechstePeriode,
    angelegte: () => angelegt,
  };
}
