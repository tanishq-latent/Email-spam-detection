"use strict";

/* ==========================================================================
   Configuration
   ========================================================================== */

const API_BASE_URL = window.location.origin;

const PREDICT_PATH        = "/predict";
const HEALTH_PATH         = "/openapi.json";   // served by FastAPI by default
const REQUEST_TIMEOUT_MS  = 15_000;
const HEALTH_TIMEOUT_MS   = 4_000;
const HEALTH_INTERVAL_MS  = 30_000;
const SLOW_HINT_AFTER_MS  = 4_000;
const REVEAL_DURATION_MS  = 250;               // meter + count-up
const HISTORY_LIMIT       = 25;
const HISTORY_STORAGE_KEY = "sieve:history:v1";

const SAMPLES = {
  scam: `Subject: Congratulations, you have been selected!

Dear Customer,

You have been chosen as the WINNER of our monthly prize draw. You will receive a $1,000 gift card and a FREE iPhone. To claim your reward, reply with your full name, address and phone number, or call 0800 555 0199 within 24 hours.

This offer expires TODAY. Txt STOP to opt out.`,

  phishing: `Subject: Action required: unusual sign-in activity

We detected an unusual sign-in attempt on your account from a new device. For your security, your account has been temporarily limited.

Please verify your identity within 12 hours to avoid permanent suspension:
http://secure-account-verify.co/login

If you do not complete verification, you will lose access to your account and all stored data.

Account Security Team`,

  meeting: `Subject: Moving Thursday's design review to 3pm

Hi Priya,

Would it work to push Thursday's design review to 3pm? The research team needs the morning slot for interviews. I've kept the same room and added the two open questions about onboarding to the agenda doc.

Let me know if that clashes with anything and I'll find another time.

Thanks,
Daniel`,

  invoice: `Subject: Invoice INV-2041 for October

Hi Sam,

Please find attached invoice INV-2041 for the October retainer, covering the analytics dashboard work and the two additional review sessions. Payment is due within 30 days to the account on file.

Let me know if you need a PO number added or anything changed.

Best regards,
Meera Shah
Northwind Studio`,
};

const ERRORS = {
  unknownWords: {
    eyebrow: "400 / Unrecognised text",
    title: "The model doesn't recognise any of these words.",
    body: "None of the words in this email are in the model's vocabulary, so there is nothing to score. Try pasting the full message in English, including the subject line.",
    retry: false,
  },
  offline: {
    eyebrow: "API offline",
    title: "Can't reach the spam detection API.",
    body: `Nothing is responding at ${API_BASE_URL}. Start the server from the folder that holds the model files, then try again.`,
    code: `uvicorn main:app --port ${window.location.port || 8000}`,
    retry: true,
  },
  cors: {
    eyebrow: "Request blocked",
    title: "The API is running, but the browser blocked the request.",
    body: "The server needs to allow cross-origin requests from this page. Add FastAPI's CORS middleware, restart the server and try again.",
    code: `from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)`,
    retry: true,
  },
  timeout: {
    eyebrow: "Timed out",
    title: `No response after ${REQUEST_TIMEOUT_MS / 1000} seconds.`,
    body: "The server may be busy or still loading the model. Your email hasn't changed, so you can try again in a moment.",
    retry: true,
  },
  invalid: {
    eyebrow: "Unexpected response",
    title: "The API's response couldn't be read.",
    body: "Expected a label and a spam probability. Check that the server is running the current version of the API.",
    retry: true,
  },
  validation: {
    eyebrow: "422 / Invalid request",
    title: "The API rejected the request format.",
    body: "The server expected a JSON body with a single text field. Check that the API hasn't changed.",
    retry: true,
  },
  server: (status) => ({
    eyebrow: `Error / ${status}`,
    title: "The API returned an unexpected error.",
    body: "Something went wrong on the server. Check its logs, then try again.",
    retry: true,
  }),
};

const STATUS_LABELS = {
  checking: "Checking API",
  online:   "API online",
  offline:  "API offline",
  cors:     "API blocked",
};


/* ==========================================================================
   DOM and state
   ========================================================================== */

const $ = (id) => document.getElementById(id);

