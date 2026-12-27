import { api, t } from "../lib/api.js";
import { hasConsent, openConsentPage } from "../lib/consent.js";
import { normalizeLanguage } from "../lib/languages.js";
import { isPrivateSite, loadSettings, siteMatches, siteOf } from "../lib/settings.js";
import { TranslateError, translate } from "./services.js";

const CONTENT_FILES = ["content/segments.js", "content/translator.js", "content/selection.js"];
const MENU_PAGE = "translate-page";
const MENU_SELECTION = "translate-selection";

// ---------------------------------------------------------------- setup

api.runtime.onInstalled.addListener(async ({ reason }) => {
  await api.contextMenus?.removeAll();
  api.contextMenus?.create({ id: MENU_PAGE, title: t("menuPage"), contexts: ["page"] });
  api.contextMenus?.create({ id: MENU_SELECTION, title: t("menuSelection"), contexts: ["selection"] });
  if (reason === "install" && !(await hasConsent())) openConsentPage();
});

// Requests from an extension carry "Origin: moz-extension://<id unique to this browser>",
// which would let the server recognise the user. Drop the header from our own requests:
// tabId -1 means "not made by a tab", so requests of web pages are never touched.
const originRule = api.declarativeNetRequest
  .updateSessionRules({
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        action: { type: "modifyHeaders", requestHeaders: [{ header: "origin", operation: "remove" }] },
        condition: {
          requestDomains: ["translate.googleapis.com", "translation.googleapis.com", "api-free.deepl.com", "api.deepl.com"],
          resourceTypes: ["xmlhttprequest"],
          tabIds: [-1],
        },
      },
    ],
  })
  .catch((error) => console.warn("Origin header rule was not installed:", error));

// ---------------------------------------------------------------- per-tab state

// Tabs the user is translating: { site, source, target } or { site, paused: true }.
const tabKey = (tabId) => `tab:${tabId}`;
const getTabState = async (tabId) => (await api.storage.session.get(tabKey(tabId)))[tabKey(tabId)];
const setTabState = (tabId, state) => api.storage.session.set({ [tabKey(tabId)]: state });

api.tabs.onRemoved.addListener((tabId) => api.storage.session.remove(tabKey(tabId)));

const ICONS = {
  original: { 16: "/icons/idle-16.png", 32: "/icons/idle-32.png" },
  translated: { 16: "/icons/icon-16.png", 32: "/icons/icon-32.png" },
};

async function showState(tabId, state) {
  const translated = state !== "original";
  try {
    await api.action.setIcon({ tabId, path: translated ? ICONS.translated : ICONS.original });
    await api.action.setBadgeBackgroundColor({ tabId, color: "#c42b1c" });
    await api.action.setBadgeText({ tabId, text: state === "error" ? "!" : "" });
  } catch {
    // The tab was closed in the meantime.
  }
}

// ---------------------------------------------------------------- talking to the page

/** Run the content scripts in a tab. Rejects on pages the browser keeps extensions away from. */
async function inject(tabId, target = { allFrames: true }) {
  const results = await api.scripting.executeScript({ target: { tabId, ...target }, files: CONTENT_FILES });
  // Firefox reports a script that failed to load in the result instead of rejecting.
  const failed = results.every((result) => result.error) && results[0]?.error;
  if (failed) throw new Error(failed.message || String(failed));
}

async function askPage(tabId, message, frameId = 0) {
  try {
    return await api.tabs.sendMessage(tabId, message, frameId === null ? {} : { frameId });
  } catch {
    return undefined; // no content script there
  }
}

function pageOptions(settings, { source = "auto", target = settings.target } = {}) {
  const { provider, wholePage, translateTitle, translateAttributes, translatePre, neverLanguages } = settings;
  return { source, target, provider, wholePage, translateTitle, translateAttributes, translatePre, neverLanguages };
}

async function startPage(tab, choice = {}, auto = false) {
  if (!(await hasConsent())) {
    if (!auto) openConsentPage();
    return { error: "consent" };
  }
  const settings = await loadSettings();
  try {
    await inject(tab.id);
  } catch (error) {
    // Some frames may be off limits while the page itself is not.
    try {
      await inject(tab.id, {});
    } catch {
      return { error: "restricted", detail: String(error?.message || error) };
    }
  }
  const options = pageOptions(settings, choice);
  await askPage(tab.id, { type: "start", options, auto }, null);
  const site = siteOf(tab.url);
  if (site) await setTabState(tab.id, { site, source: options.source, target: options.target });
  return { ok: true };
}

async function stopPage(tab) {
  await askPage(tab.id, { type: "stop" }, null);
  await setTabState(tab.id, { site: siteOf(tab.url), paused: true });
}

async function togglePage(tab) {
  const state = await askPage(tab.id, { type: "state" });
  if (state?.active) return stopPage(tab);
  const result = await startPage(tab);
  if (result.error === "restricted") await showState(tab.id, "error");
}

async function translateSelection(tab, frameId = 0, fallbackText = "") {
  if (!(await hasConsent())) return openConsentPage();
  const { target } = await loadSettings();
  try {
    await inject(tab.id, { frameIds: [frameId] });
    const answer = await askPage(tab.id, { type: "selection", target, fallbackText }, frameId);
    if (answer?.ok) return;
  } catch {
    // Extensions cannot run on this page.
  }
  if (!fallbackText) return showState(tab.id, "error");
  // The browser still hands over the selected text, so translate it on our own page.
  await api.storage.session.set({ textToTranslate: fallbackText });
  await api.tabs.create({ url: api.runtime.getURL("text/text.html"), index: tab.index + 1 });
}

