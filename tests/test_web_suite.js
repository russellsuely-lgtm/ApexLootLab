"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const WEB_DIR = path.join(__dirname, "../docs");
let passed = 0;

function check(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

async function checkAsync(name, fn) {
  await fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

(async function main() {
  console.log("=== ApexLootLab Web & Heybox Mini-App Test Suite ===");

  const indexHtml = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
  const stylesCss = fs.readFileSync(path.join(WEB_DIR, "styles.css"), "utf8");
  const engineSrc = fs.readFileSync(path.join(WEB_DIR, "engine.js"), "utf8");
  const thresholdSrc = fs.readFileSync(path.join(WEB_DIR, "threshold.js"), "utf8");
  const topupSrc = fs.readFileSync(path.join(WEB_DIR, "topup.js"), "utf8");
  const heirloomSrc = fs.readFileSync(path.join(WEB_DIR, "heirloom.js"), "utf8");
  const adapterSrc = fs.readFileSync(path.join(WEB_DIR, "hb-adapter.js"), "utf8");
  const eventsSrc = fs.readFileSync(path.join(WEB_DIR, "events.js"), "utf8");
  const appSrc = fs.readFileSync(path.join(WEB_DIR, "app.js"), "utf8");

  // 1. Static Heybox Sandbox & DOM ID Audit
  check("Zero external http/https links in index.html & styles.css (CSP connect-src 'none' compliant)", () => {
    const htmlExt = indexHtml.match(/(?:href|src)\s*=\s*["']https?:\/\/[^"']+["']/gi);
    assert.equal(htmlExt, null, `Unexpected external links in HTML: ${htmlExt}`);
    const cssExt = stylesCss.match(/url\(\s*["']?https?:\/\//gi);
    assert.equal(cssExt, null, `Unexpected external url() in CSS: ${cssExt}`);
  });

  check("All static assets in index.html use strict './' relative paths (CDN subpath compliant)", () => {
    const refs = [...indexHtml.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]);
    for (const ref of refs) {
      if (ref.startsWith("#") || ref.startsWith("data:")) continue;
      assert.ok(ref.startsWith("./"), `Non-relative asset path: ${ref}`);
      const diskPath = path.join(WEB_DIR, ref.slice(2));
      assert.ok(fs.existsSync(diskPath), `Referenced asset missing on disk: ${ref}`);
    }
  });

  check("Every static DOM ID queried in JS exists in index.html", () => {
    const htmlIds = new Set([...indexHtml.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)].map(m => m[1]));
    const dynamicIds = new Set(["hb-toast"]);
    for (const [file, src] of [["events.js", eventsSrc], ["app.js", appSrc], ["hb-adapter.js", adapterSrc]]) {
      const matches = [
        ...src.matchAll(/\$\(\s*["']([a-zA-Z0-9_-]+)["']\s*\)/g),
        ...src.matchAll(/getElementById\(\s*["']([a-zA-Z0-9_-]+)["']\s*\)/g),
      ];
      for (const m of matches) {
        const id = m[1];
        if (dynamicIds.has(id)) continue;
        assert.ok(htmlIds.has(id), `ID #${id} used in ${file} not found in index.html`);
      }
    }
  });

  check("Public web bundle contains zero private records or external calculator credits", () => {
    const rules = require("../tests/public-copy.json");
    const forbidden = new RegExp(Object.values(rules).join("|"), "i");
    for (const [file, src] of [
      ["test_web_suite.js", fs.readFileSync(__filename, "utf8")],
      ["index.html", indexHtml],
      ["styles.css", stylesCss],
      ["engine.js", engineSrc],
      ["threshold.js", thresholdSrc],
      ["topup.js", topupSrc],
      ["heirloom.js", heirloomSrc],
      ["hb-adapter.js", adapterSrc],
      ["events.js", eventsSrc],
      ["app.js", appSrc],
    ]) {
      const hit = src.match(forbidden);
      assert.equal(hit, null, `Personal/internal data leaked in ${file}: "${hit?.[0]}"`);
    }
  });

  check("The public guide distinguishes ordinary pack assumptions, conditional intervals and tier odds", () => {
    assert.match(indexHtml, /区间只反映开箱本身的随机波动.*概率估计.*库存假设/);
    assert.match(indexHtml, /模型假设.*标准位.*25%/);
    assert.match(indexHtml, /已收齐填 0，留空按这批开不完计算/);
    assert.match(indexHtml, /未升级的普通箱/);
    assert.match(appSrc, /各色单独计算/);
    for (const id of ["stock-white", "stock-blue", "stock-purple", "stock-gold"]) {
      for (const prefix of ["", "ev-"]) {
        const field = indexHtml.match(new RegExp('<input[^>]*id="' + prefix + id + '"[^>]*>'))[0];
        assert.doesNotMatch(field, /\svalue=/);
      }
    }
  });

  check("Recharge shortcuts show only the selected price", () => {
    const buttons = [...indexHtml.matchAll(/<button\b[^>]*\bdata-tier4="(\d+)"[^>]*>([\s\S]*?)<\/button>/g)];
    assert.deepEqual(buttons.map(([, price]) => price), ["248", "238"]);
    for (const [, price, label] of buttons) assert.equal(label.trim(), "¥" + price);
  });

  check("Mobile controls, tabs and the single editable anniversary picker are wired up", () => {
    const options = indexHtml.match(/<select id="ev-mode">([\s\S]*?)<\/select>/)[1];
    assert.equal((options.match(/周年庆/g) || []).length, 1);
    assert.match(options, /value="anniversary">周年庆 .*36 件/);
    assert.doesNotMatch(options, /anniversary\d|20\d{2}|历年/);
    for (const tag of indexHtml.match(/<input[^>]*type="number"[^>]*>/g)) {
      assert.match(tag, /inputmode="(?:numeric|decimal)"/);
    }
    for (const [, id] of indexHtml.matchAll(/(?:data-jump|aria-controls|aria-labelledby)="([^"]+)"/g)) {
      assert.ok(indexHtml.includes('id="' + id + '"'), "Missing navigation target " + id);
    }
    for (const name of ["calc", "events", "heirloom"]) {
      assert.ok(indexHtml.includes('aria-labelledby="tab-' + name + '"'));
    }
  });

  check("EA pack rules, luck, and the scope of the estimate are visible without external assets", () => {
    assert.match(indexHtml, /EA 公布的规则.*两个标准位.*各有 25%/);
    assert.match(indexHtml, /30 箱保底.*不能保证拿到 600 金属/);
    assert.match(indexHtml, /运气/);
    assert.match(indexHtml, /免责声明.*非官方.*不保证.*购买建议/);
assert.match(indexHtml, /未经 EA、Respawn 或其授权方背书，亦与其无隶属关系/);
    assert.match(appSrc, /https:\/\/www\.ea\.com\/zh-hant\/games\/apex-legends\/apex-legends\/faq/);
    assert.doesNotMatch(appSrc + eventsSrc + adapterSrc, /\bfetch\s*\(|XMLHttpRequest|sendBeacon/);
  });

  // Load core algorithms in a clean VM sandbox
  const sandbox = { window: {}, console, Date, Math, Number, String, Array, Object, Map, Set, Int32Array, Float64Array, RangeError };
  sandbox.globalThis = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(engineSrc, sandbox, { filename: "engine.js" });
  vm.runInContext(thresholdSrc, sandbox, { filename: "threshold.js" });
  vm.runInContext(topupSrc, sandbox, { filename: "topup.js" });
  vm.runInContext(heirloomSrc, sandbox, { filename: "heirloom.js" });
  const E = sandbox.window.ApexLootEngine;

  // 2. Engine & Event Planner Tests
  check("Collection metal estimator handles arbitrary pack counts & monotonicity", () => {
    const low = E.estimateByCollection({ packs: 50, collectionRate: 20, particles: 800, seed: 42 });
    const high = E.estimateByCollection({ packs: 50, collectionRate: 92, particles: 800, seed: 42 });
    assert.equal(low.packs, 50);
    assert.ok(high.median > low.median, `Expected 92% rate median (${high.median}) > 20% rate median (${low.median})`);
  });

  check("Guaranteed and standard slots respect inventory, including exact 0% and 100% endpoints", () => {
    const empty = E.slotMetalRates(0);
    assert.deepEqual([...empty.guaranteed], [0, 0, 0, 0]);
    assert.deepEqual([...empty.standard], [0.25, 0.25, 0.25, 0.25]);
    const blue = E.slotMetalRates(90, "rarely", "blue");
    assert.deepEqual([...blue.guaranteed], [0, 1, 0, 0]);
    assert.deepEqual([...blue.standard], [0.25, 1, 0.25, 0.25]);
    assert.deepEqual([...E.collectionToMetalRates(100)], [1, 1, 1, 1]);
    assert.ok(Math.abs(E.collectionToMetalRates(80, "sometimes")[1] - 0.5) < 1e-10);
    const full = E.estimateByCollection({ packs: 20, collectionRate: 100 });
    const converted = full.components.reduce((sum, v, i) => sum + v / E.METAL_VALUES[i], 0);
    assert.ok(Math.abs(converted - 60) < 1e-9);
    const sim = E.createPackSimulator(83);
    for (const pack of sim.open(50, { poolMode: "none" }).lastPacks) {
      if (!pack.heirloom) assert.equal(pack.slots[0].isMetal, false);
    }
    for (const pack of sim.open(50, { poolMode: "blue" }).lastPacks) {
      if (!pack.heirloom) for (const [index, slot] of pack.slots.entries()) {
        if (slot.tier === 1) assert.equal(slot.isMetal, true);
        else if (index === 0) assert.equal(slot.isMetal, false);
      }
    }
  });

  check("Optional quality choices override only the requested tiers and cannot change a known inventory", () => {
    const hints = {common:"sometimes", epic:"sometimes", legendary:"sometimes"};
    for (const r of E.collectionToMetalRates(65, "sometimes", "estimate", hints)) {
      assert.ok(Math.abs(r - 0.5) < 1e-10);
    }
    const options = {packs:50, collectionRate:0, particles:100, seed:19};
    const overrides = {blueFeel:"always", qualityHints:{common:"always", epic:"always", legendary:"always"}};
    const known = E.estimateByCollection({...options, poolMode:"full"});
    assert.deepEqual(E.estimateByCollection({...options,...overrides}).samples, known.samples);
    assert.deepEqual(E.estimateByCollection({...options,...overrides, poolMode:"none"}).samples,
      E.estimateByCollection({...options, poolMode:"none"}).samples);
    assert.equal(E.createPackSimulator(19).open(50, overrides).newItems, 0);
  });

  check("Blue-only scenario agrees with the independent 100-pack theoretical baseline", () => {
    const result = E.estimateByCollection({ packs: 100, poolMode: "blue", collectionRate: 75 });
    // Theoretical 100-pack baseline for rare-exhausted pool: mean ~5,295, median ~5,220, P10/P90 ~4,635/6,075.
    for (const [actual, expected] of [[result.mean, 5295], [result.median, 5220], [result.low, 4635], [result.high, 6075]]) {
      assert.ok(Math.abs(actual - expected) < 80, actual + " vs " + expected);
    }
    assert.ok(Math.abs(result.components.reduce((sum, v) => sum + v, 0) - result.mean) < 1e-9);
    assert.ok(Math.abs(result.histogram.probability.reduce((sum, v) => sum + v, 0) - 1) < 1e-9);
    assert.throws(() => E.estimateByCollection({ packs: 0 }), RangeError);
  });

  check("Four inventories reproduce every preset, including its probability-weighted branch", () => {
    for (const packs of [20, 100]) {
      for (const [mode, counts] of [
        ["none", [null, null, null, null]], ["blue", [null, 0, null, null]],
        ["whiteBlue", [0, 0, null, null]], ["throughEpic", [0, 0, 0, null]],
        ["throughEpic", [0, 0, 0, 5]], ["full", [0, 0, 0, 0]],
      ]) {
        const before = E.estimateByCollection({ packs, poolMode: mode, legendaryLeft: counts[3] });
        const manual = E.estimateByCollection({ packs, poolMode: "inventory", remainingByTier: counts,
          collectionRate: 99, blueFeel: "always", qualityHints: { common: "always" }, legendaryLeft: 4 });
        assert.deepEqual(manual.samples, before.samples);
        assert.deepEqual(manual.pmf, before.pmf);
        assert.deepEqual(manual.components, before.components);
        assert.deepEqual(manual.rates, before.rates);
        assert.deepEqual(manual.projection, before.projection);
        assert.equal(manual.mean, before.mean);
        assert.deepEqual([...manual.remainingByTier], counts);
        const { inventory, components } = manual.projection;
        const slots = inventory.reduce((a, r, t) => a + r.newItems + components[t] / E.METAL_VALUES[t], 0);
        assert.ok(Math.abs(slots - 3 * packs) < 1e-8);
        inventory.forEach((r, i) => {
          if (counts[i] === null) {
            assert.equal(r.completion, null);
            assert.equal(r.converted, 0);
          } else if (counts[i] === 0) {
            assert.equal(r.completion, 1);
            assert.equal(r.newItems, 0);
          }
        });
      }
    }
    for (const bad of [[1], [0, 1, 2, 3, 4], "1234", new Array(4),
      ...[-1, 1.25, NaN, Infinity, true, "5", 1000001].map(n => [0, n, 1, null])]) {
      assert.throws(() => E.initialInventory("inventory", bad), RangeError);
    }
    assert.deepEqual([...E.initialInventory("inventory", ["", 0, 1000000, null])], [null, 0, 1000000, null]);
  });

  check("Tier opportunities, conversion and probability mass agree with the stationary reference", () => {
    for (const n of [1, 29, 30, 100, 500]) {
      const { attempts, means } = E.stockReference(n);
      assert.ok(Math.abs(attempts.reduce((a, x) => a + x) - 2.5 * n) < 1e-8);
      const stages = [means.none, means.blue, means.whiteBlue, means.throughEpic, means.full];
      [1, 0, 2, 3].forEach((t, i) => {
        assert.ok(Math.abs(stages[i+1] - stages[i] - attempts[t] * E.METAL_VALUES[t]) < 1e-8);
      });
    }
    const { attempts, means } = E.stockReference(100);
    [103.960246, 121.865016, 17.265823, 6.908914].forEach((x, t) => assert.ok(Math.abs(attempts[t] - x) < 1e-5));
    for (const k of [null, 0, 1, 5, 30, 301]) {
      const f = E.estimateByCollection({ packs: 100, poolMode: "inventory", remainingByTier: [0, 0, 0, k] });
      const gold = f.projection.inventory[3];
      assert.ok(Math.abs(f.pmf.reduce((a, b) => a + b) - 1) < 1e-10);
      assert.ok(Math.abs(f.mean + gold.newItems * 600 - means.full) < 1e-7);
      assert.ok(Math.abs(f.mean - gold.converted - means.throughEpic) < 1e-7);
      if (k > 0) {
        const prior = E.estimateByCollection({ packs: 100, poolMode: "throughEpic", legendaryLeft: k - 1 });
        // A further missing item costs its value iff there are at least k attempts.
        assert.ok(Math.abs(prior.mean - f.mean - 600 * gold.completion) < 1e-7);
      }
    }
  });

  check("Partial stock conserves every slot and reprices paired trials without contaminating the cache", () => {
    const left = [104, 122, 17, 7];
    const run = stock => E.estimateByCollection({ packs: 100, poolMode: "inventory", remainingByTier: stock });
    const base = run(left);
    const copy = run([...left]);
    base.samples[0] = -500;
    base.remainingByTier[0] = 0;
    base.projection.inventory[1].newItems = -1;
    assert.equal(left[0], 104);
    const f = run(left);
    assert.deepEqual(f.samples, copy.samples);
    assert.deepEqual(f.projection, copy.projection);
    const short = E.estimateByCollection({ packs: 100, poolMode: "inventory", remainingByTier: left, particles: 1 });
    assert.deepEqual(f.rates, short.rates);
    let slots = 0;
    f.projection.inventory.forEach((row, t) => {
      const value = E.METAL_VALUES[t];
      const next = run(left.map((k, i) => k + (t === i ? 1 : 0)));
      const prev = run(left.map((k, i) => k - (t === i ? 1 : 0)));
      assert.ok(next.samples.every((v, i) => v <= f.samples[i] && v >= f.samples[i] - value));
      assert.ok(Math.abs(prev.projection.mean - f.projection.mean - value * row.completion) < 1e-8);
      assert.ok(row.newItems > 0 && row.newItems <= left[t] && row.converted > 0);
      assert.ok(row.completion > 0.35 && row.completion < 0.65);
      const paid = f.projection.components[t] / value;
      assert.ok(Math.abs(f.rates[t] - paid / (paid + row.newItems)) < 1e-10);
      slots += row.newItems + f.projection.components[t] / value;
    });
    assert.ok(Math.abs(slots - 300) < 1e-9);
    assert.ok(Math.abs(f.components.reduce((a, x) => a + x) - f.mean) < 1e-9);
  });

  check("Individual completion probabilities are independent of Monte Carlo noise and straddle their limits", () => {
    const run = (stock, particles, seed) => E.estimateByCollection({packs: 100, poolMode: "inventory",
      remainingByTier: stock, particles, seed}).projection;
    for (const [p, thresholds] of [[0.9, [95, 113, 12, 4]], [0.5, [104, 122, 17, 7]]]) {
      const at = E.completionLimits(100, p);
      assert.deepEqual([...at], thresholds);
      const first = run(at, 1, 7);
      assert.deepEqual(first, run(at, 750, 16));
      assert.ok(first.inventory.every(r => r.completion >= p));
      assert.ok(run(at.map(k => k+1), 2, 13).inventory.every(r => r.completion < p));
    }
    const impossible = run([201, 301, 301, 301], 1, 42);
    assert.ok(impossible.inventory.every(r => r.completion === 0 && r.converted === 0));
    const partial = run([null, 120, null, null], 1, 42);
    assert.ok(Math.abs(partial.inventory[1].completion - 0.6381) < 0.0001);
    assert.ok(Math.abs(partial.mean - 1749.36) < 0.1);
    assert.throws(() => E.completionLimits(0), RangeError);
    assert.throws(() => E.completionLimits(100, 1), RangeError);
  });

  check("Finite legendary inventory resets per trial and converts only exhausted cosmetic draws", () => {
    const base = { packs: 500, particles: 24, seed: 42, poolMode: "throughEpic" };
    const abundant = E.estimateByCollection(base);
    const full = E.estimateByCollection({ ...base, poolMode: "full" });
    const empty = E.estimateByCollection({ ...base, legendaryLeft: 0 });
    assert.deepEqual([...empty.samples], [...full.samples]);
    assert.deepEqual([...empty.components], [...full.components]);
    assert.deepEqual([...E.estimateByCollection({ ...base, legendaryLeft: null }).samples], [...abundant.samples]);

    // The same draws run through both endpoint profiles. Even the smallest
    // full total exceeds the largest uncapped total by more than 3 gold drops.
    const gold = E.METAL_VALUES[3];
    assert.ok(full.samples[0] - abundant.samples.at(-1) > 3 * gold);
    const threeLeft = E.estimateByCollection({ ...base, legendaryLeft: 3 });
    assert.deepEqual([...threeLeft.samples], Array.from(full.samples, amount => amount - 3 * gold));
    assert.deepEqual([...threeLeft.components.slice(0, 3)], [...full.components.slice(0, 3)]);
    assert.equal(threeLeft.components[3], full.components[3] - 3 * gold);

    const brief = { ...base, packs: 5 };
    const enough = E.estimateByCollection({ ...brief, legendaryLeft: 15 });
    assert.deepEqual([...enough.samples], [...E.estimateByCollection(brief).samples]);
    const blue = { ...brief, poolMode: "blue" };
    assert.deepEqual([...E.estimateByCollection({ ...blue, legendaryLeft: 0 }).samples],
      [...E.estimateByCollection(blue).samples]);

    const live = E.createPackSimulator(42);
    const settings = { poolMode: "throughEpic", legendaryLeft: 3 };
    for (let i = 0; i < 4; i++) {
      const snap = live.open(50, settings);
      assert.equal(snap.legendaryLeft + snap.newItems, 3);
    }
    assert.equal(live.snapshot().legendaryLeft, 0);
    live.reset(0, 42);
    assert.equal(live.open(1, settings).legendaryLeft + live.snapshot().newItems, 3);
  });

  const toTiers = key => E.EVENT_PRESETS[key].map(([count, coins]) => ({ count, coins }));

  check("Anniversary milestones charge the historical price at every tier boundary", () => {
    for (const [year, total, expected] of [
      [2025, 30900, [[0, 500], [5, 500], [6, 700], [12, 700], [13, 1000], [35, 1000]]],
      [2026, 29300, [[0, 100], [2, 100], [3, 200], [4, 200], [5, 700], [12, 700], [13, 1000], [35, 1000]]],
    ]) {
      const base = { mode: "packs", tiers: toTiers("anniversary" + year), metalPrice: 1650 };
      const plan = E.calculateEventBudget(base);
      assert.equal(plan.remaining, 36);
      assert.equal(plan.coins, total);
      assert.equal(E.calculateEventBudget({ ...base, free: 1, metals: 1650 }).coins, total - 2000);
      for (const [owned, price] of expected) {
        const now = E.calculateEventBudget({ ...base, owned });
        const next = E.calculateEventBudget({ ...base, owned: owned + 1 });
        assert.equal(now.coins - next.coins, price);
      }
    }
  });
  const gameOffers = E.TOP_UPS.game.map(([coins, cents]) => ({ coins, cents }));
  check("Event budgets account for free packs, progress, wallet and metals", () => {
    for (const [key, owned, coins, metals, free, cost, gap, regularCents] of [
      ["cipher", 0, 0, 0, 0, 20500, 20500, 92800],
      ["cipher", 5, 1200, 6000, 0, 18300, 17100, 79600],
      ["cipher", 2, 0, 1650, 0, 19800, 19800, 89400],
      ["godzilla", 0, 0, 0, 0, 29600, 29600, 129400],
      ["godzilla", 5, 1200, 6000, 0, 25200, 24000, 106400],
      ["godzilla", 2, 0, 1650, 0, 28300, 28300, 129400],
      ["godzilla", 0, 0, 6000, 2, 24600, 24600, 109400],
    ]) {
      const c = E.compareEventRoutes({ mode: "packs", tiers: toTiers(key), owned, coins, metals, free }, [0]);
      assert.equal(c.direct.coins, cost);
      assert.equal(c.direct.coinGap, gap);
      assert.equal(E.planRecharges(c, gameOffers).direct.cents, regularCents);
      assert.equal(c.direct.metalsUsed + c.direct.metalsLeft, metals);
    }
    assert.equal(E.calculateEventBudget({ mode: "packs", tiers: toTiers("cipher"), target: 52 }).coins, 20000);
  });

  check("100-pack incremental savings include only whole additional redemptions", () => {
    const sampleGain = 6000;
    for (const [key, paid, total, threshold] of [["cipher", 19000, 25700, 23100], ["godzilla", 26600, 33300, 11550]]) {
      const input = { mode: "packs", tiers: toTiers(key), packCount: 100, packPrice: 6700 };
      const c = E.compareEventRoutes(input, [sampleGain]);
      assert.equal(c.opened.metalPacks, 3);
      assert.equal(c.opened.metalsLeft, 1050);
      assert.equal(c.opened.eventCoins, paid);
      assert.equal(c.opened.coins, total);
      assert.equal(c.cheaperAt, threshold);
      assert.equal(E.compareEventRoutes(input, [threshold - 1]).cheaper, 0);
      assert.equal(E.compareEventRoutes(input, [threshold]).cheaper, 1);
      const withBalance = E.compareEventRoutes({ ...input, metals: 6000 }, [sampleGain]);
      assert.equal(withBalance.opened.metalPacks - withBalance.direct.metalPacks, 4);
      assert.equal(withBalance.meanExtraMetalPacks, 4);
      assert.equal(withBalance.opened.metalsLeft, 450);
      assert.equal(withBalance.cheaperAt, threshold - 1050);
    }
    const tail = { mode: "packs", tiers: toTiers("godzilla"), owned: 13, packPrice: 6700 };
    for (const [metals, extraPacks, extraCost, left] of [[599, 3, 3700, 1649], [600, 4, 2700, 0]]) {
      const c = E.compareEventRoutes({ ...tail, metals }, [sampleGain]);
      assert.deepEqual([c.meanExtraMetalPacks, c.extraCost, c.opened.metalsLeft], [extraPacks, extraCost, left]);
    }
    // Win by 300 coins twice, lose by 700 once: winning most rounds can still cost more on average.
    const majorityWon = E.compareEventRoutes({ ...tail, metals: 1500 }, [9900, 10050, 10050]);
    assert.equal(majorityWon.cheaper, 2 / 3);
    assert.equal(majorityWon.extraCost, 100 / 3);
  });

  check("A 5,800-metal drop reverses the decision at half-price crafting", () => {
    const base = { mode: "classic", epic: 12, legendary: 12, bundles: ["large", "small"], packPrice: 6700 };
    const normal = E.compareEventRoutes(base, [5800]);
    const half = E.compareEventRoutes({ ...base, epicCost: 400, legendaryCost: 1200 }, [5800]);
    assert.equal(normal.direct.coins, 15900);
    assert.equal(normal.opened.coins, 17700);
    assert.equal(normal.cheaperAt, 8000);
    assert.equal(half.direct.coins, 15900);
    assert.equal(half.opened.coins, 14200);
    assert.equal(half.cheaperAt, 4000);
    assert.equal(half.opened.metalsLeft, 1000);
    assert.equal(half.opened.bundles.length, 2);
    assert.equal(half.cheaper, 1);
  });

  check("Whole packs, long-term value and actual savings have distinct thresholds", () => {
    const base = { mode: "packs", tiers: toTiers("godzilla"), packCount: 100, packPrice: 6700 };
    for (const [gain, offset, extra, perPack, left] of [
      [6000, 3000, 3700, 37, 1050],
      [9900, 6000, 700, 7, 0],
      [11055, 6000, 700, 7, 1155],
      [11550, 7000, -300, -3, 0],
    ]) {
      const c = E.compareEventRoutes(base, [gain]);
      const m = c.milestones;
      assert.deepEqual([m.wholeUnits, m.wholeAt, m.equivalents[0].gain, c.cheaperAt], [6, 9900, 11055, 11550]);
      assert.deepEqual([c.meanOffset, c.extraCost, c.extraPerPack, c.meanMetalsLeft], [offset, extra, perPack, left]);
    }
    const initial = E.compareEventRoutes({ ...base, metals: 1500 }, [10050]);
    assert.equal(initial.milestones.wholeAt, 8400);
    assert.equal(initial.milestones.equivalents[0].gain, 11055);
    assert.equal(initial.cheaperAt, 10050);
    assert.equal(initial.extraCost, -300);
    assert.equal(initial.extraMetalsLeft, -1500);
    const sim = E.compareEventRoutes(base, [6000, 9900, 11055, 11550]);
    assert.deepEqual([sim.extraCost, sim.extraPerPack, sim.meanMetalsLeft], [1200, 12, 551.25]);
    assert.deepEqual([sim.opened.metalGain, sim.opened.metalsLeft], [11055, 1155]);
    assert.equal(sim.meanExtraMetalPacks, 5.5);
  });

  check("Tier boundaries, event caps, ties and bundles preserve the future-value reference", () => {
    const base = {
      mode: "packs", tiers: [{ count: 2, coins: 100 }, { count: 2, coins: 700 }, { count: 2, coins: 1000 }],
      packPrice: 2250, metalPrice: 1650, metals: 1500, free: 1,
    };
    const kept = E.compareEventRoutes(base, [3450]);
    assert.deepEqual([kept.direct.coins, kept.milestones.wholeOffset, kept.milestones.wholeAt], [2600, 1700, 1800]);
    assert.equal(kept.cheaperAt, 3450); // 1,000 + 700 + 700 = 2,400.
    assert.equal(kept.extraCost, -150);
    const first = E.compareEventRoutes({ ...base, freeFirst: true }, [3450]);
    assert.deepEqual([first.milestones.wholeOffset, first.milestones.savingOffset, first.extraCost], [2000, 2700, -450]);
    for (const c of [kept, first]) assert.equal(c.milestones.equivalents[0].gain, 3713);
    const capped = E.compareEventRoutes({ ...base, owned: 5, free: 0, packPrice: 6700, metals: 0 }, [11055]);
    assert.deepEqual([capped.direct.coins, capped.meanOffset, capped.extraCost, capped.meanMetalsLeft], [1000, 1000, 5700, 9405]);
    assert.equal(capped.cheaperAt, null);
    assert.equal(capped.milestones.equivalents[0].gain, 11055);
    const tieOnly = E.compareEventRoutes({ ...base, owned: 5, free: 0, packPrice: 1000, metals: 0 }, [1650]);
    assert.deepEqual([tieOnly.breakEven, tieOnly.cheaperAt, tieOnly.extraCost], [1650, null, 0]);
    const ownedPacks = E.compareEventRoutes({ ...base, packPrice: 0 }, [150]);
    assert.deepEqual([ownedPacks.milestones.equivalents[0].gain, ownedPacks.extraCost], [0, -1000]);
    const half = E.compareEventRoutes({ mode: "classic", epic: 12, legendary: 12, epicCost: 400,
      legendaryCost: 1200, bundles: ["large", "small"] }, [5800]);
    assert.deepEqual(Array.from(half.milestones.equivalents, ref => ref.gain), [3829, 11486]);
    assert.deepEqual([half.cheaperAt, half.extraPerPack], [4000, -17]);
  });

  check("Average cost uses each redemption step, with ties, unattainable thresholds and capped targets", () => {
    const input = { mode: "packs", tiers: [{ count: 5, coins: 500 }], packCount: 20, packPrice: 500 };
    const c = E.compareEventRoutes(input, [0, 1649, 1650, 3300]);
    assert.equal(c.mean, (3000 + 3000 + 2500 + 2000) / 4);
    assert.equal(c.opened.coins, c.median);
    assert.equal(c.cheaper, 0.25);
    assert.equal(c.equal, 0.25);
    assert.equal(c.dearer, 0.5);
    assert.equal(c.breakEven, 1650);
    assert.equal(c.cheaperAt, 3300);
    const tooFew = E.compareEventRoutes({ ...input, packCount: 1 }, [0]);
    assert.equal(tooFew.cheaperAt, null);
    assert.equal(tooFew.breakEven, 1650);
    const done = E.compareEventRoutes({ ...input, owned: 4, target: 4 }, [1650]);
    assert.equal(done.opened.coins, 0);
    assert.equal(done.opened.metalGain, 0);
    assert.equal(done.cheaperAt, null);
    const covered = E.compareEventRoutes({ ...input, owned: 3, free: 10 }, [3300]);
    assert.equal(covered.direct.free, 2);
    assert.equal(covered.direct.coins, 0);
    assert.equal(covered.opened.metalPacks, 0);
    assert.equal(covered.breakEven, null);
    for (const [count, price] of [[20, 1000], [50, 3500], [100, 6700], [120, 12000]]) {
      assert.equal(E.compareEventRoutes({ mode: "packs", tiers: toTiers("cipher"), packCount: count }, [0]).opened.packPrice, price);
    }
  });

  check("Hundred-pack inventory cutoff matches weighted costs on both sides of strict savings", () => {
    const base = { mode: "packs", tiers: toTiers("godzilla"), owned: 13 };
    const withFree = { mode: "packs", tiers: toTiers("marked"), owned: 6, metals: 1500, free: 7, packPrice: 6550 };
    function simulate(input, legendaryLeft) {
      const f = E.estimateByCollection({ packs: 100, poolMode: "throughEpic", legendaryLeft });
      return E.compareEventForecast({ ...input, packCount: 100 }, f);
    }

    for (const [input, last] of [[base, 4], [{ ...base, packPrice: 8100 }, 0], [withFree, 5]]) {
      const cutoff = E.hundredPackThreshold(input);
      assert.equal(cutoff.kind, "limit");
      assert.equal(cutoff.maxLegendaryLeft, last);
      const atLimit = simulate(input, last);
      assert.equal(cutoff.cheaperAt, atLimit.cheaperAt);
      assert.ok(atLimit.extraCost < 0);
      assert.ok(simulate(input, last + 1).extraCost >= 0);
    }

    // Spending the free packs first leaves more high-priced slots for metals to offset.
    const first = { ...withFree, freeFirst: true };
    assert.equal(E.hundredPackThreshold(first).kind, "all");
    assert.ok(simulate(first, null).extraCost < 0);
    const tie = { ...base, owned: 34, packPrice: 1000 };
    assert.equal(simulate(tie, 0).extraCost, 0);
    assert.equal(E.hundredPackThreshold(tie).kind, "none");
    assert.equal(E.hundredPackThreshold(tie).cheaperAt, null);
    const costly = { mode: "packs", tiers: toTiers("cipher") };
    assert.ok(simulate(costly, 0).extraCost > 0);
    assert.equal(E.hundredPackThreshold(costly).kind, "none");
    assert.equal(E.hundredPackThreshold(costly).cheaperAt, 23100);
  });

  check("Weighted hundred-pack distribution agrees with independent probability recursion near break-even", () => {
    const base = { mode: "packs", tiers: toTiers("anniversary2026"), packCount: 100, packPrice: 6700 };
    const pmf = sandbox.window.ApexHundredDistribution.distribution;
    for (const k of [0, 4, 5, 12, 300]) {
      assert.ok(Math.abs(pmf(k).reduce((a,b) => a+b, 0) - 1) < 1e-10);
      assert.ok(pmf(k).every(v => v >= 0));
    }
    for (const [legendaryLeft, metals, delta, chance, limit] of [
      [4, 0, -116.1273, 0.62394, 4], [5, 0, 210.3566, 0.45879, 4],
      [5, 340, 4.374544697, 0.562197652, 4], [5, 355, -4.7398, 0.56688, 5],
    ]) {
      const forecast = E.estimateByCollection({ packs: 100, poolMode: "throughEpic", legendaryLeft, particles: 5 });
      const input = { ...base, metals };
      const c = E.compareEventForecast(input, forecast);
      assert.equal(c.exact, true);
      assert.equal(c.margin, 0);
      assert.ok(Math.abs(forecast.components.reduce((a,b)=>a+b) - forecast.mean) < 1e-7);
      assert.ok(Math.abs(forecast.histogram.probability.reduce((a,b)=>a+b) - 1) < 1e-10);
      assert.equal(forecast.median, c.opened.metalGain);
      assert.ok(Math.abs(c.extraCost - delta) < 0.0001);
      assert.ok(Math.abs(c.cheaper - chance) < 0.00001);
      assert.equal(E.hundredPackThreshold(input).maxLegendaryLeft, limit);
      const pay = E.planRecharges(c, [{coins: 1, cents: 1}]);
      assert.ok(Math.abs(pay.meanCents - c.mean) < 1e-7);
      assert.ok(Math.abs(pay.cheaper - c.cheaper) < 1e-10);
      assert.equal(pay.marginCents, 0);
    }
  });

  check("Monte Carlo error distinguishes an uncertain lead from deterministic or hand-entered savings", () => {
    const base = { mode: "packs", tiers: toTiers("anniversary2026"), packCount: 100, packPrice: 6700 };
    const forecast = E.estimateByCollection({packs: 100, collectionRate: 95});
    const c = E.compareEventForecast(base, forecast);
    assert.equal(c.exact, false);
    assert.ok(c.margin > Math.abs(c.extraCost) && c.uncertain);
    const pay = E.planRecharges(c, [{coins: 1, cents: 1}]);
    assert.equal(pay.uncertain, true);
    for (const samples of [[11550], [11550, 11550], [9900]]) {
      const manual = E.compareEventRoutes(base, samples);
      assert.equal(manual.uncertain, false);
      assert.equal(manual.margin, 0);
    }
  });

  check("Godzilla 35-slot preset & free-pack ordering math", () => {
    const tiers = E.EVENT_PRESETS.godzilla.map(([count, coins]) => ({ count, coins }));
    const totalSlots = tiers.reduce((s, t) => s + t.count, 0);
    assert.equal(totalSlots, 35);

    const keepLast = E.calculateEventBudget({
      mode: "packs", tiers, owned: 0, target: 35, free: 2, freeFirst: false, metals: 0, coins: 0, metalPrice: 1650,
    });
    const useFirst = E.calculateEventBudget({
      mode: "packs", tiers, owned: 0, target: 35, free: 2, freeFirst: true, metals: 0, coins: 0, metalPrice: 1650,
    });
    assert.equal(keepLast.coins, 27600);
    assert.equal(useFirst.coins, 29300);
  });

  check("Classic 24-item event with Anniversary Half-Price crafting (400 / 1,200) & bundles", () => {
    const res = E.calculateEventBudget({
      mode: "classic", epic: 12, legendary: 12, epicCost: 400, legendaryCost: 1200,
      packCoins: 700, bundles: ["large", "small"], metals: 4800, coins: 0, free: 0,
    });
    assert.equal(res.crafted.epic, 12);
    assert.equal(res.crafted.legendary, 0);
    assert.equal(res.bundles.length, 2); // 5000 (1+7) + 2500 (1+3) = 12 slots -> covers all 12 remaining legendaries!
    assert.equal(res.coins, 7500);
  });

  check("Arbitrary promo pack route comparison (20 packs @ 1,000 coins & 50 packs @ 3,500 coins)", () => {
    const tiers = E.EVENT_PRESETS.marked.map(([count, coins]) => ({ count, coins }));
    for (const [packCount, packPrice] of [[20, 1000], [50, 3500], [100, 6700]]) {
      const est = E.estimateByCollection({ packs: packCount, collectionRate: 75, particles: 600, seed: 99 });
      const cmp = E.compareEventRoutes({
        mode: "packs", tiers, owned: 0, target: 29, free: 2, freeFirst: false,
        metals: 400, coins: 0, packCount, packPrice,
      }, est.samples);
      assert.equal(cmp.packCount, packCount);
      assert.equal(cmp.opened.packCount, packCount);
      assert.ok(Math.abs(cmp.cheaper + cmp.equal + cmp.dearer - 1) < 1e-9);
    }
  });

  check("Classic planner matches exhaustive bundle and craft choices, including half-price and free packs", () => {
    for (const epic of [0, 5, 12]) for (const legendary of [1, 2, 12]) {
      for (const free of [0, 2, 5]) for (const metals of [0, 399, 800, 4800, 6000, 9600, 20000]) {
        for (const epicCost of [400, 800]) {
          const legendaryCost = epicCost * 3;
          const input = { mode: "classic", epic, legendary, free, metals, epicCost, legendaryCost, bundles: ["large", "small"] };
          const actual = E.calculateEventBudget(input);
          let best = Infinity, least = Infinity;
          for (let large = 0; large <= 1; large++) for (let small = 0; small <= 1; small++) {
            for (let purple = 0; purple <= epic; purple++) for (let gold = 0; gold + large + small <= legendary; gold++) {
              const used = purple * epicCost + gold * legendaryCost;
              const singles = Math.max(0, epic + legendary - free) - purple - gold - 8 * large - 4 * small;
              if (used > metals || singles < 0) continue;
              const cost = 5000 * large + 2500 * small + 700 * singles;
              if (cost < best || (cost === best && used < least)) [best, least] = [cost, used];
            }
          }
          assert.equal(actual.coins, best);
          assert.equal(actual.metalsUsed, least);
        }
      }
    }
  });

  check("Cash and coin savings differ, with wallet used once and one first purchase across outcomes", () => {
    const tiers = [{ count: 4, coins: 100 }];
    const c = E.compareEventRoutes({ mode: "packs", tiers, coins: 50, packPrice: 100 }, [0, 1650, 3300, 6600]);
    const pay = E.planRecharges(c, gameOffers);
    assert.equal(c.cheaper, 0.5);
    assert.equal(pay.cheaper, 0);
    assert.equal(pay.equal, 1);
    assert.equal(pay.meanCents, 3400);
    assert.equal(pay.opened.left, 50 + 500 - c.opened.coins);
    const rich = E.compareEventRoutes({ mode: "packs", tiers, coins: 500, packPrice: 100 }, [0, 6600]);
    const free = E.planRecharges(rich, gameOffers, { discount: 10, fee: 3800, autoMember: true });
    assert.equal(free.direct.cents + free.meanCents, 0);
    assert.equal(free.opened.membership, 0);
    const twoStages = E.compareEventRoutes({ mode: "packs", tiers: [{ count: 2, coins: 500 }], packPrice: 500 }, [0, 3300]);
    const policy = E.planRecharges(twoStages, [{ coins: 500, cents: 500 }, { coins: 1500, cents: 750 }]);
    assert.equal(policy.opened.first.coins, 1500);
    assert.equal(policy.meanCents, 750); // Hindsight would incorrectly claim (500 + 750) / 2.
  });

  check("Auto membership can wait for the drop, never charging a fee twice", () => {
    const c = E.compareEventRoutes({ mode: "packs", tiers: [{ count: 10, coins: 1000 }],
      coins: 1000, packCount: 20, packPrice: 1000 }, [0, 14850]);
    const offers = [{ coins: 1000, cents: 10000 }];
    const plan = E.planRecharges(c, offers, { discount: 10, fee: 3800, autoMember: true });
    assert.equal(plan.direct.cents, 84800);
    assert.equal(plan.meanCents, (93800 + 10000) / 2);
    assert.equal(plan.opened.first.coins, 0);
    assert.equal(plan.opened.membership, 0);
    assert.equal(plan.cheaper, 0.5);
    const large = E.compareEventRoutes({ mode: "packs", tiers: toTiers("cipher") }, [6000]);
    const both = E.planRecharges(large, gameOffers, { discount: 10, fee: 3800, autoMember: true });
    assert.equal(both.direct.cents, 87320);
    assert.equal(both.opened.cents, 108380);
    assert.equal(both.opened.first.cents + both.opened.second.cents + 3800, both.opened.cents);
  });

  // 3. Top-up DP, EA Web Store & Smart Upsell Tests
  check("EA Web Store 6 tiers pre-filled & Smart Upsell Nudge (¥248/¥238 -> ¥298)", () => {
    assert.equal(E.TOP_UPS.web.length, 6);
    for (const [coins, cents] of E.TOP_UPS.web) {
      assert.ok(Number.isInteger(coins) && coins > 0);
      assert.ok(Number.isInteger(cents) && cents > 0);
    }

    const comp = {
      direct: { coins: 4000, coinGap: 4000 },
      opened: { coins: 6700, packPrice: 6700 },
      wallet: 0,
      costCounts: new Map([[6700, 1]]),
      n: 1,
    };
    const offers248 = E.TOP_UPS.game.map(([coins, cents]) => ({ coins, cents }));
    const r248 = E.planRecharges(comp, offers248);
    assert.equal(r248.direct.cents, 24800);
    assert.ok(r248.direct.upsell, "Expected upsell on ¥248 tier");
    assert.equal(r248.direct.upsell.extraCents, 5000);
    assert.equal(r248.direct.upsell.extraCoins, 2350);

    const offers238 = E.TOP_UPS.game.map(([coins, cents], i) => ({ coins, cents: i === 3 ? 23800 : cents }));
    const r238 = E.planRecharges(comp, offers238);
    assert.equal(r238.direct.cents, 23800);
    assert.ok(r238.direct.upsell, "Expected upsell on ¥238 tier");
    assert.equal(r238.direct.upsell.extraCents, 6000);
    assert.equal(r238.direct.upsell.extraCoins, 2350);

    // No false upsell when already buying 6,700 @ ¥298
    const comp6000 = { ...comp, direct: { coins: 6000, coinGap: 6000 } };
    const r6000 = E.planRecharges(comp6000, offers248);
    assert.equal(r6000.direct.cents, 29800);
    assert.equal(r6000.direct.upsell, null);

    // Include the monthly fee when comparing recharge plans for 20,500 coins.
    const comp20500 = { ...comp, direct: { coins: 20500, coinGap: 20500 } };
    const regLarge = E.planRecharges(comp20500, offers248);
    const memLarge = E.planRecharges(comp20500, offers248, { discount: 10, fee: 3800 });
    assert.equal(regLarge.direct.cents, 92800); // 3 × 6,700 + 500 = 20,600 coins.
    assert.equal(memLarge.direct.cents, 87320); // 928 * 0.9 = 835.2 + 38 = 873.20 RMB!
    assert.ok(memLarge.direct.cents < regLarge.direct.cents);
  });

  // 4. Heirloom Level 1..2000 Progression & Live Pack Simulator Tests
  check("Official Apex Level 1..2000 (Prestige 0..3) free pack formula exactness", () => {
    assert.equal(E.packsFromLevel(0, 1).packs, 0);
    assert.equal(E.packsFromLevel(0, 20).packs, 19);
    assert.equal(E.packsFromLevel(0, 300).packs, 159);
    assert.equal(E.packsFromLevel(0, 500).packs, 199);
    assert.equal(E.packsFromLevel(1, 1).packs, 199);
    assert.equal(E.packsFromLevel(1, 2).packs, 200);
    assert.equal(E.packsFromLevel(1, 100).packs, 209);
    assert.equal(E.packsFromLevel(1, 102).packs, 210);
    assert.equal(E.packsFromLevel(1, 198).packs, 222);
    assert.equal(E.packsFromLevel(1, 300).packs, 239);
    assert.equal(E.packsFromLevel(1, 400).packs, 264);
    assert.equal(E.packsFromLevel(1, 500).packs, 314);
    assert.equal(E.packsFromLevel(2, 500).packs, 429);
    assert.equal(E.packsFromLevel(3, 500).packs, 544);
    assert.equal(E.packsFromLevel(3, 500).nextGainIn, null);

    const hl = E.calculateHeirloomProgress({
      mode: "direct", directOpened: 420, promoPacks: 100,
    });
    assert.equal(hl.current, 420);
    assert.equal(hl.remaining, 80);
    assert.equal(hl.afterPromo, 20);
    assert.equal(hl.remainingAfterPromo, 480);
    assert.equal(hl.hitsGuaranteeWithPromo, true);
  });

  check("Opening estimates use the exact target including the boundary, not a histogram bin", () => {
    const E0 = E.estimateByCollection({ packs: 100, collectionRate: 50, particles: 3500, seed: 20260101 });
    assert.equal(E.metalGoalProbability(E0, 1650), 2846 / 3500);
    assert.equal(E.metalGoalProbability(E0, 3300), 121 / 3500);
    assert.equal(E.metalGoalProbability(E0, 0), 1);
    assert.equal(E.metalGoalProbability(E0, 10000000), 0);
    const sorted = { samples: [0, 15, 15, 30] };
    assert.equal(E.metalGoalProbability(sorted, 15), 0.75);
    assert.equal(E.metalGoalProbability(sorted, 16), 0.25);
    assert.throws(() => E.metalGoalProbability(sorted, -1), RangeError);
    assert.throws(() => E.metalGoalProbability({}, 10), RangeError);
  });

  check("Metal targets follow the hundred-pack probability distribution and nonmultiples of five", () => {
    const exact = E.estimateByCollection({ poolMode: "throughEpic", packs: 100, legendaryLeft: 5 });
    assert.ok(exact.pmf);
    const total = exact.pmf.reduce((a, b) => a + b, 0);
    for (const goal of [1, 1649, 1650, 1651, 9999, 11000, 11551, 20000, 200000]) {
      const expected = exact.pmf.reduce((n, p, i) => n + (i * 5 >= goal ? p : 0), 0) / total;
      assert.ok(Math.abs(E.metalGoalProbability(exact, goal) - expected) < 1e-12);
    }
  });

  check("Pity estimate separates acquired, unopened and previously opened packs", () => {
    const h = E.calculateHeirloomProgress({ level: 100, unopenedPacks: 40, deductedPacks: 10, promoPacks: null });
    assert.equal(h.current, 9);
    assert.equal(h.breakdown.lifetimePacks, 59);
    assert.equal(h.breakdown.unopenedPacks, 40);
    assert.equal(h.afterPromo, null);
    assert.equal(h.remainingAfterPromo, null);
    assert.throws(() => E.calculateHeirloomProgress({ level: 100, unopenedPacks: 50, deductedPacks: 10 }), /超过/);
    const maxLevel = E.calculateHeirloomProgress({ tier: 3, level: 500 });
    assert.equal(maxLevel.completedGuarantees, 1);
    assert.equal(maxLevel.current, 44);
    assert.equal(maxLevel.remaining, 456);
    assert.equal(maxLevel.afterPromo, 144);
    const deducted = E.calculateHeirloomProgress({ tier: 3, level: 500, purchasedPacks: 520,
      unopenedPacks: 24, deductedPacks: 540 });
    assert.equal(deducted.rawCycle, 500);
    assert.equal(deducted.completedGuarantees, 1);
    assert.equal(deducted.current, 0);
    assert.equal(E.calculateHeirloomProgress({ tier: 3, level: 500, unopenedPacks: 45 }).current, 499);
    assert.equal(E.calculateHeirloomProgress({ level: 2, mode: "direct", directOpened: 450, unopenedPacks: 300 }).current, 450);
  });

  check("Each complete block starts a fresh pity round without losing the entered total", () => {
    for (const [opened, rounds, current] of [[0, 0, 0], [499, 0, 499], [500, 1, 0], [501, 1, 1],
        [550, 1, 50], [999, 1, 499], [1000, 2, 0], [1240, 2, 240], [100000, 200, 0]]) {
      const h = E.calculateHeirloomProgress({ mode: "direct", directOpened: opened, promoPacks: null });
      assert.equal(h.rawCycle, opened);
      assert.equal(h.completedGuarantees, rounds);
      assert.equal(h.current, current);
      assert.equal(h.remaining, 500 - current);
      assert.equal(h.hitsGuaranteeWithPromo, false);
    }
    for (const [opened, packs, crosses, after] of [[499, 1, true, 0], [500, 1, false, 1],
        [544, 455, false, 499], [544, 456, true, 0], [950, 100, true, 50], [999, 500, true, 499]]) {
      const h = E.calculateHeirloomProgress({ mode: "direct", directOpened: opened, promoPacks: packs });
      assert.equal(h.hitsGuaranteeWithPromo, crosses);
      assert.equal(h.afterPromo, after);
      assert.equal(h.remainingAfterPromo, 500 - after);
      assert.equal(h.current, opened % 500);
    }
  });

  check("Live pack simulator enforces 500th-pack Heirloom & 30-pack Legendary pity", () => {
    const sim = E.createPackSimulator(20261210);
    assert.equal(sim.setPity(500).pity500, 0);
    assert.equal(sim.reset(1044, 20261210).pity500, 44);
    assert.equal(sim.snapshot().heirlooms, 0);
    sim.setPity(499);
    const hit = sim.open(1, { collectionRate: 75 });
    assert.equal(hit.heirlooms, 1);
    assert.equal(hit.pity500, 0);
    assert.equal(hit.lastPacks[0].heirloom, true);
    assert.equal(hit.lastPacks[0].slots.length, 3);
    assert.equal(hit.lastPacks[0].shards, 150);
    const normal = E.createPackSimulator(20261210).open(1, {collectionRate:75});
    assert.deepEqual(hit.lastPacks[0].slots, normal.lastPacks[0].slots);
    assert.equal(hit.goldAge, normal.goldAge);
    assert.equal(hit.counts.reduce((a,b) => a+b), 3);

    for (let batch = 0; batch < 25; batch++) {
      const s = sim.open(40, { collectionRate: 75 });
      assert.equal(s.counts.reduce((a,b) => a+b), 3 * s.opened);
      assert.ok(s.goldAge < 30, `30-pack gold pity violated: goldAge=${s.goldAge}`);
      assert.ok(s.pity500 < 500, `500-pack heirloom pity violated: pity500=${s.pity500}`);
    }
  });

  check("Live rewards debit stock in slot order, even across clicks, resets and forced shard packs", () => {
    const left = [2, 1, 4, 3];
    const options = { poolMode: "inventory", remainingByTier: left };
    let repeated = false;
    for (let seed = 1; seed <= 16; seed++) {
      const live = E.createPackSimulator(seed);
      const ordinary = E.createPackSimulator(seed).open(50, { poolMode: "none" });
      const remaining = [...left];
      let total = 0;
      live.setPity(499);
      const first = live.open(10, options);
      assert.equal(first.lastPacks[0].heirloom, true);
      first.remainingByTier.fill(999);
      const end = live.open(40, { ...options, remainingByTier: [...left] });
      const actual = [...first.lastPacks, ...end.lastPacks];
      ordinary.lastPacks.forEach((pack, p) => {
        const unlocked = new Set();
        pack.slots.forEach(({tier, isMetal}, s) => {
          const slot = actual[p].slots[s];
          if (!isMetal && remaining[tier] === 0 && unlocked.has(tier)) repeated = true;
          const pays = isMetal || remaining[tier] === 0;
          if (!pays) { remaining[tier]--; unlocked.add(tier); }
          assert.equal(slot.tier, tier);
          assert.equal(slot.isMetal, pays);
          total += pays ? E.METAL_VALUES[tier] : 0;
        });
      });
      assert.deepEqual([...end.remainingByTier], remaining);
      assert.equal(end.metals, total);
      assert.equal(end.goldAge, ordinary.goldAge);
      live.reset(499, seed);
      const together = live.open(50, options);
      assert.equal(together.metals, end.metals);
      assert.deepEqual(together.remainingByTier, end.remainingByTier);
      assert.deepEqual(together.counts, end.counts);
      assert.equal(together.newItems, end.newItems);
      const changed = live.open(1, { ...options, remainingByTier: [20, 30, 40, 50] });
      assert.ok(changed.remainingByTier.every((k, i) => k >= [20, 30, 40, 50][i] - 3));
    }
    assert.ok(repeated);
    assert.deepEqual(left, [2, 1, 4, 3]);
  });

  // 5. Heybox SDK Bridge Contract Tests (dark capsule, accountKey isolation, non-optimistic save toast)
  await checkAsync("HeyboxBridge SDK handshake, dark capsule, accountKey isolation & strict await-before-toast", async () => {
    const styleProps = {};
    const classSet = new Set();
    let loginChangeHandler = null, viewportChange;
    let storageResolved = false;
    let toastCalledAfterStorage = false;
    const store = {};
    let navStyleArg = null;

    const hbSandbox = {
      navigator: { userAgent: "HeyboxApp/2026" },
      document: {
        documentElement: {
          style: { setProperty(k, v) { styleProps[k] = v; } },
          classList: { add(c) { classSet.add(c); } },
        },
        getElementById() { return null; },
        createElement() { return { style: {}, classList: { add() {}, remove() {} }, setAttribute() {} }; },
        body: { appendChild() {} },
      },
      setTimeout,
      clearTimeout,
    };
    hbSandbox.window = hbSandbox;
    hbSandbox.hbSDK = {
      viewport: {
        async setNavigationBarStyle(opts) { navStyleArg = opts; },
        async getWindowInfo() {
          return {
            statusBarHeight: 47,
            windowWidth: 393,
            windowHeight: 852,
            menuButton: { left: 297, right: 381 },
            safeArea: { top: 47, bottom: 818 },
          };
        },
      },
      auth: {
        async getAccountState() {
          return { accountKey: "box_uid_A", isHeyboxAppLoggedIn: true };
        },
      },
      storage: {
        async getStorage({ key }) { return { data: store[key] || null }; },
        async setStorage({ key, data }) {
          await new Promise(r => setTimeout(r, 25));
          store[key] = data;
          storageResolved = true;
        },
      },
      ui: {
        showToast() {
          toastCalledAfterStorage = storageResolved;
        },
      },
      on(event, cb) {
        if (event === "heybox_app_login_change") loginChangeHandler = cb;
        if (event === "viewport_change") viewportChange = cb;
      },
    };

    vm.createContext(hbSandbox);
    vm.runInContext(adapterSrc, hbSandbox, { filename: "hb-adapter.js" });
    const bridge = hbSandbox.HeyboxBridge;

    let switchedPayload = "not-called";
    await bridge.init((newState) => { switchedPayload = newState; });

    assert.ok(classSet.has("is-heybox"));
    assert.equal(navStyleArg.style, "dark");
    assert.equal(styleProps["--hb-safe-top"], "47px");
    assert.equal(styleProps["--hb-capsule-right"], "104px"); // 393 - 297 + 8
    assert.equal(styleProps["--hb-safe-bottom"], "34px");   // 852 - 818

    viewportChange({ windowWidth: 812, windowHeight: 375, statusBarHeight: 0,
      menuButton: { left: 700, bottom: 48 }, safeArea: { top: 0, bottom: 375 } });
    assert.equal(styleProps["--hb-capsule-right"], "120px");
    assert.equal(styleProps["--hb-capsule-height"], "48px");
    assert.equal(styleProps["--hb-safe-top"], "0px");
    assert.equal(styleProps["--hb-safe-bottom"], "0px");

    await bridge.saveState({ rate: 88 }, { notify: true });
    assert.equal(toastCalledAfterStorage, true, "Toast must only fire AFTER storage.setStorage resolves");
    assert.ok(store["box_uid_A:apexlootlab:v2"].includes("88"));

    // Simulate switching account in Heybox client -> must NOT leak box_uid_A's data into box_uid_B!
    store["box_uid_B:apexlootlab:v2"] = JSON.stringify({ rate: 35 });
    await loginChangeHandler({ accountKey: "box_uid_B" });
    assert.equal(switchedPayload.rate, 35);
  });

  await checkAsync("Delayed native reads cannot restore a previous account over the current one", async () => {
    let change, resolveRead;
    const applied = [];
    const sandbox = {
      navigator: {},
      document: { documentElement: { classList: { add() {} }, style: { setProperty() {} } } },
      hbSDK: {
        on(event, fn) { if (event === "heybox_app_login_change") change = fn; },
        storage: { getStorage({ key }) {
          return key.startsWith("slow:") ? new Promise(resolve => { resolveRead = resolve; }) :
            { data: { packs: 50 } };
        } },
      },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(adapterSrc, sandbox, { filename: "hb-adapter.js" });
    await sandbox.HeyboxBridge.init(state => applied.push(state.packs));
    const delayed = change({ accountKey: "slow" });
    await change({ accountKey: "current" });
    resolveRead({ data: { packs: 120 } });
    await delayed;
    assert.deepEqual(applied, [50]);
  });

  await checkAsync("Browser storage is optional and clearing prevents delayed writes", async () => {
    const key = "local:apexlootlab:v2";
    const db = new Map([["unrelated", "keep"]]);
    const storage = {
      getItem(k) { return db.get(k) ?? null; },
      setItem(k, v) { db.set(k, v); },
      removeItem(k) { db.delete(k); },
    };
    async function openBrowser(store = storage) {
      let toggle, note;
      const sandbox = {
        navigator: {}, localStorage: store, addEventListener() {},
        document: {
          documentElement: {},
          createElement(tag) {
            const element = {
              append() {}, setAttribute() {},
              addEventListener(type, fn) { this[type] = fn; },
            };
            if (tag === "input") toggle = element;
            return element;
          },
          querySelector() { return { prepend(label, status) { note = status; } }; },
        },
      };
      sandbox.window = sandbox;
      vm.runInNewContext(adapterSrc, sandbox, { filename: "hb-adapter.js" });
      const bridge = sandbox.HeyboxBridge;
      await bridge.init(null, null, () => ({ packs: 20 }));
      const loaded = await bridge.loadState();
      return { bridge, loaded, note, toggle, change(value) {
        toggle.checked = value;
        toggle.change();
      } };
    }
    const first = await openBrowser();
    assert.equal(first.loaded, null);
    assert.equal(first.toggle.checked, false);
    assert.equal(await first.bridge.saveState({ packs: 50 }), false);
    assert.equal(db.has(key), false);
    first.change(true);
    assert.equal(JSON.parse(db.get(key)).packs, 20);
    assert.equal(await first.bridge.saveState({ packs: 100 }), true);
    const other = await openBrowser();
    assert.equal(other.loaded.packs, 100);
    assert.equal(other.toggle.checked, true);
    other.change(false);
    assert.equal(await first.bridge.saveState({ packs: 50 }), false);
    assert.equal(await other.bridge.saveState({ packs: 20 }), false);
    assert.deepEqual([...db], [["unrelated", "keep"]]);
    const denied = await openBrowser({ ...storage, setItem() { throw Error(); } });
    denied.change(true);
    assert.equal(denied.toggle.checked, false);
    assert.match(denied.note.textContent, /未能保存/);
    const locked = await openBrowser({ ...storage, removeItem() { throw Error(); } });
    locked.change(true);
    locked.change(false);
    assert.equal(locked.toggle.checked, true);
    assert.match(locked.note.textContent, /清除失败/);
    assert.equal(JSON.parse(db.get(key)).packs, 20);
    db.set(key, "invalid");
    const corrupt = await openBrowser();
    assert.equal(await corrupt.bridge.saveState({ packs: 50 }), false);
    assert.equal(db.get(key), "invalid");
    corrupt.change(false);
    assert.equal(db.has(key), false);
    const blocked = await openBrowser(null);
    assert.equal(blocked.toggle.disabled, true);
    assert.match(blocked.note.textContent, /临时/);
  });

  // 6. End-to-End Controller Execution (events.js + app.js) against Lightweight DOM parsed from index.html
  await checkAsync("End-to-end UI controller execution (events.js & app.js across all 3 tabs)", async () => {
    const elementsById = new Map();
    const allElements = [];

    function makeEl(tag, attrs = {}) {
      const listeners = {};
      const classSet = new Set((attrs.class || "").split(/\s+/).filter(Boolean));
      const dataset = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith("data-")) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          dataset[camel] = v;
        }
      }
      const el = {
        tagName: tag.toUpperCase(),
        id: attrs.id || "",
        type: attrs.type || "",
        value: attrs.value ?? "",
        checked: "checked" in attrs,
        hidden: "hidden" in attrs,
        disabled: false,
        textContent: attrs.text || "",
        dataset,
        attributes: { ...attrs },
        style: { setProperty(k, v) { this[k] = v; } },
        children: [],
        parentElement: null,
        validity: { get valid() { return el.value === "" || Number.isFinite(Number(el.value)); } },
        get valueAsNumber() { return el.value === "" ? NaN : Number(el.value); },
        get childElementCount() { return this.children.length; },
        get selectedOptions() {
          const opt = this.querySelectorAll("option").find(c => c.value === el.value) || this.children[0] || { textContent: el.value };
          return [opt];
        },
        classList: {
          add(c) { classSet.add(c); },
          remove(c) { classSet.delete(c); },
          toggle(c, force) {
            if (force === undefined) {
              if (classSet.has(c)) { classSet.delete(c); return false; }
              classSet.add(c); return true;
            }
            if (force) classSet.add(c); else classSet.delete(c);
            return force;
          },
          contains(c) { return classSet.has(c); },
        },
        set className(v) { classSet.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => classSet.add(c)); },
        get className() { return [...classSet].join(" "); },
        setAttribute(k, v) {
          this.attributes[k] = String(v);
          if (k === "id") { this.id = String(v); elementsById.set(this.id, this); }
        },
        getAttribute(k) { return this.attributes[k] ?? null; },
        append(...nodes) {
          for (const n of nodes) {
            if (typeof n === "object" && n) { n.parentElement = this; this.children.push(n); allElements.push(n); }
          }
        },
        appendChild(n) { this.append(n); return n; },
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
        remove() {
          if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter(c => c !== this);
          }
        },
        matches(sel) {
          if (sel.startsWith(".")) return classSet.has(sel.slice(1));
          return false;
        },
        closest(sel) {
          let cur = this;
          while (cur) {
            if (sel.startsWith("#") && cur.id === sel.slice(1)) return cur;
            cur = cur.parentElement;
          }
          return null;
        },
        addEventListener(ev, cb) { (listeners[ev] ||= []).push(cb); },
        dispatchEvent(evObj) {
          const target = evObj.target || this;
          let cur = this;
          while (cur) {
            for (const cb of (cur._listeners?.[evObj.type] || [])) {
              cb({ type: evObj.type, target, preventDefault() {} });
            }
            if (!evObj.bubbles) break;
            cur = cur.parentElement;
          }
        },
        click() { this.dispatchEvent({ type: "click", target: this, bubbles: true }); },
        select() {},
        querySelectorAll(sel) { return queryUnder(this, sel); },
        querySelector(sel) { return queryUnder(this, sel)[0] || null; },
        _listeners: listeners,
      };
      if (el.id) elementsById.set(el.id, el);
      allElements.push(el);
      return el;
    }

    function matchSelector(el, sel) {
      if (sel.startsWith("#")) return el.id === sel.slice(1);
      if (sel.startsWith(".")) {
        if (sel === ".ev-prob-bar i") return el.tagName === "I" && el.parentElement?.classList.contains("ev-prob-bar");
        return el.classList.contains(sel.slice(1));
      }
      const attrMatch = sel.match(/^\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
      if (attrMatch) {
        const [, attr, expected] = attrMatch;
        const has = attr in el.attributes || (attr.startsWith("data-") && (attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) in el.dataset));
        if (!has) return false;
        if (expected === undefined) return true;
        const actual = el.attributes[attr] ?? el.dataset[attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())];
        return String(actual) === expected;
      }
      const optMatch = sel.match(/^option\[value="([^"]+)"\]$/);
      if (optMatch) return el.tagName === "OPTION" && el.value === optMatch[1];
      return el.tagName === sel.toUpperCase();
    }

    function queryUnder(root, sel) {
      const out = [];
      function walk(node) {
        for (const child of node.children) {
          if (matchSelector(child, sel)) out.push(child);
          walk(child);
        }
      }
      walk(root);
      return out;
    }

    // Parse tags with id / class / data-* / option from index.html into a tree
    const docRoot = makeEl("html");
    const bodyEl = makeEl("body");
    docRoot.append(bodyEl);
    const stack = [bodyEl];
    const voidTags = new Set(["meta", "link", "input", "img", "br", "hr"]);
    const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
    let m;
    while ((m = tagRe.exec(indexHtml))) {
      const full = m[0];
      const tag = m[1].toLowerCase();
      if (["!doctype", "html", "head", "title", "meta", "link", "script", "body"].includes(tag)) continue;
      if (full.startsWith("</")) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const attrs = {};
      for (const am of m[2].matchAll(/([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g)) {
        attrs[am[1]] = am[2] ?? "";
      }
      const el = makeEl(tag, attrs);
      if (tag === "option") {
        const afterIdx = tagRe.lastIndex;
        const closeIdx = indexHtml.indexOf("</option>", afterIdx);
        if (closeIdx > afterIdx) el.textContent = indexHtml.slice(afterIdx, closeIdx).trim();
      }
      stack[stack.length - 1].append(el);
      if (!voidTags.has(tag) && !full.endsWith("/>")) stack.push(el);
    }
    // Set default select values to first option
    for (const el of allElements) {
      if (el.tagName === "SELECT" && !el.value && el.children.length) {
        el.value = el.children[0].value;
      }
    }

    let copiedText = "", switchAccount;
    const domVm = {
      console, Date, Math, Number, String, Array, Object, Map, Set, Int32Array, Float64Array, RangeError,
      setTimeout, clearTimeout,
      requestAnimationFrame(cb) { cb(); return 1; },
      cancelAnimationFrame() {},
      location: { hash: "" },
      hbSDK: {
        on(type, cb) { if (type === "heybox_app_login_change") switchAccount = cb; },
        ui: { showToast() {} },
      },
      navigator: {
        userAgent: "Mozilla/5.0",
        clipboard: { async writeText(txt) { copiedText = txt; } },
      },
      localStorage: {
        _s: {},
        getItem(k) { return this._s[k] || null; },
        setItem(k, v) { this._s[k] = String(v); },
      },
      document: {
        documentElement: docRoot,
        body: bodyEl,
        getElementById(id) { return elementsById.get(id) || null; },
        createElement(tag) { return makeEl(tag); },
        querySelectorAll(sel) { return queryUnder(docRoot, sel); },
        querySelector(sel) { return queryUnder(docRoot, sel)[0] || null; },
        execCommand() { return true; },
      },
      scrollTo() {},
    };
    domVm.window = domVm;
    domVm.globalThis = domVm;
    domVm.localStorage.setItem("local:apexlootlab:v2", JSON.stringify({
      ev: { mode: "cipher", cipherSlots: 52, numbers: { owned: 52, target: 52 }, source: "measured" },
    }));

    vm.createContext(domVm);
    for (const [name, src] of [
      ["hb-adapter.js", adapterSrc],
      ["engine.js", engineSrc],
      ["threshold.js", thresholdSrc],
      ["topup.js", topupSrc],
      ["heirloom.js", heirloomSrc],
      ["events.js", eventsSrc],
      ["app.js", appSrc],
    ]) {
      vm.runInContext(src, domVm, { filename: name });
    }

    // Let the account restore finish. Legacy saved "measured" source must migrate cleanly to "model",
    // and the old 52-item preset must preserve 52 collected items while counting the 53rd 500-coin item.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elementsById.get("ev-source").value, "model");
    assert.equal(Number(elementsById.get("ev-owned").value), 52);
    assert.match(elementsById.get("ev-explain").textContent, /直接冲需 500 金币/);
    assert.equal(docRoot.querySelectorAll("[data-cipher-slots]").length, 0);
    assert.equal(elementsById.has("ev-target"), false);

    // Verify Tab 1 rendered initial prediction at neutral 50% collection rate
    assert.equal(Number(elementsById.get("rate-slider").value), 50);
    assert.ok(Number(elementsById.get("res-mid").textContent.replace(/,/g, "")) > 1000);
    const homeMarkup = indexHtml.slice(indexHtml.indexOf('id="panel-calc"'), indexHtml.indexOf('id="panel-events"'));
    assert.doesNotMatch(homeMarkup.replace(/<!--[\s\S]*?-->/g, ""), /活动|换 [12] 包/);
    const addMetals = elementsById.get("add-metals");
    assert.equal(addMetals.hidden, true);
    assert.equal(elementsById.get("metal-total").hidden, true);

    const source = elementsById.get("ea-pack-link");
    assert.equal(source.href, undefined, "A sandbox must have no EA navigation");
    elementsById.get("copy-ea-url").click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(copiedText, "https://www.ea.com/zh-hant/games/apex-legends/apex-legends/faq");
    assert.equal(elementsById.get("ea-pack-url").textContent, copiedText);
    const guidePanel = elementsById.get("pack-guide");
    guidePanel.open = false;
    docRoot.querySelector('[data-jump="pack-guide"]').click();
    assert.equal(guidePanel.open, true);
    const slider = elementsById.get("packs-slider");
    const drag = (el, type) => el.dispatchEvent({ type, target: el, bubbles: true });
    drag(slider, "pointerdown");
    for (const n of [150, 175, 200]) {
      slider.value = String(n);
      drag(slider, "input");
      assert.equal(Number(elementsById.get("packs").value), n);
      assert.equal(Number(elementsById.get("result-packs").textContent), 100);
    }
    drag(slider, "pointerup");
    assert.equal(Number(elementsById.get("result-packs").textContent), 200);
    assert.match(elementsById.get("guide-title").textContent, /200 箱/);
    assert.match(elementsById.get("guide-range").textContent, /200 箱.*常见范围/);
    assert.match(elementsById.get("guide-example").textContent, /200 箱/);
    assert.ok(Number(elementsById.get("guide-blue").textContent.replace(/,/g, "")) >
      Number(elementsById.get("guide-none").textContent.replace(/,/g, "")));
    elementsById.get("packs").value = "501";
    drag(elementsById.get("packs"), "input");
    elementsById.get("share-report").click();
    elementsById.get("tab-events").click();
    assert.equal(copiedText, elementsById.get("ea-pack-url").textContent);
    assert.match(elementsById.get("packs-error").textContent, /暂按 200 箱/);
    assert.equal(elementsById.get("panel-events").hidden, true);

    // Click 50 packs -> jump to Tab 2
    docRoot.querySelector('[data-packs="50"]').click();
    elementsById.get("tab-events").click();
    assert.equal(elementsById.get("ev-col-opened").textContent, "先开 50 箱");

    const input = (id, value) => {
      const el = elementsById.get(id);
      el.value = value;
      el.dispatchEvent({ type: "input", target: el, bubbles: true });
    };
    const shown = id => elementsById.get(id).textContent;
    async function copyReport(scope = "page") {
      const previous = copiedText;
      elementsById.get("share-report").click();
      if (scope !== "page") docRoot.querySelector('[data-report="' + scope + '"]').click();
      assert.equal(copiedText, previous);
      assert.equal(elementsById.get("report-copy").disabled, false);
      elementsById.get("report-copy").click();
      await new Promise(r => setTimeout(r, 10));
      assert.equal(copiedText, shown("report-body"));
      elementsById.get("report-close").click();
    }
    assert.equal(Number(elementsById.get("ev-price").value), 3500);
    // Include the balance only on request. Recalculate from the same starting
    // amount across edits without ever treating a forecast as a new deposit.
    input("ev-metals", "1500");
    const beforeTotal = shown("ev-direct-gap");
    elementsById.get("tab-calc").click();
    assert.equal(addMetals.hidden, false);
    assert.equal(addMetals.getAttribute("aria-expanded"), "false");
    addMetals.click();
    for (const count of [50, 100, 50]) {
      input("packs", String(count));
      const expected = 1500 + Number(shown("res-mid").replace(/,/g, ""));
      assert.equal(shown("metal-sum"), expected.toLocaleString("zh-CN"));
      assert.equal(shown("metal-owned"), "1,500");
    }
    await copyReport();
    assert.ok(copiedText.includes("已有 1,500 金属，预计合计 " + shown("metal-sum") + " 金属"));
    assert.doesNotMatch(copiedText, /活动|换 1 包|换 2 包/);
    addMetals.click();
    assert.equal(elementsById.get("metal-total").hidden, true);
    addMetals.click();
    input("packs", "501");
    assert.equal(addMetals.disabled, true);
    assert.equal(elementsById.get("metal-total").hidden, true);
    input("packs", "50");
    assert.equal(addMetals.getAttribute("aria-expanded"), "true");
    assert.equal(shown("metal-sum"), (1500 + Number(shown("res-mid").replace(/,/g, ""))).toLocaleString("zh-CN"));
    elementsById.get("tab-events").click();
    assert.equal(Number(elementsById.get("ev-metals").value), 1500);
    assert.equal(shown("ev-direct-gap"), beforeTotal);
    input("ev-metals", "0");
    assert.equal(elementsById.get("metal-goals").hidden, false);
    elementsById.get("tab-calc").click();
    assert.equal(addMetals.hidden, true);
    assert.equal(shown("metal-sum"), "");
    assert.equal(shown("metal-owned"), "");
    elementsById.get("tab-events").click();
    input("ev-owned", 0);
    assert.match(elementsById.get("ev-explain").textContent, /直接冲需 20,500 金币/);
    assert.match(shown("ev-recommendation"), /^开 50 箱比直冲平均多花/);
    assert.match(shown("ev-reason"), /50 箱.*3,500/);
    assert.match(shown("ev-other-packs"), /20 箱.*100 箱/);
    assert.doesNotMatch(shown("ev-other-packs"), /50 箱/);
    assert.match(shown("ev-plan-calc"), /开 50 箱花 3,500/);
    assert.match(shown("ev-plan-cash-note"), /开 50 箱/);
    input("ev-pack-count", 100);
    input("ev-source", "manual");
    assert.equal(elementsById.get("metal-goals").hidden, true);
    input("ev-manual", "");
    assert.match(shown("ev-gain-note"), /请填写/);
    assert.equal(elementsById.get("ev-manual").getAttribute("aria-invalid"), "true");
    input("ev-manual", 180001);
    assert.match(shown("ev-gain-note"), /180000/);
    assert.equal(elementsById.get("ev-headline").hidden, true);
    input("ev-manual", 6000);
    assert.equal(elementsById.get("ev-manual").getAttribute("aria-invalid"), "false");
    assert.match(shown("ev-comparison-label"), /手填新增 6,000 金属/);
    assert.equal(elementsById.get("ev-options").hidden, true);
    assert.equal(elementsById.get("ev-results").hidden, false);
    assert.equal(elementsById.get("ev-risk").hidden, true);
    assert.match(shown("ev-recommendation"), /^开 100 箱比直冲多花 5,200 金币/);
    assert.equal(shown("ev-other-packs"), "");
    assert.equal(Number(elementsById.get("ev-price").value), 6700);
    assert.match(elementsById.get("ev-coin-delta").textContent, /5,200/);
    elementsById.get("ev-already-owned").click();
    assert.equal(Number(elementsById.get("ev-price").value), 0);
    assert.match(shown("ev-reason"), /100 箱.*已经在手/);
    assert.match(elementsById.get("ev-verdict").textContent, /先开/);
    assert.match(elementsById.get("ev-coin-delta").textContent, /1,500/);
    input("ev-source", "model");
    input("ev-pack-count", 120);
    assert.equal(Number(elementsById.get("ev-price").value), 12000);
    input("ev-price", 7100);
    input("ev-metals", 20);
    assert.equal(Number(elementsById.get("ev-price").value), 7100);
    assert.match(shown("ev-recommendation"), /^开 120 箱/);
    assert.match(shown("ev-reason"), /120 箱.*7,100/);
    assert.match(shown("ev-other-packs"), /20 箱.*100 箱/);
    const offers = elementsById.get("ev-offer-rows");
    const preview = count => offers.querySelector('[data-inspect-packs="' + count + '"]').click();
    const inspect = count => {
      preview(count);
      if (!elementsById.get("ev-use-offer").hidden) elementsById.get("ev-use-offer").click();
    };
    assert.equal(elementsById.get("ev-results").hidden, true);
    const originalLabel = shown("ev-comparison-label");
    preview(100);
    assert.equal(elementsById.get("ev-results").hidden, false);
    assert.equal(shown("ev-comparison-label"), originalLabel);
    assert.equal(elementsById.get("ev-reason-details").hidden, true);
    assert.match(shown("ev-selected-title"), /预览.*120 箱\n先开 100 箱.*已持有/);
    assert.equal(elementsById.get("ev-hundred").hidden, false);
    assert.equal(Number(elementsById.get("ev-pack-count").value), 120);
    assert.equal(Number(elementsById.get("ev-price").value), 7100);
    elementsById.get("ev-back-options").click();
    assert.equal(elementsById.get("ev-results").hidden, true);
    assert.equal(elementsById.get("ev-reason-details").hidden, false);
    assert.match(shown("ev-selected-title"), /先开 120 箱/);
    assert.equal(elementsById.get("ev-hundred").hidden, true);
    assert.equal(offers.childElementCount, 5);
    inspect(50);
    await copyReport();
    assert.match(copiedText, /先开 50 个普通箱/);
    assert.equal(elementsById.get("ev-results").hidden, false);
    assert.equal(offers.querySelector('[data-inspect-packs="50"]').getAttribute("aria-expanded"), "true");
    assert.equal(offers.childElementCount, 5);
    inspect(120);
    assert.equal(Number(elementsById.get("ev-price").value), 7100);
    elementsById.get("ev-reset-promos").click();
    assert.equal(offers.childElementCount, 4);
    assert.equal(Number(elementsById.get("ev-price").value), 6700);
    input("ev-pool-mode", "blue");
    assert.equal(elementsById.get("pool-mode").value, "blue");
    assert.match(elementsById.get("ev-cash-risk").textContent, /人民币/);
    // A player's own 52-item schedule still uses the sum of its tier lengths.
    const lastTier = elementsById.get("ev-tiers").children.at(-1);
    assert.equal(lastTier.children[0].textContent, "29–52");
    const lastTierCount = lastTier.querySelector("input");
    lastTierCount.value = 23;
    lastTierCount.dispatchEvent({ type: "input", target: lastTierCount, bubbles: true });
    assert.equal(elementsById.get("ev-mode").value, "cipher");
    assert.match(shown("ev-tier-name"), /已改价.*52 件/);
    input("ev-owned", 51);
    assert.match(elementsById.get("ev-explain").textContent, /直接冲需 500 金币/);
    input("ev-owned", 52);
    assert.equal(elementsById.get("ev-results").hidden, true);

    const evMode = elementsById.get("ev-mode");
    evMode.value = "godzilla";
    evMode.dispatchEvent({ type: "input", target: evMode, bubbles: true });
    assert.match(elementsById.get("ev-explain").textContent, /直接冲需 29,600 金币/);
    assert.equal(elementsById.has("ev-godzilla-variant"), false);
    assert.equal(docRoot.querySelectorAll("[data-free-packs]").length, 0);
    assert.equal(Number(elementsById.get("ev-free").value), 0);
    input("ev-free", 3);
    assert.match(elementsById.get("ev-explain").textContent, /直接冲需 26,600 金币/);
    input("ev-mode", "marked");
    assert.equal(Number(elementsById.get("ev-free").value), 0);
    input("ev-free", 1);
    input("ev-owned", 2);
    input("ev-free-order", "first");
    input("ev-mode", "godzilla");
    assert.equal(Number(elementsById.get("ev-free").value), 3);
    assert.equal(Number(elementsById.get("ev-owned").value), 0);
    assert.equal(elementsById.get("ev-free-order").value, "last");
    assert.match(elementsById.get("ev-explain").textContent, /直接冲需 26,600 金币/);
    input("ev-free", "");
    assert.match(elementsById.get("ev-explain").textContent, /直接冲需 29,600 金币/);
    input("ev-free", 2);
    assert.equal(Number(elementsById.get("ev-free").value), 2);
    assert.match(elementsById.get("ev-order-tip").textContent, /1,700/);
    input("ev-metals", 3300);
    input("ev-coins", 4000);
    assert.equal(shown("ev-direct-cost"), "总价 25,600 金币 · 余额抵 4,000 金币");
    assert.equal(shown("ev-direct-gap"), "21,600");
    assert.match(shown("ev-direct-pay"), /^¥/);
    assert.deepEqual(elementsById.get("ev-allocation-labels").children.map(el => el.textContent),
      ["金币买 31 包", "免费 2 包", "金属换 2 包"]);
    input("ev-coins", 30000);
    assert.equal(shown("ev-direct-gap"), "0");
    assert.equal(shown("ev-direct-pay"), "¥0");
    input("ev-coins", "");
    assert.equal(shown("ev-direct-gap"), "25,600");
    assert.equal(shown("ev-direct-cost"), "");
    input("ev-coins", 0);
    input("ev-metals", 0);

    // A small mean saving can be driven by a few wins among mostly tied trials.
    input("ev-owned", 13);
    input("ev-free", 0);
    input("ev-metals", 1500);
    assert.equal(elementsById.get("ev-options").hidden, false);
    assert.match(shown("ev-recommendation"), /^开 100 箱/);
    assert.match(shown("ev-other-packs"), /20 箱平均少花 15\.14 金币/);
    assert.doesNotMatch(shown("ev-other-packs"), /100 箱/);
    assert.match(shown("ev-plan-calc"), /开 100 箱花 6,700/);
    inspect(20);
    assert.match(shown("ev-other-packs"), /100 箱/);
    assert.doesNotMatch(shown("ev-other-packs"), /20 箱/);
    await copyReport();
    assert.match(copiedText, /先开 20 个普通箱/);
    assert.doesNotMatch(copiedText, /传家宝保底|预计中位数/);
    await copyReport("all");
    assert.match(copiedText, /开 20 个普通箱[\s\S]*全收集对比.*100 箱/);
    assert.match(copiedText, /普通箱.*[\s\S]*开 50 个普通箱[\s\S]*活动.*[\s\S]*先开 20 个普通箱/);
    assert.match(shown("ev-recommendation"), /20 箱.*多数时候持平/);
    assert.match(shown("ev-reason"), /98\.5%.*持平/);
    assert.equal(shown("ev-reason").split("。").length, 2);
    assert.match(shown("ev-plan-calc"), /22,000.*1,000.*21,984.86/);
    assert.match(shown("ev-plan-note"), /少花 15\.14 金币.*少留 615 金属.*1\.5% 更省.*98\.5% 持平/);
    assert.match(shown("ev-best-cash-label"), /直冲、20 箱/);
    assert.equal(shown("ev-best-cash"), "¥934.40");
    assert.equal(offers.children[1].children[1].textContent, "21,984.86");
    assert.equal(offers.children[1].children[4].textContent, "省 0.76");
    assert.equal(offers.children[1].children[5].textContent, "885");
    assert.ok(elementsById.get("ev-plan-steps").children.some(item => /开完 20 个普通箱/.test(item.textContent)));
    assert.match(shown("ev-verdict"), /多数时候持平/);
    assert.equal(elementsById.get("ev-probs").children[1].textContent, "持平 98.5%");
    assert.equal(Number(elementsById.get("ev-price").value), 1000);
    input("ev-metals", 0);
    assert.match(shown("ev-hundred-limit"), /不超过 4 件/);
    assert.match(shown("ev-hundred-gain"), /11,550/);
    inspect(100);
    input("ev-price", 8100);
    inspect(50);
    assert.match(shown("ev-hundred-price"), /8,100/);
    assert.match(shown("ev-recommendation"), /^开 50 箱/);
    assert.match(shown("ev-other-packs"), /100 箱（8,100 金币）平均多花 /);
    assert.ok(shown("ev-other-packs").includes(offers.children[3].children[1].children[0].textContent));
    assert.match(shown("ev-hundred-limit"), /全部收齐/);
    elementsById.get("ev-reset-promos").click();
    // The fewest coins and lowest real-money top-up need different purchase steps.
    input("ev-pool-mode", "throughEpic");
    input("ev-legendary-left", 3);
    input("ev-metals", 1600);
    input("ev-coins", 2800);
    assert.match(shown("ev-best-coin-label"), /100 箱/);
    assert.match(shown("ev-best-cash-label"), /20 箱/);
    assert.equal(elementsById.get("ev-cash-order").hidden, false);
    assert.ok(elementsById.get("ev-cash-plan-steps").children.some(item => /开完 20 个普通箱/.test(item.textContent)));
    assert.ok(elementsById.get("ev-plan-steps").children.some(item => /开完 100 个普通箱/.test(item.textContent)));
    input("ev-coins", 0);
    input("ev-owned", 0);
    input("ev-free", 2);
    input("ev-metals", 0);
    input("ev-pack-count", 100);
    input("ev-price", 6700);
    input("ev-source", "manual");
    input("ev-manual", 6000);
    assert.equal(shown("ev-net-total"), "3,700 金币");
    assert.equal(shown("ev-net-unit"), "37 金币");
    assert.match(shown("ev-value-detail"), /比直冲多用金属换 3 个活动包/);
    assert.equal(shown("ev-metal-left"), "1,050");
    assert.equal(shown("ev-whole"), "9,900 金属");
    assert.equal(shown("ev-equivalent"), "11,055 金属");
    assert.equal(shown("ev-minimum"), "11,550 金属");
    assert.match(shown("ev-extras"), /仅凭金属总量无法推算新外观件数/);
    assert.match(shown("ev-carry-value"), /多花 30\.64 金币/);
    input("ev-metals", 600);
    assert.equal(shown("ev-net-unit"), "27 金币");
    assert.match(shown("ev-carry-value"), /多花 30\.64 金币/);
    input("ev-metals", 0);
    input("ev-source", "manual");
    input("ev-manual", 9900);
    await copyReport();
    assert.match(copiedText, /本次新增 9,900 金属，先开箱多花 700 金币，折合每箱多花 7 金币/);
    assert.doesNotMatch(copiedText, /预计中位数|全收集对比/);
    assert.match(copiedText, /比直冲多用金属换 6 个活动包/);
    input("ev-manual", 11055);
    assert.match(shown("ev-equivalent-note"), /折合 6,700 金币/);
    assert.match(shown("ev-carry-value"), /刚好持平/);
    assert.equal(shown("ev-net-unit"), "7 金币");
    assert.equal(shown("ev-metal-left"), "1,155");
    input("ev-manual", 11550);
    assert.equal(shown("ev-unit-label"), "折合每箱省");
    assert.equal(shown("ev-net-unit"), "3 金币");
    assert.match(shown("ev-carry-value"), /相当于省 3 金币/);
    input("ev-owned", 35);
    assert.equal(elementsById.get("ev-value").hidden, true);
    assert.equal(elementsById.get("ev-results").hidden, true);
    input("ev-source", "manual");
    input("ev-manual", 5800);
    evMode.value = "classic";
    evMode.dispatchEvent({ type: "input", target: evMode, bubbles: true });
    input("ev-free", 0);
    docRoot.querySelector('[data-craft-mode="half"]').click();
    assert.equal(Number(elementsById.get("ev-epic-cost").value), 400);
    assert.equal(Number(elementsById.get("ev-leg-cost").value), 1200);
    assert.equal(shown("ev-net-total"), "1,700 金币");
    assert.equal(shown("ev-net-unit"), "17 金币");
    assert.doesNotMatch(shown("ev-value-detail"), /多用金属换/);

    // One editable anniversary template, with the player's unspent packs and
    // the separate classic event settings preserved when switching modes.
    input("ev-epic", 6);
    elementsById.get("ev-large").checked = false;
    input("ev-free", 2);
    input("ev-metals", 0);
    input("ev-mode", "anniversary");
    assert.match(shown("ev-preset-note"), /参考.*按游戏内价格/);
    assert.equal(elementsById.get("ev-free-control").hidden, true);
    assert.equal(Number(elementsById.get("ev-free").value), 0);
    input("ev-free", 2);
    assert.equal(elementsById.get("ev-free-control").hidden, false);
    assert.match(shown("ev-explain"), /直接冲需 27,300 金币/);
    assert.equal(elementsById.get("ev-tiers").childElementCount, 4);
    input("ev-owned", 3);
    assert.ok(elementsById.get("ev-tiers").children[1].classList.contains("tier-current"));
    input("ev-metal-price", 1700);
    assert.equal(evMode.value, "anniversary");
    assert.equal(Number(elementsById.get("ev-owned").value), 3);
    assert.equal(Number(elementsById.get("ev-free").value), 2);
    input("ev-mode", "classic");
    assert.ok(!elementsById.get("ev-leg-cost").readOnly);
    assert.equal(Number(elementsById.get("ev-leg-cost").value), 1200);
    assert.equal(Number(elementsById.get("ev-epic").value), 6);
    assert.equal(elementsById.get("ev-large").checked, false);
    assert.equal(Number(elementsById.get("ev-free").value), 2);

    // Check the corrected cutoff, selected comparison, and uncertainty hint in the same DOM.
    input("ev-source", "model");
    input("ev-mode", "anniversary");
    assert.equal(Number(elementsById.get("ev-owned").value), 3);
    assert.equal(Number(elementsById.get("ev-metal-price").value), 1700);
    elementsById.get("ev-reset-tiers").click();
    assert.equal(Number(elementsById.get("ev-metal-price").value), 1650);
    input("ev-owned", 0);
    input("ev-pack-count", 100);
    input("ev-price", 6700);
    input("ev-free", 0);
    input("ev-metals", 340);
    input("ev-pool-mode", "throughEpic");
    input("ev-legendary-left", 5);
    assert.match(shown("ev-recommendation"), /100 箱.*多花 4\.37/);
    assert.match(shown("ev-hundred-limit"), /不超过 4 件/);
    assert.match(shown("ev-reason"), /56\.2%/);
    assert.match(shown("ev-context"), /概率计算/);
    const fiveLeft = shown("ev-recommendation");
    input("ev-pool-mode", "inventory");
    assert.equal(elementsById.get("ev-inventory-controls").hidden, false);
    for (const tier of ["white", "blue", "purple"]) input("ev-stock-" + tier, "0");
    input("ev-stock-gold", "5");
    assert.equal(shown("ev-recommendation"), fiveLeft);
    assert.match(shown("ev-context"), /金缺 5 件.*概率计算/);
    input("ev-stock-gold", "4");
    assert.notEqual(shown("ev-recommendation"), fiveLeft);
    input("ev-stock-white", "-1");
    assert.equal(elementsById.get("ev-error").hidden, false);
    input("ev-stock-white", "12");
    assert.equal(elementsById.get("ev-error").hidden, true);
    assert.match(shown("ev-context"), /白缺 12 件/);
    docRoot.querySelector('[data-tab="calc"]').click();
    assert.equal(elementsById.get("pool-mode").value, "inventory");
    assert.equal(elementsById.get("stock-outcome").hidden, false);
    assert.equal(Number(elementsById.get("stock-white").value), 12);
    assert.equal(elementsById.get("stock-rows").childElementCount, 4);
    assert.equal(elementsById.get("stock-rows").children[1].children[2].textContent, "已齐");
    assert.equal(elementsById.get("stage-means").childElementCount, 5);
    assert.match(shown("stock-new"), /平均新增/);
    const previousMean = shown("res-mean");
    input("stock-blue", "1.2");
    assert.match(shown("inventory-error"), /整数/);
    assert.equal(shown("res-mean"), previousMean);
    elementsById.get("tab-events").click();
    assert.equal(elementsById.get("panel-events").hidden, true);
    input("stock-blue", "30");
    assert.equal(shown("inventory-error"), "");
    assert.notEqual(shown("res-mean"), previousMean);
    assert.equal(Number(elementsById.get("ev-stock-blue").value), 30);
    docRoot.querySelector('[data-tab="events"]').click();
    assert.match(shown("ev-context"), /蓝缺 30 件/);
    elementsById.get("ev-inventory-controls").querySelector("[data-reset-stock]").click();
    assert.ok(docRoot.querySelectorAll("[data-stock]").every(f => f.value === ""));
    assert.doesNotMatch(shown("ev-context"), /蓝缺/);
    input("ev-pool-mode", "estimate");
    input("ev-metals", 0);
    input("ev-rate", 95);
    assert.match(shown("ev-recommendation"), /接近持平/);
    assert.match(shown("ev-precision"), /模拟误差/);
    const baseline = shown("ev-recommendation");
    input("ev-purple", "rarely");
    assert.equal(elementsById.get("drop-purple").value, "rarely");
    assert.notEqual(shown("ev-recommendation"), baseline);
    docRoot.querySelector("[data-reset-drops]").click();
    assert.equal(shown("ev-recommendation"), baseline);

    // Direct entry preserves the total, even when the simulation starts in a later round.
    docRoot.querySelector('[data-tab="heirloom"]').click();
    docRoot.querySelector('[data-hl-mode="direct"]').click();
    input("hl-direct", 450);
    assert.equal(shown("hl-current"), "450");
    input("hl-direct", 550);
    assert.equal(shown("hl-current"), "50");
    assert.equal(shown("hl-remain"), "450 箱");
    assert.equal(shown("hl-pct"), "10.0%");
    assert.match(shown("hl-result-title"), /已有 1 次保底.*第 2 轮/);
    assert.equal(elementsById.get("hl-overflow-note").hidden, true);
    elementsById.get("sim-sync-pity").click();
    assert.equal(shown("sim-pity"), "50 / 500");
    await copyReport();
    assert.match(copiedText, /已开 550 箱.*已有 1 次保底.*第 2 轮[\s\S]*50 \/ 500.*还差 450 箱/);
    input("hl-direct", 100001);
    assert.equal(shown("hl-current"), "—");
    assert.match(shown("hl-primary-error"), /0～100,000/);
    assert.equal(elementsById.get("sim-sync-pity").disabled, true);
    elementsById.get("share-report").click();
    assert.equal(elementsById.get("report-copy").disabled, true);
    assert.doesNotMatch(shown("report-body"), /450/);
    elementsById.get("report-close").click();
    await new Promise(r => setTimeout(r, 405));
    const progressSave = JSON.parse(domVm.localStorage.getItem("local:apexlootlab:v2"));
    assert.equal(progressSave.hl.direct, 550);
    assert.equal(progressSave.hlInterrupted, true);
    input("hl-direct", 500);
    assert.equal(shown("hl-current"), "0");
    assert.equal(shown("hl-remain"), "500 箱");
    assert.equal(elementsById.get("sim-sync-pity").disabled, false);
    elementsById.get("sim-sync-pity").click();
    assert.equal(shown("sim-pity"), "0 / 500");
    input("hl-direct", 450);
    elementsById.get("sim-sync-pity").click();
    assert.equal(shown("sim-pity"), "450 / 500");
    elementsById.get("sim-open-50").click();
    assert.equal(shown("hl-current"), "450");
    assert.ok(parseInt(shown("sim-heirlooms"), 10) >= 1);
    elementsById.get("sim-reset").click();
    assert.equal(shown("sim-opened"), "0 箱");
    assert.equal(shown("sim-pity"), "0 / 500");
    docRoot.querySelector('[data-hl-mode="account"]').click();
    input("hl-tier", 3);
    input("hl-level", 500);
    assert.equal(shown("hl-current"), "44");
    assert.equal(shown("hl-remain"), "456 箱");
    assert.equal(elementsById.get("hl-progress").hidden, false);
    assert.equal(elementsById.get("hl-overflow-note").hidden, true);
    assert.equal(elementsById.get("hl-bar-current").style.width, "8.80%");
    await copyReport();
    assert.match(copiedText, /按等级估算[\s\S]*544 箱[\s\S]*已有 1 次保底.*第 2 轮[\s\S]*44 \/ 500/);
    assert.doesNotMatch(copiedText, /500 \/ 500|还差 0 箱|需要核对/);
    input("hl-unopened", 50);
    input("hl-deducted", 44);
    assert.equal(shown("hl-current"), "450");
    assert.doesNotMatch(shown("hl-result-title"), /已有/);
    for (const [id, invalid, valid] of [["hl-level", 501, 500], ["hl-unopened", -1, 50],
        ["hl-bought", 50001, 0], ["hl-extra", 0.5, 0], ["hl-free-bp", 41, 0],
        ["hl-paid-bp", "", 0], ["hl-paid-per", 0, 12], ["hl-free-per", 21, 5], ["hl-deducted", 495, 44]]) {
      input(id, invalid);
      assert.equal(shown("hl-current"), "—", id);
      assert.equal(elementsById.get(id).getAttribute("aria-invalid"), "true", id);
      input(id, valid);
      assert.equal(shown("hl-current"), "450", id);
    }
    input("hl-unopened", 0);
    input("hl-deducted", 0);
    input("hl-tier", 0);
    input("hl-level", 100);

    // Switch to Tab 3, sync pity, open 1 pack & 10 packs, and copy battle report
    docRoot.querySelector('[data-tab="heirloom"]').click();
    elementsById.get("sim-sync-pity").click();
    elementsById.get("sim-open-1").click();
    assert.equal(elementsById.get("sim-stage").querySelectorAll(".sim-card").length, 3);
    elementsById.get("sim-open-10").click();
    assert.equal(elementsById.get("sim-stage").querySelectorAll(".sim-batch-row").length, 10);
    const pills = elementsById.get("sim-stage").querySelectorAll(".sim-pill").filter(el => el.tagName === "SPAN");
    assert.equal(pills.length, 30);
    assert.ok(pills.every(el => /色(金属|新外观)/.test(el.getAttribute("aria-label"))));

    await copyReport();
    assert.ok(copiedText.includes("【ApexLootLab 算账战报】"));
    assert.match(copiedText, /仅供参考.*运气.*不保证/);
    docRoot.querySelector('[data-tab="calc"]').click();
    input("pool-mode", "inventory");
    input("stock-blue", "1");
    input("stock-gold", "0");
    docRoot.querySelector('[data-tab="heirloom"]').click();
    elementsById.get("sim-open-50").click();
    assert.match(shown("sim-subtitle"), /模拟剩余.*蓝已齐.*金已齐/);
    assert.equal(Number(elementsById.get("stock-blue").value), 1);
    await copyReport();
    assert.doesNotMatch(copiedText, /开箱前|全收集对比/);
    await copyReport("sim");
    assert.match(copiedText, /模拟开箱.*非实际掉落/);
    assert.match(copiedText, /模拟开 61 箱/);
    await copyReport("all");
    assert.match(copiedText, /开箱前.*蓝缺 1 件.*金已齐/);
    docRoot.querySelector('[data-tab="calc"]').click();
    input("packs", "100");
    const guide = elementsById.get("stock-guide");
    guide.open = true;
    guide.dispatchEvent({ type: "toggle", target: guide });
    assert.match(shown("completion-note"), /白色 95 件、蓝色 113 件、紫色 12 件、金色 4 件/);
    input("stock-white", "201");
    assert.equal(elementsById.get("stock-rows").children[0].children[2].textContent, "0%");
    input("stock-white", "");
    docRoot.querySelector('[data-tab="heirloom"]').click();
    assert.match(shown("sim-subtitle"), /蓝缺 1 件/);
    elementsById.get("sim-open-50").click();
    assert.match(shown("sim-subtitle"), /蓝已齐/);
    await new Promise(r => setTimeout(r, 400));
    const saved = JSON.parse(domVm.localStorage.getItem("local:apexlootlab:v2"));
    assert.deepEqual(saved.remainingByTier, [null, 1, null, 0]);
    await switchAccount({ accountKey: "fresh" });
    assert.equal(shown("sim-opened"), "0 箱");
    assert.equal(elementsById.get("pool-mode").value, "estimate");
    assert.ok(docRoot.querySelectorAll("[data-stock]").every(f => f.value === ""));
    await switchAccount({ accountKey: "local" });
    assert.equal(elementsById.get("pool-mode").value, "inventory");
    assert.equal(Number(elementsById.get("ev-stock-blue").value), 1);
    assert.equal(Number(elementsById.get("stock-gold").value), 0);
    assert.match(shown("sim-subtitle"), /开箱前.*蓝缺 1 件/);

    // A named event can have its own edited price and progress after a round trip.
    docRoot.querySelector('[data-tab="events"]').click();
    input("ev-mode", "marked");
    assert.equal(Number(elementsById.get("ev-free").value), 1);
    assert.equal(Number(elementsById.get("ev-owned").value), 2);
    assert.equal(elementsById.get("ev-free-order").value, "first");
    input("ev-mode", "cipher");
    assert.equal(Number(elementsById.get("ev-owned").value), 52);
    assert.match(shown("ev-tier-name"), /已改价.*52 件/);
    input("ev-mode", "anniversary");
    // A balance entered just before a switch stays with its original account.
    docRoot.querySelector('[data-tab="events"]').click();
    input("ev-coins", 950);
    input("ev-source", "manual");
    input("ev-manual", 3000);
    await switchAccount({ accountKey: "empty" });
    assert.equal(elementsById.get("ev-manual").value, "");
    assert.equal(Number(elementsById.get("ev-coins").value), 0);
    assert.equal(JSON.parse(domVm.localStorage.getItem("local:apexlootlab:v2")).ev.coins, 950);

    // Legacy presets must work on load, without needing any year in the picker.
    for (const year of [2020, 2021, 2022, 2023, 2024, 2025, 2026]) {
      const accountKey = "legacy-" + year;
      domVm.localStorage.setItem(accountKey + ":apexlootlab:v2", JSON.stringify({ ev: {
        mode: "anniversary" + year, metals: year < 2025 ? 4800 : 0, coins: 900, numbers: { free: 2 },
      } }));
      await switchAccount({ accountKey });
      assert.equal(Number(elementsById.get("ev-free").value), 2);
      assert.equal(Number(elementsById.get("ev-coins").value), 900);
      if (year === 2020) {
        assert.match(shown("ev-preset-note"), /登录赠礼/);
      } else if (year < 2025) {
        assert.equal(evMode.value, "classic");
        assert.equal(Number(elementsById.get("ev-epic-cost").value), year === 2021 ? 400 : 800);
        assert.equal(Number(elementsById.get("ev-leg-cost").value), year === 2021 ? 1200 : 2400);
        assert.match(shown("ev-explain"), year === 2021 ? /直接冲需 6,400 金币/ : /直接冲需 10,300 金币/);
      } else {
        assert.equal(evMode.value, year === 2025 ? "custom" : "anniversary");
        assert.match(shown("ev-explain"), year === 2025 ? /直接冲需 28,900 金币/ : /直接冲需 27,300 金币/);
      }
    }
  });

  console.log(`\nALL ${passed} TEST GROUPS PASSED!`);
})().catch((err) => {
  console.error("\nTEST SUITE FAILED:", err);
  process.exit(1);
});
