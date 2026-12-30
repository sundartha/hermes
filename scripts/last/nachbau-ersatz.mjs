import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { PROTOKOLL_ZEILEN } from "./nachbau-container.mjs";
import { ersatzEinstellungen } from "./nachbau-einstellungen.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const PROGRAMM = fileURLToPath(new URL("../ersatz/server.mjs", import.meta.url));
const LAUSCHT = /^\[ersatz\] lauscht auf (\d+)\r?\n/m;

export function starteErsatz({ hermes, kerne }) {
  const prozess = spawn(process.execPath, [PROGRAMM], { cwd: WURZEL, env: ersatzEinstellungen({ hermes, kerne }), stdio: ["ignore", "pipe", "pipe"] });
  let laeuft = true;
  let port;
  let protokoll = "";
  const merke = (text) => {
    protokoll += text;
    port ??= LAUSCHT.exec(protokoll)?.[1];
    protokoll = protokoll.split("\n").slice(-PROTOKOLL_ZEILEN - 1).join("\n");
  };
  for (const strom of [prozess.stdout, prozess.stderr]) strom.setEncoding("utf8").on("data", merke);
  prozess.stderr.on("data", (text) => process.stderr.write(text));
  prozess.once("error", (fehler) => merke(`${fehler.message}\n`));
  const ende = new Promise((fertig) => {
    prozess.once("close", () => {
      laeuft = false;
      fertig();
    });
  });
  return {
    name: "Ersatz-Server",
    laeuft: () => laeuft,
    protokoll: () => protokoll.trim(),
    adresse() {
      if (port === undefined) throw new Error("er meldet keinen Port");
      return `http://127.0.0.1:${port}`;
    },
    async weiseKerneZu({ kerne, signal }) {
      await promisify(execFile)("taskset", ["--all-tasks", "--cpu-list", "--pid", kerne, String(prozess.pid)], { signal });
    },
    beende() {
      prozess.kill();
      return ende;
    },
  };
}
