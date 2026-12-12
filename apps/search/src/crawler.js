import { assertPublicOutboundUrl } from "./network.js";

const namedReferences = new Map(Object.entries({
  amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"',
  mdash: "—", ndash: "–", hellip: "…", copy: "©", reg: "®",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
}));

function decodeHtmlText(input) {
  return input.replace(/&(#(?:[xX][\da-fA-F]+|\d+)|[a-zA-Z]+);/g, (reference, name) => {
    if (!name.startsWith("#")) return namedReferences.get(name) ?? reference;
    const hexadecimal = name[1].toLowerCase() === "x";
    const point = parseInt(name.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    if (!point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return "�";
    return String.fromCodePoint(point);
  });
}

function stripHtml(html) {
  return decodeHtmlText(html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " "));
}

function titleOf(html, url) {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return (title && decodeHtmlText(title).trim()) || new URL(url).hostname;
}

export function robotsAllows(text, path, userAgent = "YNXSearchBot") {
  let relevant = false;
  let allowed = true;
  let best = -1;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const [field, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (field.toLowerCase() === "user-agent") {
      relevant = value === "*" || value.toLowerCase() === userAgent.toLowerCase();
      continue;
    }
    if (!relevant) continue;
    if (["allow", "disallow"].includes(field.toLowerCase()) && path.startsWith(value) && value.length >= best) {
      best = value.length;
      allowed = field.toLowerCase() === "allow";
    }
  }
  return allowed;
}

function nextEligibleAt(now, source) {
  return new Date(now.getTime() + source.crawlPolicy.backoffSeconds * 1000).toISOString();
}

async function failSource(store, source, now, error) {
  await store.setSourceStatus(source.id, "failed", {
    lastError: error.name === "TimeoutError" ? "source request timeout" : error.message,
    nextEligibleAt: nextEligibleAt(now, source),
  }, source);
}

export async function indexRegisteredSource(
  store,
  source,
  { fetchImpl = fetch, userAgent = "YNXSearchBot/0.2", resolveHost, allowLocal = false, clock = () => new Date() } = {},
) {
  const now = clock();
  try {
    await store.assertSourceCurrent(source);
    // Reject known removals before DNS/robots/content requests. indexDocument repeats
    // this check inside its write transaction if approval arrives during the fetch.
    await store.assertIndexableUrl(source.url);
    await store.assertSourceCurrent(source);
    if (source.nextEligibleAt && Date.parse(source.nextEligibleAt) > now.getTime()) {
      return store.setSourceStatus(source.id, "backoff", { lastError: "source crawl backoff is active" }, source);
    }
    const sourceUrl = await assertPublicOutboundUrl(source.url, { allowLocal, resolveHost });
    await store.setSourceStatus(source.id, "checking-robots", { lastAttemptAt: now.toISOString(), lastError: null }, source);

    if (source.robots.policy === "respect") {
      const robotsUrl = new URL("/robots.txt", sourceUrl);
      await assertPublicOutboundUrl(robotsUrl, { allowLocal, resolveHost });
      await store.assertSourceCurrent(source);
      const robotsResponse = await fetchImpl(robotsUrl, {
        headers: { "user-agent": userAgent },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      await store.assertSourceCurrent(source);
      const robotsText = robotsResponse.ok ? await robotsResponse.text() : null;
      await store.assertSourceCurrent(source);
      if (robotsText !== null && !robotsAllows(robotsText, sourceUrl.pathname)) {
        return store.setSourceStatus(source.id, "blocked-by-robots", {
          lastError: "robots.txt disallows this path",
          nextEligibleAt: null,
        }, source);
      }
    }

    await store.setSourceStatus(source.id, "indexing", {}, source);
    const response = await fetchImpl(source.url, {
      headers: { "user-agent": userAgent, accept: "text/html,text/plain;q=0.9" },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    await store.assertSourceCurrent(source);
    if (!response.ok) throw new Error(`source returned HTTP ${response.status}`);

    const responseUrl = await assertPublicOutboundUrl(response.url || source.url, { allowLocal, resolveHost });
    await store.assertSourceCurrent(source);
    if (responseUrl.origin !== source.origin) throw new Error("source response escaped registered origin");

    const contentType = response.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream";
    if (!["text/html", "text/plain", "application/json"].includes(contentType)) throw new Error(`unsupported content type ${contentType}`);
    const body = await response.text();
    await store.assertSourceCurrent(source);
    if (body.length > 2_000_000) throw new Error("source response exceeds 2 MB");
    const text = contentType === "text/html" ? stripHtml(body) : body;
    const document = await store.indexDocument(source.id, {
      url: responseUrl.href,
      title: contentType === "text/html" ? titleOf(body, source.url) : source.label,
      text,
      dataClass: source.dataPolicy.defaultClass,
      contentType,
      fetchedAt: now.toISOString(),
    }, source);
    await store.setSourceStatus(source.id, "ready", {
      nextEligibleAt: new Date(now.getTime() + source.crawlPolicy.freshnessSloSeconds * 1000).toISOString(),
    }, source);
    return document;
  } catch (error) {
    try { await failSource(store, source, now, error); }
    catch (statusError) {
      // A late attempt cannot overwrite a withdrawal or a successor's state.
      // Preserve the original crawl failure instead of substituting this refusal.
      if (!["SEARCH_SOURCE_DISABLED", "SEARCH_SOURCE_CHANGED"].includes(statusError.code)) throw statusError;
    }
    throw error;
  }
}
