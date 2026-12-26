import { text } from "node:stream/consumers";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const { methode, url, koerper, kopf } = JSON.parse(await text(process.stdin));
const antwort = await abrufMitFrist(url, { method: methode, headers: kopf, body: koerper ?? undefined, redirect: "manual" });
process.stdout.write(JSON.stringify({ status: antwort.status, body: await antwort.text(), headers: Object.fromEntries(antwort.headers), setCookie: antwort.headers.getSetCookie() }));
