/* Hearts demo — UI controller.
   Drives: deal -> pass phase (human picks 3, bots auto) -> trick play ->
   hand summary -> next hand (pass direction rotates) -> match end at 100+.
   Engine + bots come from engine.js / bots.js (globals). */

const SUIT_SYM = ["♣", "♦", "♥", "♠"];
const SUIT_NAME = ["clubs", "diamonds", "hearts", "spades"];
const SUIT_COLOR = ["black", "red", "red", "black"];
const RANK_STR = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const SEAT_NAME = ["You", "West", "North", "East"];

/* test hooks: ?autotest=full&fast  (fast = scaled-down delays) */
const QS = new URLSearchParams(location.search);
const FAST = QS.has("fast");
const AUTOTEST = QS.get("autotest");
const PASS_INFO = [
  { dir: "LEFT", to: "West", arrow: "←", phrase: "to your left (West)" },
  { dir: "RIGHT", to: "East", arrow: "→", phrase: "to your right (East)" },
  { dir: "ACROSS", to: "North", arrow: "↑", phrase: "across (North)" },
  { dir: "KEEP", to: null, arrow: "", phrase: "" },
];

const G = {
  scores: [0, 0, 0, 0],
  handNum: 0,
  game: null,
  phase: "idle", // pass | play | bot | anim | trickPause | handEnd | matchEnd
  passDir: 0,
  dealHands: null,     // original dealt hands (pre-exchange)
  passPicks: [null, null, null, null],
  playedCards: [],     // card ids played this hand, in order
  playHistory: [],     // [{seat, card}] played this hand, in order (local-bot features)
  startHands: null,    // post-pass deal (13x4)
  gen: 0,              // hand generation; stale async bot replies are dropped
  selPass: [],         // human pass selection (card ids, max 3)
  selPlay: null,       // human play selection (card id or null)
  lastTrick: null,     // completed trick shown during the pause animation
  captured: [0, 0, 0, 0],
  bots: [null, null, null, null],
  timers: [],
};

window.addEventListener("error", e => console.error("HEARTS ERROR:", e.message));
window.onModelDown = (why) =>
  setStatus("Model failed to load (" + why + ") — bots fell back to heuristic.", true);

/* ---------- helpers ---------- */

function $(id) { return document.getElementById(id); }

function schedule(fn, ms) {
  G.timers.push(setTimeout(fn, FAST ? Math.max(1, Math.round(ms * 0.06)) : ms));
}
function clearTimers() { G.timers.forEach(clearTimeout); G.timers = []; }

function cardName(cid) {
  const s = SUIT52[cid], r = RANK52[cid];
  if (cid === QS_ID) return "Queen of Spades";
  if (cid === JD_ID) return "Jack of Diamonds";
  return RANK_STR[r] + SUIT_SYM[s];
}

function signed(n) { return n > 0 ? "+" + n : String(n); }

function cardEl(cid, cls) {
  const s = SUIT52[cid], r = RANK52[cid];
  const el = document.createElement("div");
  el.className = "card " + SUIT_COLOR[s] + (cls ? " " + cls : "");
  const sym = SUIT_SYM[s], rs = RANK_STR[r];
  el.innerHTML =
    '<div class="cr tl"><b>' + rs + "</b><i>" + sym + "</i></div>" +
    '<div class="pip">' + sym + "</div>" +
    '<div class="cr br"><b>' + rs + "</b><i>" + sym + "</i></div>";
  el.dataset.cid = cid;
  return el;
}

function setStatus(msg, flash) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("flash", !!flash);
}

function show(id) { $(id).classList.remove("hidden"); }
function hide(id) { $(id).classList.add("hidden"); }
function hideAllModals() { ["modal-hand", "modal-match", "modal-rules"].forEach(hide); }

/* ---------- match / hand lifecycle ---------- */

