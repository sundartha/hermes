const EIN_HALT_GENUEGT = 0.1;
const RUNDUNG_PX = 2;
const HALB = 2;

export function zoneAus({ von, bis, letzter, hoehe, spiel = 0 }) {
  if (bis - von > Math.max(EIN_HALT_GENUEGT * hoehe, spiel + RUNDUNG_PX)) return [von, bis];
  const halt = letzter ? bis : (von + bis) / HALB;
  return [halt, halt];
}

export function naechsterHalt(halte, { stelle, richtung, hoehe }) {
  const voraus = halte.filter((halt) => (halt - stelle) * richtung > RUNDUNG_PX).sort((einer, anderer) => (einer - anderer) * richtung);
  return voraus.find((halt) => Math.abs(halt - stelle) > EIN_HALT_GENUEGT * hoehe) ?? voraus[0] ?? stelle;
}

export function freierRand(zonen, { stelle, richtung }) {
  const zone = zonen.find(([von, bis]) => stelle >= von - RUNDUNG_PX && stelle <= bis + RUNDUNG_PX);
  if (!zone) return null;
  const rand = richtung > 0 ? zone[1] : zone[0];
  return (rand - stelle) * richtung > RUNDUNG_PX ? rand : null;
}

export function halbVerlassenerHalt(halte, stelle) {
  const dazwischen = stelle > halte[0] && stelle < halte.at(-1);
  const naechster = halte.reduce((bester, halt) => (Math.abs(halt - stelle) < Math.abs(bester - stelle) ? halt : bester), halte[0]);
  return dazwischen && Math.abs(naechster - stelle) > RUNDUNG_PX ? naechster : null;
}

export function haltMitElement([anfang, ende], { von, oben, unten, hoehe }) {
  const schonZuSehen = von >= anfang && von <= ende && oben >= von && unten <= von + hoehe;
  return schonZuSehen ? von : Math.min(ende, Math.max(anfang, (oben + unten - hoehe) / HALB));
}

export function rolleBis({ stelle, delta, rand, hoehe }) {
  const rest = (rand - stelle - delta) * Math.sign(delta);
  return rest <= EIN_HALT_GENUEGT * hoehe ? rand : stelle + delta;
}
