import { api } from "./api.js";

// Language codes accepted by Google Translate.
export const LANGUAGES = (
  "af sq am ar hy as ay az bm eu be bn bho bs bg ca ceb zh-CN zh-TW co hr cs da dv doi nl en eo et " +
  "ee fil fi fr fy gl ka de el gn gu ht ha haw iw hi hmn hu is ig ilo id ga it ja jw kn kk km rw " +
  "gom ko kri ku ckb ky lo la lv ln lt lg lb mk mai mg ms ml mt mi mr mni-Mtei lus mn my ne no ny " +
  "or om ps fa pl pt pt-PT pa qu ro ru sm sa gd nso sr st sn sd si sk sl so es su sw sv tg ta tt te " +
  "th ti ts tr tk ak uk ur ug uz vi cy xh yi yo zu"
).split(" ");

const KNOWN = new Map(LANGUAGES.map((code) => [code.toLowerCase(), code]));

// Codes that browsers and pages use for languages Google knows under another code.
const ALIASES = {
  he: "iw", jv: "jw", nb: "no", nn: "no", tl: "fil", mni: "mni-Mtei",
  zh: "zh-CN", "zh-hans": "zh-CN", "zh-sg": "zh-CN",
  "zh-hant": "zh-TW", "zh-hk": "zh-TW", "zh-mo": "zh-TW",
};

/** Convert any BCP 47 tag to a Google Translate code, or "" when it is not supported. */
export function normalizeLanguage(tag) {
  let code = String(tag || "").trim().replace(/_/g, "-").toLowerCase();
  while (code) {
    if (ALIASES[code]) return ALIASES[code];
    if (KNOWN.has(code)) return KNOWN.get(code);
    const cut = code.lastIndexOf("-");
    code = cut > 0 ? code.slice(0, cut) : "";
  }
  return "";
}

const DISPLAY_CODES = { iw: "he", jw: "jv", "zh-CN": "zh-Hans", "zh-TW": "zh-Hant", "mni-Mtei": "mni" };
let displayNames;

export function languageName(code) {
  const tag = DISPLAY_CODES[code] || code;
  try {
    displayNames ||= new Intl.DisplayNames([api.i18n.getUILanguage(), "en"], { type: "language" });
    const name = displayNames.of(tag) || code;
    return name.charAt(0).toLocaleUpperCase() + name.slice(1);
  } catch {
    return code;
  }
}

/**
 * The line in a list. Chrome draws <hr> black and Firefox pale, whatever the styles say, so the line is made of
 * characters in a row that cannot be chosen. Lists of macOS and Android belong to the system and have a line of their own.
 */
function separator(select) {
  // Firefox for Android shows <hr> as an empty row with a radio button, and a group without a name as a line
  if (navigator.userAgent.includes("Android")) return document.createElement("optgroup");
  if (navigator.userAgent.includes("Mac")) return document.createElement("hr");
  const canvas = document.createElement("canvas").getContext("2d");
  canvas.font = getComputedStyle(select).font;
  // As wide as the list without its margins and scroll bar. A list that is not on screen has no width
  const count = Math.floor(((select.clientWidth || 240) - 44) / canvas.measureText("─").width);
  const line = new Option("─".repeat(Math.max(count, 1)), "");
  line.className = "line";
  line.disabled = true; // arrow keys skip it
  line.setAttribute("role", "separator"); // what screen readers are told instead of an option made of dashes
  return line;
}

/**
 * Add to a <select>: English and the language of the browser, a line, then all languages sorted by name.
 * The first two are in the full list as well. Setting the value of the <select> picks the upper copy.
 */
export function addLanguages(select) {
  const option = (code) => new Option(languageName(code), code);
  const common = new Set(["en", normalizeLanguage(api.i18n.getUILanguage()) || "en"]);
  const collator = new Intl.Collator(api.i18n.getUILanguage());
  const all = LANGUAGES.map(option).sort((a, b) => collator.compare(a.text, b.text));
  select.append(...[...common].map(option), ...all);
  all[0].before(separator(select)); // the width is known once the languages are there
}