const dom = {
  composer:       $("composer"),
  input:          $("emailInput"),
  wordCount:      $("wordCount"),
  clearBtn:       $("clearBtn"),
  analyzeBtn:     $("analyzeBtn"),
  analyzeLabel:   $("analyzeLabel"),
  shortcutMod:    $("shortcutMod"),
  chips:          document.querySelectorAll("[data-sample]"),

  result:         $("result"),
  views:          document.querySelectorAll("[data-view]"),
  slowHint:       $("slowHint"),
  staleNote:      $("staleNote"),
  verdictLabel:   $("verdictLabel"),
  probNumber:     $("probNumber"),
  meter:          $("meter"),
  meterFill:      $("meterFill"),
  explanation:    $("explanation"),
  metaLabel:      $("metaLabel"),
  metaRaw:        $("metaRaw"),
  metaWords:      $("metaWords"),
  metaTime:       $("metaTime"),
  errorEyebrow:   $("errorEyebrow"),
  errorTitle:     $("errorTitle"),
  errorBody:      $("errorBody"),
  errorDetail:    $("errorDetail"),
  errorCode:      $("errorCode"),
  retryBtn:       $("retryBtn"),

  status:         $("apiStatus"),
  statusLabel:    $("apiStatusLabel"),

  historyList:    $("historyList"),
  historyEmpty:   $("historyEmpty"),
  historyCount:   $("historyCount"),
  clearHistory:   $("clearHistoryBtn"),

  announcer:      $("announcer"),
  endpointLabel:  $("endpointLabel"),
};

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const numberFormat  = new Intl.NumberFormat();
const timeFormat    = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

const state = {
  apiStatus: "checking",
  healthCheck: null,     // in-flight health promise
  pending: null,         // in-flight prediction
  current: null,         // entry shown in the result panel
  activeId: null,        // highlighted history entry
  history: loadHistory(),
  countFrame: 0,
};


/* ==========================================================================
   Helpers
   ========================================================================== */

