// A small panel with the translation of the selected text. It appears only when asked for:
// from the context menu or with the keyboard shortcut.
(() => {
  if (globalThis.translatorSelection) return;
  globalThis.translatorSelection = true;

  const api = globalThis.browser?.runtime ? globalThis.browser : globalThis.chrome;
  const { escapeHtml, unescapeHtml, clean } = globalThis.translatorSegments;
  const t = (key, ...args) => api.i18n.getMessage(key, args) || key;
  const MAX_CHARS = 5000;

  let host = null;

  function close() {
    host?.remove();
    host = null;
    removeEventListener("keydown", onKey, true);
    removeEventListener("pointerdown", onPointer, true);
  }

  function onKey(event) {
    if (event.key === "Escape") close();
  }

  function onPointer(event) {
    if (!event.composedPath().includes(host)) close();
  }

  function selected() {
    const active = document.activeElement;
    if (active && /^(textarea|input)$/.test(active.localName) && active.type !== "password") {
      const text = active.value?.slice(active.selectionStart ?? 0, active.selectionEnd ?? 0);
      if (text?.trim()) return { text, rect: active.getBoundingClientRect() };
    }
    const selection = getSelection();
    const text = selection?.toString() || "";
    if (!text.trim()) return { text: "", rect: null };
    return { text, rect: selection.getRangeAt(0).getBoundingClientRect() };
  }

  // Styles are set through the CSSOM, which the page's Content Security Policy does not block.
  function make(tag, css, text = "") {
    const element = document.createElement(tag);
    element.style.cssText = css;
    element.textContent = text;
    return element;
  }

  function open(rect) {
    close();
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const colors = dark
      ? { back: "#232735", text: "#f8f9fc", dim: "#cdced3", line: "#393d49", button: "#3b3f4c" }
      : { back: "#fafafb", text: "#222222", dim: "#5f5f60", line: "#e6e6e7", button: "#ececee" };

    host = document.createElement("sophia-translation");
    host.setAttribute("translate", "no");
    host.style.cssText = "all: initial; position: fixed; z-index: 2147483647;";
    const panel = make(
      "div",
      `box-sizing: border-box; width: min(420px, calc(100vw - 16px)); max-height: min(360px, calc(100vh - 16px));
       display: flex; flex-direction: column; font: 14px/1.5 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; color: ${colors.text};
       background: ${colors.back}; border: 1px solid ${colors.line}; border-radius: 8px;
       box-shadow: 0 4px 16px rgb(0 0 0 / 0.25);`,
    );
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", t("selectionTitle"));
    const head = make("div", `display: flex; align-items: center; gap: 8px; padding: 8px 8px 0 12px; font-size: 12px; color: ${colors.dim};`);
    const languages = make("span", "flex: 1; min-width: 0; overflow-wrap: anywhere;", t("statusTranslating"));
    const buttonCss = `all: unset; box-sizing: border-box; padding: 3px 10px; border-radius: 4px; cursor: pointer;
      font: 12px/1.5 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; color: ${colors.text}; background: ${colors.button};`;
    const copy = make("button", buttonCss, t("copy"));
    const shut = make("button", buttonCss, t("close"));
    copy.style.display = "none";
    for (const button of [copy, shut]) {
      button.addEventListener("focus", () => (button.style.outline = `2px solid ${colors.dim}`));
      button.addEventListener("blur", () => (button.style.outline = ""));
    }
    const body = make("div", "padding: 8px 12px 12px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;");
    body.setAttribute("aria-live", "polite");
    head.append(languages, copy, shut);
    panel.append(head, body);
    host.attachShadow({ mode: "closed" }).append(panel);
    document.documentElement.append(host);
    shut.addEventListener("click", close);

    const place = () => {
      if (!host) return;
      const { width, height } = panel.getBoundingClientRect();
      const anchor = rect || { left: innerWidth / 2 - width / 2, top: 8, bottom: 8 };
      const below = anchor.bottom + 8 + height <= innerHeight || anchor.top < height + 8;
      const top = below ? anchor.bottom + 8 : anchor.top - height - 8;
      host.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`;
      host.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
    };
    place();
    addEventListener("keydown", onKey, true);
    addEventListener("pointerdown", onPointer, true);

    return {
      show(text, info) {
        body.textContent = text;
        languages.textContent = info;
        copy.style.display = "";
        copy.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(text);
            copy.textContent = t("copied");
          } catch {
            // The page may not use the clipboard (plain http); select the text for Ctrl+C instead.
            getSelection().selectAllChildren(body);
          }
        });
        place();
      },
      fail(text) {
        languages.textContent = "";
        body.textContent = text;
        place();
      },
    };
  }

  async function translateSelection(target, fallbackText) {
    const { text: found, rect } = selected();
    const text = (found.trim() ? found : fallbackText).trim().slice(0, MAX_CHARS);
    if (!text) return;
    const panel = open(rect);
    const lines = text.split(/\n+/).map((line) => clean(line).trim()).filter(Boolean);
    let answer;
    try {
      answer = await api.runtime.sendMessage({
        type: "translate", items: lines.map(escapeHtml), source: "auto", target,
      });
    } catch {
      answer = { error: "extension" };
    }
    if (!answer?.results) return panel.fail(t(`error_${answer?.error || "service"}`));
    const names = new Intl.DisplayNames([api.i18n.getUILanguage(), "en"], { type: "language" });
    const name = (code) => {
      try {
        return names.of(code);
      } catch {
        return code;
      }
    };
    panel.show(
      answer.results.map((result) => unescapeHtml(result.text)).join("\n"),
      `${name(answer.results[0].language)} → ${name(target)}`,
    );
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== "selection") return false;
    const has = selected().text.trim() || message.fallbackText;
    if (has) translateSelection(message.target, message.fallbackText || "");
    sendResponse({ ok: true });
    return false;
  });
})();