function newMatch() {
  clearTimers();
  hideAllModals();
  G.scores = [0, 0, 0, 0];
  G.handNum = 0;
  const kind = $("bot-kind").value;
  const mk = k => {
    if (k.startsWith("local:")) {
      const spec = LOCAL_BOTS[k.slice(6)] || LOCAL_BOTS.mlp4m;
      return makeLocalBot(spec);
    }
    return makeBot(k, Math.random);
  };
  G.bots = kind === "mixed"
    ? [null, mk("heuristic"), mk("random"), mk("heuristic")]
    : [null, mk(kind), mk(kind), mk(kind)];
  startHand();
}

function startHand() {
  clearTimers();
  G.gen++;                    // invalidate any in-flight async bot replies
  G.playedCards = [];
  G.playHistory = [];
  G.passDir = G.handNum % 4; // LEFT -> RIGHT -> ACROSS -> KEEP cycle
  G.dealHands = dealHands(Math.random);
  G.captured = [0, 0, 0, 0];
  G.lastTrick = null;
  G.selPass = [];
  G.selPlay = null;
  G.game = null;
  G.passPicks = [null, null, null, null];

  if (G.passDir === PASS_KEEP) {
    beginPlay(G.dealHands);
    return;
  }
  G.phase = "pass";
  for (let p = 1; p < 4; p++) {
    // pass may be sync (heuristic/random) or async (local ONNX model);
    // normalize and land the picks in G.passPicks while the human thinks.
    Promise.resolve(G.bots[p].pass(G.dealHands[p], G.passDir, p)).then((picks) => {
      if (Array.isArray(picks) && picks.length === 3) G.passPicks[p] = picks;
    }).catch(() => { G.passPicks[p] = heuristicPass(G.dealHands[p]); });
  }
  renderAll();
  setStatus("Hand " + (G.handNum + 1) + " — pass 3 cards " + PASS_INFO[G.passDir].phrase + ".");
}

function confirmPass() {
  if (G.phase !== "pass" || G.selPass.length !== 3) return;
  G.passPicks[0] = G.selPass.slice();
  G.selPass = [];
  // async bot passes may not have landed if the human confirmed instantly
  for (let p = 1; p < 4; p++) {
    if (!Array.isArray(G.passPicks[p]) || G.passPicks[p].length !== 3) {
      G.passPicks[p] = heuristicPass(G.dealHands[p]);
    }
  }
  const newHands = exchangeHands(G.dealHands, G.passDir, G.passPicks);
  beginPlay(newHands);
}

function beginPlay(hands) {
  G.game = new HeartsGame();
  G.game.startFromHands(hands);
  G.startHands = hands.map(h => h.slice()); // full post-pass deal (13x4)
  // the forced lowest-club lead is part of play history (Python hist too)
  G.playHistory.push({ seat: G.game.table[0].player, card: G.game.table[0].card });
  G.phase = "play";
  renderAll();
  const lead = G.game.table[0];
  const who = lead.player === 0 ? "You" : SEAT_NAME[lead.player];
  setStatus(who + " lead" + (lead.player === 0 ? "" : "s") + " with the " + cardName(lead.card) + " (lowest club).");
  nextTurn();
}

function nextTurn() {
  if (G.game.done) { endHand(); return; }
  const p = G.game.active;
  if (p === 0) {
    G.phase = "play";
    G.selPlay = null;
    renderAll();
    setStatus("Your turn — tap a card, tap again to play.");
  } else {
    G.phase = "bot";
    renderAll();
    const gen = G.gen;
    schedule(() => {
      if (G.phase !== "bot") return;
      Promise.resolve(G.bots[p].chooseAction(G.game, p, G)).then(action => {
        /* server bots resolve asynchronously — the match may have moved on */
        if (gen !== G.gen || G.phase !== "bot") return;
        applyPlay(action, p);
      });
    }, 240 + Math.random() * 180); /* quick bot "reaction", not instant */
  }
}

function applyPlay(action, p) {
  G.playedCards.push(action);
  G.playHistory.push({ seat: p, card: action });
  const info = G.game.step(action);
  if (info.trick) {
    G.lastTrick = info.trick;
    G.phase = "trickPause";
    renderAll();
    if (info.heartsBroken) setStatus("Hearts are broken!", true);
    schedule(() => collectTrick(info), 520);
  } else {
    G.phase = "anim";
    renderAll();
    if (info.heartsBroken) setStatus("Hearts are broken!", true);
    schedule(() => nextTurn(), 170);
  }
}

