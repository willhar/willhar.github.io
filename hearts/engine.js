/* Hearts (J-diamonds = -10 variant) rules engine — single-game port of
   hearts_project/fast_engine.py + passing.py.

   card_id = suit * 13 + rank; suits C=0 D=1 H=2 S=3 (alphabetical),
   ranks 2..A = 0..12. Penalties: hearts +1, Q-spades +13, J-diamonds -10.
   Must follow suit; trick winner = highest card of led suit.
   Hearts may not be LED until "broken"; hearts break only when a player is
   FORCED to play one (exact fast_engine semantics). First trick: no penalty
   cards (hearts/Q-spades) may be played; J-diamonds ARE allowed.
   Moon: all 13 hearts + Q-spades => everyone else +26, moon player 0
   (-10 if they also collected J-diamonds). Leader = holder of the lowest
   club of the FINAL (post-pass) hands, force-played at deal.

   Passing: 3 cards, rotation LEFT -> RIGHT -> ACROSS -> KEEP cycling across
   hands. Seat i passes to (i + OFFSET[dir]) % 4.

   Node-compatible: see module.exports at the bottom. */

const NUM_PLAYERS = 4;
const NUM_RANKS = 13;
const DECK_SIZE = 52;
const SUIT_HEART = 2;
const QS_ID = 3 * 13 + 10; // Q of spades = 49 (rank Q = index 10)
const JD_ID = 1 * 13 + 9;  // J of diamonds = 22 (rank J = index 9)
const MAX_PENALTY = 26;
const NUM_PASS = 3;

const PASS_LEFT = 0, PASS_RIGHT = 1, PASS_ACROSS = 2, PASS_KEEP = 3;
// Player i passes to (i + OFFSET[dir]) % 4. ACROSS is the opposite seat.
const PASS_OFFSET = [1, 3, 2, 0];

// Penalty per card id, plus a sentinel at index 52 for padding slots.
const PENALTY = new Array(DECK_SIZE + 1).fill(0);
for (let r = 0; r < NUM_RANKS; r++) PENALTY[SUIT_HEART * NUM_RANKS + r] = 1;
PENALTY[JD_ID] = -10;
PENALTY[QS_ID] = 13;
PENALTY[DECK_SIZE] = 99;

const SUIT52 = new Array(DECK_SIZE);
const RANK52 = new Array(DECK_SIZE);
const IS_HEART52 = new Array(DECK_SIZE);
const IS_PEN52 = new Array(DECK_SIZE); // hearts or Q-spades (penalty > 0)
for (let c = 0; c < DECK_SIZE; c++) {
  SUIT52[c] = Math.floor(c / NUM_RANKS);
  RANK52[c] = c % NUM_RANKS;
  IS_HEART52[c] = SUIT52[c] === SUIT_HEART;
  IS_PEN52[c] = PENALTY[c] > 0;
}

/* Seeded RNG (mulberry32) for reproducible deals and tests. */
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Deal 4 hands of 13 from a shuffled deck (sorted ascending per hand). */
function dealHands(rng) {
  const deck = [];
  for (let c = 0; c < DECK_SIZE; c++) deck.push(c);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  const hands = [[], [], [], []];
  for (let p = 0; p < NUM_PLAYERS; p++) {
    hands[p] = deck.slice(p * NUM_RANKS, (p + 1) * NUM_RANKS).sort((a, b) => a - b);
  }
  return hands;
}

class HeartsGame {
  constructor() {
    this.hands = [[], [], [], []]; // ascending card ids, no padding
    this.table = [];               // [{player, card}] in play order
    this.leader = 0;               // current trick leader
    this.active = 0;               // seat to act
    this.leadSuit = 0;             // suit led on the current trick
    this.firstTrick = true;
    this.heartsAllowed = false;    // hearts "broken"
    this.penalties = [0, 0, 0, 0];
    this.colHearts = [0, 0, 0, 0];
    this.colQueen = [false, false, false, false];
    this.colJack = [false, false, false, false];
    this.collected = [new Set(), new Set(), new Set(), new Set()];
    this.done = false;
    this.handSize = 0;             // cards per player incl. current trick (mirrors fast_engine)
  }

