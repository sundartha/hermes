import { startServer, waitUntil } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

const WARTE_FRIST_MS = 3000;
const LOG_VORSILBE = "[lebenszeichen]";

export const MELDE_TOKEN = "erfundenes-lebenszeichen-token";
export const MELDE_PFAD = `/api/v1/heartbeat/${MELDE_TOKEN}`;

export const antwortetMit = (status) => (antwort) => {
  antwort.writeHead(status);
  antwort.end();
};

export const antwortetNie = () => {};

async function wirdWahrInFrist(bedingung) {
  try {
    await waitUntil(bedingung, { timeoutMs: WARTE_FRIST_MS });
    return true;
  } catch {
    return false;
  }
}

export function quellenVon(dienst, ...weitere) {
  return { quellen: [dienst.ereignisse, ...weitere], kind: dienst.child, ausgabe: () => dienst.stdout };
}

export async function wirdWahr(t, quellen, bedingung) {
  if (typeof t === "function") return wirdWahrInFrist(t);
  await warteBis(t, quellen, bedingung);
  return true;
}

export function lebenszeichenZeilen(dienst) {
  return dienst.stdout.split("\n").filter((zeile) => zeile.includes(LOG_VORSILBE));
}

export async function mitLebenszeichenDienst(umgebung, pruefung) {
  const dienst = await startServer({ env: umgebung });
  try {
    await pruefung(dienst);
  } finally {
    await dienst.stop();
  }
}

function meldeZiel(attrappenUrl) {
  const adresse = `${attrappenUrl}${MELDE_PFAD}`;
  return { adresse, adressTeile: [adresse, new URL(attrappenUrl).host, MELDE_TOKEN] };
}

export async function mitEmpfaenger(antworte, pruefung) {
  const verbindungen = { abgebrochen: 0 };
  const attrappe = await starteAnbieterServer(({ req, res, vermerke }) => {
    vermerke({ pfad: req.url, zeitMs: performance.now() });
    res.once("close", () => {
      if (res.writableFinished) return;
      verbindungen.abgebrochen += 1;
      attrappe.ereignisse.emit("aenderung");
    });
    antworte(res);
  });
  try {
    await pruefung({ ...meldeZiel(attrappe.url), meldungen: attrappe.anfragen, verbindungen, ereignisse: attrappe.ereignisse });
  } finally {
    await attrappe.close();
  }
}

export async function mitGemeldetemDienst({ antworte, umgebung }, pruefung) {
  await mitEmpfaenger(antworte, (empfaenger) =>
    mitLebenszeichenDienst({ HERZSCHLAG_URL: empfaenger.adresse, ...umgebung }, (dienst) =>
      pruefung(dienst, empfaenger),
    ),
  );
}

const PRIVILEGIERTER_PORT_OHNE_LAUSCHER = 2;

export function meldeZielOhneLauscher() {
  return meldeZiel(`http://127.0.0.1:${PRIVILEGIERTER_PORT_OHNE_LAUSCHER}`);
}

export async function mitLebenszeichenDienstAufPostgres(umgebung, pruefung) {
  const dienst = await starteHermesAufEchtemPostgres(umgebung.DATABASE_URL, umgebung);
  try {
    await pruefung(dienst);
  } finally {
    await dienst.stop();
  }
}

export async function mitGemeldetemDienstAufPostgres({ antworte, umgebung }, pruefung) {
  await mitEmpfaenger(antworte, (empfaenger) =>
    mitLebenszeichenDienstAufPostgres({ HERZSCHLAG_URL: empfaenger.adresse, ...umgebung }, (dienst) =>
      pruefung(dienst, empfaenger),
    ),
  );
}