function collectTrick(info) {
  const w = info.trickWinner;
  const trickEl = $("trick");
  const wonCard = trickEl.querySelector('.trick-slot[data-seat="' + w + '"] .trick-card');
  if (wonCard) wonCard.classList.add("won");

  if (info.trickPenalty > 0) {
    const big = info.trickPenalty >= 13;
    setStatus((w === 0 ? "You take the trick " : SEAT_NAME[w] + " takes the trick ") +
      "(" + signed(info.trickPenalty) + ")", big);
  } else if (info.trickPenalty < 0) {
    setStatus(SEAT_NAME[w] + (w === 0 ? " take" : " takes") + " the Jack of Diamonds (" +
      signed(info.trickPenalty) + ")!", true);
  } else {
    setStatus(w === 0 ? "You win the trick." : SEAT_NAME[w] + " wins the trick.");
  }

  schedule(() => {
    trickEl.classList.add("collecting");
    const fly = { 0: "translateY(70px)", 2: "translateY(-70px)", 1: "translateX(-80px)", 3: "translateX(80px)" }[w];
    trickEl.querySelectorAll(".trick-card").forEach(c => { c.style.transform = fly; });
    G.captured[w]++;
    schedule(() => {
      G.lastTrick = null;
      trickEl.classList.remove("collecting");
      if (G.game.done) endHand();
      else nextTurn();
    }, 240);
  }, 240);
}

function endHand() {
  G.phase = "handEnd";
  const final = G.game.finalPenalties();
  const moon = [];
  for (let p = 0; p < 4; p++) moon.push(G.game.colHearts[p] === 13 && G.game.colQueen[p]);
  for (let p = 0; p < 4; p++) G.scores[p] += final[p];
  renderAll();

  if (Math.max.apply(null, G.scores) >= 100) { showMatchModal(final, moon); return; }
  showHandModal(final, moon);
}

/* ---------- modals ---------- */

function summaryRows(handPts) {
  let rows = "<tr><th>Seat</th><th class='num'>This hand</th><th class='num'>Total</th></tr>";
  for (let p = 0; p < 4; p++) {
    rows += "<tr><td>" + SEAT_NAME[p] + "</td><td class='num'>" + signed(handPts[p]) +
      "</td><td class='num'>" + signed(G.scores[p]) + "</td></tr>";
  }
  return "<table class='summary-table'>" + rows + "</table>";
}

function showHandModal(final, moon) {
  $("hand-modal-title").textContent = "Hand " + (G.handNum + 1) + " complete";
  let html = "";
  const mp = moon.indexOf(true);
  if (mp >= 0) {
    html += "<p class='win'>" + SEAT_NAME[mp] + (mp === 0 ? " shot" : " shot") +
      " the moon! Everyone else gets +26.</p>";
  }
  html += summaryRows(final);
  const nextDir = (G.handNum + 1) % 4;
  html += "<p class='muted'>Next hand: " +
    (nextDir === PASS_KEEP ? "no passing." : "pass " + PASS_INFO[nextDir].phrase + ".") + "</p>";
  $("hand-modal-body").innerHTML = html;
  show("modal-hand");
}

function showMatchModal(final, moon) {
  const order = [0, 1, 2, 3].sort((a, b) => G.scores[a] - G.scores[b]);
  const winner = order[0];
  const hit100 = [0, 1, 2, 3].filter(p => G.scores[p] >= 100);
  $("match-modal-title").textContent =
    winner === 0 ? "You win!" : SEAT_NAME[winner] + " wins!";
  let html = "<p>Someone reached 100+ after " + (G.handNum + 1) + " hands" +
    (hit100.length ? " (" + hit100.map(p => SEAT_NAME[p]).join(", ") + ")" : "") +
    ". Lowest score wins.</p>";
  html += "<table class='summary-table'><tr><th>Place</th><th>Seat</th><th class='num'>Final score</th></tr>";
  order.forEach((p, i) => {
    html += "<tr" + (i === 0 ? " class='win'" : "") + "><td>" + (i + 1) + "</td><td>" +
      SEAT_NAME[p] + "</td><th class='num'>" + signed(G.scores[p]) + "</th></tr>";
  });
  html += "</table>";
  const mp = moon.indexOf(true);
  if (mp >= 0) html += "<p class='muted'>Last hand included a shoot-the-moon by " + SEAT_NAME[mp] + ".</p>";
  $("match-modal-body").innerHTML = html;
  show("modal-match");
}

