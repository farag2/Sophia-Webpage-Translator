import { api, localizePage, t } from "../lib/api.js";
import { giveConsent, hasConsent } from "../lib/consent.js";

const $ = (id) => document.getElementById(id);
localizePage();

function finish(message) {
  $("agree").parentElement.hidden = true;
  $("done").hidden = false;
  $("done").textContent = t(message);
}

$("agree").addEventListener("click", async () => {
  await giveConsent();
  finish("consentDone");
});
$("decline").addEventListener("click", async () => {
  await api.storage.local.remove("consent");
  finish("consentDeclined");
});

if (await hasConsent()) finish("consentDone");
