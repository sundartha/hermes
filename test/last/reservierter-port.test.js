import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ohnePostgresServer, starteServer } from "./lastdatenbank-welt.js";
import { lausche, mitReserviertemPort } from "./reservierter-port.js";

const nurDerPort = (port) => port;

test("Reservieren zwei Server gleichzeitig einen Port, bekommt jeder einen eigenen", async () => {
  await mitReserviertemPort(async (erster) => {
    const zweiter = await mitReserviertemPort(nurDerPort);

    assert.notEqual(zweiter, erster);
  });
});

test("Lauscht auf dem Port schon ein Server, bekommt der nächste einen anderen", async (t) => {
  const belegt = await mitReserviertemPort(async (port) => {
    t.after(await lausche(port, "127.0.0.1"));
    return port;
  });

  const naechster = await mitReserviertemPort(nurDerPort);

  assert.notEqual(naechster, belegt);
});

test("Der reservierte Port liegt unter den Ports, die Linux von selbst an andere Programme vergibt", async () => {
  const [ersterVonLinux] = readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").trim().split(/\s+/).map(Number);

  const port = await mitReserviertemPort(nurDerPort);

  assert.ok(port < ersterVonLinux, `Port ${port} liegt nicht unter ${ersterVonLinux}, dem ersten Port, den Linux selbst vergibt`);
});

test("Der reservierte Port liegt über den Ports, aus denen der Nachbau seine Server startet", async () => {
  const port = await mitReserviertemPort(nurDerPort);

  assert.ok(port >= 32_000, `Port ${port} liegt unter 32000, also im Bereich 20000 bis 31999, aus dem der Nachbau zieht`);
});

test("Startet der Postgres-Server der Lasttests nicht, nennt die Fehlermeldung den Grund aus seinem Protokoll", { skip: ohnePostgresServer() }, async () => {
  const start = starteServer({ shared_preload_libraries: "gibt_es_nicht" }).then((server) => server.stoppe());

  await assert.rejects(start, /could not access file "gibt_es_nicht"/);
});
