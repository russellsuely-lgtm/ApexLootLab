(function (global) {
  "use strict";

  const QUALITY_KEYS = ["common", "rare", "epic", "legendary"];
  const METAL_VALUES = [15, 30, 200, 600];

  // Calibrated Apex Rare Pack drop distribution (Common, Rare, Epic, Legendary)
  const QG = [0.0, 0.841004, 0.118267, 0.040728];
  const QS = [0.693069, 0.257760, 0.037104, 0.012068];
  const STANDARD_DIRECT = 0.25;
  const PITY_INTERVAL = 30;
  const FORECAST_TRIALS = 3500;
  const FORECAST_SEED = 20260101;

  function createRng(seed = FORECAST_SEED) {
    let a = seed >>> 0;
    return function next() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildCdf(probs) {
    const sum = probs.reduce((a, b) => a + b, 0);
    const cdf = [];
    let acc = 0;
    for (let i = 0; i < probs.length; i++) {
      acc += probs[i] / sum;
      cdf.push(acc);
    }
    cdf[cdf.length - 1] = 1.0;
    return cdf;
  }

  function sampleCdf(cdf, u) {
    for (let i = 0; i < cdf.length; i++) {
      if (u < cdf[i]) return i;
    }
    return cdf.length - 1;
  }

  function stationaryAgesCdf() {
    const h = 1.0 - (1.0 - QG[3]) * Math.pow(1.0 - QS[3], 2);
    const weights = [];
    for (let c = 0; c < PITY_INTERVAL; c++) {
      weights.push(Math.pow(1.0 - h, c));
    }
    return buildCdf(weights);
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function sigmoid(x) {
    return 1.0 / (1.0 + Math.exp(-x));
  }

  // A preset fixes which pools start empty. Unknown stock in an open
  // pool means it will last the batch. Zero and unknown are distinct.
  const POOL_PROFILES = {
    none: [0, 0, 0, 0],
    blue: [0, 1, 0, 0],
    whiteBlue: [1, 1, 0, 0],
    throughEpic: [1, 1, 1, 0],
    full: [1, 1, 1, 1],
  };

  function initialLegendaryLeft(poolMode, value) {
    if (poolMode !== "throughEpic" || value == null || value === "") return null;
    return integer(value, "普通箱还缺的金装件数", Number.MAX_SAFE_INTEGER);
  }

  function initialInventory(poolMode, remainingByTier, legendaryLeft) {
    if (poolMode === "inventory") {
      const counts = remainingByTier ?? [null, null, null, null];
      if (!Array.isArray(counts) || counts.length !== 4) throw new RangeError("请按白、蓝、紫、金填写剩余件数");
      return QUALITY_KEYS.map((_, i) => {
        const k = counts[i];
        if (k === null || k === "") return null;
        if (!Number.isSafeInteger(k) || k < 0 || k > 1000000) {
          throw new RangeError("剩余件数须为 0～1,000,000 的整数，未知可留空");
        }
        return k;
      });
    }
    if (!Object.hasOwn(POOL_PROFILES, poolMode)) return null;
    const stock = POOL_PROFILES[poolMode].map(full => full ? 0 : null);
    if (poolMode === "throughEpic") stock[3] = initialLegendaryLeft(poolMode, legendaryLeft);
    return stock;
  }

  // A wishlist percentage cannot identify the eligible inventory. These
  // curves interpolate between pool scenarios for the rough estimate only.
  function slotMetalRates(ratePct, blueFeel = "auto", poolMode = "estimate", qualityHints = {}) {
    const r = clamp(Number(ratePct) || 0, 0, 100);
    let fallback;
    if (poolMode === "inventory") {
      // Apply the finite inventory separately, after the direct-metal roll.
      fallback = POOL_PROFILES.none.slice();
    } else if (Object.hasOwn(POOL_PROFILES, poolMode)) {
      fallback = POOL_PROFILES[poolMode].slice();
    } else {
      const curve = (center, scale) => {
        if (r === 0) return 0;
        const v = sigmoid((r - center) / scale);
        return r > 99 ? v + (1 - v) * (r - 99) : v;
      };
      fallback = [curve(87, 3.2), curve(60, 5.5), curve(92, 2.6), curve(94, 2.4)];
      QUALITY_KEYS.forEach((key, tier) => {
        const hint = tier === 1 ? blueFeel : qualityHints[key];
        if (hint === "always") fallback[tier] = 1;
        if (hint === "rarely") fallback[tier] = 0;
        if (hint === "sometimes") {
          // Match the requested metal fraction across both slot types.
          const base = standardShare[tier] * STANDARD_DIRECT;
          fallback[tier] = (0.5 - base) / (1 - base);
        }
      });
    }
    // EA Rare Apex Pack: one guaranteed slot, two standard slots with a
    // separate 25% direct-metal chance. The pity upgrade affects slot 0 only.
    const standard = fallback.map(p => STANDARD_DIRECT + (1 - STANDARD_DIRECT) * p);
    return { guaranteed: fallback, standard };
  }

  const guaranteedCdf = buildCdf(QG);
  const standardCdf = buildCdf(QS);
  const ageCdf = stationaryAgesCdf();
  const prior = ageCdf.map((p, i) => p - (ageCdf[i - 1] || 0));
  function normalized(values) {
    const mass = values.reduce((a, b) => a + b);
    return values.map(x => x / mass);
  }
  const gDraw = normalized(QG);
  const sDraw = normalized(QS);
  const due = 1 - ageCdf[PITY_INTERVAL - 2];
  const standardShare = QS.map((p, t) => {
    const pityChange = t === 3 ? 1 - QG[3] : -QG[t];
    const guaranteed = QG[t] + due * pityChange * (1 - QS[3]) ** 2;
    return 2 * p / (2 * p + guaranteed);
  });

  // Long-run opportunities for a new item, *before* applying inventory.
  // Only a gold-free pack at the pity boundary replaces its guaranteed slot.
  function stockReference(packs) {
    const n = integer(packs, "普通箱数", 500, 1);
    const g = gDraw, s = sDraw;
    const blank = (1 - g[3]) * (1 - s[3]) ** 2;
    // Use the same starting age prior as drawPackTiers. The stored rates
    // are rounded, so normalized draws differ slightly from the prior.
    const ages = prior.slice();
    let forced = 0;
    for (let i = 0; i < n; i++) {
      const upgrade = ages[PITY_INTERVAL - 1] * blank;
      forced += upgrade;
      for (let j = PITY_INTERVAL - 1; j > 0; j--) ages[j] = ages[j - 1] * blank;
      ages[0] = 1 - blank + upgrade;
    }
    const attempts = g.map((p, i) => n * (p + 2 * (1 - STANDARD_DIRECT) * s[i]) +
      forced * (i === 3 ? 1 : -p / (1 - g[3])));
    const direct = s.reduce((sum, p, i) => sum + n * 2 * STANDARD_DIRECT * p * METAL_VALUES[i], 0);
    const means = Object.fromEntries(Object.entries(POOL_PROFILES).map(([name, full]) => [
      name, full.reduce((sum, done, t) => sum + done * attempts[t] * METAL_VALUES[t], direct),
    ]));
    return { attempts, means };
  }

  // Coefficient j is the mass of j offers for a particular tier in one
  // pack. Restricting the slot masses to non-gold preserves the pity event.
  function offerPolynomial(gMass, gHit, sMass, sHit) {
    const a = gMass - gHit, b = sMass - sHit;
    return [a * b * b, gHit * b * b + 2 * a * b * sHit,
      a * sHit * sHit + 2 * gHit * b * sHit, gHit * sHit * sHit];
  }

  // Marginals suffice for expectations and individual completion odds.
  // Quantiles and event costs still require the *joint* draws below.
  const offerCache = new Map();
  function offerTail(n, tier) {
    if (!offerCache.has(n)) {
      if (offerCache.size >= 6) offerCache.delete(offerCache.keys().next().value);
      offerCache.set(n, []);
    }
    const cached = offerCache.get(n);
    if (cached[tier]) return cached[tier];
    const g = gDraw[tier], s = (1 - STANDARD_DIRECT) * sDraw[tier];
    const ng = 1 - gDraw[3], ns = 1 - sDraw[3];
    const normal = offerPolynomial(1, g, 1, s);
    const blank = offerPolynomial(ng, tier === 3 ? 0 : g, ns, tier === 3 ? 0 : s);
    const reset = normal.map((p, j) => p - blank[j]);
    const forced = offerPolynomial(ng, tier === 3 ? ng : 0, ns, tier === 3 ? 0 : s);
    const dueReset = reset.map((p, j) => p + forced[j]);
    const last = PITY_INTERVAL - 1;
    const width = 3 * n + 1;
    // Common can only drop from a standard slot, so its count is binomial
    // and needs no pity dimension. Other colors keep the full age vector.
    const initial = tier === 0 ? [1] : prior;
    let state = initial.map(p => {
      const row = new Float64Array(width);
      row[0] = p;
      return row;
    });
    let next = initial.map(() => new Float64Array(width));
    for (let pack = 0; pack < n; pack++) {
      // All natural gold paths reset, regardless of the starting age.
      // Blank packs advance one age, except a due pack which promotes G.
      const fresh = next[0];
      fresh.fill(0, 0, 3 * pack + 4);
      for (let age = 0; age < state.length; age++) {
        const src = state[age], dst = next[age + 1];
        const toZero = tier === 0 ? normal : age === last ? dueReset : reset;
        if (dst) dst.fill(0, 0, 3 * pack + 4);
        for (let i = 0; i <= 3 * pack; i++) {
          const p = src[i];
          // Even at the 500-pack cap this discards at most
          // 500 * 30 * 1501 * 1e-24 < 2.3e-17 total probability.
          if (p < 1e-24) continue;
          for (let j = 0; j <= 3; j++) {
            if (dst) dst[i + j] += p * blank[j];
            fresh[i + j] += p * toZero[j];
          }
        }
      }
      [state, next] = [next, state];
    }
    const tail = new Float64Array(width);
    for (const row of state) for (let i = 0; i < width; i++) tail[i] += row[i];
    for (let i = width - 2; i >= 0; i--) tail[i] += tail[i + 1];
    if (Math.abs(1 - tail[0]) > 1e-11) throw new RangeError("外观概率分布校验失败");
    tail[0] = 1;
    cached[tier] = tail;
    return tail;
  }

  function completionLimits(packs, probability = 0.9) {
    const n = integer(packs, "普通箱数", 500, 1);
    if (!Number.isFinite(probability) || !(probability > 0 && probability < 1)) {
      throw new RangeError("收齐概率须在 0 和 1 之间");
    }
    return QUALITY_KEYS.map((_, i) => {
      const tail = offerTail(n, i);
      let k = 0;
      while (tail[k + 1] >= probability) k++;
      return k;
    });
  }

  function inventoryMoments(n, stock) {
    const { attempts } = stockReference(n);
    const inventory = stock.map((k, t) => {
      let completion = k === null ? null : k === 0 ? 1 : 0;
      let newItems = k === 0 ? 0 : attempts[t];
      if (k > 0 && k <= n * (t === 0 ? 2 : 3)) {
        const tail = offerTail(n, t);
        completion = clamp(tail[k], 0, 1);
        // E[min(A,k)] = sum of P(A >= j), j = 1..k.
        let unlocked = 0;
        for (let j = 1; j <= k; j++) unlocked += tail[j];
        newItems = Math.min(k, newItems, unlocked);
      }
      const converted = Math.max(0, attempts[t] - newItems) * METAL_VALUES[t];
      return { remaining: k, completion, newItems, converted };
    });
    const components = inventory.map((r, t) =>
      r.converted + 2 * n * STANDARD_DIRECT * sDraw[t] * METAL_VALUES[t]);
    const mean = components.reduce((a, b) => a + b);
    return { inventory, components, mean, perPack: mean / n };
  }

  function collectionToMetalRates(ratePct, blueFeel, poolMode, qualityHints) {
    const { guaranteed, standard } = slotMetalRates(ratePct, blueFeel, poolMode, qualityHints);
    return standard.map((p, i) => p * standardShare[i] + guaranteed[i] * (1 - standardShare[i]));
  }

  // Reuse a three-element buffer in the forecast's inner loop.
  function drawPackTiers(rng, age, tiers) {
    tiers[0] = sampleCdf(guaranteedCdf, rng());
    tiers[1] = sampleCdf(standardCdf, rng());
    tiers[2] = sampleCdf(standardCdf, rng());
    if (tiers[0] === 3 || tiers[1] === 3 || tiers[2] === 3) return 0;
    if (age < PITY_INTERVAL - 1) return age + 1;
    tiers[0] = 3;
    return 0;
  }

  // Quality and pity do not depend on inventory. Reuse the same underlying
  // trials across all inventory sizes, including the alternative bundle sizes.
  const stockTrials = new Map();
  function simulateDrops(nPacks, particles, seed, fixed, rates) {
    const cacheable = fixed && particles === FORECAST_TRIALS && seed === FORECAST_SEED;
    if (cacheable && stockTrials.has(nPacks)) return stockTrials.get(nPacks);
    const { guaranteed, standard } = rates;
    const rng = createRng(seed);
    const totals = new Int32Array(particles);
    const attempts = fixed ? QUALITY_KEYS.map(() => new Uint16Array(particles)) : null;
    const compSums = [0, 0, 0, 0];
    const tiers = [0, 0, 0];

    for (let i = 0; i < particles; i++) {
      let age = sampleCdf(ageCdf, rng());
      for (let p = 0; p < nPacks; p++) {
        age = drawPackTiers(rng, age, tiers);
        for (let slot = 0; slot < 3; slot++) {
          const tier = tiers[slot];
          const directMetal = rng() < (slot === 0 ? guaranteed : standard)[tier];
          if (directMetal) {
            totals[i] += METAL_VALUES[tier];
            compSums[tier] += METAL_VALUES[tier];
          } else if (attempts) {
            attempts[tier][i]++;
          }
        }
      }
    }

    const drops = { totals, attempts, compSums };
    if (cacheable) {
      if (stockTrials.size >= 6) stockTrials.delete(stockTrials.keys().next().value);
      stockTrials.set(nPacks, drops);
    }
    return drops;
  }

  // Among A cosmetic attempts, exactly min(A,K) unlock skins. The rest
  // pay metal, including later slots in the pack granting the last skin.
  function applyInventory(drops, stock, sorted, compSums) {
    drops.attempts.forEach((counts, tier) => {
      const k = stock[tier];
      if (k === null) return;
      let extra = 0;
      for (let i = 0; i < counts.length; i++) {
        const gain = Math.max(0, counts[i] - k) * METAL_VALUES[tier];
        sorted[i] += gain;
        extra += gain;
      }
      compSums[tier] += extra;
    });
  }

  function estimateByCollection({
    packs = 100,
    collectionRate = 50,
    blueFeel = "auto",
    qualityHints,
    poolMode = "estimate",
    legendaryLeft = null,
    remainingByTier = null,
    particles = FORECAST_TRIALS,
    seed = FORECAST_SEED,
  }) {
    const nPacks = integer(packs, "普通箱数", 500, 1);
    particles = integer(particles, "模拟次数", 1000000, 1);
    const rate = clamp(Number(collectionRate) || 0, 0, 100);
    const stock = initialInventory(poolMode, remainingByTier, legendaryLeft);
    const startingLegendaries = initialLegendaryLeft(poolMode, legendaryLeft);
    const draws = stock ? slotMetalRates(0, "auto", "none") : slotMetalRates(rate, blueFeel, poolMode, qualityHints);
    const drops = simulateDrops(nPacks, particles, seed, !!stock, draws);
    const sorted = drops.totals.slice();
    const compSums = drops.compSums.slice();
    if (stock) applyInventory(drops, stock, sorted, compSums);
    sorted.sort();
    const guaranteed = stock ? stock.map(k => k === 0 ? 1 : 0) : draws.guaranteed;
    const weighted = nPacks === 100 && guaranteed.slice(0, 3).every(v => v === 1) &&
      (guaranteed[3] === 0 || guaranteed[3] === 1) && global.ApexHundredDistribution;
    const pmf = weighted ? hundredDistribution(guaranteed[3] === 1 ? 0 : stock?.[3]) : null;
    const q = prob => {
      if (!pmf) return sorted[Math.floor(prob * particles)];
      let cumulative = 0;
      return 5 * pmf.findIndex(mass => (cumulative += mass) > prob);
    };

    let sum = 0;
    for (let i = 0; i < particles; i++) sum += sorted[i];
    const mean = pmf ? pmf.reduce((s, mass, i) => s + mass * i * 5, 0) : sum / particles;

    // Keep central bins readable and fold both tails into the end bins.
    const loEdge = Math.floor(q(0.01) / 100) * 100;
    const hiEdge = Math.max(loEdge + 500, Math.ceil(q(0.99) / 100) * 100);
    const binCount = 20;
    const step = (hiEdge - loEdge) / binCount;
    const counts = new Array(binCount).fill(0);
    for (let i = 0; i < (pmf ? pmf.length : particles); i++) {
      const v = pmf ? i * 5 : sorted[i];
      const idx = clamp(Math.floor((v - loEdge) / step), 0, binCount - 1);
      counts[idx] += pmf ? pmf[i] : 1;
    }
    const edges = [];
    for (let i = 0; i <= binCount; i++) edges.push(Math.round(loEdge + i * step));
    edges[0] = Math.min(loEdge, pmf ? q(0) : sorted[0]);
    edges[binCount] = Math.max(hiEdge, pmf ? (pmf.length - 1) * 5 : sorted[particles - 1]);
    const probability = pmf ? counts : counts.map((c) => c / particles);
    const projection = stock ? inventoryMoments(nPacks, stock) : null;
    const rates = projection ? projection.inventory.map((row, t) => {
      const paid = projection.components[t] / METAL_VALUES[t];
      return paid / (paid + row.newItems);
    }) : collectionToMetalRates(rate, blueFeel, poolMode, qualityHints);
    const components = compSums.map(s => s / particles);
    if (pmf) {
      const tiers = weighted.expectedTiers();
      for (let i = 0; i < 3; i++) {
        components[i] = tiers[i] * METAL_VALUES[i];
        rates[i] = 1;
      }
      components[3] = mean - components[0] - components[1] - components[2];
      rates[3] = guaranteed[3] === 1 ? 1 : clamp(components[3] / (tiers[3] * METAL_VALUES[3]), 0, 1);
    }

    return {
      packs: nPacks,
      collectionRate: rate,
      blueFeel,
      qualityHints,
      mean,
      median: q(0.5),
      low: q(0.1),
      high: q(0.9),
      wideLow: q(0.025),
      wideHigh: q(0.975),
      perPack: mean / nPacks,
      components,
      poolMode,
      legendaryLeft: startingLegendaries,
      remainingByTier: poolMode === "inventory" ? stock : null,
      // Keep the empirical moments paired with their original joint samples
      // for historical backtests. Display analytic means for known stock.
      projection,
      rates,
      samples: sorted,
      pmf,
      histogram: { edges, probability },
    };
  }

  // Historical player price schedules. Each entry counts progress positions,
  // not the number of drops listed in the event's pool (which can include a mythic).
  const EVENT_PRESETS = {
    cipher: [[3, 100], [6, 200], [10, 300], [10, 400], [24, 500]],
    godzilla: [[1, 100], [1, 200], [2, 300], [2, 500], [3, 700], [4, 900], [22, 1000]],
    marked: [[3, 100], [4, 300], [5, 500], [5, 700], [12, 1000]],
    anniversary2025: [[6, 500], [7, 700], [23, 1000]],
    anniversary2026: [[3, 100], [2, 200], [8, 700], [23, 1000]],
  };

  const PROMO_PACK_PRESETS = [
    { id: "p100-sale", packs: 100, price: 6700, label: "100 箱特惠 · 6,700" },
    { id: "p50-sale", packs: 50, price: 3500, label: "50 箱特惠 · 3,500" },
    { id: "p20-sale", packs: 20, price: 1000, label: "20 箱特惠 · 1,000" },
    { id: "p100-full", packs: 100, price: 10000, label: "100 箱原价 · 10,000" },
  ];

  function defaultPromoPrice(count) {
    const packs = integer(count, "普通箱数", 500, 1);
    return PROMO_PACK_PRESETS.find(p => p.packs === packs)?.price ?? packs * 100;
  }

  const CLASSIC_BUNDLES = [
    { id: "large", coins: 5000, packs: 7 },
    { id: "small", coins: 2500, packs: 3 },
  ];

  // Tail probability for the actual forecast, before histogram bucketing.
  // The exact hundred-pack distribution is indexed in steps of five metals.
  function metalGoalProbability({ pmf, samples }, shortfall) {
    const needed = integer(shortfall, "所需新增金属");
    if (!needed) return 1;
    if (pmf) {
      const first = Math.ceil(needed / 5);
      let below = 0, reached = 0;
      for (let i = 0; i < pmf.length; i++) {
        if (i < first) below += pmf[i];
        else reached += pmf[i];
      }
      return reached / (below + reached);
    }
    if (!samples?.length) throw new RangeError("缺少普通箱金属样本");
    let low = 0, high = samples.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (samples[mid] >= needed) high = mid;
      else low = mid + 1;
    }
    return (samples.length - low) / samples.length;
  }

  function integer(value, label, max = 10000000, min = 0) {
    const n = Number(value);
    if (value === "" || !Number.isInteger(n) || n < min || n > max) {
      throw new RangeError(label + "须为 " + min + "～" + max + " 的整数");
    }
    return n;
  }

  function classicPlanner(input, free) {
    const epic = integer(input.epic, "剩余紫装", 1000);
    const legendary = integer(input.legendary, "剩余金装", 1000);
    const epicCost = integer(input.epicCost ?? 800, "紫装金属价", 100000, 1);
    const legendaryCost = integer(input.legendaryCost ?? 2400, "金装金属价", 100000, 1);
    const packCoins = integer(input.packCoins ?? 700, "活动包金币价", 10000, 1);
    const remaining = epic + legendary;
    free = Math.min(free, remaining);

    // Each available bundle is a one-time purchase with a specific missing
    // legendary. Reserve those skins before crafting or opening random packs.
    const options = [[]];
    for (const bundle of CLASSIC_BUNDLES) {
      if (input.bundles?.includes(bundle.id)) {
        options.push(...options.map(choice => [...choice, bundle]));
      }
    }
    const plans = [];
    for (const bundles of options) {
      const slots = bundles.reduce((n, b) => n + 1 + b.packs, 0);
      if (bundles.length > legendary || slots > remaining - free) continue;
      const costs = [
        { key: "epic", count: epic, cost: epicCost },
        { key: "legendary", count: legendary - bundles.length, cost: legendaryCost },
      ].sort((a, b) => a.cost - b.cost);
      plans.push({ bundles, costs, slots, price: bundles.reduce((n, b) => n + b.coins, 0) });
    }
    return {
      remaining, free, maxMetals: epic * epicCost + legendary * legendaryCost,
      referenceCoins: packCoins, referenceMetals: [epicCost, legendaryCost],
      solve(metals) {
        let best;
        for (const plan of plans) {
          const crafted = { epic: 0, legendary: 0 };
          let coinPacks = remaining - free - plan.slots;
          let metalsUsed = 0;
          for (const t of plan.costs) {
            const count = Math.min(t.count, Math.floor((metals - metalsUsed) / t.cost), coinPacks);
            crafted[t.key] = count;
            metalsUsed += count * t.cost;
            coinPacks -= count;
          }
          const coins = plan.price + coinPacks * packCoins;
          if (!best || coins < best.coins || (coins === best.coins && metalsUsed < best.metalsUsed)) {
            best = { coins, metalsUsed, crafted, coinPacks, metalPacks: 0, bundles: plan.bundles };
          }
        }
        return best;
      },
    };
  }

  function tierPlanner(input, free) {
    const tiers = input.tiers;
    if (!Array.isArray(tiers) || !tiers.length || tiers.length > 100) {
      throw new RangeError("请填写 1～100 个价阶");
    }
    const prefix = [0];
    let last = 0;
    for (const tier of tiers) {
      const count = integer(tier.count, "每档包数", 1000, 1);
      const price = integer(tier.coins, "每包金币", 10000, 1);
      if (price < last) throw new RangeError("请按从低到高的顺序填写金币价阶");
      if (prefix.length + count > 1001) throw new RangeError("活动总进度不能超过 1,000 格");
      for (let i = 0; i < count; i++) prefix.push(prefix.at(-1) + price);
      last = price;
    }
    const total = prefix.length - 1;
    const owned = integer(input.owned ?? 0, "已完成进度", total);
    const target = integer(input.target ?? total, "目标进度", total, owned);
    const metalPrice = integer(input.metalPrice ?? 1650, "每包金属", 100000, 1);
    const remaining = target - owned;
    free = Math.min(free, remaining);
    const paid = remaining - free;
    const start = owned + (input.freeFirst ? free : 0);
    return {
      remaining, free, maxMetals: paid * metalPrice,
      referenceCoins: last, referenceMetals: [metalPrice],
      solve(metals) {
        const metalPacks = Math.min(paid, Math.floor(metals / metalPrice));
        const coinPacks = paid - metalPacks;
        const coins = prefix[start + coinPacks] - prefix[start];
        return { coins, coinPacks, metalPacks, metalsUsed: metalPacks * metalPrice,
          start, crafted: {}, bundles: [] };
      },
    };
  }

  function eventPlanner(input) {
    const metals = integer(input.metals ?? 0, "已有金属");
    const wallet = integer(input.coins ?? 0, "已有金币");
    const free = integer(input.free ?? 0, "免费包", 2000);
    const planner = input.mode === "classic" ? classicPlanner(input, free) : tierPlanner(input, free);
    const noMetals = planner.solve(0).coins;
    function route(gain, price) {
      const result = planner.solve(metals + gain);
      const coins = result.coins + price;
      return {
        ...result, mode: input.mode, remaining: planner.remaining, free: planner.free,
        metalGain: gain, metalsLeft: metals + gain - result.metalsUsed,
        eventCoins: result.coins, packPrice: price, coinsSaved: noMetals - result.coins,
        coins, coinGap: Math.max(0, coins - wallet),
      };
    }
    return { ...planner, route, metals, wallet };
  }

  function calculateEventBudget(input) {
    return eventPlanner(input).route(0, 0);
  }

  // The cheapest achievable event price cannot increase with the metal balance.
  // Search the actual step function, including bundles, leftover metals and caps.
  function breakEvenMetals(planner, budget) {
    if (budget < 0) return null;
    let lo = 0;
    let hi = Math.max(0, planner.maxMetals - planner.metals);
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (planner.solve(planner.metals + mid).coins <= budget) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  function exchanges(route) {
    return route.metalPacks + (route.crafted.epic || 0) + (route.crafted.legendary || 0);
  }

  // Use the two adjacent optimal event plans straddling the promo price.
  // This also handles tier boundaries and switching out a one-time bundle.
  function valueMilestones(planner, direct, price, maxGain) {
    const strict = breakEvenMetals(planner, direct.coins - price - 1);
    const tieOrBetter = breakEvenMetals(planner, direct.coins - price);
    const before = planner.solve(strict === null ? planner.maxMetals : planner.metals + strict - 1);
    const after = strict === null ? null : planner.solve(planner.metals + strict);
    const wholeOffset = direct.coins - before.coins;
    const wholeUnits = exchanges(before) - exchanges(direct);
    const wholeAt = Math.max(0, before.metalsUsed - planner.metals);
    const shortfall = price - wholeOffset;
    // Value all newly gained metal at the stated future redemption rate,
    // even if this target is almost complete. Only actual offsets are capped.
    const equivalents = planner.referenceMetals.map(metals => ({
      metals, coins: planner.referenceCoins, gain: Math.ceil(price * metals / planner.referenceCoins),
    }));
    return {
      wholeAt, wholeUnits, wholeOffset, shortfall, equivalents,
      savingUnits: after ? exchanges(after) - exchanges(direct) : null,
      savingOffset: after ? direct.coins - after.coins : null,
      breakEven: tieOrBetter !== null && tieOrBetter <= maxGain ? tieOrBetter : null,
      cheaperAt: strict !== null && strict <= maxGain ? strict : null,
    };
  }

  function prepareComparison(input, packCount) {
    const planner = eventPlanner(input);
    const direct = planner.route(0, 0);
    const price = planner.remaining ? integer(input.packPrice ?? defaultPromoPrice(packCount), "普通箱总价", 100000) : 0;
    const maxSampleMetal = packCount * 3 * METAL_VALUES.at(-1);
    const milestones = valueMilestones(planner, direct, price, maxSampleMetal);
    return { planner, direct, price, maxSampleMetal, milestones };
  }

  // Each bin spans five metals. The PMF accounts for gold pity and depletion.
  function hundredDistribution(missing) {
    return global.ApexHundredDistribution.distribution(Math.min(300, missing ?? 300));
  }

  const ROUNDING_EPS = 1e-7;
  function hundredPackThreshold(input) {
    const { planner, direct, price, milestones } = prepareComparison(input, 100);
    const { cheaperAt } = milestones;
    const none = { kind: "none", maxLegendaryLeft: null, cheaperAt };
    if (cheaperAt === null) return none;

    const costByGain = new Map();
    function savesOnAverage(remaining) {
      const pmf = hundredDistribution(remaining);
      let sum = 0;
      for (let i = 0; i < pmf.length; i++) {
        if (!(pmf[i] > 0)) continue;
        const gain = i * 5;
        if (!costByGain.has(gain)) {
          costByGain.set(gain, planner.solve(planner.metals + gain).coins + price - direct.coins);
        }
        sum += pmf[i] * costByGain.get(gain);
      }
      return sum < -ROUNDING_EPS;
    }

    // More missing legendaries can only decrease each trial's metal yield.
    if (!savesOnAverage(0)) return none;
    let lo = 0;
    let hi = 300;
    if (savesOnAverage(hi)) return { kind: "all", maxLegendaryLeft: null, cheaperAt };
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (savesOnAverage(mid)) lo = mid;
      else hi = mid;
    }
    return { kind: "limit", maxLegendaryLeft: lo, cheaperAt };
  }

  function compareEventForecast(input, forecast) {
    const { packs, samples, pmf } = forecast;
    if (packs !== (input.packCount ?? 100)) throw new RangeError("预测箱数与礼包不匹配");
    return compareEventRoutes(input, samples, pmf);
  }

  // Normal approximation to the sampling error of a simulated mean. This does
  // not describe the spread of individual outcomes or model uncertainty.
  function simulationMargin(counts, n, mean) {
    if (n <= 1) return 0;
    let ss = 0;
    for (const [x, count] of counts) ss += count * (x - mean) ** 2;
    return 1.96 * Math.sqrt(ss / (n * (n - 1)));
  }

  function compareEventRoutes(input, samples, pmf = null) {
    if (!samples?.length && !pmf) throw new RangeError("缺少普通箱金属样本");
    const packCount = integer(input.packCount ?? 100, "普通箱数", 500, 1);
    const { planner, direct, price, maxSampleMetal, milestones } = prepareComparison(input, packCount);
    const gains = [], cumulative = [];
    let n = 0;
    if (pmf) {
      for (let i = 0; i < pmf.length; i++) {
        if (!(pmf[i] > 0)) continue;
        gains.push(5 * i);
        n += pmf[i];
        cumulative.push(n);
      }
    } else {
      for (const gain of samples) gains.push(integer(gain, "普通箱金属", maxSampleMetal));
      gains.sort((a, b) => a - b);
      n = gains.length;
    }
    const rank = p => pmf ? cumulative.findIndex(mass => mass > p * n) : Math.floor(p * n + 1e-9);
    const opened = {
      ...planner.route(planner.remaining ? gains[rank(0.5)] : 0, price),
      packCount,
    };
    const costCounts = new Map();
    const costs = [];
    let cheaper = 0, equal = 0, dearer = 0, extra = 0, deltaSum = 0, sumMetalsLeft = 0;
    let extraMetalPacks = 0;
    let previous, result;
    for (const gain of gains) {
      const weight = pmf ? pmf[gain / 5] : 1;
      if (gain !== previous) result = planner.solve(planner.metals + gain);
      previous = gain;
      const coins = price + result.coins;
      costs.push(coins);
      costCounts.set(coins, (costCounts.get(coins) || 0) + weight);
      if (coins < direct.coins) cheaper += weight;
      else if (coins === direct.coins) equal += weight;
      else dearer += weight;
      if (exchanges(result) > exchanges(direct)) extra += weight;
      extraMetalPacks += weight * (result.metalPacks - direct.metalPacks);
      deltaSum += weight * (coins - direct.coins);
      sumMetalsLeft += weight * (planner.metals + (planner.remaining ? gain : 0) - result.metalsUsed);
    }
    // Increasing gain yields non-increasing cost. Percentiles here are of cost.
    // Mirror the gain ranks, including the even-sample median used in the example.
    const quantile = p => costs[rank(1 - p)];
    const extraCost = pmf && Math.abs(deltaSum / n) <= ROUNDING_EPS ? 0 : deltaSum / n;
    const mean = direct.coins + extraCost;
    const margin = pmf ? 0 : simulationMargin(costCounts, n, mean);
    const meanMetalsLeft = sumMetalsLeft / n;
    return {
      direct, opened, packCount, wallet: planner.wallet, costCounts, n, exact: Boolean(pmf),
      margin, uncertain: margin > 0 && Math.abs(extraCost) <= margin,
      mean, low: quantile(0.1), median: quantile(0.5), high: quantile(0.9),
      cheaper: cheaper / n, equal: equal / n, dearer: dearer / n,
      extra: extra / n, fairPrice: direct.coins - opened.eventCoins,
      maxSampleMetal, milestones,
      breakEven: milestones.breakEven,
      cheaperAt: milestones.cheaperAt,
      extraCost, extraPerPack: extraCost / packCount, meanOffset: price - extraCost,
      meanExtraMetalPacks: extraMetalPacks / n,
      meanMetalsLeft, extraMetalsLeft: (sumMetalsLeft - n * direct.metalsLeft) / n,
    };
  }

  global.ApexLootEngine = {
    QUALITY_KEYS,
    METAL_VALUES,
    QG,
    QS,
    PITY_INTERVAL,
    EVENT_PRESETS,
    PROMO_PACK_PRESETS,
    CLASSIC_BUNDLES,
    createRng,
    slotMetalRates,
    initialLegendaryLeft,
    initialInventory,
    stockReference,
    completionLimits,
    drawPackTiers,
    defaultPromoPrice,
    collectionToMetalRates,
    estimateByCollection,
    metalGoalProbability,
    calculateEventBudget,
    hundredPackThreshold,
    compareEventForecast,
    simulationMargin,
    compareEventRoutes,
  };
})(window);
