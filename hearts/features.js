/* Hearts feature encoder — JS port of hearts_project/features.py (play phase).
   Layouts: "passing" (228) and "passing_played" (436).  Phase is always
   PLAY here (0); pass_dir is the hand's rotation (0=left, 1=right,
   2=across, 3=keep).  Feature order mirrors features.py exactly so a
   checkpoint exported to ONNX reads the same vector it was trained on.
   Node-compatible: see module.exports at the bottom. */

const F_DIM = 220;            // base layout
const F_PHASE = 8;            // phase one-hot (4) + pass_dir one-hot (4)
const F_PLAYED = 4 * 52;      // played-by-seat block

function _oh(arr, idx) { arr[idx] = 1; }
function _roll(arr, actor) {
  // arr[4] seat-indexed -> relative to actor: out[r] = arr[(actor + r) % 4]
  return [0, 1, 2, 3].map(r => arr[(actor + r) % 4]);
}
function _rollDeck(played, actor) {
  // played[4][52] seat-indexed -> relative slices, r-major flatten
  const out = new Array(4 * 52).fill(0);
  for (let r = 0; r < 4; r++) {
    const src = played[(actor + r) % 4];
    for (let c = 0; c < 52; c++) out[r * 52 + c] = src[c];
  }
  return out;
}

/* state: { hands[4][], table[{player,card}], leader, leadSuit,
            heartsAllowed, firstTrick, handSize, penalties[4],
            colHearts[4], colQueen[4] bool, colJack[4] bool,
            playHistory[{seat,card}] }
   phase: 0 = play, 1/2/3 = pass sub-steps 0/1/2 (PHASE_PASS_BASE + t). */
function encodeFeatures(state, actor, layout, passDir, phase) {
  layout = layout || "passing_played";
  passDir = passDir || 0;
  phase = phase || 0;
  const out = [];
  const push = (v) => out.push(v);

  // -- 1. own hand one-hot (52)
  const handOh = new Array(52).fill(0);
  for (const c of state.hands[actor]) handOh[c] = 1;
  out.push(...handOh);

  // -- 2. seen flags: cards not in any hand (52)
  const inHand = new Array(52).fill(0);
  for (const hand of state.hands) for (const c of hand) inHand[c] = 1;
  for (let c = 0; c < 52; c++) out.push(1 - inHand[c]);

  // -- 3. table one-hot (52)
  const tableOh = new Array(52).fill(0);
  for (const e of state.table) tableOh[e.card] = 1;
  out.push(...tableOh);

  // -- 4. trick slots in play order (36): [suit oh(4), seat oh(4), valid]
  for (let i = 0; i < 4; i++) {
    const entry = state.table[i];
    const valid = !!entry;
    const suitOh = new Array(4).fill(0);
    if (valid) suitOh[Math.floor(entry.card / 13)] = 1;
    out.push(...suitOh);
    const seatOh = new Array(4).fill(0);
    seatOh[((state.leader + i - actor) % 4 + 4) % 4] = 1; // always set
    out.push(...seatOh);
    out.push(valid ? 1 : 0);
  }

  // -- 5. current winner, relative seat one-hot (4)
  let winSlot = 0, bestEff = -2;
  state.table.forEach((e, i) => {
    const eff = (Math.floor(e.card / 13) === state.leadSuit) ? (e.card % 13) : -1;
    if (eff > bestEff) { bestEff = eff; winSlot = i; }
  });
  const winner = (state.leader + winSlot) % 4;
  const winOh = new Array(4).fill(0);
  winOh[((winner - actor) % 4 + 4) % 4] = 1;
  out.push(...winOh);

  // -- 6. points on table / 26
  const PEN = new Array(53).fill(0);
  for (let r = 0; r < 13; r++) PEN[2 * 13 + r] = 1;   // hearts +1
  PEN[1 * 13 + 9] = -10;                                // J diamonds
  PEN[3 * 13 + 10] = 13;                                // Q spades
  let tabPen = 0;
  for (const e of state.table) tabPen += PEN[e.card];
  out.push(tabPen / 26);

  // -- 7./8. scores
  const penRel = _roll(state.penalties, actor);
  const myPen = penRel[0];
  for (let r = 0; r < 4; r++) out.push((penRel[r] - myPen) / 26);
  out.push(myPen / 26);
  out.push((myPen - Math.min(...state.penalties)) / 26);

  // -- 9. flags: hearts broken, first trick
  out.push(state.heartsAllowed ? 1 : 0, state.firstTrick ? 1 : 0);

  // -- 10./11. progress
  out.push((13 - state.handSize) / 13);
  out.push((4 * (13 - state.handSize) + state.table.length) / 52);

  // -- 12. am leader
  out.push(state.leader === actor ? 1 : 0);

  // -- 13./14./15. collections, relative seats
  for (const v of _roll(state.colHearts, actor)) out.push(v / 13);
  for (const v of _roll(state.colQueen, actor)) out.push(v ? 1 : 0);
  for (const v of _roll(state.colJack, actor)) out.push(v ? 1 : 0);

  // -- 16. phase block: phase one-hot [play, pass_0, pass_1, pass_2]
  //        + pass_dir one-hot
  out.push(...[0, 0, 0, 0].map((_, i) => (i === phase ? 1 : 0)));
  out.push(...[0, 0, 0, 0].map((_, i) => (i === passDir ? 1 : 0)));

  // -- 17. played-by-seat (layout "passing_played" only)
  if (layout === "passing_played") {
    const played = Array.from({ length: 4 }, () => new Array(52).fill(0));
    for (const p of state.playHistory) played[p.seat][p.card] = 1;
    out.push(..._rollDeck(played, actor));
  }

  const expected = layout === "passing_played" ? F_DIM + F_PHASE + F_PLAYED
                 : layout === "passing" ? F_DIM + F_PHASE
                 : F_DIM;
  if (out.length !== expected) {
    throw new Error("feature dim " + out.length + " != expected " + expected);
  }
  return Float32Array.from(out);
}

