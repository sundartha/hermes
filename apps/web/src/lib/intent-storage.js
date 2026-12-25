const MS_PER_MINUTE = 60_000;
const INTENT_TTL_MINUTES = 15;
const INTENT_TTL_MS = INTENT_TTL_MINUTES * MS_PER_MINUTE;

export function intentStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveIntent(storage, key, { now, ...intent }) {
  try {
    storage?.setItem(key, JSON.stringify({ at: now, ...intent }));
  } catch {
  }
}

export function readFreshIntent(storage, key, now) {
  try {
    const saved = JSON.parse(storage?.getItem(key) ?? null);
    return Number.isFinite(saved?.at) && now - saved.at <= INTENT_TTL_MS ? saved : null;
  } catch {
    return null;
  }
}

export function clearIntent(storage, key) {
  try {
    storage?.removeItem(key);
  } catch {
  }
}