function countWords(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function pluralize(n, word) {
  return `${numberFormat.format(n)} ${word}${n === 1 ? "" : "s"}`;
}

function isApplePlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent;
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function announce(message) {
  dom.announcer.textContent = "";
  // A fresh text node in the next frame makes screen readers re-announce.
  requestAnimationFrame(() => { dom.announcer.textContent = message; });
}

function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

async function readJson(response) {
  try { return await response.json(); }
  catch { return null; }
}

function relativeTime(timestamp) {
  const seconds = Math.round((Date.now() - timestamp) / 1000);
  if (seconds < 45) return "Just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return timeFormat.format(timestamp);
}

function snippetOf(text) {
  return text.replace(/^\s*subject:\s*/i, "").replace(/\s+/g, " ").trim();
}

function explain(probability, isSpam) {
  if (isSpam) {
    if (probability >= 0.9) return "Strong spam signals. Don't click links, open attachments or reply with personal details.";
    if (probability >= 0.7) return "Likely spam. The wording closely matches messages the model has learned to flag.";
    return "Leans spam, but it's close to the threshold. Check who sent it before you act on it.";
  }
  if (probability <= 0.1) return "Very likely legitimate. Nothing in the wording resembles typical spam.";
  if (probability <= 0.3) return "Probably legitimate. The model sees little resemblance to typical spam.";
  return "Leans legitimate, but it's close to the threshold. Verify anything that asks for money or credentials.";
}

function parsePrediction(data) {
  if (!data || typeof data.label !== "string") return null;
  const raw = Number(data.Spam_probability);
  if (!Number.isFinite(raw)) return null;
  return {
    label: data.label,
    probability: Math.min(1, Math.max(0, raw)),
    isSpam: data.label.trim().toLowerCase() === "spam",
  };
}


/* ==========================================================================
   Composer
   ========================================================================== */

function syncComposer() {
  const text = dom.input.value;
  dom.wordCount.textContent = pluralize(countWords(text), "word");
  dom.analyzeBtn.disabled = text.trim() === "" || Boolean(state.pending);
  dom.clearBtn.disabled = text === "";
  autosize();
  updateStale();
}

function autosize() {
  const el = dom.input;
  const scrollY = window.scrollY;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
  window.scrollTo(window.scrollX, scrollY);   // avoid page jumps while typing
}

function setBusy(busy) {
  dom.analyzeBtn.setAttribute("aria-busy", String(busy));
  dom.analyzeLabel.textContent = busy ? "Analyzing" : "Analyze";
  dom.chips.forEach((chip) => { chip.disabled = busy; });
  dom.result.setAttribute("aria-busy", String(busy));
  syncComposer();
}

function loadSample(key) {
  const text = SAMPLES[key];
  if (!text || state.pending) return;
  dom.input.value = text;
  syncComposer();
  dom.input.scrollTop = 0;
  analyze();
}

function clearComposer() {
  if (state.pending) {
    state.pending.cancelled = true;
    state.pending.controller.abort();
  }
  dom.input.value = "";
  state.current = null;
  state.activeId = null;
  syncComposer();
  showView("idle");
  renderHistory();
  dom.input.focus();
}

function updateStale() {
  const stale = Boolean(
    state.current &&
    dom.result.dataset.state === "success" &&
    dom.input.value.trim() !== state.current.text
  );
  dom.staleNote.hidden = !stale;
  dom.result.classList.toggle("is-stale", stale);
}


/* ==========================================================================
   Result panel
   ========================================================================== */

function showView(name) {
  dom.views.forEach((view) => { view.hidden = view.dataset.view !== name; });
  dom.result.dataset.state = name;
  if (name !== "success") delete dom.result.dataset.verdict;
}

function renderResult(entry, { animate = true } = {}) {
  state.current = entry;

  const percent = Math.round(entry.probability * 100);
  const verdict = entry.isSpam ? "Spam" : "Not spam";
  const explanation = explain(entry.probability, entry.isSpam);

  dom.result.dataset.verdict = entry.isSpam ? "spam" : "ham";
  dom.verdictLabel.textContent = verdict;
  dom.explanation.textContent = explanation;
  dom.metaLabel.textContent = entry.label;
  dom.metaRaw.textContent = entry.probability.toFixed(2);
  dom.metaWords.textContent = numberFormat.format(entry.words);
  dom.metaTime.textContent = Number.isFinite(entry.ms) ? `${numberFormat.format(entry.ms)} ms` : "—";
  dom.meter.setAttribute("aria-valuenow", String(percent));
  dom.meter.setAttribute("aria-valuetext", `${percent}% spam probability`);

  showView("success");
  updateStale();

  const shouldAnimate = animate && !reducedMotion.matches;
  setMeter(entry.probability, shouldAnimate);
  countUp(percent, shouldAnimate);

  announce(`${verdict}. ${percent}% spam probability. ${explanation}`);
}

function setMeter(probability, animate) {
  const fill = dom.meterFill;
  fill.style.transition = "none";
  fill.style.transform = animate ? "scaleX(0)" : `scaleX(${probability})`;
  void fill.offsetWidth;                       // commit the start position
  fill.style.transition = "";
  if (animate) fill.style.transform = `scaleX(${probability})`;
}

function countUp(target, animate) {
  cancelAnimationFrame(state.countFrame);
  if (!animate) {
    dom.probNumber.textContent = String(target);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / REVEAL_DURATION_MS);
    const eased = 1 - Math.pow(1 - t, 3);
    dom.probNumber.textContent = String(Math.round(target * eased));
    if (t < 1) state.countFrame = requestAnimationFrame(step);
  };
  dom.probNumber.textContent = "0";
  state.countFrame = requestAnimationFrame(step);
}

function showError(error, detail) {
  state.current = null;
  dom.errorEyebrow.textContent = error.eyebrow;
  dom.errorTitle.textContent = error.title;
  dom.errorBody.textContent = error.body;

  dom.errorDetail.hidden = !detail;
  dom.errorDetail.textContent = detail ? `Server message: “${detail}”` : "";

  dom.errorCode.hidden = !error.code;
  dom.errorCode.firstElementChild.textContent = error.code || "";

  dom.retryBtn.hidden = !error.retry;
  showView("error");
  announce(`${error.title} ${error.body}`);
}


