import { api } from "./api.js";
import { normalizeLanguage } from "./languages.js";

// Preferences follow the user through browser sync. API keys never do: they stay in storage.local.
export const DEFAULTS = Object.freeze({
  target: "",
  provider: "free", // "free" (Google without a key), "cloud" (Cloud Translation API) or "deepl", both with the user's own key
  alwaysSites: [],
  neverSites: [],
  alwaysLanguages: [],
  neverLanguages: [],
  followLinks: true,
  wholePage: false,
  translateTitle: true,
  translateAttributes: true,
  translatePre: false,
});

// Synced storage takes 8 KB in one value, which is about 400 sites, and 100 KB in all.
// So a long list of sites is kept in parts: alwaysSites, alwaysSites#1, alwaysSites#2...
const LONG_LISTS = ["alwaysSites", "neverSites"];
const PART_BYTES = 6000;
const partKey = (name, index) => (index ? `${name}#${index}` : name);

function splitList(list) {
  const encoder = new TextEncoder();
  const parts = [[]];
  let size = 0;
  for (const item of list) {
    const bytes = encoder.encode(JSON.stringify(item)).length + 1;
    if (size + bytes > PART_BYTES && parts.at(-1).length) {
      parts.push([]);
      size = 0;
    }
    parts.at(-1).push(item);
    size += bytes;
  }
  return parts;
}

export async function loadSettings() {
  const stored = await api.storage.sync.get(null);
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) if (key in stored) settings[key] = stored[key];
  for (const name of LONG_LISTS) {
    for (let i = 1; Array.isArray(stored[partKey(name, i)]); i++) settings[name] = settings[name].concat(stored[partKey(name, i)]);
  }
  settings.target = normalizeLanguage(settings.target) || normalizeLanguage(api.i18n.getUILanguage()) || "en";
  return settings;
}

/** Rejects when the synced storage is full. */
export async function saveSettings(patch) {
  const items = { ...patch };
  const lists = LONG_LISTS.filter((name) => name in patch);
  const counts = {};
  for (const name of lists) {
    const parts = splitList(patch[name]);
    parts.forEach((part, i) => (items[partKey(name, i)] = part));
    counts[name] = parts.length;
  }
  await api.storage.sync.set(items);
  if (!lists.length) return;
  // Parts left over from a list that was longer.
  const extra = Object.keys(await api.storage.sync.get(null)).filter((key) => {
    const [name, index] = key.split("#");
    return index && lists.includes(name) && Number(index) >= counts[name];
  });
  if (extra.length) await api.storage.sync.remove(extra);
}

/** @param {"cloud"|"deepl"} provider */
export const loadKey = async (provider) => (await api.storage.local.get({ [`${provider}Key`]: "" }))[`${provider}Key`];
export const saveKey = (provider, key) => api.storage.local.set({ [`${provider}Key`]: key });

// Where each service lives. DeepL is asked for only when the user picks it,
// and Firefox lets the user take away access to any of them.
export const SERVICE_HOSTS = {
  free: ["https://translate.googleapis.com/*"],
  cloud: ["https://translation.googleapis.com/*"],
  deepl: ["https://api-free.deepl.com/*", "https://api.deepl.com/*"],
};

/** Point the "Powered by" link at the service in use. */
export function showService(link, provider) {
  const [name, url] = provider === "deepl" ? ["DeepL", "https://www.deepl.com/"] : ["Google Translate", "https://translate.google.com/"];
  link.textContent = api.i18n.getMessage("poweredBy", [name]);
  link.href = url;
}

/** The name a site is stored under in the lists: its host without "www.". */
export function siteOf(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return /^https?:$/.test(protocol) ? hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

const PRIVATE_NAMES = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|test|home\.arpa)$/;
const privateV4 = ([a, b]) =>
  a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
  (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);

/**
 * Whether a site is on this computer or on a home or company network rather than on the internet.
 * Takes the name as siteOf gives it. A public name that points at such an address cannot be told from here.
 */
export function isPrivateSite(site) {
  const host = site.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) {
    const address = host.slice(1, -1);
    // An IPv4 address written as IPv6 ends in its four bytes as two groups.
    const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(address);
    if (mapped) return privateV4([parseInt(mapped[1], 16) >> 8, parseInt(mapped[1], 16) & 255]);
    return address === "::" || address === "::1" || /^f[cd]|^fe[89ab]/.test(address);
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return privateV4(host.split(".").map(Number));
  return !host.includes(".") || PRIVATE_NAMES.test(host);
}

export const siteMatches = (site, rules) =>
  !!site && rules.some((rule) => site === rule || site.endsWith(`.${rule}`));

/** Match pattern to request for a site. IP addresses and single-label hosts have no subdomains. */
export const originPattern = (site) =>
  /^[\d.]+$|^\[|^[^.]+$/.test(site) ? `*://${site}/*` : `*://*.${site}/*`;

export const ALL_SITES = "*://*/*";
export const hasAccess = (...origins) => api.permissions.contains({ origins });
