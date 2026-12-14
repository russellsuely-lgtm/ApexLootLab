(function (engine) {
  "use strict";

  // Amounts include bonus coins. Prices and all money calculations are in fen (cents).
  // Both channels default to ¥248 for tier 4. Each price can be edited independently.
  const TOP_UPS = {
    game: [[500, 3400], [1000, 6800], [2150, 13800], [4350, 24800], [6700, 29800], [11500, 49800]],
    web: [[500, 3400], [1000, 6800], [2250, 13800], [4600, 24800], [7200, 29800], [12500, 49800]],
  };

  function gcd(a, b) {
    return b ? gcd(b, a % b) : a;
  }

  // Exact unbounded knapsack, then suffix minima for "at least N coins".
  // At equal price prefer less excess, then fewer transactions.
  function priceTable(offers, maxGap) {
    const unit = offers.map(o => o.coins).reduce(gcd);
    const largest = Math.max(...offers.map(o => o.coins));
    const limit = Math.ceil((maxGap + largest) / unit);
    if (limit > 1000000) throw new RangeError("充值金额过大，请检查价格和目标进度");
    const cost = new Float64Array(limit + 1).fill(Infinity);
    const count = new Int32Array(limit + 1);
    const last = new Int32Array(limit + 1);
    const suffix = new Int32Array(limit + 1);
    cost[0] = 0;
    for (let i = 1; i <= limit; i++) {
      for (let j = 0; j < offers.length; j++) {
        const prev = i - offers[j].coins / unit;
        if (prev < 0 || !Number.isFinite(cost[prev])) continue;
        const cents = cost[prev] + offers[j].cents;
        if (cents < cost[i] || (cents === cost[i] && count[prev] + 1 < count[i])) {
          cost[i] = cents;
          count[i] = count[prev] + 1;
          last[i] = j;
        }
      }
    }
    suffix[limit] = limit;
    for (let i = limit - 1; i >= 0; i--) {
      suffix[i] = cost[i] <= cost[suffix[i + 1]] ? i : suffix[i + 1];
    }
    function purchase(index) {
      const quantities = new Array(offers.length).fill(0);
      const coins = index * unit;
      const cents = cost[index];
      while (index > 0) {
        const j = last[index];
        quantities[j]++;
        index -= offers[j].coins / unit;
      }
      const items = offers.map((o, j) => ({ ...o, count: quantities[j] })).filter(o => o.count);
      return { coins, cents, items };
    }
    return { unit, largest, limit, cost, purchase, cover: gap => suffix[Math.max(0, Math.ceil(gap / unit))] };
  }

  // Detect high-value tier upgrade nudges (e.g. ¥248 -> ¥298: +¥50 for +2,350 coins = 47 coins/yuan).
  // Triggers only when extra spend <= ¥65, extra coins >= 1,000, and marginal rate >= 34 coins/yuan.
  function findUpsell(dp, baseIndex) {
    if (baseIndex <= 0) return null;
    const baseCoins = baseIndex * dp.unit;
    const baseCents = dp.cost[baseIndex];
    if (!Number.isFinite(baseCents)) return null;

    let bestIdx = -1;
    let bestRate = 0;
    let bestExtraCents = Infinity;
    for (let idx = baseIndex + 1; idx <= dp.limit; idx++) {
      const candCents = dp.cost[idx];
      if (!Number.isFinite(candCents) || candCents <= baseCents) continue;
      const extraCents = candCents - baseCents;
      if (extraCents > 6500) continue;
      const extraCoins = idx * dp.unit - baseCoins;
      if (extraCoins < 1000) continue;
      const rate = (extraCoins * 100) / extraCents; // coins per RMB yuan
      if (rate >= 34 && (rate > bestRate || (rate === bestRate && extraCents < bestExtraCents))) {
        bestIdx = idx;
        bestRate = rate;
        bestExtraCents = extraCents;
      }
    }
    if (bestIdx < 0) return null;
    const target = dp.purchase(bestIdx);
    return {
      purchase: target,
      extraCents: target.cents - baseCents,
      extraCoins: target.coins - baseCoins,
      marginalRate: bestRate,
    };
  }

  function planRecharges(comparison, offers, { discount = 0, fee = 0, autoMember = false } = {}) {
    if (!Number.isInteger(fee) || fee < 0 || fee > 1000000 ||
        !Number.isInteger(discount) || discount < 0 || discount > 99) {
      throw new RangeError("请检查会员费和折扣");
    }
    if (!offers.length || offers.some(o => !Number.isInteger(o.coins) || o.coins <= 0 ||
        !Number.isInteger(o.cents) || o.cents < 1 || o.cents > 1000000)) {
      throw new RangeError("请填写有效的充值档位和人民币价格");
    }
    const { direct, opened, wallet, costCounts, n } = comparison;
    const prices = offers.map(o => ({
      coins: o.coins, cents: Math.max(1, Math.round(o.cents * (100 - discount) / 100)),
    }));
    const firstGap = Math.max(0, opened.packPrice - wallet);
    const maxGap = Math.max(direct.coinGap, firstGap, Math.max(...costCounts.keys()) - wallet);
    const member = priceTable(prices, maxGap);
    const regular = autoMember ? priceTable(offers, maxGap) : member;

    // Once the pack is opened, its result is known. A non-member can still
    // decide whether a second purchase alone warrants joining at that point.
    function settle(firstTable, firstIndex, total) {
      const gap = total - wallet - firstIndex * firstTable.unit;
      const secondIndex = firstTable.cover(gap);
      const membership = firstTable === member && (firstIndex || secondIndex) ? fee : 0;
      const cents = firstTable.cost[firstIndex] + firstTable.cost[secondIndex] + membership;
      if (firstTable !== member && gap > 0) {
        const later = member.cover(gap);
        const joined = firstTable.cost[firstIndex] + member.cost[later] + fee;
        if (joined < cents) return { cents: joined, table: member, index: later, membership: fee };
      }
      return { cents, table: firstTable, index: secondIndex, membership };
    }

    function finish(firstTable, firstIndex, total) {
      const { cents, table, index, membership } = settle(firstTable, firstIndex, total);
      const first = firstTable.purchase(firstIndex);
      const second = table.purchase(index);
      const upsellFirst = firstIndex > 0 && index === 0;
      return {
        first, second, membership, cents,
        joinAt: table === member && (firstIndex || index)
          ? (firstTable === member && firstIndex ? "first" : "second") : null,
        left: wallet + first.coins + second.coins - total,
        upsell: upsellFirst ? findUpsell(firstTable, firstIndex) : findUpsell(table, index),
        upsellStage: upsellFirst ? "first" : "second",
      };
    }
    const straight = finish(regular, 0, direct.coins);

    // Commit to ONE first purchase for all outcomes. Any larger total can
    // defer a whole top-up until the drop is known without increasing cost.
    let best = 0, bestSum = Infinity, bestTable = regular;
    for (const dp of autoMember && firstGap > 0 ? [regular, member] : [regular]) {
      const end = firstGap ? Math.ceil((firstGap + dp.largest) / dp.unit) : 1;
      for (let i = Math.ceil(firstGap / dp.unit); i < end; i++) {
        if (!Number.isFinite(dp.cost[i])) continue;
        let sum = 0;
        for (const [coins, frequency] of costCounts) {
          sum += frequency * settle(dp, i, coins).cents;
        }
        if (sum < bestSum || (sum === bestSum && dp.cost[i] < bestTable.cost[best])) {
          best = i;
          bestSum = sum;
          bestTable = dp;
        }
      }
    }
    const after = finish(bestTable, best, opened.coins);
    let cheaper = 0, equal = 0, dearer = 0;
    const payments = new Map();
    for (const [coins, frequency] of costCounts) {
      const cents = settle(bestTable, best, coins).cents;
      payments.set(cents, (payments.get(cents) || 0) + frequency);
      if (cents < straight.cents) cheaper += frequency;
      if (cents === straight.cents) equal += frequency;
      if (cents > straight.cents) dearer += frequency;
    }
    const meanCents = bestSum / n;
    const marginCents = comparison.exact ? 0 : engine.simulationMargin(payments, n, meanCents);
    return { direct: straight, opened: after, meanCents, marginCents,
      uncertain: marginCents > 0 && Math.abs(meanCents - straight.cents) <= marginCents,
      cheaper: cheaper / n, equal: equal / n, dearer: dearer / n };
  }

  Object.assign(engine, { TOP_UPS, findUpsell, planRecharges });
})(window.ApexLootEngine);
