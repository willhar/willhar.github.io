/* Bots for the Hearts demo — ports of hearts_project bots.
   - heuristic: port of heuristic_bot.py (score-based; avoids taking points,
     dumps when not winning, wins tricks when the pot is worthwhile).
   - random: uniform over legal actions.
   - heuristicPass: port of passing.py:heuristic_pass (dump Q-spades and high
     hearts by danger = penalty + rank/100; keeps J-diamonds).
   Depends on engine.js globals (PENALTY, SUIT52, RANK52). */

function randomChooseAction(game, player, rng) {
  const legal = game.legalCards(player);
  return legal[Math.floor(rng() * legal.length)];
}

function scoreAction(action, game) {
  const cardPts = PENALTY[action];
  if (game.table.length === 0) return cardPts + 3; // leading: minimize penalty
  const tableCards = game.table.map(e => e.card);
  const leadSuit = SUIT52[tableCards[0]];
  let winningRank = -1;
  for (const c of tableCards) {
    if (SUIT52[c] === leadSuit && RANK52[c] > winningRank) winningRank = RANK52[c];
  }
  const actionWins = SUIT52[action] === leadSuit && RANK52[action] > winningRank;
  if (actionWins) {
    let pot = 0;
    for (const c of tableCards) pot += PENALTY[c];
    return pot + cardPts + (3 - tableCards.length);
  }
  return -cardPts - RANK52[action]; // not winning: dump high rank, offload points
}

function heuristicChooseAction(game, player) {
  const legal = game.legalCards(player);
  let best = legal[0], bestScore = Infinity;
  for (const action of legal) {
    const s = scoreAction(action, game);
    if (s < bestScore) { bestScore = s; best = action; }
  }
  return best;
}

/* 3 card ids to pass from a 13-card hand (danger descending). */
function heuristicPass(hand) {
  const scored = hand.map(c => ({ c, d: PENALTY[c] + RANK52[c] / 100 }));
  scored.sort((a, b) => b.d - a.d);
  return scored.slice(0, 3).map(x => x.c);
}

/* Bot factory. kind: 'heuristic' | 'random'. Returns {name, chooseAction, pass}. */
function makeBot(kind, rng) {
  if (kind === "random") {
    return {
      name: "Random",
      chooseAction: (game, player) => randomChooseAction(game, player, rng),
      pass: (hand) => heuristicPass(hand),
    };
  }
  return {
    name: "Heuristic",
    chooseAction: (game, player) => heuristicChooseAction(game, player),
    pass: (hand) => heuristicPass(hand),
  };
}

/* ── local ONNX bots ───────────────────────────────────────────────────
   Trained checkpoints exported to ONNX (hearts_project/export_onnx.py)
   and run in-browser via onnxruntime-web.  The feature vector is built
   client-side by features.js (a bit-identical port of features.py, play
   phase), so the RL bots work on any static host — no server needed.
   chooseAction returns a Promise; on ANY failure (CDN/model load,
   inference, illegal card) it falls back to the heuristic so a game
   never stalls.  Passing uses the same trained head: pass() runs the
   ONNX session through the 3 pass sub-steps (phase 1/2/3) and masks
   already-picked cards; on failure it falls back to heuristicPass. */
const ORT_CDN = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
const LOCAL_BOTS = {
  mlp4m: ["mlp4m", "MLP-4M (ft2, strongest)", "passing_played", "models/mlp4m.onnx"],
  champ: ["champ", "228-MLP", "passing", "models/champ.onnx"],
};
const _sessions = {};   // model id -> Promise<InferenceSession>
let _ort = null;

function _loadOrt() {
  if (_ort) return Promise.resolve(_ort);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = ORT_CDN + "ort.min.js";
    s.onload = () => resolve(window.ort);
    s.onerror = () => reject(new Error("onnxruntime-web CDN unreachable"));
    document.head.appendChild(s);
  }).then((ort) => {
    ort.env.wasm.wasmPaths = ORT_CDN;
    ort.env.wasm.numThreads = 1;
    _ort = ort;
    return ort;
  });
}