/* ---------- human input ---------- */

function illegalReason(cid) {
  const g = G.game;
  if (g.firstTrick && PENALTY[cid] > 0) return "No penalty cards on the first trick.";
  const isLeader = g.active === g.leader;
  if (!isLeader && SUIT52[cid] !== g.leadSuit) return "You must follow " + SUIT_NAME[g.leadSuit] + ".";
  if (isLeader && !g.firstTrick && IS_HEART52[cid] && !g.heartsAllowed) {
    return "You can't lead hearts until they're broken.";
  }
  return "Not a legal play.";
}

function onHandClick(cid, el) {
  if (G.phase === "pass") {
    const i = G.selPass.indexOf(cid);
    if (i >= 0) G.selPass.splice(i, 1);
    else if (G.selPass.length < 3) G.selPass.push(cid);
    renderHand();
    if (G.selPass.length === 3) {
      setStatus("Passing 3 cards " + PASS_INFO[G.passDir].phrase + "…");
      /* Auto-confirm with a short grace window: tapping a selected card
         drops the count below 3 and confirmPass() cancels itself. */
      schedule(() => confirmPass(), 450);
    }
    return;
  }
  if (G.phase === "play" && G.game.active === 0) {
    const legal = G.game.legalCards(0);
    if (legal.indexOf(cid) === -1) {
      el.classList.add("shake");
      setTimeout(() => el.classList.remove("shake"), 320);
      setStatus(illegalReason(cid), true);
      return;
    }
    if (G.selPlay === cid) {
      G.selPlay = null;
      applyPlay(cid, 0);
    } else {
      G.selPlay = cid;
      renderHand();
      renderControls();
      setStatus(cardName(cid) + " selected — tap it again to play.");
    }
  }
}

document.addEventListener("keydown", e => {
  if (G.phase === "pass") {
    if (e.key === "Enter") confirmPass();
    if (e.key === "Escape") { G.selPass = []; renderHand(); renderControls(); }
    return;
  }
  if (G.phase === "play" && G.game && G.game.active === 0) {
    const cards = Array.from(document.querySelectorAll("#hand .card"));
    if (!cards.length) return;
    let idx = cards.findIndex(c => +c.dataset.cid === G.selPlay);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      idx = e.key === "ArrowRight" ? (idx + 1) % cards.length : (idx <= 0 ? cards.length - 1 : idx - 1);
      const cid = +cards[idx].dataset.cid;
      if (G.game.legalCards(0).indexOf(cid) !== -1) {
        G.selPlay = cid;
        renderHand();
        renderControls();
      }
    } else if (e.key === "Enter" && G.selPlay !== null) {
      applyPlay(G.selPlay, 0);
      G.selPlay = null;
    } else if (e.key === "Escape") {
      G.selPlay = null;
      renderHand();
      renderControls();
    }
  }
});

/* ---------- rendering ---------- */

function renderAll() {
  renderLabels();
  renderScoreboard();
  renderSeats();
  renderTrick();
  renderHand();
  renderControls();
}

function renderLabels() {
  $("hand-label").textContent = "Hand " + (G.handNum + 1);
  const chip = $("pass-label");
  if (G.passDir === PASS_KEEP) {
    chip.textContent = "No pass this hand";
    chip.classList.add("keep");
  } else {
    const info = PASS_INFO[G.passDir];
    chip.textContent = "Pass " + info.arrow + " " + info.dir + " (" + info.to + ")";
    chip.classList.remove("keep");
  }
  /* first-trick rule reminder chip */
  $("rule-chip").hidden = !(G.game && G.game.firstTrick && !G.game.done);
}

