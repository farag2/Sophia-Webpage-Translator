import { normalizeLanguage } from "../lib/languages.js";
import { hasAccess, loadKey } from "../lib/settings.js";

const FREE_URL = "https://translate.googleapis.com/translate_a/t";
const CLOUD_URL = "https://translation.googleapis.com/language/translate/v2";
const TIMEOUT_MS = 20_000;
const MAX_PARALLEL = 4;
const CACHE_LIMIT = 4000;

export class TranslateError extends Error {
  /**
   * @param {"rate"|"network"|"key"|"quota"|"language"|"access"|"unavailable"|"service"} code
   * @param {boolean} retryable whether the same request may succeed a little later
   */
  constructor(code, retryable, detail = "") {
    super(detail || code);
    this.code = code;
    this.retryable = retryable;
  }
}

// The cache lives in memory only, so page text is never written to disk.
const cache = new Map();

function remember(key, value) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
}

let running = 0;
const waiting = [];

async function withSlot(task) {
  if (running >= MAX_PARALLEL) await new Promise((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

async function request(url, init) {
  // Without access to the host the request would still go out, but with the Origin header
  // that the rule in main.js removes. Firefox lets the user take the access away.
  const { protocol, hostname } = new URL(url);
  if (!(await hasAccess(`${protocol}//${hostname}/*`))) throw new TranslateError("access", false);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...init,
    });
  } catch (error) {
    throw new TranslateError("network", true, String(error?.message || error));
  }
  if (response.status === 429) throw new TranslateError("rate", true);
  return response;
}

// Translation without a key is not a public API: Google answers the programs it knows by name
// and may stop answering one of them. Then the next name is tried, until the browser is restarted.
const FREE_CLIENTS = ["gtx", "dict-chrome-ex"];
let freeClient = 0;

async function requestFree(items, source, target) {
  for (;;) {
    const index = freeClient;
    try {
      return await askFree(FREE_CLIENTS[index], items, source, target);
    } catch (error) {
      if (error.code !== "unavailable") throw error;
      if (freeClient === index) {
        if (index + 1 >= FREE_CLIENTS.length) throw error;
        freeClient++;
      }
    }
  }
}

async function askFree(client, items, source, target) {
  const query = new URLSearchParams({ client, sl: source, tl: target, format: "html" });
  const body = new URLSearchParams();
  for (const item of items) body.append("q", item);
  const response = await request(`${FREE_URL}?${query}`, { body });
  if (response.status >= 500) throw new TranslateError("service", true, `HTTP ${response.status}`);
  if (!response.ok) throw new TranslateError("unavailable", false, `HTTP ${response.status}`);
  let data;
  try {
    data = await response.json();
  } catch {
    // Google answers with an HTML page when it asks for a CAPTCHA.
    throw new TranslateError("rate", true);
  }
  if (!Array.isArray(data) || data.length !== items.length) throw new TranslateError("unavailable", false, "Unexpected response");
  // With automatic detection every entry is [text, language], otherwise it is just the text.
  return data.map((entry) =>
    Array.isArray(entry) ? { text: entry[0], language: entry[1] || "" } : { text: entry, language: source },
  );
}

async function requestCloud(items, source, target) {
  const key = await loadKey("cloud");
  if (!key) throw new TranslateError("key", false);
  const payload = { q: items, target, format: "html" };
  if (source !== "auto") payload.source = source;
  const response = await request(CLOUD_URL, {
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.error?.message || `HTTP ${response.status}`;
    const reasons = JSON.stringify(data.error || "");
    if (/rateLimitExceeded|RATE_LIMIT/i.test(reasons)) throw new TranslateError("rate", true, detail);
    if (/dailyLimitExceeded|quota/i.test(reasons)) throw new TranslateError("quota", false, detail);
    if (/API.?key/i.test(reasons) || [401, 403].includes(response.status)) throw new TranslateError("key", false, detail);
    if (response.status === 400 && /Invalid Value|language/i.test(detail)) throw new TranslateError("language", false, detail);
    throw new TranslateError("service", response.status >= 500, detail);
  }
  return (data.data?.translations || []).map((entry) => ({
    text: entry.translatedText,
    language: entry.detectedSourceLanguage || source,
  }));
}

// DeepL's names for languages that Google calls differently. Others are the same in upper case.
const DEEPL_TARGETS = {
  en: "EN-US", pt: "PT-BR", "pt-PT": "PT-PT", "zh-CN": "ZH-HANS", "zh-TW": "ZH-HANT",
  no: "NB", iw: "HE", jw: "JV", fil: "TL",
};
const DEEPL_SOURCES = { "pt-PT": "PT", "zh-CN": "ZH", "zh-TW": "ZH", no: "NB", iw: "HE", jw: "JV", fil: "TL" };

async function requestDeepl(items, source, target) {
  const key = await loadKey("deepl");
  if (!key) throw new TranslateError("key", false);
  const payload = {
    text: items,
    target_lang: DEEPL_TARGETS[target] || target.toUpperCase(),
    tag_handling: "html",
    tag_handling_version: "v2",
  };
  if (source !== "auto") payload.source_lang = DEEPL_SOURCES[source] || source.toUpperCase();
  // Keys of the free plan end in ":fx" and work only on their own host.
  const host = key.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const response = await request(`${host}/v2/translate`, {
    headers: { "Content-Type": "application/json", Authorization: `DeepL-Auth-Key ${key}` },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.message || data.error?.message || `HTTP ${response.status}`;
    if (response.status === 403) throw new TranslateError("key", false, detail);
    if (response.status === 456) throw new TranslateError("quota", false, detail);
    if (response.status === 529) throw new TranslateError("rate", true, detail);
    if (response.status === 400 && /(target|source)_lang/.test(detail)) throw new TranslateError("language", false, detail);
    throw new TranslateError("service", response.status >= 500, detail);
  }
  return (data.translations || []).map(({ text, detected_source_language: detected = "" }) => ({
    text,
    // "ZH" does not say whether it is simplified or traditional, so leave it open.
    language: /^zh$/i.test(detected) ? "zh" : normalizeLanguage(detected) || source,
  }));
}

const SERVICES = {
  free: { send: requestFree, limit: 100 },
  cloud: { send: requestCloud, limit: 100 },
  deepl: { send: requestDeepl, limit: 50 },
};

/**
 * Translate HTML fragments.
 * @returns {Promise<Array<{text: string, language: string}>>} results in the order of `items`
 */
export async function translate(items, { source = "auto", target, provider = "free" }) {
  const keyOf = (item) => `${provider}\n${source}\n${target}\n${item}`;
  const missing = [...new Set(items)].filter((item) => !cache.has(keyOf(item)));
  const fresh = new Map();
  if (missing.length) {
    const { send, limit } = SERVICES[provider] || SERVICES.free;
    for (let i = 0; i < missing.length; i += limit) {
      const part = missing.slice(i, i + limit);
      const results = await withSlot(() => send(part, source, target));
      if (results.length !== part.length || results.some((r) => typeof r.text !== "string")) {
        throw new TranslateError("service", false, "Unexpected response");
      }
      part.forEach((item, j) => fresh.set(item, results[j]));
    }
  }
  return items.map((item) => {
    const key = keyOf(item);
    const value = fresh.get(item) || cache.get(key);
    // An empty answer is a failure of the service: ask again next time.
    if (value.text.trim()) remember(key, value);
    return value;
  });
}