  /* Start a hand from explicit post-pass hands. Force-plays the lowest club
     (holder leads), mirroring FastHearts._start_game. */
  startFromHands(handsIn) {
    this.hands = handsIn.map(h => h.slice().sort((a, b) => a - b));
    this.table = [];
    this.firstTrick = true;
    this.heartsAllowed = false;
    this.penalties = [0, 0, 0, 0];
    this.colHearts = [0, 0, 0, 0];
    this.colQueen = [false, false, false, false];
    this.colJack = [false, false, false, false];
    this.collected = [new Set(), new Set(), new Set(), new Set()];
    this.done = false;
    this.leadSuit = 0;
    this.handSize = NUM_RANKS;

    // Leader = holder of the lowest club card.
    let leader = -1, minClub = 99;
    for (let p = 0; p < NUM_PLAYERS; p++) {
      for (const c of this.hands[p]) {
        if (SUIT52[c] === 0 && c < minClub) { minClub = c; leader = p; }
      }
    }
    this.leader = leader;

    // Force-play that card (original: _play_card during reset).
    const idx = this.hands[leader].indexOf(minClub);
    this.hands[leader].splice(idx, 1);
    this.table = [{ player: leader, card: minClub }];
    this.leadSuit = SUIT52[minClub];
    this.active = (leader + 1) % NUM_PLAYERS;
  }

  /* Legal card ids for `player` (exact legal_card_mask replica, including
     the empty-filter fallback — penalty cards stay excluded on trick 1
     even when void in the led suit). */
  legalCards(player) {
    const hand = this.hands[player];
    if (!hand || hand.length === 0) return [];
    const isLeader = player === this.leader;
    const isFirst = this.firstTrick;
    let legal = hand.filter(cid => {
      if (isFirst && IS_PEN52[cid]) return false;                    // trick 1: no hearts/Q-spades
      if (!isLeader && SUIT52[cid] !== this.leadSuit) return false;  // must follow suit
      if (isLeader && !isFirst && IS_HEART52[cid] && !this.heartsAllowed) return false; // no heart lead pre-break
      return true;
    });
    if (legal.length === 0) {
      // Fallback: widen to the whole hand, but keep hearts/Q-spades
      // forbidden on trick 1 (no positive points on the first trick even
      // when void); force a penalty play only if the whole hand is penalty.
      const fb = hand.filter(cid => !(isFirst && IS_PEN52[cid]));
      legal = fb.length > 0 ? fb : hand.slice();
    }
    return legal;
  }

  /* Apply one play. `action` must be legal for the active player.
     Returns step info: {played, player, trickWinner, trickPenalty, done,
     trick, heartsBroken}. `trick` is non-null when the trick completed. */
  step(action) {
    if (this.done) throw new Error("game over");
    const legal = this.legalCards(this.active);
    if (legal.indexOf(action) === -1) {
      throw new Error(`illegal action ${action} for seat ${this.active}`);
    }
    const p = this.active;
    const hand = this.hands[p];
    const suitC = Math.floor(action / NUM_RANKS);
    const penC = PENALTY[action];
    const isHeartC = suitC === SUIT_HEART;
    const isPenC = penC > 0;

    // --- hearts-break side effects (exact fast_engine.step replica) ---
    let nNonheart = 0, nLeadsuit = 0, nLeadNonpen = 0, nNonpen = 0;
    for (const c of hand) {
      if (SUIT52[c] !== SUIT_HEART) nNonheart++;
      if (SUIT52[c] === this.leadSuit) {
        nLeadsuit++;
        if (PENALTY[c] <= 0) nLeadNonpen++;
      }
      if (PENALTY[c] <= 0) nNonpen++;
    }
    const isLeader = p === this.leader;
    const isFirst = this.firstTrick;
    const noSub1 = isLeader ? nNonpen === 0 : nLeadNonpen === 0;
    const m1 = isFirst && isPenC;
    const m2 = !m1 && !this.heartsAllowed && isLeader && isHeartC;
    const m3 = !m1 && !m2 && !isLeader && suitC !== this.leadSuit;
    const breakHearts =
      (m1 && isHeartC && noSub1) ||
      (m2 && nNonheart === 0) ||
      (m3 && nLeadsuit === 0 && isHeartC);
    const wasAllowed = this.heartsAllowed;
    if (breakHearts) this.heartsAllowed = true;

    // --- play the card ---
    hand.splice(hand.indexOf(action), 1);
    this.table.push({ player: p, card: action });
    if (isLeader) this.leadSuit = suitC;
    this.active = (p + 1) % NUM_PLAYERS;

    const info = {
      played: action, player: p,
      trickWinner: -1, trickPenalty: 0, done: false, trick: null,
      heartsBroken: this.heartsAllowed && !wasAllowed,
    };

    // --- resolve completed trick ---
    if (this.table.length === NUM_PLAYERS) {
      let bestSlot = -1, bestRank = -1;
      for (let i = 0; i < NUM_PLAYERS; i++) {
        const c = this.table[i].card;
        if (SUIT52[c] === this.leadSuit && RANK52[c] > bestRank) {
          bestRank = RANK52[c]; bestSlot = i;
        }
      }
      const winner = this.table[bestSlot].player;
      let tabPen = 0;
      for (const e of this.table) {
        tabPen += PENALTY[e.card];
        this.collected[winner].add(e.card);
        if (SUIT52[e.card] === SUIT_HEART) this.colHearts[winner]++;
        if (e.card === QS_ID) this.colQueen[winner] = true;
        if (e.card === JD_ID) this.colJack[winner] = true;
      }
      this.penalties[winner] += tabPen;
      this.leader = winner;
      this.active = winner;
      info.trick = this.table.slice();
      info.trickWinner = winner;
      info.trickPenalty = tabPen;
      this.table = [];
      this.firstTrick = false;
      this.handSize--;
      this.done = this.handSize === 0;
      info.done = this.done;
    }
    return info;
  }