/* Adapt a live HeartsGame + play history into the plain state above. */
function stateFromGame(game, playHistory, passDir) {
  return {
    hands: game.hands.map(h => h.slice()),
    table: game.table.map(e => ({ player: e.player, card: e.card })),
    leader: game.leader,
    leadSuit: game.leadSuit,
    heartsAllowed: game.heartsAllowed,
    firstTrick: game.firstTrick,
    handSize: game.handSize,
    penalties: game.penalties.slice(),
    colHearts: game.colHearts.slice(),
    colQueen: game.colQueen.slice(),
    colJack: game.colJack.slice(),
    playHistory: playHistory.slice(),
  };
}

/* Build a pass-phase state from just the acting seat's hand. The other
   seats are filled with the remaining 39 cards arbitrarily: during the
   pass phase every feature except the actor's own hand is zero, and the
   seen-flags block stays all-zero as long as all 52 cards are placed
   (mirrors passing_ppo._PassState in training). leader is fixed at 0,
   exactly as in _PassState, so the seat-relative rotation matches. */
function stateFromPass(hand, seat) {
  const rest = [];
  for (let c = 0; c < 52; c++) if (!hand.includes(c)) rest.push(c);
  const hands = [];
  let ri = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) {
      hands.push(hand.slice());
    } else {
      hands.push(rest.slice(ri, ri + 13));
      ri += 13;
    }
  }
  return {
    hands: hands,
    table: [],
    leader: 0,
    leadSuit: 0,
    heartsAllowed: false,
    firstTrick: true,
    handSize: 13,
    penalties: [0, 0, 0, 0],
    colHearts: [0, 0, 0, 0],
    colQueen: [false, false, false, false],
    colJack: [false, false, false, false],
    playHistory: [],
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { encodeFeatures, stateFromGame, stateFromPass };
}
