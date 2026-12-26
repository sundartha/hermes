const NANOSEKUNDEN_JE_MS = 1_000_000n;
const NANOSEKUNDEN_JE_S = 1_000_000_000n;
const uhr = { standNs: 0n };

const alsPaar = () => [Number(uhr.standNs / NANOSEKUNDEN_JE_S), Number(uhr.standNs % NANOSEKUNDEN_JE_S)];

export function messuhrAnhalten() {
  Object.assign(process, { hrtime: Object.assign(alsPaar, { bigint: () => uhr.standNs }) });
}

export function messuhrVorstellen(ms) {
  uhr.standNs += BigInt(ms) * NANOSEKUNDEN_JE_MS;
}
