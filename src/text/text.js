import { api, localizePage, t } from "../lib/api.js";
import { hasConsent } from "../lib/consent.js";
import { languageList, languageName, normalizeLanguage } from "../lib/languages.js";
import { loadSettings, showService } from "../lib/settings.js";
import "../content/segments.js";

const { escapeHtml, unescapeHtml } = globalThis.translatorSegments;
const $ = (id) => document.getElementById(id);

localizePage();
document.title = t("translateText");

$("target").append(...languageList().map(([code, name]) => new Option(name, code)));
const settings = await loadSettings();
$("target").value = settings.target;
showService($("service"), settings.provider);

async function run() {
  const text = $("input").value;
  if (!text.trim()) return;
  if (!(await hasConsent())) return location.assign(api.runtime.getURL("welcome/welcome.html"));
  $("status").className = "dim";
  $("status").textContent = t("statusTranslating");
  // Every line is translated on its own, so the layout of the text survives.
  const lines = text.split("\n");
  const items = lines.filter((line) => line.trim()).map((line) => escapeHtml(line.trim()));
  const results = [];
  // Up to 60 lines or about 20 000 characters in a request: the services with a key limit its size.
  for (let i = 0, end = 0; i < items.length; i = end) {
    let size = 0;
    do size += items[end++].length;
    while (end < items.length && end - i < 60 && size + items[end].length <= 20_000);
    const answer = await api.runtime.sendMessage({
      type: "translate", items: items.slice(i, end), source: "auto", target: $("target").value,
    });
    if (!answer?.results) {
      $("status").className = "error";
      $("status").textContent = t(`error_${answer?.error || "service"}`);
      return;
    }
    results.push(...answer.results);
  }
  const from = normalizeLanguage(results[0].language);
  $("status").textContent = from ? t("statusTranslated", languageName(from)) : "";
  $("output").value = lines
    .map((line) => (line.trim() ? unescapeHtml(results.shift().text) : line))
    .join("\n");
}

$("translate").addEventListener("click", run);
$("input").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) run();
});

// Text selected on a page where extensions cannot run, see translateSelection() in background/main.js.
const { textToTranslate } = await api.storage.session.get("textToTranslate");
if (textToTranslate) {
  await api.storage.session.remove("textToTranslate");
  $("input").value = textToTranslate;
  run();
}
$("input").focus();