/* ==========================================================================
   API
   ========================================================================== */

function setApiStatus(status, latency) {
  state.apiStatus = status;
  dom.status.dataset.state = status;
  dom.statusLabel.textContent = STATUS_LABELS[status];

  const parts = [API_BASE_URL];
  if (status === "online" && Number.isFinite(latency)) parts.push(`${latency} ms`);
  if (status === "cors") parts.push("reachable, but CORS is not enabled");
  parts.push("Click to re-check");
  dom.status.title = parts.join(" · ");
  dom.status.setAttribute("aria-label", `${STATUS_LABELS[status]}. Re-check API status`);
}

function checkHealth() {
  if (state.healthCheck) return state.healthCheck;

  state.healthCheck = (async () => {
    const url = `${API_BASE_URL}${HEALTH_PATH}`;
    const started = performance.now();
    try {
      // Any HTTP response means the server is up.
      await fetchWithTimeout(url, { cache: "no-store" }, HEALTH_TIMEOUT_MS);
      setApiStatus("online", Math.round(performance.now() - started));
    } catch {
      // Distinguish "down" from "up but blocked by CORS": an opaque
      // no-cors request still succeeds when the server is reachable.
      try {
        await fetchWithTimeout(url, { mode: "no-cors", cache: "no-store" }, HEALTH_TIMEOUT_MS);
        setApiStatus("cors");
      } catch {
        setApiStatus("offline");
      }
    }
    return state.apiStatus;
  })().finally(() => { state.healthCheck = null; });

  return state.healthCheck;
}

