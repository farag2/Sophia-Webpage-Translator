// Turning runs of text nodes into HTML fragments for the translator, and translations back into text.
// No DOM access here apart from the text node references that are passed through.
(() => {
  if (globalThis.translatorSegments) return;

  const LETTER = /\p{L}/u;
  // Scripts written without spaces between words.
  const DENSE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
  const DENSE_TARGETS = /^(zh|ja|th|lo|km|my)\b/;
  // Addresses, @names, #tags and file names mean the same in every language.
  const VERBATIM = /^(?:[a-z]+:\/\/\S+|www\.\S+|[@#]\S+|\S+@\S+\.\S+|(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/?#]\S*)?)$/i;
  // Punctuation, or the second half of a hyphenated word: no space in front of it.
  const HUGS_LEFT = /^(?:[,.;:!?)»”…]|-\p{L})/u;
  const MAX_SEGMENT = 1200;
  const MAX_PIECE = 1800;

  const escapeHtml = (text) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  const unescapeHtml = (text) =>
    text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (match, dec, hex, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? match;
      const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });

  // What is sent: single spaces, no soft hyphens or zero-width spaces that split words.
  const clean = (text) => text.replace(/[\u00ad\u200b]/g, "").replace(/\s+/g, " ");

  function splitLong(text) {
    if (text.length <= MAX_SEGMENT) return [text];
    const parts = [""];
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(text)) {
      if (parts.at(-1).length + segment.length > MAX_SEGMENT && parts.at(-1)) parts.push("");
      parts[parts.length - 1] += segment;
    }
    return parts;
  }

  /** Cut a text into slots { lead, body, trail } that add up to exactly the same text. */
  function makeSlots(text, keepLines) {
    const slots = [];
    let lead = "";
    for (const line of keepLines ? text.split(/(\s*\n\s*)/) : [text]) {
      if (!line.trim()) {
        if (slots.length) slots.at(-1).trail += line;
        else lead += line;
        continue;
      }
      for (const part of splitLong(line)) {
        const body = part.trim();
        if (!body) {
          if (slots.length) slots.at(-1).trail += part;
          else lead += part;
          continue;
        }
        const start = part.indexOf(body);
        slots.push({ lead: lead + part.slice(0, start), body, trail: part.slice(start + body.length) });
        lead = "";
      }
    }
    if (lead) slots.push({ lead, body: "", trail: "" });
    return slots;
  }

  /** Two neighbouring nodes hold halves of one word: <b>W</b>ord, or ruby set per character. */
  function sameWord(previous, next) {
    if (previous.slot.trail || next.slot.lead) return false;
    if (previous.item.ruby && next.item.ruby) return true;
    if (previous.item.raised || next.item.raised) return false; // <sup>, <sub>
    const left = previous.slot.body.at(-1);
    const right = next.slot.body.at(0);
    return /[\p{L}\p{M}]/u.test(left) && /[\p{L}\p{M}]/u.test(right) && !DENSE.test(left) && !DENSE.test(right);
  }

  /**
   * @param {Array} run items of one paragraph in document order:
   *   { node, text, keepLines, ruby, raised }, { gap: true } for untranslatable inline content,
   *   { space: true } for white space between nodes, { edge: true } for an element without text
   * @returns {{ infos: Array, pieces: Array }} what to write to the nodes, and what to translate
   */
  function buildPieces(run) {
    const infos = [];
    const pieces = [];
    let piece;
    let size = 0;
    let previous = null; // last slot, while nothing separates it from the next one
    const newPiece = () => {
      piece = { parts: [], infos: new Set() };
      pieces.push(piece);
      size = 0;
      previous = null;
    };
    newPiece();

    for (const item of run) {
      if (item.gap) {
        piece.parts.push({ gap: true });
        previous = null;
        continue;
      }
      if (item.space) {
        if (piece.parts.length) piece.parts.at(-1).spaceAfter = true;
        previous = null;
        continue;
      }
      if (item.edge) {
        previous = null;
        continue;
      }
      const info = { ...item, slots: makeSlots(item.text, item.keepLines) };
      infos.push(info);
      for (const slot of info.slots) {
        if (!slot.body) continue;
        const current = { item, slot };
        if (previous && sameWord(previous, current)) {
          const segment = previous.slot.segment;
          segment.text += slot.body;
          slot.segment = segment;
          if (slot.body.length > segment.host.body.length) segment.host = slot;
        } else {
          if (size > MAX_PIECE) newPiece();
          slot.segment = { text: slot.body, host: slot, first: slot };
          piece.parts.push({ segment: slot.segment });
        }
        slot.segment.last = slot;
        size += slot.body.length;
        piece.parts.at(-1).spaceAfter = !!slot.trail;
        piece.infos.add(info);
        previous = current;
      }
    }

    for (const p of pieces) {
      while (p.parts[0]?.gap) p.parts.shift();
      while (p.parts.at(-1)?.gap) p.parts.pop();
      for (const { segment } of p.parts) {
        // Numbers and punctuation are sent for context but never rewritten.
        if (segment && (!LETTER.test(segment.text) || VERBATIM.test(segment.text))) segment.output = segment.text;
      }
    }
    return {
      infos,
      pieces: pieces.filter((p) => p.parts.some(({ segment }) => segment && segment.output === undefined)),
    };
  }

  const segmentsOf = (piece) => piece.parts.flatMap((part) => part.segment || []);

  /** One segment goes as plain text; several are marked <a i=N>, untranslatable content <x i=N>. */
  function encode(piece) {
    if (piece.parts.length === 1) return escapeHtml(clean(piece.parts[0].segment.text));
    return piece.parts
      .map(({ segment, spaceAfter }, i) => {
        const html = segment ? `<a i=${i}>${escapeHtml(clean(segment.text))}</a>` : `<x i=${i}></x>`;
        return spaceAfter && i < piece.parts.length - 1 ? `${html} ` : html;
      })
      .join("");
  }

  /** Collect translated text by marker number. The translator may reorder, nest and repeat markers. */
  function decode(html, count) {
    const texts = Array(count).fill("");
    const spaced = Array(count).fill(false); // was there white space in front of it?
    const open = [];
    let last = -1;
    let afterSpace = true;
    let stray = "";
    for (const [, closing, tag, attributes, text] of html.matchAll(/<(\/?)([a-z]+)([^>]*)>|([^<]+)/gi)) {
      if (tag) {
        if (tag.toLowerCase() !== "a") continue;
        if (closing) open.pop();
        else {
          const index = parseInt(/\bi\s*=\s*["']?(\d+)/i.exec(attributes)?.[1] ?? "-1", 10);
          open.push(index < count ? index : -1);
        }
        continue;
      }
      let value = unescapeHtml(text);
      const index = open.findLast((i) => i >= 0) ?? last;
      if (!value.trim()) {
        afterSpace = true;
        continue;
      }
      if (index < 0) {
        stray += value;
        continue;
      }
      if (stray) {
        value = stray + value;
        stray = "";
      }
      if (!texts[index]) spaced[index] = afterSpace || /^\s/.test(value);
      else if (afterSpace && !/^\s/.test(value)) value = ` ${value}`;
      texts[index] += value;
      afterSpace = /\s$/.test(value);
      last = index;
    }
    return { texts: texts.map((text) => text.trim()), spaced };
  }

  /**
   * Store a translation in the segments of a piece.
   * @returns {boolean} false when the translator lost some segments
   */
  function fill(piece, html, target) {
    if (piece.parts.length === 1) {
      piece.parts[0].segment.output = unescapeHtml(html).trim();
      return true;
    }
    const { texts, spaced } = decode(html, piece.parts.length);
    if (piece.parts.some(({ segment }, i) => segment && segment.output === undefined && !texts[i])) return false;

    const dense = DENSE_TARGETS.test(target);
    piece.parts.forEach(({ segment }, i) => {
      if (!segment) return;
      if (segment.output === undefined) segment.output = texts[i];
      const before = piece.parts[i - 1];
      if (before && HUGS_LEFT.test(segment.output) && !HUGS_LEFT.test(segment.text)) {
        // The comma of "the server</a>, and" may end up in front of the next segment.
        segment.trimBefore = true;
        if (before.segment) before.segment.trimAfter = true;
        return;
      }
      if (!before || before.spaceAfter || segment.first.lead || dense) return;
      if (before.gap) {
        // 运行<code>x</code>即可: the source needs no spaces around the code, the translation does.
        segment.spaceBefore = DENSE.test(segment.text[0]) && /^[\p{L}\p{N}]/u.test(segment.output);
      } else {
        segment.spaceBefore =
          spaced[i] && /[\p{L}\p{N},.;:!?)»”]$/u.test(before.segment.output) && /^[\p{L}\p{N}(«“]/u.test(segment.output);
      }
    });
    piece.parts.forEach(({ segment, spaceAfter }, i) => {
      if (!segment || spaceAfter || dense || !piece.parts[i + 1]?.gap) return;
      segment.spaceAfter = DENSE.test(segment.text.at(-1)) && /[\p{L}\p{N},:;]$/u.test(segment.output);
    });
    return true;
  }

  const isComplete = (info) => info.slots.every((slot) => !slot.segment || slot.segment.output !== undefined);

  /** The new text of a node. */
  const render = (info) =>
    info.slots
      .map((slot) => {
        const { segment } = slot;
        const lead = segment?.trimBefore && segment.first === slot && !info.keepLines ? "" : slot.lead;
        const trail = segment?.trimAfter && segment.last === slot && !info.keepLines ? "" : slot.trail;
        if (!segment || segment.host !== slot) return lead + trail;
        const body = (segment.spaceBefore ? " " : "") + segment.output + (segment.spaceAfter ? " " : "");
        return lead + body + trail;
      })
      .join("");

  globalThis.translatorSegments = {
    LETTER, buildPieces, segmentsOf, encode, fill, isComplete, render, escapeHtml, unescapeHtml, clean,
  };
})();
