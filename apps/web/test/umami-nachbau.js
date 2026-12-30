export const UMAMI_SCRIPT = "https://cloud.umami.is/script.js";
export const UMAMI_COLLECT = "https://gateway.umami.is/api/send";

const TRACKER = `(() => {
  const script = document.currentScript;
  const setting = (name) => script.getAttribute("data-" + name);
  const website = setting("website-id");
  const domains = (setting("domains") ?? "").split(",").map((name) => name.trim());
  const page = (address) => {
    if (!address) return address;
    const url = new URL(address, location.href);
    if (setting("exclude-hash") === "true") url.hash = "";
    return url.href;
  };
  const own = (address) => (address.startsWith(location.origin + "/") ? address.slice(location.origin.length) : address);
  async function send(extra) {
    if (setting("domains") && !domains.includes(location.hostname)) return;
    const full = { website, screen: screen.width + "x" + screen.height, language: navigator.language, title: document.title, hostname: location.hostname, url: page(location.href), referrer: own(page(document.referrer)), ...extra };
    const prepare = window[setting("before-send")];
    const payload = typeof prepare === "function" ? prepare("event", full) : full;
    if (!payload) return;
    await fetch("${UMAMI_COLLECT}", { keepalive: true, method: "POST", body: JSON.stringify({ type: "event", payload }), headers: { "Content-Type": "application/json", "x-umami-website-id": website, "x-umami-hostname": location.hostname }, credentials: "omit" });
  }
  document.addEventListener("click", ({ target }) => {
    const element = target.closest("[data-umami-event]");
    if (!element) return;
    const data = Object.fromEntries([...element.attributes].filter(({ name }) => name.startsWith("data-umami-event-")).map(({ name, value }) => [name.slice("data-umami-event-".length), value]));
    send({ name: element.getAttribute("data-umami-event"), data });
  }, true);
  if (document.readyState === "complete") send({});
  else document.addEventListener("readystatechange", () => document.readyState === "complete" && send({}));
})();`;

const CORS = Object.freeze({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-umami-website-id, x-umami-hostname, x-umami-cache" });

export function umamiService() {
  const counted = [];
  let scriptLoads = 0;
  function answer({ url, method, postData }) {
    if (url === UMAMI_SCRIPT) {
      scriptLoads += 1;
      return { headers: { "Content-Type": "text/javascript" }, body: TRACKER };
    }
    if (url !== UMAMI_COLLECT) return null;
    if (method === "POST") counted.push(JSON.parse(postData).payload);
    return { headers: { ...CORS, "Content-Type": "application/json" }, body: `{"cache":"x"}` };
  }
  return { answer, counted, scriptLoads: () => scriptLoads };
}