function renderScoreboard() {
  const min = Math.min.apply(null, G.scores);
  $("scoreboard").innerHTML = G.scores.map((s, p) => {
    const delta = G.game ? G.game.penalties[p] : 0;
    return "<span class='score-chip" + (s === min ? " lowest" : "") + (s >= 80 ? " danger" : "") +
      "'>" + SEAT_NAME[p] + " <b>" + s + "</b>" +
      (delta !== 0 ? " <i class='delta'>" + signed(delta) + "</i>" : "") + "</span>";
  }).join("");
}

function renderSeats() {
  const recipient = G.phase === "pass" && G.passDir !== PASS_KEEP
    ? (0 + PASS_OFFSET[G.passDir]) % 4 : -1;
  for (let p = 1; p < 4; p++) {
    const el = $("seat-" + p);
    const handArr = G.game ? G.game.hands[p] : G.dealHands[p];
    const n = handArr ? handArr.length : 0;
    const backs = Math.min(n, 5);
    const isActive = G.game && G.game.active === p &&
      (G.phase === "play" || G.phase === "bot" || G.phase === "anim");
    let flag = "";
    if (G.phase === "pass") {
      if (G.passPicks[p]) flag = "✓ passed";
      else if (p === recipient) flag = "receiving…";
    }
    el.className = "seat" + (isActive ? " active" : "") + (p === recipient ? " receiving" : "");
    el.innerHTML =
      "<div class='seat-box'>" +
      "<div class='seat-name'>" + SEAT_NAME[p] + "</div>" +
      "<div class='seat-cards'>" + "<span class='mini-back'></span>".repeat(backs) +
      "<span class='seat-count'>×" + n + "</span></div>" +
      "<div class='seat-flag'>" + flag + "</div>" +
      "</div>";
  }
}

function renderTrick() {
  const trickEl = $("trick");
  let cards;
  if (G.lastTrick) cards = G.lastTrick.map(e => [e.player, e.card]);
  else if (G.game) cards = G.game.table.map(e => [e.player, e.card]);
  else cards = [];
  /* diff-render so already-played cards don't re-animate on every update */
  for (let p = 0; p < 4; p++) {
    const slot = trickEl.querySelector('.trick-slot[data-seat="' + p + '"]');
    if (!slot) continue;
    const entry = cards.find(e => e[0] === p);
    const existing = slot.querySelector(".trick-card");
    if (!entry) {
      if (existing) slot.innerHTML = "";
    } else if (!existing || +existing.dataset.cid !== entry[1]) {
      slot.innerHTML = "";
      slot.appendChild(cardEl(entry[1], "trick-card"));
    }
  }
}

/* Display order: diamonds, clubs, hearts, spades — red/black alternating
   in the fan. Engine hands stay card-id sorted; only the rendered copy
   is reordered, so game logic/tests are untouched. */
const SUIT_VIEW_ORDER = [1, 0, 2, 3]; // suit index -> view rank (D, C, H, S)
function cmpSuitOrder(a, b) {
  const sa = SUIT_VIEW_ORDER[(a / 13) | 0], sb = SUIT_VIEW_ORDER[(b / 13) | 0];
  return sa - sb || a - b;
}

function renderHand() {
  const el = $("hand");
  el.innerHTML = "";
  let handArr, mode;
  if (G.phase === "pass") { handArr = G.dealHands[0]; mode = "pass"; }
  else if (G.game) {
    handArr = G.game.hands[0];
    mode = G.phase === "play" && G.game.active === 0 ? "play" : "wait";
  } else return;
  el.classList.toggle("your-turn", mode === "play");
  // pass phase on small screens renders as a wrapped grid (full-card tap
  // targets) instead of the overlapping fan — see .hand.pass-grid in CSS
  el.classList.toggle("pass-grid", mode === "pass");

  const legal = mode === "play" ? G.game.legalCards(0) : [];
  for (const cid of handArr.slice().sort(cmpSuitOrder)) {
    const cls = [];
    if (mode === "pass") {
      cls.push("selectable");
      if (G.selPass.indexOf(cid) >= 0) cls.push("sel");
    } else if (mode === "play") {
      if (legal.indexOf(cid) >= 0) {
        cls.push("playable");
        if (G.selPlay === cid) cls.push("sel");
      } else cls.push("dim");
    }
    const card = cardEl(cid, cls.join(" "));
    card.addEventListener("click", () => onHandClick(cid, card));
    el.appendChild(card);
  }
}

