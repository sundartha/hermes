const PIRSCH = "https://api.pirsch.io";
const HTTP_METHOD_NOT_ALLOWED = 405;

export function pirschService() {
  const requests = [];
  const counted = [];
  function answer({ url, method, postData }) {
    if (!url.startsWith(PIRSCH)) return null;
    requests.push(url);
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/hit" && method === "GET") {
      searchParams.delete("nc");
      counted.push({ art: "Besuch", ...Object.fromEntries(searchParams) });
    } else if (pathname === "/event" && method === "POST") {
      counted.push({ art: "Klick", ...JSON.parse(postData) });
    } else return { status: HTTP_METHOD_NOT_ALLOWED };
    return {};
  }
  return { answer, counted, requests };
}
