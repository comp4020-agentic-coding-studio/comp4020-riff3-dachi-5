import { approxTokens, buildContext, canRecall, type Message } from "./context";

const FACT_TEXT = "My name is Iris and I live by the harbour.";
const FACT_NEEDLE = "Iris";
const FACT_REPLY = "Got it — I'll keep that in mind.";

const FILLER_LINES = [
  "What's the weather usually like there?",
  "Any good coffee nearby?",
  "Do you have plans this weekend?",
  "What's your favourite season, and why?",
  "Tell me something you're proud of lately.",
  "Read any good books recently?",
];

// Canned assistant acknowledgements for filler/custom messages — cosmetic
// only, never added to `history`, so they never affect eviction accounting.
const ACKS = [
  "Noted.",
  "Ha, fair enough.",
  "Sounds good — go on.",
  "Interesting, tell me more.",
  "Got it.",
  "I hear you.",
];

const windowSelect = document.querySelector<HTMLSelectElement>('[data-testid="window-size-select"]');
const meterFill = document.querySelector<HTMLElement>('[data-testid="token-meter-fill"]');
const meterLabel = document.querySelector<HTMLElement>('[data-testid="token-meter-label"]');
const chatThread = document.querySelector<HTMLElement>('[data-testid="chat-thread"]');
const recallAnswer = document.querySelector<HTMLElement>('[data-testid="recall-answer"]');
const announcement = document.querySelector<HTMLElement>('[data-testid="eviction-announcement"]');
const factButton = document.querySelector<HTMLButtonElement>('[data-testid="quick-add-fact"]');
const fillerButton = document.querySelector<HTMLButtonElement>('[data-testid="quick-add-filler"]');
const askRecallButton = document.querySelector<HTMLButtonElement>('[data-testid="ask-recall"]');
const resetButton = document.querySelector<HTMLButtonElement>('[data-testid="reset-demo"]');
const composerForm = document.querySelector<HTMLFormElement>('[data-testid="composer-form"]');
const composerInput = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]');
const composerPreview = document.querySelector<HTMLElement>('[data-testid="composer-preview"]');

let history: Message[] = [];
let nextId = 1;
let fillerIndex = 0;
let ackIndex = 0;
let previousEvictedIds = new Set<number>();

// One <li> exchange (a user bubble + its assistant reply) per message,
// created once and reused across renders — eviction only ever toggles a
// class on it, so the boundary transition has a stable node to animate.
const exchangeEls = new Map<number, HTMLLIElement>();
const replyFor = new Map<number, string>();

function currentWindowSize(): number {
  return windowSelect ? Number(windowSelect.value) : 80;
}

function nextAck(): string {
  const ack = ACKS[ackIndex % ACKS.length];
  ackIndex++;
  return ack;
}

// Sets the full text immediately (so anything reading textContent, tests
// included, sees the real value right away) and layers a CSS-only
// steps() width reveal on top for the typewriter look — nothing here ever
// mutates textContent incrementally.
function applyTypewriter(el: HTMLElement, text: string): void {
  el.textContent = text;
  el.classList.add("typewriter");
  const len = Math.max(text.length, 1);
  el.style.setProperty("--len", `${len}ch`);
  const duration = Math.min(1400, Math.max(200, text.length * 35));
  el.style.animation = `typewriter-reveal ${duration}ms steps(${len}, end) 1`;
}

function addMessage(text: string, reply: string): void {
  const trimmed = text.trim();
  if (trimmed === "") return;
  const id = nextId++;
  history = [...history, { id, text: trimmed, tokens: approxTokens(trimmed) }];
  replyFor.set(id, reply);
  render();
}

function srLabel(text: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "sr-only";
  span.textContent = text;
  return span;
}

function makeExchangeEl(message: Message): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "exchange msg-enter";
  li.dataset.mid = String(message.id);

  const userRow = document.createElement("div");
  userRow.className = "row user";
  const userBubble = document.createElement("p");
  userBubble.className = "bubble user";
  userBubble.append(srLabel("You: "), document.createTextNode(message.text));
  const userAvatar = document.createElement("span");
  userAvatar.className = "avatar user";
  userAvatar.setAttribute("aria-hidden", "true");
  userAvatar.textContent = "Y";
  userRow.append(userBubble, userAvatar);

  const aiRow = document.createElement("div");
  aiRow.className = "row assistant";
  const aiAvatar = document.createElement("span");
  aiAvatar.className = "avatar assistant";
  aiAvatar.setAttribute("aria-hidden", "true");
  aiAvatar.textContent = "✦";
  const aiBubble = document.createElement("p");
  aiBubble.className = "bubble assistant";
  const aiText = document.createElement("span");
  applyTypewriter(aiText, replyFor.get(message.id) ?? "");
  aiBubble.append(srLabel("Assistant: "), aiText);
  aiRow.append(aiAvatar, aiBubble);

  li.append(userRow, aiRow);
  return li;
}