function renderControls() {
  const el = $("controls");
  el.innerHTML = "";
  /* Passing auto-confirms on the 3rd pick — the bottom counter/button bar
     is gone; the top chip + status line carry the direction. */
  el.classList.toggle("hidden", el.children.length === 0);
}

/* ---------- site chrome (noise / scramble / links) ---------- */

function generateNoise(canvas) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function initNoise() {
  const canvas = $("noise-canvas");
  let lastW = 0, lastH = 0;
  const resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w === lastW && h === lastH) return;
    lastW = w; lastH = h;
    canvas.width = w; canvas.height = h;
    generateNoise(canvas);
  };
  resize();
  window.addEventListener("resize", resize);
  setTimeout(resize, 250);
}

const SCRAMBLE_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*";
function initScramble() {
  document.querySelectorAll(".scramble-link").forEach(el => {
    const original = el.textContent;
    el.addEventListener("mouseenter", () => {
      let iter = 0;
      const interval = setInterval(() => {
        el.textContent = original.split("").map((c, i) => {
          if (c === " ") return " ";
          if (i < iter) return original[i];
          return SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
        }).join("");
        if (iter >= original.length) clearInterval(interval);
        iter += 0.5;
      }, 30);
    });
  });
}

function initMagnetic() {
  document.querySelectorAll("a").forEach(btn => {
    btn.addEventListener("mousemove", e => {
      const rect = btn.getBoundingClientRect();
      const dx = e.clientX - (rect.left + rect.width / 2);
      const dy = e.clientY - (rect.top + rect.height / 2);
      btn.style.transform = "translate(" + dx * 0.25 + "px," + dy * 0.25 + "px)";
    });
    btn.addEventListener("mouseleave", () => { btn.style.transform = ""; });
  });
}

/* ---------- wiring ---------- */

$("btn-new").addEventListener("click", newMatch);
$("bot-kind").addEventListener("change", newMatch);
$("btn-rules").addEventListener("click", () => show("modal-rules"));
$("btn-rules-close").addEventListener("click", () => hide("modal-rules"));
$("btn-next-hand").addEventListener("click", () => {
  hide("modal-hand");
  G.handNum++;
  startHand();
});
$("btn-play-again").addEventListener("click", newMatch);
document.querySelectorAll("a").forEach(el => el.classList.add("hl-link"));

initNoise();
initScramble();
initMagnetic();
if (AUTOTEST === "shot") runShotMode();
else if (AUTOTEST) runAutoTest();
else newMatch();

/* ---------- autotest (?autotest=full&fast) ---------- */

function autoLog(msg) {
  if (QS.has("clean")) { console.log(msg); return; }
  let el = document.getElementById("autotest-output");
  if (!el) {
    el = document.createElement("pre");
    el.id = "autotest-output";
    el.style.cssText = "position:fixed;bottom:0;left:0;z-index:99;background:#000;color:#7fff7f;" +
      "font:12px monospace;padding:6px;max-width:100%;white-space:pre-wrap;margin:0;";
    document.body.appendChild(el);
  }
  el.textContent += msg + "\n";
}