  /* Final penalty scores, moon-adjusted (final_penalties replica). */
  finalPenalties() {
    const out = this.penalties.slice();
    const moon = [];
    for (let p = 0; p < NUM_PLAYERS; p++) {
      moon.push(this.colHearts[p] === NUM_RANKS && this.colQueen[p]);
    }
    if (moon.some(Boolean)) {
      for (let p = 0; p < NUM_PLAYERS; p++) out[p] = MAX_PENALTY;
      const mp = moon.indexOf(true);
      out[mp] = this.colJack[mp] ? -10 : 0;
    }
    return out;
  }

  /* Snapshot for debugging / differential tests. */
  snapshot() {
    return {
      hands: this.hands.map(h => h.slice()),
      table: this.table.map(e => [e.player, e.card]),
      leader: this.leader, active: this.active, leadSuit: this.leadSuit,
      firstTrick: this.firstTrick, heartsAllowed: this.heartsAllowed,
      penalties: this.penalties.slice(), colHearts: this.colHearts.slice(),
      colQueen: this.colQueen.slice(), colJack: this.colJack.slice(),
      done: this.done, handSize: this.handSize,
    };
  }
}

/* Post-exchange hands. `passed`: 4 arrays of 3 card ids (-1 = no pass).
   Seat i receives what (i - off) % 4 passed; KEEP is a no-op. */
function exchangeHands(hands, passDir, passed) {
  if (passDir === PASS_KEEP) return hands.map(h => h.slice());
  const off = PASS_OFFSET[passDir];
  const newHands = hands.map(h => h.slice());
  for (let p = 0; p < NUM_PLAYERS; p++) {
    for (const cid of passed[p]) {
      if (cid < 0) continue;
      const i = newHands[p].indexOf(cid);
      if (i >= 0) newHands[p].splice(i, 1);
    }
  }
  for (let i = 0; i < NUM_PLAYERS; i++) {
    const giver = (((i - off) % NUM_PLAYERS) + NUM_PLAYERS) % NUM_PLAYERS;
    for (const cid of passed[giver]) {
      if (cid >= 0) newHands[i].push(cid);
    }
    newHands[i].sort((a, b) => a - b);
  }
  return newHands;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    NUM_PLAYERS, NUM_RANKS, DECK_SIZE, SUIT_HEART, QS_ID, JD_ID,
    MAX_PENALTY, NUM_PASS, PASS_LEFT, PASS_RIGHT, PASS_ACROSS, PASS_KEEP,
    PASS_OFFSET, PENALTY, SUIT52, RANK52, IS_HEART52, IS_PEN52,
    makeRng, dealHands, HeartsGame, exchangeHands,
  };
}