async function analyze() {
  const text = dom.input.value.trim();
  if (!text || state.pending) return;

  const pending = { controller: new AbortController(), timedOut: false, cancelled: false };
  pending.timer = setTimeout(() => { pending.timedOut = true; pending.controller.abort(); }, REQUEST_TIMEOUT_MS);
  pending.slowTimer = setTimeout(() => { dom.slowHint.hidden = false; }, SLOW_HINT_AFTER_MS);
  state.pending = pending;

  dom.slowHint.hidden = true;
  setBusy(true);
  showView("loading");
  announce("Analyzing email");

  const started = performance.now();

  try {
    const response = await fetch(`${API_BASE_URL}${PREDICT_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ text }),
      signal: pending.controller.signal,
    });
    const data = await readJson(response);
    const ms = Math.round(performance.now() - started);
    if (pending.cancelled) return;

    setApiStatus("online", ms);

    if (response.ok) {
      const prediction = parsePrediction(data);
      if (!prediction) { showError(ERRORS.invalid); return; }

      const entry = {
        id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        text,
        words: countWords(text),
        ms,
        at: Date.now(),
        ...prediction,
      };
      addToHistory(entry);
      renderResult(entry);
    } else if (response.status === 400) {
      showError(ERRORS.unknownWords, typeof data?.detail === "string" ? data.detail : null);
    } else if (response.status === 422) {
      showError(ERRORS.validation);
    } else {
      showError(ERRORS.server(response.status), typeof data?.detail === "string" ? data.detail : null);
    }
  } catch {
    if (pending.cancelled) return;
    if (pending.timedOut) { showError(ERRORS.timeout); return; }

    const status = await checkHealth();
    showError(status === "cors" ? ERRORS.cors : ERRORS.offline);
  } finally {
    clearTimeout(pending.timer);
    clearTimeout(pending.slowTimer);
    if (state.pending === pending) state.pending = null;
    setBusy(false);
  }
}


/* ==========================================================================
   History
   ========================================================================== */

function loadHistory() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(HISTORY_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  try { sessionStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(state.history)); }
  catch { /* storage unavailable — history stays in memory */ }
}

function addToHistory(entry) {
  // Re-checking the same text replaces the earlier entry instead of duplicating it.
  state.history = [entry, ...state.history.filter((item) => item.text !== entry.text)].slice(0, HISTORY_LIMIT);
  state.activeId = entry.id;
  saveHistory();
  renderHistory();
}

function renderHistory() {
  const { history } = state;
  const count = history.length;

  dom.historyCount.textContent = String(count);
  dom.historyCount.setAttribute("aria-label", pluralize(count, "check"));
  dom.historyEmpty.hidden = count > 0;
  dom.historyList.hidden = count === 0;
  dom.clearHistory.disabled = count === 0;

  const items = history.map((entry) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-item";
    button.dataset.id = entry.id;
    button.dataset.verdict = entry.isSpam ? "spam" : "ham";
    if (entry.id === state.activeId) button.setAttribute("aria-current", "true");

    const top = document.createElement("span");
    top.className = "history-item__top";

    const verdict = document.createElement("span");
    verdict.className = "history-item__verdict";
    const dot = document.createElement("span");
    dot.className = "history-item__dot";
    dot.setAttribute("aria-hidden", "true");
    verdict.append(dot, entry.isSpam ? "Spam" : "Not spam");

    const prob = document.createElement("span");
    prob.className = "history-item__prob";
    prob.textContent = `${Math.round(entry.probability * 100)}%`;

    const snippet = document.createElement("span");
    snippet.className = "history-item__snippet";
    snippet.textContent = snippetOf(entry.text);

    const time = document.createElement("time");
    time.className = "history-item__time";
    time.dateTime = new Date(entry.at).toISOString();
    time.dataset.at = String(entry.at);
    time.textContent = relativeTime(entry.at);

    top.append(verdict, prob);
    button.append(top, snippet, time);
    li.append(button);
    return li;
  });

  dom.historyList.replaceChildren(...items);
}

function refreshRelativeTimes() {
  dom.historyList.querySelectorAll("time[data-at]").forEach((el) => {
    el.textContent = relativeTime(Number(el.dataset.at));
  });
}

function openHistoryEntry(id) {
  const entry = state.history.find((item) => item.id === id);
  if (!entry || state.pending) return;

  dom.input.value = entry.text;
  state.activeId = entry.id;
  state.current = entry;
  syncComposer();
  dom.input.scrollTop = 0;
  renderResult(entry);
  renderHistory();

  // On stacked layouts the editor may be off-screen.
  const rect = dom.composer.getBoundingClientRect();
  if (rect.top < 0 || rect.top > window.innerHeight * 0.6) {
    dom.composer.scrollIntoView({ behavior: reducedMotion.matches ? "auto" : "smooth", block: "start" });
  }
  dom.historyList.querySelector(`[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

function clearHistory() {
  state.history = [];
  state.activeId = null;
  saveHistory();
  renderHistory();
  announce("History cleared");
}


/* ==========================================================================
   Events
   ========================================================================== */

function bindEvents() {
  dom.input.addEventListener("input", syncComposer);

  dom.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    analyze();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      analyze();
    }
  });

  dom.chips.forEach((chip) => {
    chip.addEventListener("click", () => loadSample(chip.dataset.sample));
  });

  dom.clearBtn.addEventListener("click", clearComposer);

  dom.result.addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "retry" || action === "analyze") analyze();
    if (action === "edit") dom.input.focus();
  });

  dom.status.addEventListener("click", () => {
    setApiStatus("checking");
    checkHealth();
  });

  dom.historyList.addEventListener("click", (event) => {
    const item = event.target.closest(".history-item");
    if (item) openHistoryEntry(item.dataset.id);
  });

  dom.clearHistory.addEventListener("click", clearHistory);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) checkHealth();
  });
  window.addEventListener("online", checkHealth);
  window.addEventListener("offline", () => setApiStatus("offline"));
  window.addEventListener("resize", autosize, { passive: true });
}


/* ==========================================================================
   Init
   ========================================================================== */

function init() {
  dom.endpointLabel.textContent = `POST ${API_BASE_URL}${PREDICT_PATH}`;

  if (isApplePlatform()) {
    dom.shortcutMod.textContent = "⌘";
    dom.shortcutMod.title = "Command";
  }

  bindEvents();
  syncComposer();
  renderHistory();
  showView("idle");

  checkHealth();
  setInterval(() => { if (!document.hidden) checkHealth(); }, HEALTH_INTERVAL_MS);
  setInterval(refreshRelativeTimes, 30_000);
}

init();
