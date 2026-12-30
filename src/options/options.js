import { api, localizePage, t } from "../lib/api.js";
import { languageList, languageName } from "../lib/languages.js";
import {
  ALL_SITES, SERVICE_HOSTS, hasAccess, loadKey, loadSettings, saveKey, saveSettings, showService,
} from "../lib/settings.js";

const $ = (id) => document.getElementById(id);
const settings = await loadSettings();
const languages = languageList();

localizePage();
document.title = `${t("extShortName")}: ${t("settings")}`;
$("version").textContent = api.runtime.getManifest().version;

const update = (patch) => {
  Object.assign(settings, patch);
  return saveSettings(patch);
};

// ---------------------------------------------------------------- simple settings

$("target").append(...languages.map(([code, name]) => new Option(name, code)));
$("target").value = settings.target;
$("target").addEventListener("change", () => update({ target: $("target").value }));

for (const box of document.querySelectorAll("[data-setting]")) {
  box.checked = settings[box.dataset.setting];
  box.addEventListener("change", () => update({ [box.dataset.setting]: box.checked }));
}

// ---------------------------------------------------------------- lists

function showList(name) {
  const isLanguage = name.endsWith("Languages");
  const items = settings[name].map((value) => {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = isLanguage ? languageName(value) : value;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = t("remove");
    remove.setAttribute("aria-label", `${t("remove")}: ${label.textContent}`);
    remove.addEventListener("click", async () => {
      await update({ [name]: settings[name].filter((other) => other !== value) });
      showList(name);
    });
    item.append(label, remove);
    return item;
  });
  if (!items.length) {
    const empty = document.createElement("li");
    empty.className = "dim";
    empty.textContent = t("listEmpty");
    items.push(empty);
  }
  $(name).replaceChildren(...items);
}

const LISTS = ["alwaysLanguages", "neverLanguages", "alwaysSites", "neverSites"];
LISTS.forEach(showList);

for (const select of document.querySelectorAll("[data-add]")) {
  const name = select.dataset.add;
  const opposite = name === "alwaysLanguages" ? "neverLanguages" : "alwaysLanguages";
  select.append(new Option(t("addLanguage"), ""), ...languages.map(([code, label]) => new Option(label, code)));
  select.addEventListener("change", async () => {
    const code = select.value;
    select.value = "";
    if (!code || settings[name].includes(code)) return;
    await update({
      [name]: [...settings[name], code],
      [opposite]: settings[opposite].filter((other) => other !== code),
    });
    showList(name);
    showList(opposite);
  });
}

// ---------------------------------------------------------------- access to sites

async function showAccess() {
  const granted = await hasAccess(ALL_SITES);
  $("access").textContent = t(granted ? "accessGranted" : "accessMissing");
  $("grant").textContent = t(granted ? "accessRevoke" : "accessGrant");
  $("grant").dataset.granted = granted ? "yes" : "";
}

$("grant").addEventListener("click", async () => {
  const change = $("grant").dataset.granted ? "remove" : "request";
  await api.permissions[change]({ origins: [ALL_SITES] });
  await showAccess();
});
api.permissions.onAdded.addListener(showAccess);
api.permissions.onRemoved.addListener(showAccess);
await showAccess();

// ---------------------------------------------------------------- translation service

// The browser asks only when the access is missing: DeepL at first, or any service the user took it from.
const requestAccess = (provider) => api.permissions.request({ origins: SERVICE_HOSTS[provider] }).catch(() => false);

async function showProvider() {
  const { provider } = settings;
  for (const radio of document.querySelectorAll("[name=provider]")) radio.checked = radio.value === provider;
  showService($("service"), provider);
  $("key-form").hidden = provider === "free";
  $("check-result").textContent = "";
  if (provider === "free") return;
  $("key-hint").textContent = t(`${provider}KeyHint`);
  $("key").value = await loadKey(provider);
}

for (const radio of document.querySelectorAll("[name=provider]")) {
  radio.addEventListener("click", async () => {
    // The question about access has to come right from the click.
    if (!(await requestAccess(radio.value))) return showProvider();
    await update({ provider: radio.value });
    await showProvider();
  });
}
await showProvider();

$("key").addEventListener("change", () => saveKey(settings.provider, $("key").value.trim()));
$("check").addEventListener("click", async () => {
  await requestAccess(settings.provider);
  await saveKey(settings.provider, $("key").value.trim());
  $("check-result").className = "dim";
  $("check-result").textContent = t("statusTranslating");
  // A new phrase every time, so that the answer never comes from the cache.
  const items = [`Hello ${Date.now()}`];
  const answer = await api.runtime.sendMessage({ type: "translate", items, source: "en", target: "es" });
  $("check-result").className = answer.results ? "" : "error";
  $("check-result").textContent = answer.results ? t("keyWorks") : `${t(`error_${answer.error}`)} ${answer.detail || ""}`;
});

// ---------------------------------------------------------------- shortcuts

const commands = (await api.commands?.getAll()) || [];
$("shortcuts").textContent = commands
  .filter((command) => command.shortcut)
  .map((command) => `${command.shortcut}: ${command.description}`)
  .join("\n");
$("shortcuts-title").parentElement.hidden = !$("shortcuts").textContent; // Firefox for Android has none
