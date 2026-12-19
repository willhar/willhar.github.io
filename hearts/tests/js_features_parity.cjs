/* Parity test: JS features.js vs Python features.py fixtures.
   Usage: node tests/js_features_parity.cjs
   Fixtures: ~/Desktop/hearts_project/runs/js_features_fixtures.json */
const fs = require("fs");
const path = require("path");
const { encodeFeatures } = require("../features.js");

const fixtures = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "..", "..", "..", "hearts_project", "runs", "js_features_fixtures.json"), "utf8")
);

let maxDiff = 0, failures = 0;
for (const fx of fixtures) {
  const state = {
    hands: fx.hands,
    table: fx.table.map((card, i) => ({ player: (fx.leader + i) % 4, card })),
    leader: fx.leader, leadSuit: fx.leadSuit,
    heartsAllowed: fx.heartsAllowed, firstTrick: fx.firstTrick,
    handSize: fx.handSize, penalties: fx.penalties,
    colHearts: fx.colHearts, colQueen: fx.colQueen, colJack: fx.colJack,
    playHistory: fx.playHistory,
  };
  for (const layout of ["passing", "passing_played"]) {
    const got = encodeFeatures(state, fx.actor, layout, fx.pass_dir);
    const want = fx.expected[layout];
    if (got.length !== want.length) {
      console.log(`FAIL ${fx.tag} ${layout}: length ${got.length} != ${want.length}`);
      failures++;
      continue;
    }
    for (let i = 0; i < got.length; i++) {
      const d = Math.abs(got[i] - want[i]);
      if (d > maxDiff) maxDiff = d;
      if (d > 1e-6) {
        console.log(`FAIL ${fx.tag} ${layout} idx ${i}: got ${got[i]} want ${want[i]}`);
        failures++;
        break;
      }
    }
  }
}
console.log(`${fixtures.length} fixtures, max |diff| = ${maxDiff}`);
console.log(failures ? `PARITY FAIL (${failures})` : "PARITY PASS");
process.exit(failures ? 1 : 0);
