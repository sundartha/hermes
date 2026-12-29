import { text } from "node:stream/consumers";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

async function sende({ methode, url, koerper, kopf }) {
  const antwort = await abrufMitFrist(url, { method: methode, headers: kopf, body: koerper ?? undefined, redirect: "manual", cache: "no-cache" });
  return { status: antwort.status, body: await antwort.text(), headers: Object.fromEntries(antwort.headers), setCookie: antwort.headers.getSetCookie() };
}

const anfragen = JSON.parse(await text(process.stdin));
process.stdout.write(JSON.stringify(await Promise.all(anfragen.map(sende))));