function _getSession(spec) {
  if (!_sessions[spec[0]]) {
    _sessions[spec[0]] = _loadOrt()
      .then((ort) => ort.InferenceSession.create(spec[3]))
      .catch((e) => { delete _sessions[spec[0]]; throw e; });
  }
  return _sessions[spec[0]];
}

/* Serialize session.run calls per session. The deal-time pass fires three
   bots concurrently against the SAME session; onnxruntime-web 1.20.1's
   wasm backend races on concurrent first runs (TypeError reading '3'
   inside session.run), silently dropping 2 of 3 passes to heuristic.
   A promise chain per session makes every run strictly sequential. */
const _runChains = new Map(); // InferenceSession -> Promise chain
function _runSession(session, feeds) {
  const prev = _runChains.get(session) || Promise.resolve();
  const run = prev.then(() => session.run(feeds));
  _runChains.set(session, run.catch(() => {})); // keep chain alive on error
  return run;
}

function makeLocalBot(spec) {
  let warned = false;
  const fallback = (game, player, why) => {
    if (!warned) {
      warned = true;
      console.warn("local model unavailable (" + why + ") — heuristic fallback");
      if (window.onModelDown) window.onModelDown(why);
    }
    return heuristicChooseAction(game, player);
  };
  return {
    name: spec[1],
    chooseAction: (game, player, state) => {
      const legal = game.legalCards(player);
      if (!state || !state.playHistory) return Promise.reject(new Error("no play history"));
      return _getSession(spec)
        .then((session) => {
          const feats = encodeFeatures(
            stateFromGame(game, state.playHistory, state.passDir || 0),
            player, spec[2], state.passDir || 0);
          const tensor = new _ort.Tensor("float32", feats, [1, feats.length]);
          return _runSession(session, { features: tensor });
        })
        .then((out) => {
          const logits = out.logits.data; // flat Float32Array, length 52
          let best = -1, bestVal = -Infinity;
          for (const cid of legal) {
            if (logits[cid] > bestVal) { bestVal = logits[cid]; best = cid; }
          }
          if (best < 0) throw new Error("no legal card scored");
          return best;
        })
        .catch((e) => fallback(game, player, e.message));
    },
    pass: (hand, passDir, seat) => {
      if (!hand || hand.length !== 13) return Promise.resolve(heuristicPass(hand));
      if (passDir === 3) return Promise.resolve([]); // PASS_KEEP — no pass
      const doPass = async () => {
        const session = await _getSession(spec);
        const picks = [];
        for (let t = 0; t < 3; t++) {
          const feats = encodeFeatures(
            stateFromPass(hand, seat || 0), seat || 0, spec[2], passDir || 0, 1 + t);
          const tensor = new _ort.Tensor("float32", feats, [1, feats.length]);
          const out = await _runSession(session, { features: tensor });
          const logits = out.logits.data;
          let best = -1, bestVal = -Infinity;
          for (const c of hand) {
            if (picks.includes(c)) continue;
            if (logits[c] > bestVal) { bestVal = logits[c]; best = c; }
          }
          if (best < 0) throw new Error("no legal pass card");
          picks.push(best);
        }
        return picks;
      };
      return doPass().catch((e) => {
        if (!warned) {
          warned = true;
          console.warn("local pass unavailable (" + e.message + ") — heuristic fallback");
          if (window.onModelDown) window.onModelDown(e.message);
        }
        return heuristicPass(hand);
      });
    },
  };
}

/* Pre-warm the default (strongest) model on page load so the first deal's
   bot passes are not racing a cold CDN/model download. Fire-and-forget:
   failures surface through the normal fallback path on first use. */
if (typeof document !== "undefined") {
  _getSession(LOCAL_BOTS.mlp4m).catch(() => {});
}