// ---------------------------------------------------------------- automatic translation

/** Decide whether a freshly loaded page should be translated without a click. */
async function autoTranslate(tabId, tab) {
  // Only http(s) pages, so local files are never sent anywhere by themselves.
  // The URL is visible here only for sites the user gave access to.
  const site = siteOf(tab.url);
  if (!site || !(await hasConsent())) return;
  const [settings, previous] = await Promise.all([loadSettings(), getTabState(tabId)]);
  if (siteMatches(site, settings.neverSites)) return;

  const sameSite = previous?.site === site;
  if (sameSite && previous.paused) return; // the user chose the original here
  if (previous && !sameSite) await api.storage.session.remove(tabKey(tabId));

  if (sameSite && settings.followLinks) return startPage(tab, previous, true);
  if (siteMatches(site, settings.alwaysSites)) return startPage(tab, {}, true);
  // A language says nothing about whose page it is. A router, a company site or a page on this computer
  // is translated only when the user asks for it or has listed the site.
  if (!settings.alwaysLanguages.length || isPrivateSite(site)) return;

  try {
    await inject(tabId, {});
  } catch {
    return;
  }
  const language = normalizeLanguage((await askPage(tabId, { type: "detect" }))?.language);
  if (language && language !== settings.target && settings.alwaysLanguages.includes(language)) {
    await startPage(tab, {}, true);
  }
}

api.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status === "loading" || change.status === "complete") {
    autoTranslate(tabId, tab).catch((error) => console.warn("Automatic translation failed:", error));
  }
});

// ---------------------------------------------------------------- updates

// A new version is waiting. The scripts in the pages do not outlive the old one, and the text they translated
// would stay with nobody left to put the original back. So restore the pages, let the new version in,
// and let it translate the same tabs again.
const RESUME = "resume";

api.runtime.onUpdateAvailable?.addListener(async () => {
  try {
    const tabs = {};
    for (const tab of await api.tabs.query({})) {
      const state = await getTabState(tab.id);
      if (!state) continue;
      if (!state.paused && !tab.incognito) tabs[tab.id] = state;
      await askPage(tab.id, { type: "stop" }, null);
    }
    await api.storage.local.set({ [RESUME]: { tabs, time: Date.now() } });
  } finally {
    api.runtime.reload();
  }
});

async function resume() {
  const { [RESUME]: saved } = await api.storage.local.get(RESUME);
  if (!saved) return;
  await api.storage.local.remove(RESUME);
  // After a restart of the browser the numbers belong to other tabs.
  if (Date.now() - saved.time > 60_000) return;
  for (const [id, state] of Object.entries(saved.tabs)) {
    const tab = await api.tabs.get(Number(id)).catch(() => null);
    if (!tab) continue;
    await setTabState(tab.id, state);
    // The address is visible only with access to the site. Without it the tab waits for the next click.
    if (siteOf(tab.url) === state.site) await startPage(tab, state, true);
  }
}

resume().catch((error) => console.warn("Translation was not resumed:", error));

// ---------------------------------------------------------------- user commands

api.contextMenus?.onClicked.addListener((info, tab) => {
  if (!tab) return;
  if (info.menuItemId === MENU_PAGE) togglePage(tab);
  if (info.menuItemId === MENU_SELECTION) translateSelection(tab, info.frameId, info.selectionText);
});

api.commands?.onCommand.addListener(async (command, commandTab) => {
  const tab = commandTab || (await api.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab) return;
  if (command === "toggle-translation") togglePage(tab);
  if (command === "translate-selection") translateSelection(tab);
});

// ---------------------------------------------------------------- messages

const handlers = {
  async translate({ items, source, target }) {
    if (!(await hasConsent())) throw new TranslateError("consent", false);
    await originRule; // a request made right after the browser starts must not get ahead of the rule
    const { provider } = await loadSettings();
    const from = source === "auto" ? "auto" : normalizeLanguage(source) || "auto";
    return { results: await translate(items, { source: from, target, provider }) };
  },
  "page-state": async ({ state }, sender) => {
    if (sender.tab && sender.frameId === 0) await showState(sender.tab.id, state);
  },
  // A frame was added to a page that is being translated.
  "frame-added": async (message, sender) => {
    const state = sender.tab && (await getTabState(sender.tab.id));
    if (state && !state.paused) await startPage(sender.tab, state, true);
  },
  // The popup opened: can this page be translated, and what language is it in?
  "page-info": async ({ tab }) => {
    try {
      await inject(tab.id, {});
    } catch {
      return { restricted: true };
    }
    const [state, detected] = await Promise.all([
      askPage(tab.id, { type: "state" }),
      askPage(tab.id, { type: "detect" }),
    ]);
    return { state, language: normalizeLanguage(detected?.language) };
  },
  start: ({ tab, choice }) => startPage(tab, choice),
  stop: ({ tab }) => stopPage(tab),
};

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== api.runtime.id || !Object.hasOwn(handlers, message?.type)) return false;
  Promise.resolve(handlers[message.type](message, sender)).then(
    (result) => sendResponse(result ?? {}),
    (error) =>
      sendResponse({
        error: error.code || "service",
        retryable: !!error.retryable,
        detail: String(error.message || error),
      }),
  );
  return true; // the answer comes later
});