async function runAutoTest() {
  const botsParam = QS.get("bots");
  if (botsParam) {
    const sel = document.getElementById("bot-kind");
    if (sel) sel.value = botsParam;
  }
  const results = [];
  const passLabel = () => document.getElementById("pass-label").textContent;
  const cards = () => Array.from(document.querySelectorAll("#hand .card"));
  const wait = (pred, timeout = 60000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      let done = false;
      try { done = pred(); } catch (e) { done = false; }
      if (done) { clearInterval(iv); resolve(); }
      else if (Date.now() - t0 > timeout) {
        clearInterval(iv);
        reject(new Error("timeout; phase=" + G.phase + " hand=" + (G.handNum + 1)));
      }
    }, 25);
  });

  try {
    newMatch();

    /* Hand 1: LEFT pass via real DOM clicks */
    await wait(() => G.phase === "pass");
    if (cards().length !== 13) throw new Error("expected 13 cards, got " + cards().length);
    results.push("PASS deal: 13 cards in hand");
    if (!/LEFT/.test(passLabel())) throw new Error("hand 1 pass label wrong: " + passLabel());
    results.push("PASS pass label: " + passLabel());
    cards()[0].click(); cards()[4].click(); cards()[9].click();
    /* 3rd pick auto-confirms the pass (~450ms grace) */
    await wait(() => G.game !== null && G.game.table.length >= 1);
    results.push("PASS pass+exchange -> play began, forced lead on table");

    let matchDone = false, handsPlayed = 1, illegalChecked = false;
    while (!matchDone && handsPlayed < 40) {
      /* play the current hand out */
      let guard = 0;
      while (!G.game.done && guard++ < 300) {
        await wait(() => (G.phase === "play" && G.game.active === 0) || G.game.done);
        if (G.game.done) break;
        if (!illegalChecked) {
          /* illegal-click feedback check on the first human turn */
          illegalChecked = true;
          const legalNow = G.game.legalCards(0);
          const illegalCard = G.game.hands[0].find(c => legalNow.indexOf(c) === -1);
          if (illegalCard !== undefined) {
            const elBad = cards().find(c => +c.dataset.cid === illegalCard);
            if (elBad) {
              elBad.click();
              await wait(() => /follow|first trick|broken|legal/i.test(
                document.getElementById("status").textContent), 5000);
              results.push("PASS illegal card click rejected with message");
            }
          }
        }
        const legal = G.game.legalCards(0);
        if (!legal.length) throw new Error("no legal cards on human turn");
        const target = legal[0];
        let el = cards().find(c => +c.dataset.cid === target);
        if (!el) throw new Error("legal card not rendered");
        el.click();
        await wait(() => G.selPlay === target, 10000);
        el = cards().find(c => +c.dataset.cid === target);
        if (!el) throw new Error("selected card vanished");
        el.click();
        await wait(() => G.phase !== "play" || G.game.done || G.game.active !== 0, 30000);
      }
      if (!G.game.done) throw new Error("hand " + (G.handNum + 1) + " did not finish");
      await wait(() => !document.getElementById("modal-hand").classList.contains("hidden") ||
                      !document.getElementById("modal-match").classList.contains("hidden"), 15000);
      const matchModal = !document.getElementById("modal-match").classList.contains("hidden");
      results.push("PASS hand " + (G.handNum + 1) + " complete (scores " + G.scores.join("/") + ")" +
        (matchModal ? " - MATCH OVER" : ""));
      if (matchModal) { matchDone = true; break; }

      document.getElementById("btn-next-hand").click();
      handsPlayed++;
      await wait(() => ["pass", "play", "bot", "anim", "trickPause"].indexOf(G.phase) !== -1, 15000);
      const expected = ["Pass ← LEFT (West)", "Pass → RIGHT (East)",
        "Pass ↑ ACROSS (North)", "No pass this hand"][G.handNum % 4];
      if (passLabel() !== expected) {
        throw new Error("pass rotation wrong at hand " + (G.handNum + 1) + ": " + passLabel());
      }
      results.push("PASS pass rotation: " + passLabel());
      if (G.phase === "pass") {
        cards()[0].click(); cards()[5].click(); cards()[10].click();
        /* 3rd pick auto-confirms the pass (~450ms grace) */
        await wait(() => G.game !== null && G.game.table.length >= 1, 15000);
      }
    }
    if (!matchDone) results.push("WARN match did not end within 40 hands (scores " + G.scores.join("/") + ")");
    const errs = window.__heartsErrors || [];
    results.push(errs.length ? "FAIL js errors: " + errs.join(" | ") : "PASS no JS errors");
    const allPass = results.every(r => r.indexOf("PASS") === 0);
    autoLog(allPass ? "AUTOTEST ALL PASS (" + handsPlayed + " hands)" : "AUTOTEST DONE WITH ISSUES");
    autoLog(results.join("\n"));
  } catch (e) {
    autoLog("AUTOTEST FAILED: " + e.message);
    autoLog(results.join("\n"));
  }
}

