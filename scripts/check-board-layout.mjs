import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const trackMatch = html.match(/const track=(\[[\s\S]*?\]);/);
const lanesMatch = html.match(/const lanes=(\[[\s\S]*?\]);/);
const homesMatch = html.match(/const homes=(\[[\s\S]*?\]);/);
const startsMatch = html.match(/const starts=(\[[^\]]+\])/);

assert.ok(trackMatch && lanesMatch && homesMatch && startsMatch, "Board geometry arrays must exist");
const track = JSON.parse(trackMatch[1]);
const lanes = JSON.parse(lanesMatch[1]);
const homes = JSON.parse(homesMatch[1]);
const starts = JSON.parse(startsMatch[1]);

const playableTrack = track.slice(0, 48);
assert.equal(playableTrack.length, 48, "The outer circuit must have 48 playable cells");
assert.equal(new Set(playableTrack.map(([x, y]) => `${x},${y}`)).size, 48, "Playable track cells must be unique");
assert.equal(starts.length, 4, "Each player needs one entry point");
assert.equal(new Set(starts).size, 4, "Player entry points must be distinct");
assert.equal(lanes.length, 4, "Each player needs a home lane");
assert.ok(lanes.every((lane) => lane.length === 5), "Each home lane must contain five cells");
assert.equal(homes.length, 4, "Each player needs a home yard");
assert.ok(homes.every((yard) => yard.length === 4), "Each home yard must contain four pawn positions");

for (const [x, y] of [...playableTrack, ...lanes.flat(), ...homes.flat()]) {
  assert.ok(Number.isInteger(x) && Number.isInteger(y), "Board coordinates must be integers");
  assert.ok(x >= 0 && x < 15 && y >= 0 && y < 15, "Board coordinates must stay inside the 15×15 board");
}

console.log("Board layout regression checks passed: 48 unique track cells, 4 entries, 4 home lanes and 4 yards.");
