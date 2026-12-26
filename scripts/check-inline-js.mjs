import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
assert.equal(scripts.length, 1, "Expected exactly one inline game script");
assert.ok(scripts[0][1].trim().length > 0, "Game script must not be empty");
new Function(scripts[0][1]);
assert.match(html, /localStorage\.setItem\('chausar-match'/, "Match persistence must be present");
assert.match(html, /captured\?/, "Capture feedback must be present");
assert.match(html, /p\.pawns\.every\(x=>x===53\)/, "A completed match must disable further rolls");
assert.match(html, /selectable\.includes\(i\)/, "Legal pawn choices must be visually highlighted");
console.log("Chausar smoke checks passed: inline JavaScript parses; persistence and capture logic are present.");