function recallState(): { text: string; state: "unknown" | "known" | "forgotten" } {
  const { visible } = buildContext(history, currentWindowSize());
  const needle = FACT_NEEDLE.toLowerCase();
  const factEverStated = history.some((m) => m.text.toLowerCase().includes(needle));
  if (!factEverStated) {
    return { text: "Nothing yet — try “Tell it your name” below.", state: "unknown" };
  }
  if (canRecall(visible, FACT_NEEDLE)) {
    return { text: "Iris. (Still inside the context window.)", state: "known" };
  }
  return {
    text: "I don't know — that fact is outside the current context window, so it's been forgotten.",
    state: "forgotten",
  };
}

// `force` replays the typewriter even if the text is unchanged from last
// time — used for the "ask" button and reset, so clicking always looks
// like the assistant is answering, not silently doing nothing.
function paintRecall(force: boolean): void {
  if (!recallAnswer) return;
  const { text: newText, state } = recallState();
  recallAnswer.classList.toggle("is-known", state === "known");
  recallAnswer.classList.toggle("is-forgotten", state === "forgotten");
  if (!force && recallAnswer.dataset.lastText === newText) return;
  recallAnswer.dataset.lastText = newText;
  recallAnswer.replaceChildren();
  const span = document.createElement("span");
  applyTypewriter(span, newText);
  recallAnswer.append(span);
}

function render(forceRecall = false): void {
  const windowSize = currentWindowSize();
  const { evicted, usedTokens } = buildContext(history, windowSize);
  const evictedIds = new Set(evicted.map((m) => m.id));

  for (const message of history) {
    let li = exchangeEls.get(message.id);
    if (!li) {
      li = makeExchangeEl(message);
      exchangeEls.set(message.id, li);
    }
    chatThread?.append(li);

    const wasEvicted = previousEvictedIds.has(message.id);
    const isEvicted = evictedIds.has(message.id);
    if (isEvicted && !wasEvicted) {
      li.classList.remove("restoring");
      li.classList.add("evicting", "is-evicted");
      window.setTimeout(() => li?.classList.remove("evicting"), 500);
    } else if (!isEvicted && wasEvicted) {
      li.classList.remove("evicting", "is-evicted");
      li.classList.add("restoring");
      window.setTimeout(() => li?.classList.remove("restoring"), 400);
    }
  }

  if (meterFill) {
    const percent = Math.min(100, (usedTokens / windowSize) * 100);
    meterFill.style.width = `${percent}%`;
    meterFill.classList.toggle("is-warn", percent >= 70 && percent < 95);
    meterFill.classList.toggle("is-full", percent >= 95);
  }
  if (meterLabel) {
    meterLabel.textContent = `${usedTokens} / ${windowSize} tokens used`;
  }

  paintRecall(forceRecall);

  const newlyEvicted = evicted.filter((m) => !previousEvictedIds.has(m.id));
  const newlyRestored = [...previousEvictedIds].filter((id) => !evictedIds.has(id));
  if (announcement) {
    if (newlyEvicted.length > 0) {
      announcement.textContent =
        newlyEvicted.length === 1
          ? "One message just fell out of the context window."
          : `${newlyEvicted.length} messages just fell out of the context window.`;
    } else if (newlyRestored.length > 0) {
      announcement.textContent =
        newlyRestored.length === 1
          ? "One message became visible again."
          : `${newlyRestored.length} messages became visible again.`;
    }
  }
  previousEvictedIds = evictedIds;
}

factButton?.addEventListener("click", () => {
  addMessage(FACT_TEXT, FACT_REPLY);
});

fillerButton?.addEventListener("click", () => {
  const line = FILLER_LINES[fillerIndex % FILLER_LINES.length];
  fillerIndex++;
  addMessage(line, nextAck());
});

askRecallButton?.addEventListener("click", () => {
  paintRecall(true);
});

resetButton?.addEventListener("click", () => {
  history = [];
  nextId = 1;
  fillerIndex = 0;
  ackIndex = 0;
  replyFor.clear();
  exchangeEls.clear();
  previousEvictedIds = new Set();
  if (chatThread) chatThread.replaceChildren();
  if (announcement) announcement.textContent = "";
  if (composerInput) composerInput.value = "";
  if (composerPreview) composerPreview.textContent = "≈ 0 tokens";
  render(true);
});

composerForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!composerInput) return;
  addMessage(composerInput.value, nextAck());
  composerInput.value = "";
  if (composerPreview) composerPreview.textContent = "≈ 0 tokens";
});

composerInput?.addEventListener("input", () => {
  if (composerPreview) {
    composerPreview.textContent = `≈ ${approxTokens(composerInput.value)} tokens`;
  }
});

windowSelect?.addEventListener("change", () => render());

render();
