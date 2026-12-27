import dns from "node:dns";

const RECHNER_IP = "127.0.0.1";
const { TEST_DATENBANK_RECHNER } = process.env;
const echtesNachschlagen = dns.lookup;

dns.lookup = (rechner, ...rest) => echtesNachschlagen(rechner === TEST_DATENBANK_RECHNER ? RECHNER_IP : rechner, ...rest);