/* screenshot modes: ?shot=trick (stop on human turn, one card selected)
   or ?shot=modal (play a full hand, stop at the hand-summary modal).
   Combine with &fast for quick runs. */
async function runShotMode() {
  const wait = (pred, timeout = 60000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      let done = false;
      try { done = pred(); } catch (e) { done = false; }
      if (done) { clearInterval(iv); resolve(); }
      else if (Date.now() - t0 > timeout) {
        clearInterval(iv);
        reject(new Error("timeout; phase=" + G.phase + " hand=" + (G.handNum + 1)));
      }
    }, 25);
  });
  const cards = () => Array.from(document.querySelectorAll("#hand .card"));

  try {
    newMatch();
    await wait(() => G.phase === "pass");
    if (QS.get("shot") === "pass") {
      cards()[0].click(); cards()[4].click(); /* only 2 — a 3rd would auto-confirm */
      await wait(() => G.selPass.length === 2);
      autoLog("SHOT PASS READY: 2 selected, dir=" + G.passDir);
      return;
    }
    cards()[0].click(); cards()[4].click(); cards()[9].click();
    await wait(() => G.game !== null && G.game.table.length >= 1); /* auto-confirm */

    if (AUTOTEST === "shot") {
      const shotKind = QS.get("shot");
      if (shotKind === "rules") {
        document.getElementById("btn-rules").click();
        autoLog("SHOT RULES READY");
        return;
      }
      if (shotKind === "trick") {
        await wait(() => (G.phase === "play" && G.game.active === 0) || G.game.done);
        const legal = G.game.legalCards(0);
        const el = cards().find(c => legal.indexOf(+c.dataset.cid) !== -1);
        if (el) el.click(); // select only, don't play
        autoLog("SHOT TRICK READY: table=" + G.game.table.length + " hand=" + cards().length +
          " selPlay=" + G.selPlay + " scores=" + G.scores.join("/"));
        return;
      }
    }

    /* shot=modal: play the hand out */
    let guard = 0;
    while (!G.game.done && guard++ < 300) {
      await wait(() => (G.phase === "play" && G.game.active === 0) || G.game.done);
      if (G.game.done) break;
      const legal = G.game.legalCards(0);
      const target = legal[0];
      let el = cards().find(c => +c.dataset.cid === target);
      el.click();
      await wait(() => G.selPlay === target, 10000);
      el = cards().find(c => +c.dataset.cid === target);
      el.click();
      await wait(() => G.phase !== "play" || G.game.done || G.game.active !== 0, 30000);
    }
    await wait(() => !document.getElementById("modal-hand").classList.contains("hidden") ||
                    !document.getElementById("modal-match").classList.contains("hidden"), 15000);
    autoLog("SHOT MODAL READY: scores=" + G.scores.join("/"));
  } catch (e) {
    autoLog("SHOT FAILED: " + e.message);
  }
}

/* debug/automation hook */
window.__hearts = {
  G,
  newMatch,
  state() {
    return {
      phase: G.phase, handNum: G.handNum, scores: G.scores.slice(),
      passDir: G.passDir,
      active: G.game ? G.game.active : -1,
      done: G.game ? G.game.done : false,
      humanHand: G.game ? G.game.hands[0].slice() : (G.dealHands ? G.dealHands[0].slice() : []),
      legal: G.game && G.game.active === 0 ? G.game.legalCards(0) : [],
      selPass: G.selPass.slice(),
      errors: window.__heartsErrors || [],
    };
  },
};
window.__heartsErrors = [];
window.addEventListener("error", e => window.__heartsErrors.push(e.message));