import { once } from "node:events";
import { createServer } from "node:net";

const ERSTER_PORT_OHNE_LINUX_VERGABE = 20_000;
const LETZTER_PORT_OHNE_LINUX_VERGABE = 32_767;
const RECHNER_IP = "127.0.0.1";
const PLATZHALTER_FUER_ANDERE_TESTDATEIEN = "127.0.0.2";

export async function lausche(port, adresse) {
  const lauscher = createServer((verbindung) => verbindung.destroy()).listen({ port, host: adresse });
  await once(lauscher, "listening");
  return () => new Promise((fertig) => lauscher.close(fertig));
}

async function lauscheFallsFrei(port, adresse) {
  try {
    return await lausche(port, adresse);
  } catch (fehler) {
    if (fehler.code === "EADDRINUSE") return undefined;
    throw fehler;
  }
}

async function istFrei(port) {
  const beende = await lauscheFallsFrei(port, RECHNER_IP);
  await beende?.();
  return beende !== undefined;
}

export async function mitReserviertemPort(arbeit) {
  for (let port = ERSTER_PORT_OHNE_LINUX_VERGABE; port <= LETZTER_PORT_OHNE_LINUX_VERGABE; port += 1) {
    const gibFrei = await lauscheFallsFrei(port, PLATZHALTER_FUER_ANDERE_TESTDATEIEN);
    if (!gibFrei) continue;
    try {
      if (await istFrei(port)) return await arbeit(port);
    } finally {
      await gibFrei();
    }
  }
  throw new Error(`zwischen ${ERSTER_PORT_OHNE_LINUX_VERGABE} und ${LETZTER_PORT_OHNE_LINUX_VERGABE} ist auf ${RECHNER_IP} kein Port frei`);
}
