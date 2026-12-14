(function (global) {
  "use strict";

  // Hundred ordinary packs, with every non-legendary cosmetic collected.
  // Only gold rolls can reset the pity counter. Conditional on the counts
  // of gold guaranteed and standard slots, all other slots can therefore
  // be priced later, independently, using the conditional non-gold rates.
  const PACKS = 100;
  const UNIT = 5;
  // At most four pity replacements in 100 packs. For the current rates,
  // P(more than 40 natural gold slots) < 1e-17 by the Chernoff bound.
  const MAX_GOLD = 44;
  const SIDE = MAX_GOLD + 1;
  const TINY = 1e-24;
  let cache;

  function normalize(values) {
    const sum = values.reduce((a, b) => a + b);
    return values.map(x => x / sum);
  }

  // State (g,s) counts golden guaranteed and golden standard slots.
  // A pack is due for protection if its previous 29 packs had no gold.
  // Save the reset mass in a ring to recover this without an age dimension.
  function goldCounts({ QG, QS, PITY_INTERVAL }) {
    const g = normalize(QG)[3], s = normalize(QS)[3];
    const blank = (1 - g) * (1 - s) ** 2;
    const streak = PITY_INTERVAL - 1;
    const priorBlank = (1 - QG[3]) * (1 - QS[3]) ** 2;
    const ages = normalize(Array.from({ length: PITY_INTERVAL }, (_, i) => priorBlank ** i));
    // Two spare columns and one spare row absorb transitions outside the
    // retained triangle. They are never used as starting states.
    const stride = SIDE + 2;
    const total = new Float64Array(stride * (SIDE + 1));
    const history = Array.from({ length: PITY_INTERVAL + 1 }, () => new Float64Array(total.length));
    const blankRun = blank ** streak;
    const p01 = (1 - g) * 2 * s * (1 - s), p02 = (1 - g) * s * s;
    const p10 = g * (1 - s) ** 2, p11 = g * 2 * s * (1 - s), p12 = g * s * s;
    total[0] = 1;
    history[0][0] = ages[0];
    for (let n = 0; n < PACKS; n++) {
      const due = n < streak ? null : history[(n - streak) % history.length];
      const reset = history[(n + 1) % history.length];
      const initial = n < streak ? ages[streak - n] * blank ** n : 0;
      reset.fill(0);
      for (let a = 0; a <= MAX_GOLD; a++) {
        for (let b = 0; b <= MAX_GOLD - a; b++) {
          const i = a * stride + b;
          const p = total[i];
          if (!p) continue;
          const d = due ? due[i] * blankRun : i === 0 ? initial : 0;
          const upgrade = Math.min(p, d) * blank;
          reset[i + 1] += p * p01;
          reset[i + 2] += p * p02;
          reset[i + stride] += p * p10 + upgrade;
          reset[i + stride + 1] += p * p11;
          reset[i + stride + 2] += p * p12;
          total[i] = p * blank - upgrade;
        }
      }
      for (let i = 0; i < total.length; i++) total[i] += reset[i];
    }
    return (a, b) => total[a * stride + b];
  }

  // Conditional metal distributions of the 200-s non-gold standard slots.
  function standardSlots(values, q) {
    const distributions = [];
    const [white, blue, purple] = values;
    const [w, b, p] = normalize(q.slice(0, 3));
    const pmf = new Float64Array(2 * PACKS * purple + 1);
    pmf[0] = 1;
    let lo = 0, hi = 0;
    for (let n = 1; n <= 2 * PACKS; n++) {
      for (let i = hi + purple; i >= lo + white; i--) {
        pmf[i] = (i >= lo + purple ? p * pmf[i - purple] : 0) +
          (i >= lo + blue && i <= hi + blue ? b * pmf[i - blue] : 0) +
          (i <= hi + white ? w * pmf[i - white] : 0);
      }
      lo += white;
      hi += purple;
      while (pmf[lo] < TINY) lo++;
      while (pmf[hi] < TINY) hi--;
      if (2 * PACKS - n <= MAX_GOLD) {
        distributions[2 * PACKS - n] = { lo, pmf: pmf.slice(lo, hi + 1) };
      }
    }
    return distributions;
  }

  function rollGuaranteed(row, lo, hi, blue, purple, b, p) {
    // At least 156 non-gold standard slots leave a zero prefix
    // wider than a purple reward, so both indices are always valid.
    for (let i = hi + purple; i >= lo + blue; i--) {
      row[i] = p * row[i - purple] + b * row[i - blue];
    }
    row.fill(0, lo, lo + blue);
  }

  function addWeighted(row, start, pmf, mass) {
    for (let i = 0; i < pmf.length; i++) row[start + i] += mass * pmf[i];
  }

  function build(engine) {
    const values = engine.METAL_VALUES.map(v => v / UNIT);
    const [, blue, purple, gold] = values;
    const counts = goldCounts(engine);
    const standard = standardSlots(values, engine.QS);
    const [, b, p] = normalize(engine.QG.slice(0, 3));
    const direct = engine.slotMetalRates(0, "auto", "throughEpic").standard[3];
    const size = Math.max(...standard.map(({ lo, pmf }) => lo + pmf.length)) +
      PACKS * purple + MAX_GOLD * gold;
    const joint = Array.from({ length: SIDE }, () => new Float64Array(size));
    const low = new Int32Array(SIDE).fill(size), high = new Int32Array(SIDE).fill(-1);

    // Row k tracks k potential new gold cosmetics before the inventory cap.
    // Horner's rule folds in (100-g) conditional guaranteed slots. Iterate
    // g upward, multiplying all prior contributions by one slot at a time.
    for (let g = 0; g <= PACKS; g++) {
      if (g) {
        for (let k = 0; k < SIDE; k++) {
          if (high[k] < 0) continue;
          const row = joint[k], lo = low[k], hi = high[k];
          rollGuaranteed(row, lo, hi, blue, purple, b, p);
          low[k] += blue;
          high[k] += purple;
          while (high[k] >= low[k] && row[high[k]] < TINY) row[high[k]--] = 0;
          while (low[k] <= high[k] && row[low[k]] < TINY) row[low[k]++] = 0;
          if (low[k] > high[k]) high[k] = -1;
        }
      }
      for (let s = 0; s <= MAX_GOLD - g; s++) {
        let mass = counts(g, s) * (1 - direct) ** s;
        const { lo, pmf } = standard[s];
        // Among s standard gold slots, d pay direct metal. The rest,
        // together with all g guaranteed gold slots, try to grant cosmetics.
        for (let d = 0; d <= s; d++) {
          if (mass > TINY) {
            const k = g + s - d;
            const row = joint[k];
            const start = lo + d * gold;
            addWeighted(row, start, pmf, mass);
            low[k] = Math.min(low[k], start);
            high[k] = Math.max(high[k], start + pmf.length - 1);
          }
          mass *= (s - d) / (d + 1) * direct / (1 - direct);
        }
      }
    }
    let mass = 0;
    for (let k = 0; k < SIDE; k++) {
      const row = joint[k];
      let subtotal = 0;
      for (let i = low[k]; i <= high[k]; i++) subtotal += row[i];
      mass += subtotal;
    }
    if (Math.abs(1 - mass) > 1e-11) throw new RangeError("百箱概率分布校验失败");
    // Each attempted cosmetic beyond the missing count grants gold metal.
    let countG = 0, countS = 0;
    for (let g = 0; g <= MAX_GOLD; g++) {
      for (let s = 0; s <= MAX_GOLD - g; s++) {
        countG += counts(g, s) * g;
        countS += counts(g, s) * s;
      }
    }
    const q = normalize(engine.QS.slice(0, 3));
    const tiers = normalize(engine.QG.slice(0, 3)).map((v, i) =>
      (PACKS - countG) * v + (2 * PACKS - countS) * q[i]);
    tiers.push(countG + countS);
    const result = [];
    for (let missing = 0; missing < SIDE; missing++) {
      let end = 0;
      for (let k = 0; k < SIDE; k++) {
        if (high[k] >= 0) end = Math.max(end, high[k] + Math.max(0, k - missing) * gold);
      }
      const pmf = new Float64Array(end + 1);
      for (let k = 0; k < SIDE; k++) {
        const shift = Math.max(0, k - missing) * gold;
        const row = joint[k];
        for (let i = low[k]; i <= high[k]; i++) pmf[shift + i] += row[i] / mass;
      }
      result.push(pmf);
    }
    return { result, tiers };
  }

  // Cached arrays are read-only to callers. Index i denotes a gain of 5*i.
  function distribution(missing) {
    if (!Number.isInteger(missing) || missing < 0) throw new RangeError("还缺的金装件数须为非负整数");
    cache ??= build(global.ApexLootEngine);
    return cache.result[Math.min(missing, MAX_GOLD)];
  }

  function expectedTiers() {
    cache ??= build(global.ApexLootEngine);
    return cache.tiers.slice();
  }
  global.ApexHundredDistribution = { distribution, expectedTiers };
})(window);
