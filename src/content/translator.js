// Translates the page in place, and only the parts the reader is about to see.
//
// Text nodes are never replaced or wrapped, only their data changes. Frameworks that keep references to
// their text nodes (React, Svelte, Solid...) go on working, and when a page writes new text into a node we
// notice it and translate again.
(() => {
  if (globalThis.translatorPage) return;

  const api = globalThis.browser?.runtime ? globalThis.browser : globalThis.chrome;
  const { LETTER, buildPieces, segmentsOf, encode, fill, isComplete, render, escapeHtml, unescapeHtml, clean } =
    globalThis.translatorSegments;

  const tags = (names) => new Set(names.split(" "));
  const INLINE = tags(
    "a abbr acronym b bdi bdo big cite data del dfn em font i ins label mark nobr output q rb ruby s slot small " +
      "span strike strong sub sup time tt u",
  );
  const IGNORED = tags(
    "script style noscript template head link meta iframe frame object embed audio video canvas map input " +
      "textarea svg img picture rp rt rtc wbr progress meter",
  );
  // Inline content that stays as it is; the translator gets a placeholder in its place.
  const VERBATIM = tags("code kbd samp var math mjx-container tex-math");
  const NEVER =
    "[translate=no], .notranslate, [contenteditable]:not([contenteditable=false]), [role=textbox], " +
    ".material-icons, .material-symbols-outlined, .material-symbols-rounded, .material-symbols-sharp, " +
    ".CodeMirror, .cm-editor, .monaco-editor, .ace_editor, .blob-code, .react-code-text, .hljs, .mjx-chtml, .katex";
  const ATTRIBUTES = ["placeholder", "title", "alt", "aria-label"];
  const BUTTON_INPUTS = "input[type=button], input[type=submit], input[type=reset]";

  const BATCH_ITEMS = 60;
  const BATCH_CHARS = 4000;
  const MAX_REQUESTS = 3;
  const MAX_ATTEMPTS = 6;
  const MAX_REWRITES = 8; // in 10 seconds
  const SLICE_MS = 10;

  // What we did: node -> { original, translated }, element -> Map(attribute -> same).
  // Weak, so nodes that the page throws away are freed.
  const records = new WeakMap();
  const attributeRecords = new WeakMap();
  const pinnedOptions = new WeakSet(); // <option> elements that got a value attribute from us
  const memory = new Map(); // translations seen on this page: request key -> result
  const MEMORY_LIMIT = 3000;

  let session = null; // everything that belongs to one "translate" press

  /**
   * Chrome leaves this script in the page when the extension is updated, turned off or removed.
   * It cannot reach the extension any more, and a new copy of the script may be working next to it.
   */
  const orphaned = () => {
    try {
      return !api.runtime?.id;
    } catch {
      return true;
    }
  };

  /** Tell the extension something without waiting for an answer. */
  const notify = (message) => {
    try {
      api.runtime.sendMessage(message).catch(() => {});
    } catch {
      // Orphaned, see above.
    }
  };
  let stoppedByUser = false;
  let pageLanguage = "";

  // ---------------------------------------------------------------- DOM helpers

  const shadowOf = (element) => {
    if (element.shadowRoot) return element.shadowRoot;
    if (!element.localName.includes("-")) return null;
    try {
      return element.openOrClosedShadowRoot ?? api.dom?.openOrClosedShadowRoot?.(element) ?? null;
    } catch {
      return null;
    }
  };

  const parentOf = (node) =>
    node.assignedSlot?.parentElement ?? node.parentElement ?? (node.getRootNode() instanceof ShadowRoot ? node.getRootNode().host : null);

  /** Sites mark the whole <body> as notranslate to stop automatic translators. The user's wish comes first. */
  const isNever = (element) =>
    element.matches(NEVER) &&
    (element.isContentEditable || (element !== document.body && element !== document.documentElement));

  const isVerbatim = (element) =>
    VERBATIM.has(element.localName) || (element.localName === "pre" && !session?.pre) || isNever(element);

  /** Is the node inside something that must not be translated? */
  function isOffLimits(node) {
    let up = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
    for (; up; up = up instanceof ShadowRoot ? up.host : up.parentNode) {
      if (up.nodeType === Node.ELEMENT_NODE && (IGNORED.has(up.localName) || isVerbatim(up))) return true;
    }
    return false;
  }

  /** "inline" joins the paragraph around it, "block" is a paragraph of its own. */
  function flowOf(element) {
    const name = element.localName;
    if (!INLINE.has(name) && !name.includes("-")) return "block";
    const { display } = getComputedStyle(element);
    if (display === "inline" || display === "contents" || display.startsWith("ruby")) return "inline";
    // Links that are laid out as boxes are menu items rather than parts of a sentence.
    if (display.startsWith("inline")) return name === "a" ? "block" : "inline";
    return "block";
  }

  /** The element whose visibility decides when a piece is translated. */
  function anchorOf(node) {
    let element = parentOf(node);
    const select = element?.closest("select, datalist");
    if (select) return select;
    while (element && getComputedStyle(element).display === "contents") element = parentOf(element);
    return element;
  }

  // ---------------------------------------------------------------- finding text

  /**
   * Walk a subtree and yield runs: inline content of one paragraph, see buildPieces().
   * @param {boolean} shallow only the paragraph text directly in `root`, not the blocks inside it
   */
  function* findRuns(root, shallow, s) {
    let run = [];
    const stack = [{ nodes: [...root.childNodes], next: 0, block: true, ruby: false, raised: false }];
    const flush = () => {
      const result = run;
      run = [];
      return result;
    };
    const enterShadow = (element) => {
      const shadow = shadowOf(element);
      if (!shadow || shallow) return;
      s.observe(shadow);
      s.collectAttributes(shadow);
      stack.push({ nodes: [...shadow.childNodes], next: 0, block: true, ruby: false, raised: false });
    };
    if (root.nodeType === Node.ELEMENT_NODE) enterShadow(root);

    while (stack.length) {
      const frame = stack.at(-1);
      if (frame.next >= frame.nodes.length) {
        stack.pop();
        if (frame.block && run.length) yield flush();
        else yield null; // a chance to pause
        continue;
      }
      const node = frame.nodes[frame.next++];

      if (node.nodeType === Node.TEXT_NODE) {
        const record = records.get(node);
        const ours = record && record.translated === node.data;
        const text = ours ? record.original : node.data;
        if (text.trim()) {
          const keepLines =
            /\S\s*\n\s*\S/.test(text) && !!node.parentElement && /pre|break-spaces/.test(getComputedStyle(node.parentElement).whiteSpace);
          run.push({ node, text, keepLines, ruby: frame.ruby, raised: frame.raised });
        } else if (text) run.push({ space: true });
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      const name = node.localName;
      if (name === "br") {
        if (run.length) yield flush();
        continue;
      }
      if (frame.ruby && (name === "rt" || name === "rp" || name === "rtc")) {
        // The reading belongs to the original word and goes away together with it.
        const word = run.at(-1);
        if (word?.node) (word.readings ||= []).push(...[...node.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE));
        continue;
      }
      if (IGNORED.has(name)) {
        run.push({ edge: true });
        if (name === "iframe" || name === "frame") s.frameSeen(node);
        continue;
      }
      if (isVerbatim(node)) {
        // <code> set as a box of its own does not belong to a sentence.
        if (name === "pre" || getComputedStyle(node).display === "block") {
          if (run.length) yield flush();
        } else run.push({ gap: true });
        continue;
      }
      if (name === "option" && !node.hasAttribute("value")) {
        // Without the attribute the text is what the form submits, so keep the original there.
        node.setAttribute("value", node.value);
        pinnedOptions.add(node);
      }

      const block = name === "button" || flowOf(node) === "block";
      if (block && run.length) yield flush();
      if (block && shallow) continue;
      stack.push({
        nodes: [...node.childNodes],
        next: 0,
        block,
        ruby: name === "ruby" || (frame.ruby && !block),
        raised: name === "sup" || name === "sub" || (frame.raised && !block),
      });
      enterShadow(node);
    }
  }

  const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

  // ---------------------------------------------------------------- session

  class Session {
    constructor(options) {
      this.options = options;
      this.source = options.source;
      this.target = options.target;
      this.never = new Set(options.neverLanguages);
      // A page that is nothing but <pre> is a plain text file.
      const only = document.body?.childElementCount === 1 && document.body.firstElementChild;
      this.pre = options.translatePre || (only && only.localName === "pre");
      this.pending = new WeakMap(); // text node -> info waiting for a translation
      this.jobs = new WeakMap(); // anchor element -> jobs to run once it is near the screen
      this.tall = new Set(); // jobs in elements several screens high, checked one by one
      this.queue = [];
      this.requests = 0;
      this.done = 0;
      this.languages = new Map(); // detected language -> characters
      this.error = "";
      this.pauseUntil = 0;
      this.failures = 0;
      this.dirty = new Map(); // element -> shallow?
      this.rewrites = new WeakMap(); // text node -> how often the page overwrites it
      this.walks = Promise.resolve();
      this.timers = new Set();
      this.observed = new WeakSet();

      const margins = { rootMargin: "50% 25% 100% 25%", scrollMargin: "50% 25% 100% 25%" };
      this.visibility = new IntersectionObserver((entries) => this.onVisible(entries), margins);
      this.mutations = new MutationObserver((list) => this.onMutations(list));
      this.onScroll = () => this.later("tall", 150, () => this.checkTall());
      this.onFrameLoad = (event) => {
        if (/^i?frame$/.test(event.target.localName || "")) this.frameSeen(event.target);
      };
      this.onOnline = () => this.retry();
    }

    start() {
      this.htmlLang = document.documentElement.getAttribute("lang");
      this.observe(document.documentElement);
      addEventListener("scroll", this.onScroll, { capture: true, passive: true });
      document.addEventListener("load", this.onFrameLoad, true); // the window does not get it
      addEventListener("online", this.onOnline);
      if (this.options.translateTitle) this.queueTitle();
      if (document.body) this.walk(document.body, false);
      this.report();
      this.watch();
    }

    /** Without its extension nobody can ask this script for the original, so put it back right away. */
    watch() {
      this.later("watch", 2000, () => (orphaned() ? stop() : this.watch()));
    }

    stop() {
      this.stopped = true;
      this.visibility.disconnect();
      this.mutations.disconnect();
      removeEventListener("scroll", this.onScroll, { capture: true });
      document.removeEventListener("load", this.onFrameLoad, true);
      removeEventListener("online", this.onOnline);
      for (const timer of this.timers) clearTimeout(timer.id);
      this.timers.clear();
      if (this.langSet && document.documentElement.lang === this.target) {
        if (this.htmlLang === null) document.documentElement.removeAttribute("lang");
        else document.documentElement.setAttribute("lang", this.htmlLang);
      }
    }

    /** Run once after a delay; repeated calls with the same name while waiting are merged. */
    later(name, delay, action) {
      for (const timer of this.timers) if (timer.name === name) return;
      const timer = { name };
      timer.id = setTimeout(() => {
        this.timers.delete(timer);
        if (!this.stopped) action();
      }, delay);
      this.timers.add(timer);
    }

    observe(root) {
      if (this.observed.has(root)) return;
      this.observed.add(root);
      this.mutations.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: this.options.translateAttributes,
        ...(this.options.translateAttributes && { attributeFilter: ATTRIBUTES }),
      });
    }

    frameSeen() {
      this.later("frames", 500, () => notify({ type: "frame-added" }));
    }

    // -------------------------------------------------------------- collecting

    walk(root, shallow) {
      this.walks = this.walks
        .then(() => this.collect(root, shallow))
        .catch((error) => console.warn("Sophia Translator:", error));
    }

    async collect(root, shallow) {
      if (this.stopped || !root.isConnected || root.isContentEditable) return;
      let deadline = performance.now() + SLICE_MS;
      for (const run of findRuns(root, shallow, this)) {
        if (run) this.addRun(run);
        if (performance.now() > deadline) {
          await nextTask();
          if (this.stopped) return;
          deadline = performance.now() + SLICE_MS;
        }
      }
      if (!shallow) this.collectAttributes(root);
    }

    addRun(run) {
      const texts = run.filter((item) => item.node);
      if (!texts.some((item) => LETTER.test(item.text))) return;
      const settled = ({ node }) =>
        records.get(node)?.translated === node.data || this.pending.get(node)?.expected === node.data;
      if (texts.every(settled)) return;

      const { infos, pieces } = buildPieces(run);
      for (const info of infos) {
        info.expected = info.node.data;
        this.pending.set(info.node, info);
      }
      for (const piece of pieces) {
        const node = [...piece.infos][0].node;
        this.schedule({ piece, html: encode(piece), source: this.source, node }, anchorOf(node));
      }
    }

    collectAttributes(scope) {
      if (!this.options.translateAttributes) return;
      const selector = `${ATTRIBUTES.map((name) => `[${name}]`).join()}, ${BUTTON_INPUTS}`;
      if (scope.matches?.(selector)) this.addAttributes(scope);
      for (const element of scope.querySelectorAll(selector)) this.addAttributes(element);
    }

    addAttributes(element) {
      if (element.closest("[translate=no], .notranslate")?.matches(":not(html, body)")) return;
      const names = ATTRIBUTES.filter((name) => element.hasAttribute(name));
      // The value of a named button is sent with the form, so only unnamed ones are safe to change.
      if (element.matches(BUTTON_INPUTS) && !element.name && element.getAttribute("value")) names.push("value");
      for (const name of names) {
        const text = element.getAttribute(name);
        if (!LETTER.test(text)) continue;
        const saved = attributeRecords.get(element) || new Map();
        attributeRecords.set(element, saved);
        const record = saved.get(name);
        if (record && (record.translated === text || record.waiting === text)) continue;
        if (record && this.rewriteCount(record.budget) > MAX_REWRITES) continue;
        saved.set(name, { original: text, waiting: text, budget: record?.budget || {} });
        this.schedule({ element, name, text, html: escapeHtml(clean(text).trim()), source: this.source }, element);
      }
    }

    queueTitle() {
      const node = document.head?.querySelector("title")?.firstChild;
      if (!node || !LETTER.test(node.data) || records.get(node)?.translated === node.data) return;
      if (this.pending.get(node)?.expected === node.data) return;
      const { infos, pieces } = buildPieces([{ node, text: node.data }]);
      for (const info of infos) {
        info.expected = node.data;
        this.pending.set(node, info);
      }
      for (const piece of pieces) this.enqueue({ piece, html: encode(piece), source: this.source, node });
    }

    // -------------------------------------------------------------- lazy loading

    schedule(job, anchor) {
      if (this.options.wholePage || !anchor) return this.enqueue(job);
      const jobs = this.jobs.get(anchor);
      if (jobs) jobs.push(job);
      else this.jobs.set(anchor, [job]);
      this.visibility.observe(anchor);
    }

    onVisible(entries) {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        if (!isIntersecting) continue;
        this.visibility.unobserve(target);
        const jobs = this.jobs.get(target) || [];
        this.jobs.delete(target);
        if (jobs.length > 1 && boundingClientRect.height > innerHeight * 2) {
          for (const job of jobs) this.tall.add(job);
        } else jobs.forEach((job) => this.enqueue(job));
      }
      if (this.tall.size) this.checkTall();
    }

    checkTall() {
      const range = document.createRange();
      for (const job of this.tall) {
        if (this.isStale(job)) {
          this.tall.delete(job);
          this.forget(job);
          continue;
        }
        if (job.node) range.selectNodeContents(job.node);
        const { top, bottom } = (job.node ? range : job.element).getBoundingClientRect();
        if (bottom < -innerHeight / 2 || top > innerHeight * 2) continue;
        this.tall.delete(job);
        this.enqueue(job);
      }
    }

    // -------------------------------------------------------------- requests

    enqueue(job) {
      this.queue.push(job);
      this.later("pump", 30, () => this.pump());
    }

    /** Has the page replaced or removed the text since the job was made? */
    isStale(job) {
      if (job.element) return !job.element.isConnected || job.element.getAttribute(job.name) !== job.text;
      return ![...job.piece.infos].some((info) => info.node.isConnected && this.pending.get(info.node) === info);
    }

    /** Let the text be picked up again in case it returns to the page. */
    forget(job) {
      if (job.element) {
        const saved = attributeRecords.get(job.element);
        if (saved?.get(job.name)?.waiting === job.text) saved.delete(job.name);
        return;
      }
      for (const info of job.piece.infos) {
        if (this.pending.get(info.node) === info) this.pending.delete(info.node);
      }
    }

    pump() {
      this.report();
      if (this.error) return;
      const wait = this.pauseUntil - Date.now();
      if (wait > 0) return this.later("pump", wait + 10, () => this.pump());

      // A request that fails at once puts its jobs back, so stop at the first error.
      while (!this.error && this.queue.length && this.requests < MAX_REQUESTS) {
        const queue = this.queue;
        this.queue = []; // apply() may add follow-up jobs
        const { source } = queue[0];
        const batch = new Map(); // html -> jobs, so that repeated texts are sent once
        const rest = [];
        let size = 0;
        for (const job of queue) {
          if (this.isStale(job)) {
            this.forget(job);
            continue;
          }
          const known = memory.get(this.memoryKey(job));
          if (known) this.apply(job, known);
          else if (batch.has(job.html)) batch.get(job.html).push(job);
          else if (
            job.source !== source || batch.size >= BATCH_ITEMS || (batch.size && size + job.html.length > BATCH_CHARS)
          ) rest.push(job);
          else {
            batch.set(job.html, [job]);
            size += job.html.length;
          }
        }
        this.queue = rest.concat(this.queue);
        if (batch.size) this.send(batch, source);
      }
    }

    memoryKey(job) {
      return `${this.options.provider}\n${job.source}\n${this.target}\n${job.html}`;
    }

    async send(batch, source) {
      this.requests++;
      const items = [...batch.keys()];
      let answer;
      try {
        answer = await api.runtime.sendMessage({ type: "translate", items, source, target: this.target });
      } catch (error) {
        // Put the original back, so that the page is as the new copy of the extension expects it.
        if (orphaned()) return stop();
        answer = { error: "extension", detail: String(error) };
      }
      this.requests--;
      if (this.stopped) return;

      if (answer?.results) {
        this.failures = 0;
        items.forEach((html, i) => {
          for (const job of batch.get(html)) {
            if (answer.results[i].text.trim()) memory.set(this.memoryKey(job), answer.results[i]);
            this.apply(job, answer.results[i]);
          }
        });
        while (memory.size > MEMORY_LIMIT) memory.delete(memory.keys().next().value);
      } else {
        this.queue.unshift(...[...batch.values()].flat());
        this.failures++;
        if (answer?.retryable && this.failures < MAX_ATTEMPTS) {
          const base = answer.error === "rate" ? 4000 : 1000;
          this.pauseUntil = Date.now() + Math.min(60_000, base * 2 ** (this.failures - 1));
        } else {
          this.error = answer?.error || "service";
          this.detail = answer?.detail || "";
          this.failedAt = location.href;
        }
      }
      this.pump();
    }

    retry() {
      this.error = "";
      this.failures = 0;
      this.pauseUntil = 0;
      this.pump();
    }

    // -------------------------------------------------------------- results

    apply(job, { text, language }) {
      const length = job.html.length;
      const base = (code) => String(code).split("-")[0];
      if (language) this.languages.set(language, (this.languages.get(language) || 0) + length);

      // Short or mixed texts are sometimes taken for the wrong language and come back unchanged.
      // Ask again, this time naming the language of the page.
      if (
        job.source === "auto" && text === job.html && language !== this.target && pageLanguage &&
        base(language) !== base(pageLanguage) && base(pageLanguage) !== base(this.target)
      ) {
        return this.enqueue({ ...job, source: pageLanguage });
      }

      // An empty answer would wipe the text off the page.
      const keep = !text.trim() || (this.source === "auto" && (this.never.has(language) || language === this.target));
      if (job.element) return this.applyAttribute(job, keep ? job.text : unescapeHtml(text).trim());

      const { piece, segment } = job;
      if (segment) segment.output = keep ? segment.text : unescapeHtml(text).trim();
      else if (keep) for (const s of segmentsOf(piece)) s.output ??= s.text;
      else if (!fill(piece, text, this.target)) {
        // The markers got lost, so translate the segments one by one.
        for (const s of segmentsOf(piece)) {
          if (s.output === undefined) this.enqueue({ ...job, segment: s, html: escapeHtml(clean(s.text)) });
        }
        return;
      }
      for (const info of piece.infos) if (isComplete(info)) this.write(info);
      this.done++;
    }

    write(info) {
      const { node } = info;
      if (this.pending.get(node) !== info) return; // replaced by a newer job
      this.pending.delete(node);
      if (node.data !== info.expected) return; // changed by the page, onMutations() deals with it
      const original = info.text;
      const translated = render(info);
      records.set(node, { original, translated });
      if (node.data !== translated) {
        node.data = translated;
        for (const reading of info.readings || []) {
          records.set(reading, { original: reading.data, translated: "" });
          reading.data = "";
        }
        this.setPageLang();
      }
    }

    applyAttribute({ element, name, text }, translated) {
      if (element.getAttribute(name) !== text) return;
      const saved = attributeRecords.get(element);
      saved?.set(name, { original: text, translated, budget: saved.get(name)?.budget || {} });
      if (translated !== text) element.setAttribute(name, translated);
      this.done++;
    }

    /** Tell screen readers, fonts and hyphenation which language the page is in now. */
    setPageLang() {
      if (this.langSet) return;
      this.langSet = true;
      document.documentElement.setAttribute("lang", this.target);
    }

    // -------------------------------------------------------------- page changes

    onMutations(list) {
      for (const { type, target, addedNodes, attributeName } of list) {
        if (type === "characterData") {
          if (records.get(target)?.translated !== target.data) this.onTextChanged(target);
        } else if (type === "attributes") {
          this.addAttributes(target);
        } else {
          for (const node of addedNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
              if (node.data.trim()) this.markDirty(node);
            } else if (node.nodeType === Node.ELEMENT_NODE) {
              if (node.localName === "title") this.later("title", 100, () => this.queueTitle());
              else this.markDirty(node);
            }
          }
        }
      }
    }

    /** Clocks, or scripts that keep restoring the original, must not cause endless requests. */
    rewriteCount(budget) {
      const now = Date.now();
      if (!budget.since || now - budget.since > 10_000) Object.assign(budget, { since: now, times: 0 });
      return ++budget.times;
    }

    onTextChanged(node) {
      if (!this.rewrites.has(node)) this.rewrites.set(node, {});
      const budget = this.rewrites.get(node);
      const times = this.rewriteCount(budget);
      if (times <= MAX_REWRITES) return this.markDirty(node);
      // Look at it once more when it has calmed down.
      const ref = new WeakRef(node);
      this.later(budget, 10_000, () => ref.deref() && this.markDirty(ref.deref()));
    }

    markDirty(node) {
      if (this.options.translateTitle && node.parentNode?.localName === "title") {
        this.later("title", 100, () => this.queueTitle());
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) this.dirty.set(node, false);
      this.dirtyParagraphs ||= new Set();
      this.dirtyParagraphs.add(node);
      this.later("dirty", 120, () => this.flushDirty());
    }

    flushDirty() {
      const paragraphs = this.dirtyParagraphs || new Set();
      const added = [...this.dirty.keys()];
      this.dirtyParagraphs = null;
      this.dirty.clear();

      const roots = new Map(); // element -> shallow?
      for (const element of added) {
        if (element.isConnected && !isOffLimits(element)) roots.set(element, false);
      }
      for (const node of paragraphs) {
        if (!node.isConnected || isOffLimits(node)) continue;
        if (node.nodeType === Node.ELEMENT_NODE && flowOf(node) === "block") continue;
        // Translate the whole paragraph again: a changed word may change the sentence.
        let block = node.parentNode;
        while (block?.nodeType === Node.ELEMENT_NODE && block !== document.body && flowOf(block) === "inline") {
          block = block.parentNode;
        }
        if (block && !roots.has(block)) roots.set(block, true);
      }
      for (const [root, shallow] of roots) {
        // Skip what a bigger root covers.
        let covered = false;
        for (let up = root.parentNode; up && !covered; up = up.parentNode) covered = roots.get(up) === false;
        if (!covered) this.walk(root, shallow);
      }
    }

    // -------------------------------------------------------------- state

    report() {
      const state = this.error ? "error" : "translated";
      if (window !== top || this.reported === state) return;
      this.reported = state;
      notify({ type: "page-state", state });
    }

    describe() {
      const [language = ""] = [...this.languages].sort((a, b) => b[1] - a[1])[0] || [];
      return {
        active: true,
        source: this.source,
        target: this.target,
        language,
        done: this.done,
        waiting: this.queue.length > 0 || this.requests > 0,
        paused: this.pauseUntil > Date.now(),
        error: this.error,
        detail: this.detail || "",
      };
    }
  }

  // ---------------------------------------------------------------- restoring

  /** Put the original text back. Text the page has changed in the meantime is left alone. */
  function restore() {
    const scopes = [document.documentElement];
    while (scopes.length) {
      const walker = document.createTreeWalker(scopes.pop(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let node = walker.currentNode; node; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) {
          const record = records.get(node);
          if (record && record.translated === node.data && record.original !== node.data) node.data = record.original;
          records.delete(node);
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        for (const [name, { original, translated }] of attributeRecords.get(node) || []) {
          if (translated !== undefined && node.getAttribute(name) === translated) node.setAttribute(name, original);
        }
        attributeRecords.delete(node);
        if (pinnedOptions.delete(node)) node.removeAttribute("value");
        const shadow = shadowOf(node);
        if (shadow) scopes.push(shadow);
      }
    }
  }

  // ---------------------------------------------------------------- language of the page

  async function detectLanguage() {
    let sample = "";
    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (sample.length < 4000 && walker.nextNode()) {
        const { data, parentNode } = walker.currentNode;
        if (data.trim().length > 2 && !IGNORED.has(parentNode.localName) && !VERBATIM.has(parentNode.localName)) {
          sample += `${records.get(walker.currentNode)?.original ?? data}\n`;
        }
      }
    }
    try {
      const { isReliable, languages } = await api.i18n.detectLanguage(sample);
      if (isReliable && languages[0] && languages[0].language !== "und") {
        const { language } = languages[0];
        // The detector may say "zh" where the page knows whether it is zh-TW.
        const declared = document.documentElement.lang;
        return declared.toLowerCase().startsWith(`${language.toLowerCase()}-`) ? declared : language;
      }
    } catch {
      // Fall through to what the page says about itself.
    }
    return document.documentElement.lang;
  }

  // ---------------------------------------------------------------- commands

  const sameOptions = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  async function start(options, auto) {
    if (auto && stoppedByUser) return;
    stoppedByUser = false;
    if (session) {
      if (sameOptions(session.options, options)) {
        // Automatic starts also come when a frame is added or the user leaves the page: do not repeat a failure then.
        if (session.error && (!auto || session.failedAt !== location.href)) session.retry();
        return;
      }
      stop();
    }
    session = new Session(options);
    session.start();
    pageLanguage = await detectLanguage();
  }

  function stop() {
    if (!session) return;
    session.stop();
    session = null;
    restore();
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message?.type) {
      case "start":
        start(message.options, message.auto);
        break;
      case "stop":
        stop();
        stoppedByUser = true;
        if (window === top) notify({ type: "page-state", state: "original" });
        break;
      case "state":
        sendResponse(session ? session.describe() : { active: false });
        break;
      case "detect":
        detectLanguage().then((language) => sendResponse({ language }));
        return true;
    }
    return false;
  });

  globalThis.translatorPage = true;
})();
