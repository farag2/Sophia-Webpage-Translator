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

export async function loadSettings() {
  const settings = { ...DEFAULTS, ...(await api.storage.sync.get(DEFAULTS)) };
  settings.target = normalizeLanguage(settings.target) || normalizeLanguage(api.i18n.getUILanguage()) || "en";
  return settings;
}

export const saveSettings = (patch) => api.storage.sync.set(patch);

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

export const siteMatches = (site, rules) =>
  !!site && rules.some((rule) => site === rule || site.endsWith(`.${rule}`));

/** Match pattern to request for a site. IP addresses and single-label hosts have no subdomains. */
export const originPattern = (site) =>
  /^[\d.]+$|^\[|^[^.]+$/.test(site) ? `*://${site}/*` : `*://*.${site}/*`;

export const ALL_SITES = "*://*/*";
export const hasAccess = (...origins) => api.permissions.contains({ origins });
