const SWEEP_TAKT_MS = 61_000;

function takt(ueberlappung) {
  return [
    "const takt = Number(process.env.COST_TRUING_SWEEP_INTERVAL_MS);",
    "const echtesIntervall = globalThis.setInterval;",
    "const echtesPromise = globalThis.Promise;",
    "const laeufe = [];",
    "let runden = 0;",
    "function starteLauf(fn) {",
    "  let erstes = null;",
    "  let gesehen = false;",
    "  globalThis.Promise = new Proxy(echtesPromise, {",
    "    construct(ziel, argumente) {",
    "      const zuerst = !gesehen;",
    "      gesehen = true;",
    "      const neues = Reflect.construct(ziel, argumente);",
    "      if (zuerst) erstes = neues;",
    "      return neues;",
    "    },",
    "  });",
    "  try { fn(); } finally { globalThis.Promise = echtesPromise; }",
    "  return erstes;",
    "}",
    "function loeseAus(lauf) {",
    `  if (lauf.laeuft && !${ueberlappung}) { console.log("[takt-uebersprungen] " + lauf.nummer); return null; }`,
    "  lauf.laeuft = true;",
    '  console.log("[takt] " + lauf.nummer);',
    "  const fertig = () => { lauf.laeuft = false; };",
    "  const ende = echtesPromise.resolve(starteLauf(lauf.fn));",
    "  ende.then(fertig, fertig);",
    "  return ende;",
    "}",
    "globalThis.setInterval = (fn, ms, ...rest) => {",
    "  if (ms !== takt) return echtesIntervall(fn, ms, ...rest);",
    "  laeufe.push({ fn, nummer: laeufe.length, laeuft: false });",
    "  return echtesIntervall(() => {}, ms, ...rest);",
    "};",
    'process.on("SIGUSR2", () => {',
    "  const runde = ++runden;",
    "  const gestartet = laeufe.map(loeseAus).filter(Boolean);",
    '  console.log("[takt-runde] " + runde);',
    '  echtesPromise.allSettled(gestartet).then(() => console.log("[takt-runde-fertig] " + runde));',
    "});",
  ].join("\n");
}

export const sweepTaktAufSignal = ({ ueberlappung = false } = {}) => ({
  COST_TRUING_SWEEP_INTERVAL_MS: String(SWEEP_TAKT_MS),
  NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(takt(ueberlappung))}`,
});

const zeile = (t, srv, text) => srv.warteBis(t, () => srv.stdout.includes(`${text}\n`));
const rundenGesendet = new WeakMap();

export async function sendeRunde(t, srv) {
  const nummer = (rundenGesendet.get(srv) ?? 0) + 1;
  rundenGesendet.set(srv, nummer);
  srv.child.kill("SIGUSR2");
  await zeile(t, srv, `[takt-runde] ${nummer}`);
  return nummer;
}

export const rundeFertig = (t, srv, nummer) => zeile(t, srv, `[takt-runde-fertig] ${nummer}`);

export async function laufeRunde(t, srv) {
  await rundeFertig(t, srv, await sendeRunde(t, srv));
}
