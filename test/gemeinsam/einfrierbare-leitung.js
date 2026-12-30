import { EventEmitter } from "node:events";
import net from "node:net";

export async function starteWeiche(ziel) {
  const sockets = new Set();
  const zustand = { eingefroren: false, angenommen: 0, zurueckgehalten: 0 };
  const ereignisse = new EventEmitter();
  const server = net.createServer((vorn) => {
    sockets.add(vorn);
    zustand.angenommen += 1;
    ereignisse.emit("aenderung");
    if (zustand.eingefroren) return;
    const hinten = net.connect(Number(ziel.port), ziel.hostname);
    sockets.add(hinten);
    const leite = (von, nach) => von.on("data", (daten) => !zustand.eingefroren && nach.write(daten));
    vorn.on("data", () => {
      if (!zustand.eingefroren) return;
      zustand.zurueckgehalten += 1;
      ereignisse.emit("aenderung");
    });
    leite(vorn, hinten);
    leite(hinten, vorn);
    for (const socket of [vorn, hinten]) socket.on("error", () => socket.destroy());
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  return {
    port: server.address().port,
    ereignisse,
    angenommen: () => zustand.angenommen,
    zurueckgehalten: () => zustand.zurueckgehalten,
    einfrieren: () => {
      zustand.eingefroren = true;
    },
    auftauen: () => {
      zustand.eingefroren = false;
    },
    abreissen: () => sockets.forEach((socket) => socket.destroy()),
    schliessen: () => {
      sockets.forEach((socket) => socket.destroy());
      server.close();
    },
  };
}
