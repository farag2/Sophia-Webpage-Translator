import { api, localizePage, t } from "../lib/api.js";
import { hasConsent, openConsentPage } from "../lib/consent.js";
import { languageList, languageName, normalizeLanguage } from "../lib/languages.js";
import { ALL_SITES, hasAccess, loadSettings, originPattern, saveSettings, showService, siteMatches, siteOf } from "../lib/settings.js";

const $ = (id) => document.getElementById(id);
const ask = (message) => api.runtime.sendMessage(message);

localizePage();
const { os } = await api.runtime.getPlatformInfo();
document.documentElement.classList.toggle("android", os === "android");

const [[tab], settings] = await Promise.all([
  api.tabs.query({ active: true, currentWindow: true }),
  loadSettings(),
]);
const site = siteOf(tab.url);
let language = ""; // of the page
let active = false;
let siteAccess = true; // until showRules() has asked the browser

// ---------------------------------------------------------------- languages

const languages = languageList();
$("target").append(...languages.map(([code, name]) => new Option(name, code)));
$("source").append(new Option(t("detectLanguage"), "auto"), ...languages.map(([code, name]) => new Option(name, code)));
$("target").value = settings.target;

$("target").addEventListener("change", async () => {
  settings.target = $("target").value;
  await saveSettings({ target: settings.target });
  if (active) await start();
  await showRules();
});
$("source").addEventListener("change", () => active && start());

// ---------------------------------------------------------------- translate and restore

const start = async () => {
  const result = await ask({
    type: "start",
    tab,
    choice: { source: $("source").value, target: $("target").value },
  });
  if (result.error === "consent") return window.close();
  if (result.error) showRestricted();
  else if (os === "android") window.close(); // it covers the page there, and hidden text is not translated
  else await refresh();
};

$("toggle").addEventListener("click", async () => {
  if (active) {
    await ask({ type: "stop", tab });
    await refresh();
  } else await start();
});

function showRestricted() {
  $("toggle").disabled = true;
  $("rules").hidden = true;
  $("status").textContent = t("restricted");
  clearInterval(polling);
}

function showState(state) {
  active = !!state?.active;
  $("toggle").textContent = t(active ? "showOriginal" : "translatePage");
  $("status").className = state?.error ? "error" : "dim";
  $("status").textContent = describe(state);
  showLinksHint();
}

/**
 * Firefox lets an extension into a page for one click on its button, and takes that back when the tab
 * loads the next page. Only access to the site keeps the translation going there. Chrome keeps the
 * permission while the tab stays on the same site.
 */
function showLinksHint() {
  const needed = !!api.runtime.getBrowserInfo && active && !!site && settings.followLinks && !siteAccess;
  $("links-hint").hidden = !needed;
  if (needed) $("links-hint").textContent = t("linksHint", site);
}

function describe(state) {
  if (!active) return language ? t("pageLanguage", languageName(language)) : "";
  if (state.error) return t(`error_${state.error}`);
  if (state.paused) return t("statusPaused");
  if (state.waiting && !state.done) return t("statusTranslating");
  const from = normalizeLanguage(state.source === "auto" ? state.language : state.source);
  return from ? t("statusTranslated", languageName(from)) : t("statusActive");
}

async function refresh() {
  try {
    showState(await api.tabs.sendMessage(tab.id, { type: "state" }, { frameId: 0 }));
  } catch {
    showState(null);
  }
}

// ---------------------------------------------------------------- rules

async function showRules() {
  const [access, fullAccess] = await Promise.all([
    site ? hasAccess(originPattern(site)) : false,
    hasAccess(ALL_SITES),
  ]);
  siteAccess = access;
  const row = (id, visible, label, checked) => {
    $(id).closest("label").hidden = !visible;
    $(id).nextElementSibling.textContent = label;
    $(id).checked = checked;
  };
  row("always-site", site, t("alwaysSite", site), siteAccess && siteMatches(site, settings.alwaysSites));
  row("never-site", site, t("neverSite", site), siteMatches(site, settings.neverSites));
  row(
    "always-language",
    site && language && language !== settings.target,
    t("alwaysLanguage", languageName(language)),
    fullAccess && settings.alwaysLanguages.includes(language),
  );
  $("rules").hidden = !site;
  showLinksHint();
}

const without = (list, value) => list.filter((item) => item !== value);
const withoutSite = (list) => list.filter((rule) => !siteMatches(site, [rule]));

async function update(patch) {
  const before = Object.fromEntries(Object.keys(patch).map((key) => [key, settings[key]]));
  Object.assign(settings, patch);
  try {
    await saveSettings(patch);
  } catch {
    Object.assign(settings, before);
    $("status").className = "error";
    $("status").textContent = t("listFull");
  }
  await showRules();
}

/**
 * Save the rule and ask for access to the sites it covers. The request has to be made right in the click
 * handler, and Firefox may close the popup while the question is on screen, so the rule is saved first.
 */
async function addRule(origin, patch, undo) {
  const request = api.permissions.request({ origins: [origin] });
  const saved = update(patch);
  const granted = await request.catch(() => false);
  await saved;
  if (!granted) return update(undo);
  await showRules();
  if (!active) await start();
}

$("always-site").addEventListener("click", () => {
  const { alwaysSites, neverSites } = settings;
  if (!$("always-site").checked) return update({ alwaysSites: withoutSite(alwaysSites) });
  addRule(
    originPattern(site),
    { alwaysSites: [...withoutSite(alwaysSites), site], neverSites: withoutSite(neverSites) },
    { alwaysSites, neverSites },
  );
});

$("always-language").addEventListener("click", () => {
  const { alwaysLanguages } = settings;
  if (!$("always-language").checked) return update({ alwaysLanguages: without(alwaysLanguages, language) });
  addRule(ALL_SITES, { alwaysLanguages: [...without(alwaysLanguages, language), language] }, { alwaysLanguages });
});

$("never-site").addEventListener("click", async () => {
  const { alwaysSites, neverSites } = settings;
  if (!$("never-site").checked) return update({ neverSites: withoutSite(neverSites) });
  await update({ neverSites: [...withoutSite(neverSites), site], alwaysSites: withoutSite(alwaysSites) });
  if (active) await ask({ type: "stop", tab });
  await refresh();
});

// ---------------------------------------------------------------- footer

showService($("service"), settings.provider);
$("open-options").addEventListener("click", () => {
  api.runtime.openOptionsPage();
  window.close();
});
$("open-text").addEventListener("click", async () => {
  await api.tabs.create({ url: api.runtime.getURL("text/text.html") });
  window.close();
});

// ---------------------------------------------------------------- start

if (!(await hasConsent())) {
  await openConsentPage();
  window.close();
}

const polling = setInterval(() => active && refresh(), 600);
const info = await ask({ type: "page-info", tab });
if (info.restricted) showRestricted();
else {
  language = info.language || "";
  if (info.state?.active) $("source").value = normalizeLanguage(info.state.source) || "auto";
  $("toggle").disabled = false;
  showState(info.state);
  await showRules();
  $("toggle").focus();
}
