(function () {
  "use strict";
  const {
    EVENT_PRESETS,
    CLASSIC_BUNDLES,
    TOP_UPS,
    METAL_VALUES,
    defaultPromoPrice,
    compareEventRoutes,
    compareEventForecast,
    hundredPackThreshold,
    estimateByCollection,
    projectHeirloomPacks,
    metalGoalProbability,
    planRecharges,
  } = window.ApexLootEngine;

  const $ = id => document.getElementById(id);
  const offerCounts = [20, 50, 100];
  // Old saved budgets keep their original price structure. New budgets use
  // one editable anniversary template, independent of the calendar year.
  function migrateEvent(cfg) {
    if (cfg.mode === "anniversary2025") {
      const tiers = EVENT_PRESETS.anniversary2025.map(([count, coins]) => ({ count, coins }));
      return { ...cfg, mode: "custom", tiers };
    }
    if (/^anniversary202[1-4]$/.test(cfg.mode)) {
      const half = cfg.mode === "anniversary2021";
      return { ...cfg, mode: "classic", numbers: { ...cfg.numbers,
        "epic-cost": half ? 400 : 800, "leg-cost": half ? 1200 : 2400, "pack-coins": 700 } };
    }
    if (cfg.mode === "anniversary2020" || cfg.mode === "anniversary2026") {
      return { ...cfg, mode: "anniversary" };
    }
    return cfg;
  }

  const val = id => $(id).valueAsNumber;
  const num = n => Math.round(n).toLocaleString("zh-CN");
  const amount = value => Math.abs(value) > 0 && Math.abs(value) < 0.005 ? "不足 0.01" :
    Math.abs(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  const money = cents => "¥" + (Math.round(cents) / 100).toLocaleString("zh-CN", {
    minimumFractionDigits: Math.round(cents) % 100 ? 2 : 0, maximumFractionDigits: 2,
  });
  const fmtPct = p => p > 0 && p < 0.001 ? "<0.1%" : p < 1 && p > 0.999 ? ">99.9%" :
    (p * 100).toFixed(p === 0 || p === 1 ? 0 : 1) + "%";

  function paymentNames() {
    const discount = Number.isFinite(val("ev-discount")) ? "减 " + val("ev-discount") + "%" : "折扣待填";
    const fee = Number.isFinite(val("ev-fee")) ? money(val("ev-fee") * 100) : "月费待填";
    return {
      regular: "游戏内原价",
      existing: "已有会员（" + discount + "）",
      new: "新开会员（含 " + fee + " 月费）",
      web: "EA 官网商店（含赠币）",
      auto: "游戏内自动选择",
    };
  }

  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function row(label, a, b, className) {
    const tr = node("tr", undefined, className);
    const heading = node("th", label);
    heading.scope = "row";
    tr.append(heading, node("td", a), node("td", b));
    return tr;
  }

  function numericInput(label, value, max, step = 1) {
    const input = node("input");
    Object.assign(input, { type: "number", min: step, max, step, value: value ?? "" });
    input.inputMode = step === 1 ? "numeric" : "decimal";
    input.setAttribute("aria-label", label);
    return input;
  }

  function addTier(count, coins) {
    const line = node("div", undefined, "tier-row");
    const remove = node("button", "删除", "quick-btn tier-del");
    remove.type = "button";
    line.append(node("span"), numericInput("本档包数", count, 1000), numericInput("每包金币", coins, 10000), remove);
    $("ev-tiers").append(line);
  }

  function tiers() {
    return Array.from($("ev-tiers").children, line => ({
      count: line.children[1].valueAsNumber,
      coins: line.children[2].valueAsNumber,
    }));
  }

  function showTierRanges() {
    const rows = $("ev-tiers").children;
    const owned = val("ev-owned") || 0;
    let start = 0;
    Array.from(rows).forEach((row, index) => {
      const [range, count, price, remove] = row.children;
      const end = start + count.valueAsNumber;
      const valid = Number.isInteger(end) && end > start && end <= 1000;
      range.textContent = valid ? start === end - 1 ? String(start) : start + "–" + (end - 1) : "—";
      row.classList.toggle("tier-current", valid && owned >= start && owned < end);
      const label = "第 " + (index + 1) + " 档";
      count.setAttribute("aria-label", label + "包数");
      price.setAttribute("aria-label", label + "每包金币");
      remove.setAttribute("aria-label", "删除" + label);
      remove.disabled = rows.length === 1;
      start = valid ? end : NaN;
    });
    $("add-tier").disabled = rows.length >= 100;
    return start;
  }

  function makePriceTable(tier4Yuan = 248) {
    $("ev-pay-table").replaceChildren();
    TOP_UPS.game.forEach(([coins, cents], i) => {
      const [webCoins, webCents] = TOP_UPS.web[i];
      const gPrice = i === 3 ? tier4Yuan : cents / 100;
      const wPrice = i === 3 ? tier4Yuan : webCents / 100;
      const line = node("div", undefined, "ev-prices");
      const game = numericInput(num(coins) + " 游戏内金币价格（元）", gPrice, 10000, 0.01);
      const web = numericInput(num(webCoins) + " 官网金币价格（元）", wPrice, 10000, 0.01);
      game.dataset.channel = "game";
      web.dataset.channel = "web";
      game.placeholder = "留空排除";
      web.placeholder = "留空排除";
      line.append(node("span", num(coins)), game, node("span", num(webCoins)), web);
      $("ev-pay-table").append(line);
    });
  }

  function applyTier4Price(yuan) {
    const gameInputs = $("ev-pay-table").querySelectorAll('[data-channel="game"]');
    const webInputs = $("ev-pay-table").querySelectorAll('[data-channel="web"]');
    if (gameInputs[3]) gameInputs[3].value = yuan;
    if (webInputs[3]) webInputs[3].value = yuan;
    document.querySelectorAll("[data-tier4]").forEach(btn => {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.tier4) === Number(yuan)));
    });
  }

  function readOffers(channel) {
    return Array.from($("ev-pay-table").querySelectorAll('[data-channel="' + channel + '"]'), (input, i) => {
      if (!input.validity.valid) throw new RangeError("充值价格须在 0.01～10,000 元之间，最多两位小数");
      return { coins: TOP_UPS[channel][i][0], cents: Math.round(input.valueAsNumber * 100) };
    }).filter(o => Number.isFinite(o.cents));
  }

  function currentPackCount() {
    return val("ev-pack-count");
  }

  function readEvent() {
    const mode = $("ev-mode").value;
    const balance = id => {
      const field = $(id);
      return field.value === "" && !field.validity.badInput ? 0 : field.valueAsNumber;
    };
    const shared = {
      metals: balance("ev-metals"),
      coins: balance("ev-coins"),
      free: balance("ev-free"),
      packCount: currentPackCount(),
      packPrice: val("ev-price"),
    };
    if (mode === "classic") return {
      ...shared,
      mode: "classic",
      epic: val("ev-epic"),
      legendary: val("ev-legendary"),
      epicCost: val("ev-epic-cost"),
      legendaryCost: val("ev-leg-cost"),
      packCoins: val("ev-pack-coins"),
      bundles: CLASSIC_BUNDLES.filter(b => $("ev-" + b.id).checked).map(b => b.id),
    };
    return {
      ...shared,
      mode: "packs",
      owned: balance("ev-owned"),
      freeFirst: $("ev-free-order").value === "first",
      metalPrice: val("ev-metal-price"),
      tiers: tiers(),
    };
  }

  // Use the selected offer's distribution, even when the home pack count differs.
  function renderGoals(input, estimate) {
    const { metals, metalPrice, epicCost, legendaryCost } = input;
    const classic = input.mode === "classic";
    function odds(gap) {
      if (!gap) return "已足够";
      const p = metalGoalProbability(estimate, gap);
      return (!estimate.pmf && (p === 0 || p === 1) ? "≈" : "") + fmtPct(p);
    }
    function showGoal(id, title, amount) {
      const gap = Math.max(0, amount - metals);
      $(id + "-label").textContent = title;
      $(id + "-odds").textContent = odds(gap);
      $(id + "-gap").textContent = gap ? "还差 " + num(gap) + " 金属" : "目标 " + num(amount) + " 金属";
    }
    showGoal("goal-a", classic ? "做紫装" : "换 1 包", classic ? epicCost : metalPrice);
    showGoal("goal-b", classic ? "做金装" : "换 2 包", classic ? legendaryCost : 2 * metalPrice);
    $("goal-method").textContent = "已有 " + num(metals) + " 金属，" + (classic ?
      "紫装需 " + num(epicCost) + "、金装需 " + num(legendaryCost) : "每包需 " + num(metalPrice)) +
      " 金属。只看余额是否足够，不考虑剩余件数。";
    const custom = $("goal-amount");
    const target = custom.valueAsNumber;
    const empty = custom.value === "" && !custom.validity.badInput;
    const valid = empty || (Number.isInteger(target) && target >= 1 && target <= 10000000);
    custom.setAttribute("aria-invalid", String(!valid));
    $("goal-error").hidden = valid;
    $("goal-custom").hidden = empty || !valid;
    if (valid && !empty) {
      const gap = Math.max(0, target - metals);
      $("goal-custom").textContent = "目标 " + num(target) + " 金属 · " +
        (gap ? "还差 " + num(gap) + " · 预计达标 " + odds(gap) : "现有余额已足够");
    }
  }

  function quotes(comparison) {
    const channel = $("ev-channel").value;
    const member = $("ev-member").value;
    const selected = channel === "web" ? "web" : member;
    const all = {};
    const errors = {};
    const counts = {};
    let quoteSelected = () => ({});
    function addQuote(key, offers, settings) {
      const result = planRecharges(comparison, offers, settings);
      all[key] = result;
      if (key === selected) {
        quoteSelected = other => ({
          directKey: key, openedKey: key, ...planRecharges(other, offers, settings),
        });
      }
    }
    for (const key of ["game", "web"]) {
      try {
        const offers = readOffers(key);
        counts[key] = offers.length;
        if (!offers.length) continue;
        if (key === "web") {
          addQuote("web", offers);
        } else {
          addQuote("regular", offers);
          const discount = val("ev-discount");
          addQuote("existing", offers, { discount });
          if (!$("ev-fee").validity.valid || !Number.isFinite(val("ev-fee"))) throw new RangeError("请检查会员月费");
          const fee = Math.round(val("ev-fee") * 100);
          addQuote("new", offers, { discount, fee });
          if (channel === "game" && member === "auto") {
            addQuote("auto", offers, { discount, fee, autoMember: true });
          }
        }
      } catch (error) {
        errors[key] = error.message;
      }
    }
    return { all, counts, errors, quoteSelected, directKey: selected, openedKey: selected, ...all[selected] };
  }

  function modeLabel() {
    return $("ev-mode").selectedOptions[0].textContent;
  }

  function planOptions(current, pay, alternatives) {
    const direct = {
      label: "直冲", coins: current.direct.coins, cents: pay.direct?.cents,
      metals: current.direct.metalsLeft, route: current.direct, pay,
    };
    const opened = [{ comparison: current, pay }, ...alternatives].map(({ comparison, pay }) => ({
      label: comparison.packCount + " 箱",
      coins: comparison.mean,
      cents: pay.direct ? Math.round(pay.meanCents) : undefined,
      metals: comparison.meanMetalsLeft,
      route: comparison.opened, comparison, pay,
    }));
    const selected = opened[0];
    opened.sort((a, b) => a.route.packCount - b.route.packCount);
    const options = [direct, ...opened];
    const minCoins = Math.min(...options.map(o => o.coins));
    const minCash = options.every(o => o.cents !== undefined) ? Math.min(...options.map(o => o.cents)) : undefined;
    // Do not recommend buying a pack solely because of a noisy lead over direct.
    const closeCoins = opened.some(o => o.comparison.uncertain && o.coins === minCoins);
    const closeCash = opened.some(o => o.pay.uncertain && o.cents === minCash);
    const byCoins = options.filter(o => o.coins === minCoins || (closeCoins && o === direct));
    const byCash = minCash === undefined ? [] :
      options.filter(o => o.cents === minCash || (closeCash && o === direct));
    return { options, selected, byCoins, byCash, closeCoins, closeCash };
  }

  function offerName(option) {
    if (!option.comparison) return option.label;
    return option.route.packPrice === 0 ? "已有 " + option.label : option.label;
  }

  function renderPlanSteps(input, option, model, prefix, label) {
    const opened = Boolean(option.comparison);
    const quote = option.pay;
    const steps = purchaseSteps(input, option.route, opened ? quote.opened : quote.direct,
      opened ? quote.openedKey : quote.directKey, opened);
    $(prefix + "-title").textContent = offerName(option) + " · " + label;
    const list = $(prefix + "-steps");
    const key = JSON.stringify([$("ev-mode").value, steps.map(step => step.textContent)]);
    if (list.dataset.plan !== key) {
      list.dataset.plan = key;
      steps.forEach((step, index) => {
        const number = node("span", (index + 1) + ".", "ev-step-number");
        number.setAttribute("aria-hidden", "true");
        const label = node("label");
        const check = node("input");
        check.type = "checkbox";
        check.addEventListener("change", () => updateChecklist(prefix));
        label.append(check, node("span", step.textContent));
        step.replaceChildren(number, label);
      });
      list.replaceChildren(...steps);
    }
    updateChecklist(prefix);
    const order = input.mode === "packs" && option.route.free && option.route.coinPacks ?
      "按你选的顺序，" + (input.freeFirst ? "先开免费包。" : "先买低价包。") : "";
    $(prefix + "-basis").textContent = order + (opened && model ?
      "按新增金属的中位数举例，开完普通箱后按实际余额补差。" : "");
  }

  function updateChecklist(prefix) {
    const boxes = Array.from($(prefix + "-steps").querySelectorAll("input"));
    $(prefix + "-done").textContent = "已勾选 " + boxes.filter(box => box.checked).length +
      " / " + boxes.length + " 步 · 仅作核对，不会修改余额或进度";
  }

  function coinDifference(c, model) {
    if (c.uncertain) return "平均花费接近持平";
    if (model && c.equal === 1) return c.exact ? "花费相同" : "每轮都持平";
    const avg = model ? "平均" : "";
    if (!c.extraCost) return avg + "持平";
    return avg + (c.extraCost > 0 ? "多花 " : "少花 ") + amount(c.extraCost) + " 金币";
  }

  function explainPlan(c, model) {
    const label = c.packCount + " 箱";
    if (!c.direct.coins) return "现有资源就够全收集，无需再为这次活动买 " + label + "。";
    if (c.uncertain) return "两条路线平均只差 " + amount(c.extraCost) + " 金币，模拟波动就可能改变结果。";
    if (model && c.cheaper > 0.5 && c.extraCost > 0) {
      return "有 " + fmtPct(c.cheaper) + " 的机会少花金币，但多花时的差额更大。";
    }
    const offset = c.meanOffset === 0 ? "新增金属没能减少活动花费" :
      "金属" + (model ? "平均" : "") + "抵掉 " + amount(c.meanOffset) + " 金币";
    if (!c.opened.packPrice) return "这 " + label + "已经在手，" + offset + "。";
    if (model && c.equal > 0.5 && c.equal < 1) {
      return "开 " + label + "时有 " + fmtPct(c.equal) + " 的机会与直冲持平，" + coinDifference(c, model) + "。";
    }
    return "买 " + label + "要 " + num(c.opened.packPrice) + " 金币，" + offset + "。";
  }

  function otherPackSummary(options, selected) {
    const others = options.filter(o => o !== selected && [20, 100].includes(o.comparison?.packCount));
    if (!others.length) return "";
    return "与直冲相比，" + others.map(o => {
      const price = o.route.packPrice;
      const label = !price ? "已有的 " + o.label : price === defaultPromoPrice(o.comparison.packCount) ?
        o.label : o.label + "（" + num(price) + " 金币）";
      return label + coinDifference(o.comparison, true);
    }).join("，") + "。";
  }

  function renderPlan(input, plans, model) {
    const { options, selected, byCoins, byCash, closeCoins, closeCash } = plans;
    const best = byCoins[0];
    const c = selected.comparison;
    const avg = model ? "平均" : "";
    const label = "开 " + selected.label;
    const name = list => list.length === options.length ? "各方案" : list.map(offerName).join("、");
    let headline;
    if (!c.direct.coins) headline = "现有资源足够全收集";
    else if (c.uncertain) headline = label + "与直冲接近持平";
    else if (model && c.equal > 0.5 && c.equal < 1) headline = label + "与直冲多数时候持平";
    else headline = label + (c.extraCost ? "比直冲" : "与直冲") + coinDifference(c, model);
    $("ev-recommendation").textContent = headline;
    // When direct is the only winner, its shortfall and quote already appear
    // above. Always show separate winners for ties or a cheaper alternative.
    $("ev-best").hidden = byCoins.length === 1 && !best.comparison &&
      (byCash.length === 0 || (byCash.length === 1 && byCash[0] === best));
    $("ev-best-coin-label").textContent = (closeCoins ? "金币接近 · " : "总金币最低 · ") + name(byCoins);
    $("ev-best-coins").textContent = (closeCoins ? "约 " : "") + amount(best.coins) + " 金币";
    $("ev-best-cash-label").textContent = byCash.length ? (closeCash ? "补款接近 · " : "补款最低 · ") + name(byCash) : "人民币补款";
    $("ev-best-cash").textContent = byCash.length ? (closeCash ? "约 " : "") + money(byCash[0].cents) : "待报价";
    const sameWinner = byCash.length === 1 && byCash[0] === best;
    $("ev-comparison-hint").textContent = closeCoins ? "金币接近" :
      byCoins.length > 1 ? (byCoins.length === options.length ? "金币持平" : "多档并列最低") :
      sameWinner ? offerName(best) + "更省" : "金币最低 · " + offerName(best);
    const coinSaving = c.direct.coins - best.coins;
    const cashSaving = byCash.length ? selected.pay.direct.cents - byCash[0].cents : 0;
    $("ev-save-coins").textContent = !closeCoins && coinSaving > 0 ? "比直冲" + avg + "省 " + amount(coinSaving) + " 金币" : "";
    $("ev-save-cash").textContent = !closeCash && cashSaving > 0 ? "比直冲" + avg + "少补 " + money(cashSaving) : "";
    $("ev-reason").textContent = explainPlan(c, model);
    const otherPacks = model && c.direct.coins ? otherPackSummary(options, selected) : "";
    $("ev-other-packs").textContent = otherPacks;
    $("ev-plan-calc").textContent = "直冲需 " + num(c.direct.coins) + " 金币。" + label + "花 " +
      num(c.opened.packPrice) + " 金币，新增金属" + avg + "抵掉 " + amount(c.meanOffset) +
      " 金币，活动还需 " + amount(c.mean - c.opened.packPrice) + " 金币，合计 " + amount(c.mean) + " 金币。";
    const redemption = c.direct.mode === "classic" ?
      "先用金属制作物品，再比较可用礼包和单买活动包的总价。" :
      "把已有金属和新增金属相加，每 " + num(input.metalPrice) + " 金属换一整包，再按阶梯价计算付费包的花费。";
    $("ev-plan-method").textContent = redemption + (c.exact ?
      "按百箱各个金属结果的概率加权，计入金装收齐和出金保底。起始保底进度未知，按长期分布估算。" :
      model ? "模拟 " + num(c.n) + " 轮，逐轮计算后取平均。剩余金属留到以后使用。" :
      "这次只用你填写的新增金属比较，剩余金属留到以后使用。");
    $("ev-precision").textContent = c.exact ? "概率来自当前奖池假设，实际保底进度可能影响结果。" :
      model && c.margin > 0 ? "平均差额的模拟误差约为 ±" + amount(c.margin) + " 金币（约 95%），未计入奖池判断偏差。" : "";
    const chance = model ? "。预计 " + fmtPct(c.cheaper) + " 更省、" + fmtPct(c.equal) + " 持平、" +
      fmtPct(c.dearer) + " 更贵" : "";
    const left = c.extraMetalsLeft === 0 ? "" : "，活动后" + avg +
      (c.extraMetalsLeft > 0 ? "多留 " : "少留 ") + num(Math.abs(c.extraMetalsLeft)) + " 金属";
    $("ev-plan-note").textContent = label + (c.extraCost === 0 || c.uncertain ? "与直冲" : "比直冲") +
      coinDifference(c, model) + left + chance + "。";
    const cash = selected.pay;
    const differentWinners = byCash.length > 0 && !byCash.includes(best);
    $("ev-plan-cash-note").textContent = !cash.direct ? "请检查充值档位和会员设置。" :
      "直冲需补 " + money(cash.direct.cents) + "，" + label + avg + "需补 " + money(cash.meanCents) + "。" +
      (cash.uncertain ? "补款接近持平，模拟误差约为 ±" + money(cash.marginCents) + "。" :
        model ? cash.equal === 1 ? "补款都相同。" : "少付人民币的概率为 " + fmtPct(cash.cheaper) + "。" : "");
    renderPlanSteps(input, best, model, "ev-plan", differentWinners ? "省金币的购买顺序" : "购买与兑换顺序");
    $("ev-cash-order").hidden = !differentWinners;
    if (differentWinners) renderPlanSteps(input, byCash[0], model, "ev-cash-plan", "少补款的购买顺序");
    return name(byCoins) + (closeCoins ? "金币接近，约 " : avg + "金币最低，需 ") + amount(best.coins) + " 金币" +
      (byCash.length ? "，" + name(byCash) + (closeCash ? "补款接近，约 " : avg + "补款最低 ") + money(byCash[0].cents) : "") +
      (otherPacks ? "。" + otherPacks : "");
  }

  function renderOffers(plans, current) {
    $("ev-offer-method").textContent = plans.options.some(o => o.comparison?.exact)
      ? "百箱按概率计算 · 其他档模拟 3,500 轮" : "每档模拟 3,500 轮 · 按均值比较";
    const rows = plans.options.map(option => {
      const c = option.comparison;
      const tr = node("tr");
      const title = node("th");
      title.scope = "row";
      if (c) {
        const button = node("button", option.label, "ev-inspect");
        button.type = "button";
        button.dataset.inspectPacks = c.packCount;
        const price = c.opened.packPrice ? num(c.opened.packPrice) + " 金币" : "已持有";
        const special = c.opened.packPrice !== defaultPromoPrice(c.packCount);
        button.setAttribute("aria-label", "查看 " + option.label + "（" + price + "）与直冲的对比");
        button.setAttribute("aria-pressed", String(c === current));
        button.setAttribute("aria-controls", "ev-results");
        button.setAttribute("aria-expanded", "false");
        button.append(node("small", price, special ? "ev-override" : ""));
        title.append(button);
        if (c === current) tr.className = "ev-chosen";
      } else {
        title.textContent = option.label;
      }
      const coins = node("td", amount(option.coins));
      const cash = node("td", option.cents === undefined ? "—" : money(option.cents));
      if (plans.byCoins.includes(option)) coins.className = "ev-lowest-coins";
      if (plans.byCash.includes(option)) cash.className = "ev-lowest-cash";
      const probability = node("td", c ? fmtPct(c.cheaper) : "—");
      if (c) {
        coins.append(node("small", c.uncertain ? "接近持平" : c.extraCost === 0 ? "持平" :
          (c.extraCost < 0 ? "省 " : "多花 ") + amount(c.extraCost)));
        probability.append(node("small", "持平 " + fmtPct(c.equal)));
      }
      const unit = !c ? "—" : c.uncertain ? "接近持平" : c.extraCost === 0 ? "持平" :
        (c.extraCost < 0 ? "省 " : "多花 ") + amount(c.extraPerPack);
      tr.append(title, coins, probability, cash, node("td", unit), node("td", num(option.metals)));
      return tr;
    });
    $("ev-offer-rows").replaceChildren(...rows);
  }

  function renderHundred(input, price, directCoins) {
    const threshold = hundredPackThreshold({ ...input, packPrice: price });
    $("ev-hundred-price").textContent = price ? "100 箱 · " + num(price) + " 金币" : "已有 100 箱";
    const limit = threshold.maxLegendaryLeft;
    let conclusion;
    if (threshold.kind === "none") {
      conclusion = "即使普通箱的外观全部收齐，先开百箱的平均花费也不低于直冲。";
    } else if (threshold.kind === "all") {
      conclusion = "白、蓝、紫已收齐时，即使这批开不完剩余金装，先开百箱平均也更省金币。";
    } else {
      conclusion = limit === 0 ? "普通箱能出的外观全部收齐后，先开百箱平均才更省金币。" :
        "假设白、蓝、紫已收齐，普通箱金装还差不超过 " + limit + " 件时，先开百箱平均更省金币。";
    }
    $("ev-hundred-limit").textContent = conclusion;
    $("ev-hundred-gain").textContent = threshold.cheaperAt === null ?
      (price >= directCoins ? "按剩余进度，最多能抵掉 " + num(directCoins) + " 活动金币。" :
        "所需的新增金属超过百箱理论上限。") :
      "按当前余额和进度，单次开百箱至少要新增 " + num(threshold.cheaperAt) + " 金属，才能比直冲少花金币。";
  }

  function renderDirect(route, pay) {
    $("ev-budget-title").textContent = route.remaining ? "直冲预算 · 还差 " + route.remaining + " 件" : "全收集预算";
    $("ev-direct").hidden = !route.remaining;
    if (!route.remaining) return;
    const used = route.coins - route.coinGap;
    $("ev-direct-cost").textContent = used ? "总价 " + num(route.coins) + " 金币 · 余额抵 " + num(used) + " 金币" : "";
    $("ev-direct-gap").textContent = num(route.coinGap);
    $("ev-direct-pay-label").textContent = pay.direct?.membership ? "预计补款（含月费）" : "预计补款";
    $("ev-direct-pay").textContent = pay.direct ? money(pay.direct.cents) : route.coinGap ? "待报价" : "¥0";
    const classic = route.mode === "classic";
    const allocation = [
      ["coins", classic ? "单买" : "金币买", route.coinPacks, "包"],
      ["bundle", "礼包含", route.bundles.reduce((n, b) => n + 1 + b.packs, 0), "件"],
      ["free", "免费", route.free, "包"],
      ["metals", classic ? "制作" : "金属换", classic ? route.crafted.epic + route.crafted.legendary : route.metalPacks, classic ? "件" : "包"],
    ];
    const bars = [], labels = [];
    for (const [key, label, count, unit] of allocation) {
      if (!count) continue;
      const bar = node("i", undefined, "part-" + key);
      bar.style.flexGrow = count;
      bars.push(bar);
      labels.push(node("span", label + " " + count + " " + unit, "part-" + key));
    }
    $("ev-allocation").classList.toggle("single", bars.length === 1);
    $("ev-allocation").replaceChildren(...bars);
    $("ev-allocation-labels").replaceChildren(...labels);
  }

  function renderHero(c, pay, model, inventoryLabel, preview) {
    if (!preview) renderDirect(c.direct, pay);
    const pCount = c.packCount;
    const packLabel = pCount + " 箱";
    const done = !c.direct.remaining;
    const delta = c.extraCost;
    const cash = pay.direct && Math.round(pay.meanCents) - pay.direct.cents;
    const prefix = model ? "平均" : "";

    $("ev-col-opened").textContent = "先开 " + packLabel;
    $("ev-route-opened-title").textContent = "先开 " + packLabel;
    $("ev-cash-col-opened").textContent = "先开 " + packLabel;

    const poolMode = $("ev-pool-mode").value;
    let profile = poolMode === "estimate" ? "收藏率 " + val("ev-rate") + "% 粗估" :
      $("ev-pool-mode").selectedOptions[0].textContent;
    if (poolMode === "estimate") {
      const overrides = Array.from($("ev-estimate-controls").querySelectorAll("[data-drop]"))
        .filter(field => field.value !== "auto").length;
      if (overrides) profile = overrides === 4 ? "按近期掉落粗估" : profile + "，已调整 " + overrides + " 项掉落";
    }
    if (poolMode === "throughEpic" && $("ev-legendary-left").value !== "") {
      profile = "白蓝紫已齐，还差 " + num(val("ev-legendary-left")) + " 件金装";
    }
    if (poolMode === "inventory") profile = inventoryLabel();
    $("ev-compare-head").hidden = done;
    $("ev-reason-details").hidden = preview;
    $("ev-hundred").hidden = !model || pCount !== 100;
    if (!preview) {
      const purchase = c.opened.packPrice === 0 ? "已有普通箱" :
        c.opened.packPrice === defaultPromoPrice(pCount) ? "普通箱" : "普通箱 " + num(c.opened.packPrice) + " 金币";
      $("ev-comparison-label").textContent = done ? "" : purchase + " · " +
        (model ? profile : "手填新增 " + num(val("ev-manual")) + " 金属");
      $("ev-context").textContent = modeLabel() + " · " + (model ? profile + " · " +
        (c.exact ? "百箱概率计算" : num(c.n) + " 轮均值") : "手填收益，仅比较本批");
    }
    $("ev-inspect-actions").hidden = !model;
    $("ev-use-offer").hidden = !preview;
    $("ev-use-offer").textContent = "选用 " + packLabel;
    $("ev-selected-title").textContent = (preview ? "预览 · 当前仍选 " + currentPackCount() + " 箱\n" : "") +
      "先开 " + packLabel + (c.opened.packPrice ? " · 买箱 " + num(c.opened.packPrice) + " 金币" : " · 已持有，无需买箱");
    $("ev-plan").hidden = done;
    if (done) $("ev-recommendation").textContent = "已完成全收集";
    $("ev-verdict").textContent = c.uncertain ? "两条路线平均花费接近持平" :
      model && c.equal === 1 ? "两条路线花费相同" :
      model && c.equal > 0.5 ? "两条路线多数时候持平" :
      delta === 0 ? "两条路线" + prefix + "金币花费相同" :
      (delta > 0 ? "直接冲活动" : "先开 " + packLabel) + prefix + "更省金币";
    $("ev-coin-delta").textContent = done ? "无需再买包" : c.uncertain ? "模拟均值相差 " + amount(delta) + " 金币" :
      delta === 0 ? prefix + "金币持平" : "先开箱" + prefix + (delta > 0 ? "多花 " : "省 ") + amount(delta) + " 金币";
    $("ev-cash-delta").textContent = done ? "" : cash === undefined ? "人民币待报价" : pay.uncertain ? "人民币补款接近持平" :
      cash === 0 ? "人民币" + prefix + "补款相同" : "先开箱" + prefix + (cash > 0 ? "多补 " : "少补 ") + money(Math.abs(cash));

    $("ev-explain").textContent = done ? "按当前进度，已经不需要为这个目标购买普通箱或活动包。" :
      "完成同一目标，直接冲需 " + num(c.direct.coins) + " 金币，先开箱" + prefix + "共需 " + amount(c.mean) + " 金币。";
    let cashText = "";
    if (!done && pay.direct) {
      cashText = "扣除已有 " + num(c.wallet) + " 金币后，直接冲需补 " + money(pay.direct.cents) +
        "，先开箱" + prefix + "需补 " + money(pay.meanCents) + "。";
      if (pay.directKey === "auto" && pay.direct.joinAt) {
        cashText += "直接冲开会员已计月费，比原价少付 " + money(pay.all.regular.direct.cents - pay.direct.cents) + "。";
      }
    }
    $("ev-cash-explain").textContent = cashText;
  }

  function renderValue(c, model, estimate, getPityCurrent) {
    const count = c.packCount;
    const saved = c.extraCost < 0;
    const tied = c.extraCost === 0;
    const avg = model ? "平均" : "";
    const verb = saved ? "省" : "多花";
    $("ev-value").hidden = !c.direct.remaining;
    if (!c.direct.remaining) return "";
    $("ev-net-label").textContent = c.uncertain ? "平均差额（接近持平）" : saved ? "先开箱净省" : "实际额外花费";
    $("ev-unit-label").textContent = c.uncertain ? "每箱平均差额" : saved ? "折合每箱省" : "每箱额外花费";
    $("ev-net-total").textContent = amount(c.extraCost) + " 金币";
    $("ev-net-unit").textContent = amount(c.extraPerPack) + " 金币";
    $("ev-metal-left").textContent = amount(c.meanMetalsLeft);
    const left = c.extraMetalsLeft;
    const leftover = left === 0 ? "与直冲剩余金属相同" :
      "比直冲" + avg + (left > 0 ? "多留 " : "少留 ") + amount(left) + " 金属";
    $("ev-balance").textContent = "先开箱在活动后" + avg + "剩 " + amount(c.meanMetalsLeft) + " 金属，" + leftover + "。";
    const average = estimate?.projection || estimate;
    const gain = model ? average.mean : c.opened.metalGain;
    const priceText = c.opened.packPrice ? "买箱花 " + num(c.opened.packPrice) + " 金币" : "已有普通箱，本次买箱花费为 0";
    const exchanged = c.direct.mode === "classic" ? "" :
      "比直冲" + avg + "多用金属换 " + amount(c.meanExtraMetalPacks) + " 个活动包，";
    $("ev-value-detail").textContent = priceText + "。这批箱子" + avg + "开出 " + amount(gain) + " 金属，" +
      exchanged + avg + "抵掉 " + amount(c.meanOffset) + " 活动金币，" + leftover + "。";
    const carry = $("ev-carry-value");
    carry.hidden = c.direct.mode !== "packs";
    if (!carry.hidden) {
      const rate = c.milestones.equivalents[0];
      const perPack = (c.extraCost - left * rate.coins / rate.metals) / count;
      carry.textContent = "若活动后剩余金属今后仍能按 " + num(rate.metals) + " 金属抵 " + num(rate.coins) +
        " 金币估值，计入两条路线的余额差后，每个普通箱" +
        (Math.abs(perPack) < 1e-9 ? "刚好持平。" : (perPack > 0 ? "相当于多花 " : "相当于省 ") + amount(perPack) + " 金币。");
    }

    let cosmetics = "仅凭金属总量无法推算新外观件数。";
    if (model) {
      const metalSlots = average.components.reduce((sum, v, i) => sum + v / METAL_VALUES[i], 0);
      cosmetics = "这批普通箱平均开出约 " + num(Math.max(0, count * 3 - metalSlots)) + " 件新外观。";
    }
    $("ev-extras").textContent = cosmetics + "外观和保底进度由你自己估值。";
    const current = getPityCurrent?.();
    const pity = current == null ? null : projectHeirloomPacks(current, count);
    $("ev-pity-preview").textContent = !pity ? "请先核对传家宝进度，再查看本批推进箱数。" :
      pity.hitsGuaranteeWithPromo ? "传家宝进度 " + current + " / 500。若未提前出红，本批第 " +
        pity.remaining + " 箱到保底，下一轮 " + pity.afterPromo + " / 500。" :
      "传家宝进度 " + current + " → " + pity.afterPromo + " / 500，提前出碎片会重置。";
    return (avg || "本次") + "新增 " + amount(gain) + " 金属，" +
      (c.uncertain ? "两条路线平均花费接近持平" : tied ? "两条路线金币持平" : "先开箱" + avg + verb + " " + amount(c.extraCost) +
      " 金币，折合每箱" + verb + " " + amount(c.extraPerPack) + " 金币") +
      "，" + exchanged + "活动后" + avg + "剩 " + amount(c.meanMetalsLeft) + " 金属";
  }

  function renderBreakdown(c, pay, model) {
    const a = c.direct, b = c.opened;
    const cash = pay.direct, after = pay.opened;
    $("ev-basis").textContent = model ? "以开出 " + num(b.metalGain) + " 金属（中位数）为例" : "按本次普通箱收益计算";
    const coverage = r => r.mode === "classic" ? r.crafted.epic + " 紫 · " + r.crafted.legendary + " 金" :
      r.metalPacks + " 包";
    $("ev-breakdown").replaceChildren(
      row("开箱前金属", num(a.metalsUsed + a.metalsLeft), num(a.metalsUsed + a.metalsLeft)),
      row("普通箱花费", "0", num(b.packPrice)),
      row("新增金属", "0", "+" + num(b.metalGain)),
      row(a.mode === "classic" ? "金属制作" : "金属换包", coverage(a), coverage(b)),
      row("消耗金属", num(a.metalsUsed), num(b.metalsUsed)),
      row("剩余金属", num(a.metalsLeft), num(b.metalsLeft)),
      row("免费活动包", num(a.free), num(b.free)),
      ...(a.mode === "classic" ? [row("礼包花费", ...[a, b].map(r =>
        r.bundles.map(bundle => num(bundle.coins)).join(" + ") || "无"))] : []),
      row("单买活动包", num(a.coinPacks), num(b.coinPacks)),
      row("活动花费", num(a.eventCoins), num(b.eventCoins)),
      row("合计金币", num(a.coins), num(b.coins), "ev-total"),
      row("还差金币", num(a.coinGap), num(b.coinGap)),
      row("需付人民币", cash ? money(cash.cents) : a.coinGap ? "—" : "¥0",
        after ? money(after.cents) : b.coinGap ? "—" : "¥0", "ev-money"),
      row("充后余金币", cash ? num(cash.left) : a.coinGap ? "—" : num(c.wallet - a.coins),
        after ? num(after.left) : b.coinGap ? "—" : num(c.wallet - b.coins)),
    );
    const offset = a.eventCoins - b.eventCoins;
    const diff = b.coins - a.coins;
    $("ev-redemption").textContent = (model ? "中位数示例中，" : "") +
      "新增 " + num(b.metalGain) + " 金属让活动少花 " + num(offset) + " 金币。算上普通箱，" +
      (diff === 0 ? "两条路线金币持平。" : "先开箱" + (diff > 0 ? "多花 " : "少花 ") + num(Math.abs(diff)) + " 金币。");
  }

  function renderMilestones(c, model) {
    const m = c.milestones;
    const classic = c.direct.mode === "classic";
    const free = c.opened.packPrice === 0;
    const units = n => (classic ? "多做 " + n + " 件" : "多换 " + n + " 包");
    const metals = n => num(n) + " 金属";
    const value = n => n === null ? "无法达到" : n > c.maxSampleMetal ? "超过本批上限" : metals(n);
    const gain = c.opened.metalGain;
    const basis = model ? "预测中位数" : "本次新增";
    $("ev-threshold-title").textContent = "开 " + c.packCount + " 箱要出多少金属才省金币？";
    $("ev-threshold-basis").textContent = basis + " " + metals(gain);
    $("ev-whole-title").textContent = m.wholeUnits ? (classic ? "等量制作 " : "抵掉 ") +
      m.wholeUnits + (classic ? " 件" : " 个付费包") : (classic ? "整件制作" : "金属抵扣付费包");
    $("ev-whole").textContent = free ? "无需买箱" : value(m.wholeAt);
    $("ev-whole-note").textContent = free ? "已有的普通箱不用再花金币。" :
      m.wholeAt > c.maxSampleMetal ? "换够这些奖励至少要新增 " + metals(m.wholeAt) + "。" :
      !c.direct.coins ? "已有资源足够完成目标。" :
      !m.wholeUnits ? "礼包价低于第一笔整份抵扣额。" :
      (m.savingOffset === null ? "本期最多抵 " : "可抵 ") + num(m.wholeOffset) + " 金币，" +
      (m.shortfall ? "离礼包价还差 " + num(m.shortfall) + "。" : "刚好抵完礼包价。");
    const [ref, gold] = m.equivalents;
    if (free) {
      $("ev-equivalent").textContent = "0 金属";
      $("ev-equivalent-note").textContent = "已有普通箱，本次买箱花费为 0。";
    } else if (classic) {
      $("ev-equivalent").textContent = "紫 " + num(ref.gain) + "／金 " + num(gold.gain);
      $("ev-equivalent-note").textContent = "若今后每做 1 件能省 " + num(ref.coins) + " 金币，分别按紫装 " +
        metals(ref.metals) + "、金装 " + metals(gold.metals) + " 估值。";
    } else {
      $("ev-equivalent").textContent = metals(ref.gain);
      $("ev-equivalent-note").textContent = "若今后仍用 " + metals(ref.metals) + " 换价值 " +
        num(ref.coins) + " 金币的末档包，" + (model ? "中位数收益" : "这批金属") +
        "折合 " + amount(gain * ref.coins / ref.metals) + " 金币。";
    }
    if (m.equivalents.every(rate => rate.gain > c.maxSampleMetal)) {
      $("ev-equivalent-note").textContent += "该门槛超过这批普通箱的理论上限。";
    }
    $("ev-minimum").textContent = value(c.cheaperAt);
    $("ev-saving-note").textContent = c.cheaperAt !== null ?
      units(m.savingUnits) + "，抵 " + num(m.savingOffset) + " 金币，净省 " + num(m.savingOffset - c.opened.packPrice) + "。" :
      m.savingOffset !== null ? "即使新增 " + metals(c.maxSampleMetal) + " 也无法严格省金币。" :
      c.direct.coins === c.opened.packPrice ? "最多只能让两条路线持平。" : "买箱成本已超过直冲花费。";
    const balance = c.direct.metalsLeft && c.direct.coins ?
      "直冲后会剩 " + metals(c.direct.metalsLeft) + "，开箱路线可以凑整使用。" : "";
    let status = "";
    if (c.cheaperAt !== null) {
      status = gain >= c.cheaperAt ? "已达到省金币门槛。" :
        "还差 " + metals(c.cheaperAt - gain) + "才能少花金币。";
      status = (model ? "按中位数，" : "按本次收益，") + status;
    }
    const tie = c.breakEven !== null && c.breakEven !== c.cheaperAt && !free ?
      "新增 " + metals(c.breakEven) + " 起可以持平。" : "";
    $("ev-short").textContent = balance + tie + status;
    if (model) {
      // Coin prices are integers. Offset is the expected saving on event purchases alone.
      const maxPrice = Math.ceil(c.meanOffset - 1e-7) - 1;
      $("ev-fair").textContent = maxPrice >= 0 ? "按当前估算，这批普通箱总价至多 " + num(maxPrice) +
        " 金币时，先开箱的平均总支出更低。" + (c.uncertain ? "当前价格接近持平，模拟波动会影响门槛。" : "") :
        "当前估算中，新增金属没有减少活动花费。";
    } else {
      $("ev-fair").textContent = c.fairPrice > 0 ? "按这次收益，普通箱总价为 " + num(c.fairPrice) +
        " 金币时持平，低于这个价格才省金币。" : "这次新增金属没有减少活动花费，普通箱免费时两条路线持平。";
    }
  }

  function renderRisk(c, model, pay) {
    const pLabel = c.packCount + " 箱";
    $("ev-risk").hidden = !model;
    $("ev-risk-details").hidden = !model;
    renderMilestones(c, model);
    $("ev-risk-title").textContent = "先开 " + pLabel + "能省金币吗？";
    if (model) {
      $("ev-rounds").textContent = c.exact ? "百箱概率分布" : num(c.n) + " 轮模拟";
      $("ev-cash-risk").textContent = pay.direct ?
        "按所选充值方式，先开箱的人民币补款有 " + fmtPct(pay.cheaper) + " 更少、" +
        fmtPct(pay.equal) + " 持平、" + fmtPct(pay.dearer) + " 更多。" : "";
      const values = [c.cheaper, c.equal, c.dearer];
      document.querySelectorAll(".ev-prob-bar i").forEach((bar, i) => {
        bar.style.width = (100 * values[i]) + "%";
      });
      $("ev-probs").replaceChildren(...["更省", "持平", "更贵"].map((label, i) =>
        node("span", label + " " + fmtPct(values[i]))));
      $("ev-range").textContent = (c.exact ? "按各结果的概率加权，" :
        num(c.n) + " 轮中有 " + num(Math.round(c.n * c.cheaper)) + " 轮先开箱少花金币。") +
        "先开箱" + coinDifference(c, true) +
        "。开箱路线总支出的中位数为 " + num(c.median) + " 金币，P10～P90 为 " + num(c.low) + "～" + num(c.high) + "。";
      const extra = c.direct.mode === "packs" ? "多换至少 1 个活动包" : "多做至少 1 件外观";
      $("ev-extra").textContent = "预计有 " + fmtPct(c.extra) + " 的机会比直接冲" + extra + "。";
    }
  }

  function formatPackCombo(purchase) {
    return purchase.items.map(o => num(o.coins) + " 金币档（" + money(o.cents) + "）× " + o.count).join(" + ");
  }

  function chargeStep(purchase) {
    return "充 " + formatPackCombo(purchase) + "，到账 " + num(purchase.coins) + " 金币";
  }

  function purchaseSteps(input, r, pay, key, opened) {
    const steps = [];
    const join = "开通 1 个月 EA Play，会员费 " + money(pay?.membership || 0);
    if (pay?.joinAt === "first" && (key === "auto" || key === "new")) steps.push(join);
    if (pay?.first.coins) steps.push(chargeStep(pay.first));
    if (opened) steps.push((r.packPrice ? "花 " + num(r.packPrice) + " 金币买并开完 " : "开完已有的 ") +
      r.packCount + " 个普通箱（按新增 " + num(r.metalGain) + " 金属测算）");
    if (pay?.joinAt === "second" && (key === "auto" || key === "new")) steps.push(join);
    if (pay?.second.coins) steps.push(chargeStep(pay.second));
    if (!pay && r.coinGap) steps.push("共需补足 " + num(r.coinGap) + " 金币，填好充值价格可查看组合");
    const free = "开启 " + r.free + " 个免费活动包";
    if (r.mode === "classic") {
      if (r.crafted.epic) steps.push("用金属合 " + r.crafted.epic + " 件紫装（每件 " + num(input.epicCost) + " 金属）");
      if (r.crafted.legendary) steps.push("用金属合 " + r.crafted.legendary + " 件金装" + (r.bundles.length ? "（注意避开礼包指定的金装！）" : ""));
      for (const b of r.bundles) steps.push("购买 " + num(b.coins) + " 金币商城礼包（含 1 件指定金装 + " + b.packs + " 个活动包）");
      if (r.bundles.length) steps.push("买齐所选礼包后再拆附送的活动包");
      if (r.free) steps.push(free);
      if (r.coinPacks) steps.push("单买补齐 " + r.coinPacks + " 个活动包，每包 " + num(input.packCoins) + " 金币");
    } else {
      if (input.freeFirst && r.free) steps.push(free + "（按所选顺序先开）");
      let offset = 0;
      const groups = [];
      for (const t of input.tiers) {
        const count = Math.min(offset + t.count, r.start + r.coinPacks) - Math.max(offset, r.start);
        if (count > 0) groups.push(num(t.coins) + " 金币 × " + count + " 包");
        offset += t.count;
      }
      if (groups.length) steps.push((input.freeFirst && r.free ? "再用金币买 " : "先用金币买 ") + r.coinPacks + " 个活动包，依次为 " + groups.join(" → "));
      if (!input.freeFirst && r.free) steps.push((groups.length ? "再用掉 " : "开启 ") + r.free + " 个免费活动包");
      if (r.metalPacks) steps.push("最后用 " + num(r.metalsUsed) + " 金属兑换剩余 " + r.metalPacks + " 个活动包");
    }
    if (pay && r.coinGap) steps.push(paymentNames()[key] + "共付 " + money(pay.cents) + "，完成后结余 " + num(pay.left) + " 金币");
    return steps.map(text => node("li", text));
  }

  function renderOrderWarning(input, c) {
    const warn = $("ev-order-warn");
    warn.hidden = true;
    if (input.mode !== "packs" || !c.direct.remaining) return;
    const prices = input.tiers.flatMap(t => Array(t.count).fill(t.coins));
    const paid = c.direct.coinPacks;
    const free = c.direct.free;
    const cost = start => prices.slice(start, start + paid).reduce((sum, n) => sum + n, 0);
    const penalty = cost(input.owned + free) - cost(input.owned);
    const compare = $("ev-order-compare");
    const canSave = penalty > 0 && input.freeFirst;
    warn.classList.toggle("warn", canSave);
    $("ev-use-last").hidden = !canSave;
    $("ev-metal-tip").hidden = penalty > 0;
    compare.hidden = penalty <= 0;
    // Show the amounts immediately when the chosen order costs more.
    // Otherwise leave the two quotes available on demand.
    const order = canSave ? "first" : "last";
    if (compare.dataset.order !== order) {
      compare.open = canSave;
      compare.dataset.order = order;
    }
    if (penalty > 0) {
      $("ev-order-tip").textContent = (input.freeFirst ? "改为先买低价包，直冲可省 " : "先买低价包，直冲少花 ") +
        num(penalty) + " 金币。";
      const gap = start => num(Math.max(0, cost(start) - input.coins)) + " 金币";
      $("ev-first-gap").textContent = "还差 " + gap(input.owned + free);
      $("ev-last-gap").textContent = "还差 " + gap(input.owned);
    } else if (c.direct.metalPacks && paid && prices[c.direct.start] < prices[c.direct.start + paid + c.direct.metalPacks - 1]) {
      $("ev-metal-tip").textContent = "先买低价包，再用金属兑换最后 " + c.direct.metalPacks + " 包。";
    } else return;
    warn.hidden = false;
  }

  function renderCash(c, pay, model) {
    const channel = $("ev-channel").value;
    const message = pay.errors[channel] || (!pay.counts[channel] ?
      "请至少填写一个有效充值档位价格。" :
      (channel === "web" ? "官网档位已含网页额外赠币，不叠加 EA Play 折扣。" : "已按国区直充价格计算，可在上方展开微调。") +
      (pay.counts[channel] < 6 ? "（当前仅启用 " + pay.counts[channel] + " 档）" : ""));
    $("ev-price-note").textContent = message;
    $("ev-cash-basis").textContent = model ? "按各路线平均人民币补款比较" : "按最优档位组合比较";

    const rows = Object.entries(paymentNames()).filter(([key]) => key !== "auto" || pay.all.auto).map(([key, name]) => {
      const result = pay.all[key];
      const blank = "—";
      const line = row(name, result ? money(result.direct.cents) : blank, result ? money(result.meanCents) : blank);
      if (result && key === pay.directKey) line.children[1].className = "cyan";
      if (result && key === pay.openedKey) line.children[2].className = "cyan";
      return line;
    });
    $("ev-quotes").replaceChildren(...rows);

    // Show the extra cost and coins for the next recharge option.
    const upsellBox = $("ev-upsell-box");
    const tips = [];
    if (pay.direct?.upsell) {
      const u = pay.direct.upsell;
      tips.push(`直冲改充 ${formatPackCombo(u.purchase)}，多花 ${money(u.extraCents)}，多得 ${num(u.extraCoins)} 金币。`);
    }
    if (pay.opened?.upsell) {
      const u = pay.opened.upsell;
      const stageLabel = pay.opened.upsellStage === "first" ? "首笔充值" : "补差充值";
      tips.push(`先开 ${c.packCount} 箱时，${stageLabel}改充 ${formatPackCombo(u.purchase)}，多花 ${money(u.extraCents)}，多得 ${num(u.extraCoins)} 金币。`);
    }
    if (tips.length) {
      upsellBox.hidden = false;
      upsellBox.textContent = "其他档位仅供比较。" + tips.join(" ");
    } else {
      upsellBox.hidden = true;
    }

    const issues = Object.values(pay.errors).join("。");
    $("ev-cash-note").textContent = (issues ? issues + "。" : "") +
      "高亮项用于上方比较。自动选择只比较游戏内原价和新开会员，可在开箱后再决定是否开卡。官网单独计算。";
  }

  window.mountEventCalculator = function ({ bindRange, paintRange, onAccountChange, onGoHeirloom, getPityCurrent, getQualityHints,
      getRemainingByTier, getInventoryError, inventoryLabel, getHomePacks, onSummaryUpdate }) {
    const forecasts = new Map();
    const offerPrices = new Map();
    const priceFor = count => offerPrices.get(count) ?? defaultPromoPrice(count);
    let refreshPending = false;
    let pricedCount = 100;
    let followsHome = true;
    let previewCount = null;
    let selectedView = null;
    let activeMode = $("ev-mode").value;
    const records = new Map();
    const eventOptions = Array.from($("ev-mode").querySelectorAll("option"));
    const modeNames = new Map(eventOptions.map(option => [option.value, option.textContent]));
    const eventModes = [...modeNames.keys()];
    const localFields = ["owned", "free", "metal-price", "epic", "legendary", "epic-cost", "leg-cost", "pack-coins"];
    const defaults = Object.fromEntries(localFields.map(id => [id, val("ev-" + id)]));
    const savedNumberIds = ["owned", "free", "metal-price", "epic", "legendary",
      "epic-cost", "leg-cost", "pack-coins", "manual", "fee", "discount"];
    const priceFields = () => Array.from($("ev-pay-table").querySelectorAll("input"));

    function selectPackCount(count, price, keepCustom = false) {
      $("ev-pack-count").value = count;
      if (!Number.isInteger(count) || count < 1 || count > 500) return;
      if (!keepCustom) {
        for (const other of offerPrices.keys()) {
          if (other !== count && !offerCounts.includes(other)) offerPrices.delete(other);
        }
      }
      if (count !== pricedCount) $("ev-manual").value = "";
      if (price !== undefined || count !== pricedCount) {
        $("ev-price").value = price ?? priceFor(count);
      }
      pricedCount = count;
    }
    makePriceTable(248);

    function presetTiers(mode) {
      const name = mode === "anniversary" ? "anniversary2026" : mode;
      return (EVENT_PRESETS[name] || EVENT_PRESETS.cipher).map(([count, coins]) => ({ count, coins }));
    }

    function snapshot() {
      return {
        numbers: Object.fromEntries(localFields.map(id => [id, val("ev-" + id)])),
        large: $("ev-large").checked, small: $("ev-small").checked,
        freeOrder: $("ev-free-order").value,
        tiers: tiers(),
      };
    }

    function restoreTiers(list) {
      $("ev-tiers").replaceChildren();
      for (const tier of list) addTier(tier.count, tier.coins);
    }

    function setPreset(saved = {}) {
      const mode = $("ev-mode").value;
      const classic = mode === "classic";
      $("ev-order-compare").dataset.order = "";
      $("ev-packs-box").hidden = classic;
      $("ev-classic-box").hidden = !classic;
      $("ev-owned-control").hidden = classic;
      $("ev-owned-note").hidden = classic;
      $("ev-free-field").classList.toggle("full-width", classic);
      $("ev-preset-note").textContent = {
        anniversary: "参考七周年阶梯，请按游戏内价格调整。",
        classic: "按缺件数制作，先核对紫装和金装价格。",
        custom: "按价格从低到高填各档包数。高亮的是当前进度所在档。",
      }[mode] || "";
      activeMode = mode;
      for (const id of localFields) {
        const value = saved.numbers?.[id];
        $("ev-" + id).value = Number.isFinite(value) ? value : defaults[id];
      }
      $("ev-free-order").value = saved.freeOrder === "first" ? "first" : "last";
      $("ev-large").checked = saved.large !== false;
      $("ev-small").checked = saved.small !== false;
      const list = saved.tiers;
      const valid = Array.isArray(list) && list.length && list.length <= 100 &&
        list.every(t => t && typeof t === "object");
      restoreTiers(valid ? list : presetTiers(mode));
      $("ev-rule-details").open = mode === "custom";
    }

    function changeActivity() {
      const next = $("ev-mode").value;
      if (next === activeMode) return;
      const previous = snapshot();
      records.set(activeMode, previous);
      // A first custom draft can start with the price grid that's on screen,
      // but never inherits previous free packs or collection progress.
      setPreset(records.get(next) || (next === "custom" && activeMode !== "classic" ?
        { tiers: previous.tiers, numbers: { "metal-price": previous.numbers["metal-price"] } } : {}));
    }

    function useHomePacks() {
      const count = getHomePacks();
      if (count === null) return;
      followsHome = true;
      $("ev-source").value = "model";
      selectPackCount(count, undefined, true);
    }

    function syncCraftModeButtons() {
      const eCost = val("ev-epic-cost");
      const lCost = val("ev-leg-cost");
      document.querySelectorAll("[data-craft-mode]").forEach(btn => {
        const isNormal = btn.dataset.craftMode === "normal" && eCost === 800 && lCost === 2400;
        const isHalf = btn.dataset.craftMode === "half" && eCost === 400 && lCost === 1200;
        btn.setAttribute("aria-pressed", String(isNormal || isHalf));
      });
    }

    function stockMatches(result, mode) {
      return mode !== "inventory" || getRemainingByTier().every((k, i) => k === result.remainingByTier?.[i]);
    }

    function forecast(packs) {
      const collectionRate = val("ev-rate");
      const blueFeel = $("ev-blue").value;
      const qualityHints = getQualityHints();
      const poolMode = $("ev-pool-mode").value;
      const inventoryError = poolMode === "inventory" && getInventoryError();
      if (inventoryError) throw new RangeError(inventoryError);
      const stock = $("ev-legendary-left");
      if (poolMode === "throughEpic" && !stock.validity.valid) throw new RangeError("剩余金装须为 0～1,000,000 的整数，未知可留空");
      const legendaryLeft = poolMode === "throughEpic" && stock.value !== "" ? stock.valueAsNumber : null;
      const saved = forecasts.get(packs);
      if (saved && saved.collectionRate === collectionRate && saved.blueFeel === blueFeel && saved.qualityHints === qualityHints &&
          saved.poolMode === poolMode && saved.legendaryLeft === legendaryLeft && stockMatches(saved, poolMode)) return saved;
      const result = estimateByCollection({ collectionRate, blueFeel, qualityHints, poolMode, legendaryLeft, packs,
        remainingByTier: poolMode === "inventory" ? getRemainingByTier() : null });
      forecasts.set(packs, result);
      return result;
    }

    function compareOffers(input, c, pay, model) {
      const alternatives = [];
      if (model) {
        for (const count of new Set([...offerCounts, ...offerPrices.keys()])) {
          if (count === c.packCount) continue;
          const other = { ...input, packCount: count, packPrice: priceFor(count) };
          const comparison = compareEventForecast(other, forecast(count));
          alternatives.push({ comparison, pay: pay.quoteSelected(comparison) });
        }
      }
      const plans = planOptions(c, pay, alternatives);
      $("ev-comparison-title").textContent = model ? "对比各档花费" : "查看开箱花费明细";
      $("ev-options").hidden = !model;
      if (model) {
        renderOffers(plans, c);
        renderHundred(input, priceFor(100), c.direct.coins);
      }
      return renderPlan(input, plans, model);
    }

    function showDetails(view, preview = false) {
      const { input, c, pay, model, estimate } = view;
      renderHero(c, pay, model, inventoryLabel, preview);
      renderCash(c, pay, model);
      const valueLine = renderValue(c, model, estimate, getPityCurrent);
      if (c.direct.remaining) {
        renderBreakdown(c, pay, model);
        renderRisk(c, model, pay);
        $("ev-order-basis").textContent = model ? "示例按中位数收益，实际开完按最新金属余额补差" : "按所选充值渠道计算";
        $("ev-direct-steps").replaceChildren(...purchaseSteps(input, c.direct, pay.direct, pay.directKey, false));
        $("ev-opened-steps").replaceChildren(...purchaseSteps(input, c.opened, pay.opened, pay.openedKey, true));
      }
      return valueLine;
    }

    function refresh() {
      refreshPending = false;
      previewCount = null;
      selectedView = null;
      const source = $("ev-source").value;
      const model = source === "model";
      const web = $("ev-channel").value === "web";

      const pCount = currentPackCount();
      const pPrice = val("ev-price");
      const homePacks = getHomePacks();
      $("ev-link-home").hidden = homePacks === null || (followsHome && model && homePacks === pCount);
      $("ev-use-home").textContent = "跟随首页 " + homePacks + " 箱";
      $("ev-own-plan").textContent = model ? "箱数已单独设置" : "跟随首页会改用奖池估算";
      $("ev-free-control").hidden = $("ev-mode").value === "classic" || !(val("ev-free") > 0);
      $("ev-profile").hidden = !model;
      $("ev-estimate-controls").hidden = $("ev-pool-mode").value !== "estimate";
      $("ev-inventory-controls").hidden = $("ev-pool-mode").value !== "inventory";
      $("ev-legendary-left-field").hidden = $("ev-pool-mode").value !== "throughEpic";
      const isValidCount = Number.isInteger(pCount) && pCount >= 1 && pCount <= 500;
      const validPrice = Number.isInteger(pPrice) && pPrice >= 0 && pPrice <= 100000;
      const maxGain = isValidCount ? pCount * 3 * METAL_VALUES.at(-1) : 900000;
      const gain = val("ev-manual");
      const invalidGain = !model && (!Number.isInteger(gain) || gain < 0 || gain > maxGain);
      $("ev-manual").max = maxGain;
      $("ev-manual").setAttribute("aria-invalid", String(invalidGain));
      $("ev-gain-note").classList.toggle("input-warning", !isValidCount || !validPrice || invalidGain);
      // A temporary count from the home slider is already in the current
      // comparison. Only keep presets and explicit quotes between visits.
      if (isValidCount && validPrice && (!followsHome || offerCounts.includes(pCount) || offerPrices.has(pCount))) {
        offerPrices.set(pCount, pPrice);
      }
      $("ev-reset-promos").hidden = Array.from(offerPrices).every(([count, price]) =>
        offerCounts.includes(count) && price === defaultPromoPrice(count));
      $("ev-promo-summary").textContent = (model ? "普通箱设置" : "手填收益") +
        (isValidCount && validPrice ? " · " + pCount + " 箱 / " + num(pPrice) + " 金币" : " · 请检查数量和价格");
      $("ev-pay-summary").textContent = web ? "充值 · EA 官网" : "充值 · " + paymentNames()[$("ev-member").value];
      $("ev-promo-note").textContent = !isValidCount || !validPrice ? "" :
        pPrice === 0 ? "按已持有的普通箱计算，本次不再花金币买箱。" :
        pPrice === pCount * 100 ? "按普通箱原价每箱 100 金币估算，可改为实际总价。" :
        "按整份礼包总价计算，折合每箱 " + (pPrice / pCount).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " 金币。";
      $("ev-already-owned").setAttribute("aria-pressed", String(pPrice === 0));
      $("ev-manual-control").hidden = source !== "manual";
      $("metal-goals").hidden = true;
      $("ev-member-control").hidden = web;
      $("ev-rate-value").textContent = val("ev-rate") + "%";

      document.querySelectorAll("[data-promo-packs]").forEach(b => {
        const match = Number(b.dataset.promoPacks) === pCount && Number(b.dataset.promoPrice) === pPrice;
        b.setAttribute("aria-pressed", String(match));
      });
      syncCraftModeButtons();
      const fields = priceFields();
      document.querySelectorAll("[data-tier4]").forEach(btn => {
        const price = Number(btn.dataset.tier4);
        btn.setAttribute("aria-pressed", String(fields[6].valueAsNumber === price && fields[7].valueAsNumber === price));
      });
      const discount = val("ev-discount"), fee = val("ev-fee");
      const memberOptions = $("ev-member").querySelectorAll("option");
      const discountText = Number.isFinite(discount) ? "减 " + discount + "%" : "减免待填";
      memberOptions[2].textContent = "已有会员 · " + discountText;
      memberOptions[3].textContent = "月费 " + (Number.isFinite(fee) ? money(fee * 100) : "待填") + " · " + discountText;

      const total = showTierRanges();
      const modified = !["classic", "custom"].includes(activeMode) &&
        (val("ev-metal-price") !== defaults["metal-price"] || JSON.stringify(tiers()) !== JSON.stringify(presetTiers(activeMode)));
      $("ev-reset-tiers").hidden = !modified;
      const activeOption = $("ev-mode").selectedOptions[0];
      const original = modeNames.get(activeMode);
      const label = !modified ? original : original.split(" · ")[0] + " · 已改价 " +
        (Number.isFinite(total) ? num(total) : "—") + " 件";
      if (activeOption.textContent !== label) activeOption.textContent = label;
      const tierTotal = (Number.isFinite(total) ? num(total) : "—") + " 件 · ";
      $("ev-tier-name").textContent = (modified ? "已改价 · " + tierTotal : activeMode === "custom" ? tierTotal : "") +
        (Number.isFinite(val("ev-metal-price")) ? num(val("ev-metal-price")) : "—") + " 金属/包";

      try {
        const input = readEvent();
        if (!isValidCount) throw new RangeError("普通箱数须为 1～500 的整数");
        for (const count of forecasts.keys()) {
          if (count !== pCount && !offerCounts.includes(count) && !offerPrices.has(count)) forecasts.delete(count);
        }
        let c;
        let estimate;
        if (model) {
          estimate = forecast(pCount);
          c = compareEventForecast(input, estimate);
          renderGoals(input, estimate);
          $("metal-goals").hidden = false;
          $("ev-gain-note").textContent = `${input.packCount} 箱中位数 ${num(estimate.median)} 金属，常见范围 ${num(estimate.low)}～${num(estimate.high)}。奖池设置与首页同步。`;
        } else {
          if (!Number.isFinite(gain)) throw new RangeError("请填写这批普通箱新增的金属");
          c = compareEventRoutes(input, [gain]);
          $("ev-gain-note").textContent = "按手填收益只比较当前箱数和直冲。选择奖池模拟可比较各档礼包。";
        }
        const pay = quotes(c);
        selectedView = { input, c, pay, model, estimate };
        const valueLine = showDetails(selectedView);
        const planLine = c.direct.remaining ? compareOffers(input, c, pay, model) : "";
        $("ev-error").hidden = true;
        $("ev-headline").hidden = false;
        // The table is enough until a player picks a row. A manual estimate
        // has just one comparison, so it goes straight to that breakdown.
        $("ev-results").hidden = model || !c.direct.remaining;
        renderOrderWarning(input, c);
        if (typeof onSummaryUpdate === "function") {
          onSummaryUpdate({
            modeLabel: modeLabel(),
            order: input.mode === "packs" && c.direct.free ? (input.freeFirst ? "先开免费包" : "先买低价包") : "",
            directGap: c.direct.coinGap,
            directCash: pay.direct ? money(pay.direct.cents) : c.direct.coinGap ? "待报价" : "¥0",
            done: !c.direct.remaining,
            estimate,
            sourceLabel: c.exact ? "百箱概率计算" : model ? "奖池模拟" : "手填金属",
            verdict: c.direct.remaining ? $("ev-verdict").textContent : "已完成全收集",
            planLine: model ? planLine : "",
            coinDelta: $("ev-coin-delta").textContent,
            cashDelta: $("ev-cash-delta").textContent,
            valueLine,
            directCoins: c.direct.coins,
            openedCoins: Math.round(c.mean),
            packCount: c.packCount,
            packPrice: c.opened.packPrice,
          });
        }
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        $("ev-gain-note").textContent = !isValidCount || !validPrice || invalidGain ? error.message : "";
        $("ev-order-warn").hidden = true;
        if (typeof onSummaryUpdate === "function") onSummaryUpdate(null);
        $("ev-error").textContent = error.message;
        $("ev-budget-title").textContent = "请检查活动设置";
        $("ev-context").textContent = "请检查活动参数";
        $("ev-error").hidden = false;
        $("ev-headline").hidden = true;
        $("ev-results").hidden = true;
      }
    }

    $("ev-use-home").addEventListener("click", () => {
      useHomePacks();
      refresh();
    });

    $("ev-reset-tiers").addEventListener("click", () => {
      restoreTiers(presetTiers(activeMode));
      $("ev-metal-price").value = defaults["metal-price"];
      refresh();
    });

    document.querySelectorAll("[data-craft-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        const half = btn.dataset.craftMode === "half";
        $("ev-epic-cost").value = half ? 400 : 800;
        $("ev-leg-cost").value = half ? 1200 : 2400;
        refresh();
      });
    });

    document.querySelectorAll("[data-promo-packs]").forEach(btn => {
      btn.addEventListener("click", () => {
        followsHome = false;
        selectPackCount(Number(btn.dataset.promoPacks), Number(btn.dataset.promoPrice));
        refresh();
      });
    });

    $("ev-more-columns").addEventListener("click", () => {
      const expanded = $("ev-more-columns").getAttribute("aria-pressed") !== "true";
      $("ev-options").classList.toggle("expanded", expanded);
      $("ev-more-columns").setAttribute("aria-pressed", String(expanded));
      $("ev-more-columns").textContent = expanded ? "收起数据" : "更多数据";
    });

    function setInspectedOffer(count) {
      $("ev-results").hidden = count === null;
      for (const button of $("ev-offer-rows").querySelectorAll("[data-inspect-packs]")) {
        button.setAttribute("aria-expanded", String(Number(button.dataset.inspectPacks) === count));
      }
      if (count !== null) {
        $("ev-selected").focus?.({ preventScroll: true });
        $("ev-selected").scrollIntoView?.({ block: "start" });
      }
    }

    $("ev-offer-rows").addEventListener("click", e => {
      const target = e.target.dataset.inspectPacks ? e.target : e.target.closest("[data-inspect-packs]");
      if (!target) return;
      const packs = Number(target.dataset.inspectPacks);
      if (!selectedView?.model) return;
      previewCount = packs === selectedView.c.packCount ? null : packs;
      if (previewCount !== null) {
        const input = { ...selectedView.input, packCount: packs, packPrice: priceFor(packs) };
        const estimate = forecast(packs);
        const c = compareEventForecast(input, estimate);
        showDetails({ input, c, estimate, pay: quotes(c), model: true }, true);
      } else {
        showDetails(selectedView);
      }
      setInspectedOffer(packs);
    });

    $("ev-use-offer").addEventListener("click", () => {
      if (previewCount === null) return;
      followsHome = false;
      selectPackCount(previewCount, priceFor(previewCount), true);
      refresh();
      if (selectedView) setInspectedOffer(selectedView.c.packCount);
    });

    function endPreview() {
      if (!selectedView?.model) return;
      if (previewCount !== null) showDetails(selectedView);
      previewCount = null;
      setInspectedOffer(null);
    }

    $("ev-back-options").addEventListener("click", endPreview);
    $("ev-comparison-details").addEventListener("toggle", () => {
      if (!$("ev-comparison-details").open) endPreview();
    });

    $("ev-use-last").addEventListener("click", () => {
      $("ev-free-order").value = "last";
      refresh();
    });

    document.querySelectorAll("[data-tier4]").forEach(btn => {
      btn.addEventListener("click", () => {
        applyTier4Price(Number(btn.dataset.tier4));
        refresh();
      });
    });

    $("ev-already-owned").addEventListener("click", () => {
      followsHome = false;
      $("ev-price").value = 0;
      refresh();
    });

    $("ev-reset-promos").addEventListener("click", () => {
      offerPrices.clear();
      const count = offerCounts.includes(currentPackCount()) ? currentPackCount() : 100;
      selectPackCount(count, defaultPromoPrice(count));
      refresh();
    });

    $("ev-reset-prices").addEventListener("click", () => {
      makePriceTable(248);
      applyTier4Price(248);
      $("ev-fee").value = 38;
      $("ev-discount").value = 10;
      refresh();
    });

    $("ev-go-heirloom").addEventListener("click", () => {
      if (typeof onGoHeirloom === "function") onGoHeirloom(previewCount);
    });

    $("add-tier").addEventListener("click", () => {
      if ($("ev-tiers").childElementCount >= 100) return;
      addTier(1, tiers().at(-1)?.coins || 1000);
      refresh();
    });

    $("ev-tiers").addEventListener("click", e => {
      if (!e.target.matches(".tier-del") || $("ev-tiers").childElementCount <= 1) return;
      e.target.parentElement.remove();
      refresh();
    });

    function syncAccount() {
      const stock = $("ev-legendary-left");
      onAccountChange(val("ev-rate"), $("ev-blue").value, $("ev-pool-mode").value,
        stock.validity.valid ? (stock.value === "" ? null : stock.valueAsNumber) : undefined);
    }
    bindRange("ev-rate", value => { $("ev-rate-value").textContent = value + "%"; }, () => {
      syncAccount();
      refresh();
    });

    $("ev-input").addEventListener("input", e => {
      const id = e.target.id;
      if (id === "ev-rate") return;
      if (id === "goal-amount") {
        if (selectedView?.estimate) renderGoals(selectedView.input, selectedView.estimate);
        return;
      }
      if (id === "ev-mode") changeActivity();
      if (["ev-pack-count", "ev-price", "ev-source", "ev-manual"].includes(id)) followsHome = false;
      if (id === "ev-pack-count" && Number.isInteger(val(id)) && val(id) >= 1 && val(id) <= 500) {
        selectPackCount(val(id));
      }
      if (id === "ev-blue" || id === "ev-pool-mode" || id === "ev-legendary-left") syncAccount();
      if (!refreshPending) {
        refreshPending = true;
        requestAnimationFrame(flushPending);
      }
    });

    // A report needs any edits made in the current frame. With no edits,
    // leave the inspected offer, its details and the player's focus intact.
    function flushPending() {
      if (refreshPending) refresh();
    }

    setPreset();
    return {
      sync(rate, blue, latest, poolMode = "estimate", legendaryLeft = null) {
        $("ev-pool-mode").value = poolMode;
        $("ev-legendary-left").value = legendaryLeft ?? "";
        $("ev-rate").value = rate;
        paintRange($("ev-rate"));
        $("ev-blue").value = blue;
        if (followsHome && $("ev-source").value === "model") useHomePacks();
        if (latest && latest.qualityHints === getQualityHints() && latest.poolMode === poolMode && stockMatches(latest, poolMode) &&
            latest.legendaryLeft === (poolMode === "throughEpic" ? legendaryLeft : null) &&
            latest.packs === currentPackCount() && latest.collectionRate === rate && latest.blueFeel === blue) {
          forecasts.set(latest.packs, latest);
        }
        refresh();
      },
      refresh,
      flushPending,
      getPreviewCount: () => previewCount,
      getPromoPacks: currentPackCount,
      exportConfig() {
        return {
          ...snapshot(),
          mode: activeMode,
          records: Object.fromEntries([...records].filter(([key]) => key !== activeMode)),
          followsHome,
          metals: val("ev-metals"),
          coins: val("ev-coins"),
          packCount: val("ev-pack-count"),
          packPrice: val("ev-price"),
          offerPrices: Object.fromEntries(offerPrices),
          channel: $("ev-channel").value,
          member: $("ev-member").value,
          source: $("ev-source").value,
          numbers: Object.fromEntries(savedNumberIds.map(id => [id, val("ev-" + id)])),
          prices: priceFields().map(field => field.value),
        };
      },
      importConfig(cfg) {
        if (!cfg || typeof cfg !== "object") return;
        const oldGift = cfg.mode === "anniversary2020";
        cfg = migrateEvent(cfg);
        offerPrices.clear();
        let hasCustom = false;
        for (const [key, price] of Object.entries(cfg.offerPrices || {})) {
          const count = Number(key);
          if (!Number.isInteger(count) || count < 1 || count > 500) continue;
          if (!Number.isInteger(price) || price < 0 || price > 100000) continue;
          if (!offerCounts.includes(count)) {
            if (hasCustom) continue;
            hasCustom = true;
          }
          offerPrices.set(count, price);
        }
        records.clear();
        for (const option of eventOptions) option.textContent = modeNames.get(option.value);
        $("ev-plan-steps").dataset.plan = $("ev-cash-plan-steps").dataset.plan = "";
        $("ev-plan-steps").replaceChildren();
        $("ev-cash-plan-steps").replaceChildren();
        for (const mode of eventModes) {
          const record = cfg.records?.[mode];
          if (record && typeof record === "object") records.set(mode, record);
        }
        $("ev-mode").value = eventModes.includes(cfg.mode) ? cfg.mode : eventModes[0];
        setPreset(cfg);
        if (oldGift) $("ev-preset-note").textContent = "旧存档是免费登录赠礼。下方改用 36 件周年庆参考价，实际以当期为准。";
        for (const id of ["fee", "discount"]) {
          if (Number.isFinite(cfg.numbers?.[id])) $("ev-" + id).value = cfg.numbers[id];
        }
        followsHome = cfg.source !== "manual" && (cfg.followsHome ??
          ((!cfg.packCount || cfg.packCount === 100) && (cfg.packPrice == null || cfg.packPrice === defaultPromoPrice(100))));
        if (Array.isArray(cfg.prices) && cfg.prices.length === 12) {
          priceFields().forEach((field, i) => { field.value = cfg.prices[i]; });
        }
        $("ev-metals").value = Number.isFinite(cfg.metals) ? cfg.metals : 0;
        $("ev-coins").value = Number.isFinite(cfg.coins) ? cfg.coins : 0;
        if (Number.isInteger(cfg.packCount) && cfg.packCount >= 1 && cfg.packCount <= 500) {
          selectPackCount(cfg.packCount, Number.isFinite(cfg.packPrice) ? cfg.packPrice : priceFor(cfg.packCount), true);
        } else {
          selectPackCount(100, priceFor(100), true);
        }
        $("ev-manual").value = Number.isFinite(cfg.numbers?.manual) ? cfg.numbers.manual : "";
        if (["game", "web"].includes(cfg.channel)) $("ev-channel").value = cfg.channel;
        if (["auto", "existing", "regular", "new"].includes(cfg.member)) $("ev-member").value = cfg.member;
        if (["model", "manual"].includes(cfg.source)) $("ev-source").value = cfg.source;
        else if (cfg.source === "measured") $("ev-source").value = "model";
        $("ev-promo-settings").open = $("ev-source").value === "manual";
      },
    };
  };
})();
