import { readFileSync } from "node:fs";
import path from "node:path";
import { BlockList, isIP } from "node:net";
import { QUELLORDNER } from "../config.ts";

const RANGES_PATH = path.join(QUELLORDNER, "ui", "chatgpt-egress-ranges.json");

const FAMILY_IPV6 = 6;
const IPV4_MAX_PREFIX = 32;
const IPV6_MAX_PREFIX = 128;

interface EgressEintrag {
  ipv4Prefix?: unknown;
  ipv6Prefix?: unknown;
}

interface EgressDatei {
  prefixes?: (EgressEintrag | null)[];
  _fetchedAt?: unknown;
}

interface EgressStand {
  fetchedAt: unknown;
  prefixes: readonly (EgressEintrag | null)[];
}

const parseRanges: (text: string) => EgressDatei | null = JSON.parse;

function cidrOf(entry: EgressEintrag | null | undefined): string | null {
  const value = entry?.ipv4Prefix ?? entry?.ipv6Prefix;
  return typeof value === "string" ? value : null;
}

function parseCidr(cidr: string): { address: string; prefix: number; family: number } | null {
  const slashIndex = cidr.indexOf("/");
  if (slashIndex < 0) return null;
  const address = cidr.slice(0, slashIndex);
  const family = isIP(address);
  if (!family) return null;
  const prefix = Number(cidr.slice(slashIndex + 1));
  const maxPrefix = family === FAMILY_IPV6 ? IPV6_MAX_PREFIX : IPV4_MAX_PREFIX;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) return null;
  return { address, prefix, family };
}

function addPrefixEntry(list: BlockList, entry: EgressEintrag | null): void {
  const cidr = cidrOf(entry);
  if (!cidr) return;
  const parsed = parseCidr(cidr);
  if (!parsed) return;
  try {
    list.addSubnet(parsed.address, parsed.prefix, parsed.family === FAMILY_IPV6 ? "ipv6" : "ipv4");
  } catch {
  }
}

function loadEgressRanges(): { list: BlockList; stand: EgressStand | undefined } {
  const list = new BlockList();
  let stand: EgressStand | undefined;
  try {
    const raw = readFileSync(RANGES_PATH, "utf8");
    const data = parseRanges(raw);
    const prefixes = Array.isArray(data?.prefixes) ? data.prefixes : [];
    const fetchedAt: unknown = Reflect.get(Object(data), "_fetchedAt");
    stand = Object.freeze({ fetchedAt, prefixes: Object.freeze([...prefixes]) });
    for (const entry of prefixes) addPrefixEntry(list, entry);
  } catch {
  }
  return { list, stand };
}

const { list: chatgptEgressList, stand: geladenerStand } = loadEgressRanges();

export const chatgptEgressStand = (): EgressStand | undefined => geladenerStand;

export function isChatGptEgressIp(ip: unknown): boolean {
  if (typeof ip !== "string" || !ip) return false;
  const family = isIP(ip);
  if (!family) return false;
  try {
    return chatgptEgressList.check(ip, family === FAMILY_IPV6 ? "ipv6" : "ipv4");
  } catch {
    return false;
  }
}
