// Firefox exposes `browser`, Chrome exposes `chrome`. Both return promises in Manifest V3.
export const api = globalThis.browser?.runtime ? globalThis.browser : globalThis.chrome;

export const t = (key, ...args) => api.i18n.getMessage(key, args) || key;

/** Fill in every [data-i18n] element of an extension page. */
export function localizePage(root = document) {
  document.documentElement.lang = api.i18n.getUILanguage();
  document.documentElement.dir = t("@@bidi_dir") === "rtl" ? "rtl" : "ltr";
  for (const el of root.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll("[data-i18n-placeholder]")) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
  for (const el of root.querySelectorAll("[data-i18n-label]")) {
    el.setAttribute("aria-label", t(el.dataset.i18nLabel));
  }
}
