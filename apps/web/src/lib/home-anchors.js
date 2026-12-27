const HOME_ANCHORS = Object.freeze({
  "so-funktionierts": "loslegen",
  preise: "preise",
});

export function homeHref(anchor) {
  if (!Object.hasOwn(HOME_ANCHORS, anchor)) {
    throw new Error(`Unbekannter Startseiten-Anker: ${anchor}`);
  }
  return `/#${HOME_ANCHORS[anchor]}`;
}

const FORMER_ANCHORS = Object.freeze({
  "so-funktionierts": "loslegen",
  idea: "loslegen",
  uses: "loslegen",
  setup: "loslegen",
  chatgpt: "loslegen",
  fragen: "loslegen",
  pricing: "preise",
});

export function currentAnchor(hash) {
  const key = hash.replace(/^#/, "");
  return Object.hasOwn(FORMER_ANCHORS, key) ? FORMER_ANCHORS[key] : null;
}
