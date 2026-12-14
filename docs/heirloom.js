(function (engine) {
  "use strict";

  const { METAL_VALUES, createRng, slotMetalRates, drawPackTiers, initialInventory } = engine;
  const HEIRLOOM_GUARANTEE = 500;
  // A shard bonus may occur naturally before the 500-pack guarantee.
  const HEIRLOOM_BASE_RATE = 0.00045;

  function clampInt(v, lo, hi) {
    const n = Math.round(Number(v) || 0);
    return Math.min(hi, Math.max(lo, n));
  }

  // Exact free Apex Packs earned within Base Tier (Levels 1..500 -> max 199 packs)
  function baseTierPacks(level) {
    const L = clampInt(level, 1, 500);
    let packs = 0;
    if (L >= 2) packs += Math.min(L, 20) - 1;                     // Lv 2..20: every 1 level (19)
    if (L >= 22) packs += Math.floor((Math.min(L, 300) - 20) / 2); // Lv 22..300: every 2 levels (140)
    if (L >= 305) packs += Math.floor((Math.min(L, 500) - 300) / 5); // Lv 305..500: every 5 levels (40)
    return packs;
  }

  // Exact free Apex Packs earned within ONE Prestige Tier (Levels 1..500 -> max 115 packs)
  // Sequence: 2,12..92 (10) | 102,110..198 (13) | 204,210..300 (17) | 304,308..400 (25) | 402,404..500 (50) = 115
  function singlePrestigePacks(level) {
    const L = clampInt(level, 1, 500);
    let packs = 0;
    if (L >= 2) packs += Math.floor((Math.min(L, 92) - 2) / 10) + 1;
    if (L >= 102) packs += Math.floor((Math.min(L, 198) - 102) / 8) + 1;
    if (L >= 204) packs += Math.floor((Math.min(L, 300) - 204) / 6) + 1;
    if (L >= 304) packs += Math.floor((Math.min(L, 400) - 304) / 4) + 1;
    if (L >= 402) packs += Math.floor((Math.min(L, 500) - 402) / 2) + 1;
    return packs;
  }

  /**
   * Compute cumulative free Apex Packs from account level (Tier 0..3, Level 1..500 -> max 544 at Lv 2000)
   * and find the next level that grants a free pack.
   */
  function packsFromLevel(tier = 0, level = 1) {
    const t = clampInt(tier, 0, 3);
    const L = clampInt(level, 1, 500);
    const totalLevel = t * 500 + L;
    const currentCount = t === 0
      ? baseTierPacks(L)
      : 199 + (t - 1) * 115 + singlePrestigePacks(L);

    let nextGainIn = null;
    let nextDisplayLevel = null;
    let nextTier = t;
    for (let step = 1; step <= 12; step++) {
      let candTier = t;
      let candLevel = L + step;
      if (candLevel > 500) {
        if (t >= 3) break;
        candTier = t + 1;
        candLevel -= 500;
      }
      const candCount = candTier === 0
        ? baseTierPacks(candLevel)
        : 199 + (candTier - 1) * 115 + singlePrestigePacks(candLevel);
      if (candCount > currentCount) {
        nextGainIn = step;
        nextDisplayLevel = candLevel;
        nextTier = candTier;
        break;
      }
    }

    return {
      tier: t,
      level: L,
      totalLevel,
      packs: currentCount,
      nextGainIn,
      nextDisplayLevel,
      nextTier,
    };
  }

  // Only eligible packs since the last recorded reset count. Complete rounds
  // are an estimate assuming no earlier shard drops in that interval.
  function projectHeirloomPacks(opened, promoPacks) {
    const completedGuarantees = Math.floor(opened / HEIRLOOM_GUARANTEE);
    const current = opened % HEIRLOOM_GUARANTEE;
    const remaining = HEIRLOOM_GUARANTEE - current;
    const promo = Number.isInteger(promoPacks) && promoPacks >= 1 && promoPacks <= 500 ? promoPacks : null;
    const afterPromo = promo === null ? null : (current + promo) % HEIRLOOM_GUARANTEE;
    return {
      completedGuarantees,
      current,
      remaining,
      pct: current / HEIRLOOM_GUARANTEE * 100,
      promoPacks: promo,
      afterPromo,
      remainingAfterPromo: afterPromo === null ? null : HEIRLOOM_GUARANTEE - afterPromo,
      hitsGuaranteeWithPromo: promo !== null && promo >= remaining,
    };
  }

  function calculateHeirloomProgress({
    mode = "account",      // "account" (level/BP/purchases) | "direct" (eligible packs entered by the player)
    tier = 0,
    level = 100,
    paidBpSeasons = 0,
    paidBpPacksPerSeason = 12,
    freeBpSeasons = 0,
    freeBpPacksPerSeason = 5,
    purchasedPacks = 0,
    extraPacks = 0,
    deductedPacks = 0,     // Total opened through the last shard drop, including that pack
    unopenedPacks = 0,
    directOpened = 0,
    promoPacks = 100,      // Linked pack bundle size for previewing boost
  } = {}) {
    const lvl = packsFromLevel(tier, level);
    const paidSeasons = clampInt(paidBpSeasons, 0, 40);
    const paidPer = clampInt(paidBpPacksPerSeason, 1, 30);
    const freeSeasons = clampInt(freeBpSeasons, 0, 40);
    const freePer = clampInt(freeBpPacksPerSeason, 1, 20);
    const bought = clampInt(purchasedPacks, 0, 50000);
    const extra = clampInt(extraPacks, 0, 20000);
    const deducted = clampInt(deductedPacks, 0, 100000);
    const unopened = clampInt(unopenedPacks, 0, 100000);
    const direct = clampInt(directOpened, 0, 100000);

    const bpPacks = paidSeasons * paidPer + freeSeasons * freePer;
    const lifetimePacks = lvl.packs + bpPacks + bought + extra;

    if (mode === "account" && deducted + unopened > lifetimePacks) {
      throw new RangeError("未开箱和上次出红时已开的箱数合计超过了累计获得的 " +
        lifetimePacks.toLocaleString("zh-CN") + " 箱，请核对两项扣除。");
    }
    const rawCycle = mode === "direct" ? direct : lifetimePacks - deducted - unopened;

    return {
      mode,
      levelInfo: lvl,
      breakdown: {
        levelPacks: lvl.packs,
        bpPacks,
        purchasedPacks: bought,
        extraPacks: extra,
        lifetimePacks,
        deductedPacks: deducted,
        unopenedPacks: unopened,
      },
      rawCycle,
      ...projectHeirloomPacks(rawCycle, promoPacks),
    };
  }

  /**
   * Stateful live pack opening simulator backed by ApexLootLab's calibrated drop model
   * plus 30-pack Legendary pity and 500-pack Heirloom Shards guarantee.
   */
  function createPackSimulator(initialSeed = Date.now()) {
    let rng = createRng(initialSeed >>> 0);
    const tiers = [0, 0, 0];
    let startingStock = null;

    const state = {
      opened: 0,
      pity500: 0,
      goldAge: 0,
      metals: 0,
      newItems: 0,
      remainingByTier: null,
      heirlooms: 0,
      counts: [0, 0, 0, 0], // Common, Rare, Epic, Legendary slots
      lastPacks: [],
    };

    function setPity(pityValue) {
      state.pity500 = clampInt(pityValue, 0, 100000) % HEIRLOOM_GUARANTEE;
      return snapshot();
    }

    function reset(pityValue = 0, newSeed = Date.now()) {
      rng = createRng(newSeed >>> 0);
      state.opened = 0;
      state.goldAge = 0;
      state.metals = 0;
      state.newItems = 0;
      startingStock = null;
      state.remainingByTier = null;
      state.heirlooms = 0;
      state.counts = [0, 0, 0, 0];
      state.lastPacks = [];
      return setPity(pityValue);
    }

    function setInventory({ poolMode, remainingByTier, legendaryLeft }) {
      const selected = initialInventory(poolMode, remainingByTier, legendaryLeft);
      // An unchanged selection continues the same virtual inventory even
      // when the caller constructs a fresh options object for each click.
      if (selected === null || !startingStock || selected.some((k, t) => k !== startingStock[t])) {
        startingStock = selected;
        state.remainingByTier = selected && selected.slice();
      }
      return snapshot();
    }

    function open(count = 1, { collectionRate = 50, blueFeel = "auto", poolMode = "estimate", legendaryLeft = null,
        remainingByTier = null, qualityHints } = {}) {
      const n = clampInt(count, 1, 50);
      const { guaranteed, standard } = slotMetalRates(collectionRate, blueFeel, poolMode, qualityHints);
      setInventory({ poolMode, remainingByTier, legendaryLeft });
      const results = [];

      for (let i = 0; i < n; i++) {
        state.opened++;
        const forceHeirloom = state.pity500 >= HEIRLOOM_GUARANTEE - 1;
        // One roll per consumed pack, even at guarantee, keeps the ordinary
        // rewards independent of the starting shard counter for a given seed.
        const hitHeirloom = rng() < HEIRLOOM_BASE_RATE || forceHeirloom;
        state.pity500 = hitHeirloom ? 0 : state.pity500 + 1;
        if (hitHeirloom) state.heirlooms++;

        // Shards are an extra reward. All three regular slots and the
        // legendary counter still advance once per consumed pack.
        state.goldAge = drawPackTiers(rng, state.goldAge, tiers);
        const names = ["common", "rare", "epic", "legendary"];
        const cnNames = ["白色", "蓝色", "紫色", "金色"];
        let packMetals = 0;
        const slots = tiers.map((t, slot) => {
          state.counts[t]++;
          const directMetal = rng() < (slot === 0 ? guaranteed : standard)[t];
          const isMetal = directMetal || state.remainingByTier?.[t] === 0;
          const amount = isMetal ? METAL_VALUES[t] : 0;
          if (isMetal) {
            state.metals += amount;
            packMetals += amount;
          } else {
            state.newItems++;
            if (state.remainingByTier?.[t] != null) state.remainingByTier[t]--;
          }
          return {
            tier: t,
            rarity: names[t],
            isMetal,
            amount,
            label: isMetal ? `${cnNames[t]}金属 +${amount}` : `${cnNames[t]}新外观`,
          };
        });

        results.push({
          index: state.opened,
          heirloom: hitHeirloom,
          shards: hitHeirloom ? 150 : 0,
          packMetals,
          slots,
        });
      }

      state.lastPacks = results;
      return snapshot();
    }

    function snapshot() {
      return {
        opened: state.opened,
        pity500: state.pity500,
        goldAge: state.goldAge,
        metals: state.metals,
        newItems: state.newItems,
        legendaryLeft: state.remainingByTier?.[3] ?? null,
        remainingByTier: state.remainingByTier && state.remainingByTier.slice(),
        heirlooms: state.heirlooms,
        counts: [...state.counts],
        lastPacks: state.lastPacks,
      };
    }

    return { open, reset, setPity, setInventory, snapshot };
  }

  Object.assign(engine, {
    HEIRLOOM_GUARANTEE,
    packsFromLevel,
    projectHeirloomPacks,
    calculateHeirloomProgress,
    createPackSimulator,
  });
})(window.ApexLootEngine);
