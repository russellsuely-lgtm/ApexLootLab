(function () {
  "use strict";
  const {
    estimateByCollection,
    stockReference,
    completionLimits,
    HEIRLOOM_GUARANTEE,
    calculateHeirloomProgress,
    createPackSimulator,
  } = window.ApexLootEngine;
  const bridge = window.HeyboxBridge;

  const $ = (id) => document.getElementById(id);
  const num = (v) => Math.round(v).toLocaleString("zh-CN");

  // ---------------- State & Tabs ----------------
  const navBtns = document.querySelectorAll(".nav-btn");
  const panels = {
    calc: $("panel-calc"),
    events: $("panel-events"),
    heirloom: $("panel-heirloom"),
  };

  let activeTab = "calc";
  let blueFeel = "auto";
  let qualityHints = {};
  const hintLabels = { auto: "按收藏率", rarely: "仍出新外观", sometimes: "约一半金属", always: "全是金属" };
  const tierLabels = { common: "白", rare: "蓝", epic: "紫", legendary: "金" };
  const hintValue = key => key === "rare" ? blueFeel : qualityHints[key] || "auto";
  const adjustedTiers = () => Object.keys(tierLabels).filter(key => hintValue(key) !== "auto");
  let legendaryLeft = null;
  let remainingByTier = [null, null, null, null];
  const stockFields = Array.from(document.querySelectorAll("[data-stock]"));
  const tierNames = Object.values(tierLabels);
  function stockLabel(stock) {
    const values = stock.map((n, i) => n === null ? "" : tierNames[i] + (n === 0 ? "已齐" : "缺 " + num(n) + " 件"));
    return values.filter(Boolean).join("、") || "四种品质本批开不完";
  }
  let hlMode = "account";
  const hlFields = {
    tier: ["tier", "等级阶段"], level: ["level", "徽章等级"],
    paidBp: ["paid-bp", "高级通行证季数"], freeBp: ["free-bp", "免费线季数"],
    paidPer: ["paid-per", "高级通行证每季箱数"], freePer: ["free-per", "免费线每季箱数"],
    bought: ["bought", "购买的普通箱"], extra: ["extra", "活动或任务送的箱"],
    unopened: ["unopened", "还没开的普通箱"], deducted: ["deducted", "上次出红时累计已开"],
    direct: ["direct", "已开箱数"],
  };
  const hlDefaults = Object.fromEntries(Object.entries(hlFields).map(([key, [id]]) =>
    [key, Number($("hl-" + id).value)]));
  let savedProgress = { ...hlDefaults, mode: hlMode };
  let progressError = "";
  let simOrigin = 0;
  let simLinked = false;
  let simProfile = "";
  let mixedSim = false;
  let latestEstimate = null;
  let includeOwnedMetals = false;
  let goalAmount = null;
  let latestHeirloom = null;
  let latestEventSummary = null;
  let calcDirty = false;
  let lastPromoTab = "calc";
  let linkedPreview = null;
  const poolMode = () => $("pool-mode").value;
  const activeLegendaryLeft = () => poolMode() === "throughEpic" ? legendaryLeft : null;
  const accountLabel = () => poolMode() === "inventory" ? "开箱前 · " + stockLabel(remainingByTier) : poolMode() === "estimate"
    ? "心愿单收藏率 " + $("rate-slider").value + "% 粗估" +
      adjustedTiers().map(key => " · " + tierLabels[key] + "色" + hintLabels[hintValue(key)]).join("")
    : $("pool-mode").selectedOptions[0].textContent +
      (activeLegendaryLeft() === null ? "" : " · 开箱前还差 " + num(legendaryLeft) + " 件金装");
  let saveTimer = null;
  let restoring = false;
  let settingsReady = false;

  const simulator = createPackSimulator();
  const histogramHint = $("hist-tip").textContent;

  // During a finger drag the numbers track the thumb immediately. Only
  // recompute the full forecast on a pause or release, including on cancel.
  function paintRange(slider) {
    const min = Number(slider.min || 0);
    const fraction = (slider.valueAsNumber - min) / (Number(slider.max || 100) - min);
    slider.style.setProperty("--fill", (fraction * 100) + "%");
    slider.classList.add("range-ready");
  }

  const pendingSlides = new Map();
  function bindRange(id, preview, calculate) {
    const slider = $(id);
    let dragging = false;
    function finish() {
      dragging = false;
      pendingSlides.get(slider)?.();
    }
    slider.addEventListener("pointerdown", () => { dragging = true; });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture", "change", "blur"]) {
      slider.addEventListener(type, finish);
    }
    slider.addEventListener("input", () => {
      paintRange(slider);
      preview(slider.value);
      if (!dragging) {
        calculate();
        return;
      }
      pendingSlides.get(slider)?.(false);
      const timer = setTimeout(() => pendingSlides.get(slider)?.(), 160);
      pendingSlides.set(slider, (commit = true) => {
        clearTimeout(timer);
        pendingSlides.delete(slider);
        if (commit) calculate();
      });
    });
  }

  function flushSlides(commit = true) {
    for (const finish of pendingSlides.values()) finish(commit);
  }

  function currentSettings() {
    return {
      packs: Number($("packs-slider").value),
      goalAmount,
      rate: Number($("rate-slider").value),
      poolMode: poolMode(),
      legendaryLeft,
      remainingByTier,
      blueFeel,
      qualityHints,
      hl: savedProgress,
      hlInterrupted: Boolean(progressError),
      ev: eventCalculator.exportConfig(),
    };
  }

  function commitSettings() {
    clearTimeout(saveTimer);
    saveTimer = null;
    bridge.saveState(currentSettings());
  }

  function scheduleSave() {
    if (restoring || !settingsReady || !bridge) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(commitSettings, 350);
  }

  function saveBeforeLeaving() {
    if (!settingsReady || restoring) return;
    flushSlides();
    eventCalculator.flushPending();
    if (saveTimer !== null) commitSettings();
  }
  window.addEventListener?.("pagehide", saveBeforeLeaving);
  document.addEventListener?.("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveBeforeLeaving();
  });

  function syncTabLink() {
    if (bridge.isHeyboxEnv() || location.hash === "#" + activeTab) return;
    try {
      window.history.replaceState(window.history.state, "", "#" + activeTab);
    } catch { /* Local file viewers may disallow history updates. */ }
  }

  function switchTab(tab) {
    flushSlides();
    if (!Object.hasOwn(panels, tab)) tab = "calc";
    if (activeTab === "calc" && tab === "events" && !checkForecastInputs()) return false;
    if (tab !== activeTab) syncStockFields();
    activeTab = tab;
    syncTabLink();
    $("brand-link").classList.remove("show-forecast");
    if (tab !== "heirloom") {
      lastPromoTab = tab;
      linkedPreview = null;
    }
    navBtns.forEach(b => {
      b.setAttribute("aria-selected", String(b.dataset.tab === tab));
      b.tabIndex = b.dataset.tab === tab ? 0 : -1;
    });
    Object.entries(panels).forEach(([k, el]) => { el.hidden = k !== tab; });

    if (tab === "events") {
      eventCalculator.sync(
        Number($("rate-slider").value),
        blueFeel,
        latestEstimate,
        poolMode(), legendaryLeft
      );
    } else if (tab === "heirloom") {
      if (calcDirty) updateCalc();
      updateHeirloom();
    } else {
      if (calcDirty) updateCalc();
      else renderMetalTotal();
    }
    return true;
  }

  // Reuse the narrow brand slot while the forecast is above the viewport.
  function trackForecast() {
    const compact = activeTab === "calc" &&
      (window.innerWidth <= 860 || (window.innerWidth <= 1024 && window.innerHeight <= 500)) &&
      $("res-mid").getBoundingClientRect().bottom <= document.querySelector(".topbar").getBoundingClientRect().bottom;
    $("brand-link").classList.toggle("show-forecast", compact);
  }
  window.addEventListener?.("scroll", trackForecast, { passive: true });
  window.addEventListener?.("resize", trackForecast, { passive: true });

  function navigate(tab) {
    if (switchTab(tab)) window.scrollTo(0, 0);
  }

  window.addEventListener?.("hashchange", () => {
    if (bridge.isHeyboxEnv()) return;
    const tab = location.hash.slice(1) || "calc";
    if (!Object.hasOwn(panels, tab) || tab === activeTab) return;
    navigate(tab);
    if (tab !== activeTab) syncTabLink();
  });

  navBtns.forEach((button, index) => {
    button.tabIndex = index ? -1 : 0;
    button.addEventListener("click", () => navigate(button.dataset.tab));
    button.addEventListener("keydown", event => {
      const n = navBtns.length;
      const choices = { ArrowLeft: (index + n - 1) % n, ArrowRight: (index + 1) % n, Home: 0, End: n - 1 };
      if (!Object.hasOwn(choices, event.key)) return;
      event.preventDefault();
      const target = navBtns[choices[event.key]];
      target.focus();
      navigate(target.dataset.tab);
    });
  });
  $("brand-link").addEventListener("click", e => { e.preventDefault(); navigate("calc"); });

  for (const button of document.querySelectorAll("[data-jump]")) {
    button.addEventListener("click", () => {
      flushSlides();
      const target = $(button.dataset.jump);
      if (target.tagName === "DETAILS") target.open = true;
      const focusTarget = target.tagName === "DETAILS" ? target.querySelector("summary") : target;
      focusTarget.focus?.({ preventScroll: true });
      target.scrollIntoView?.({ block: "start" });
    });
  }

  // A normal browser can follow the citation. Inside Heybox it stays plain,
  // selectable text and copying it never invokes the report share menu.
  const eaFaq = "https://www.ea.com/zh-hant/games/apex-legends/apex-legends/faq";
  const sourceLink = $("ea-pack-link");
  $("ea-pack-url").textContent = eaFaq;
  if (bridge && !bridge.isHeyboxEnv()) {
    sourceLink.href = eaFaq;
    sourceLink.target = "_blank";
    sourceLink.rel = "noopener noreferrer";
  }
  $("copy-ea-url").addEventListener("click", async () => {
    const copied = await bridge.copyText(eaFaq);
    bridge.toast(copied ? "已复制 EA 官网网址" : "未能自动复制，请长按网址复制");
  });

  // ---------------- Tab 1: Pack & Collection Calculator ----------------
  function validStock(field) {
    const n = field.valueAsNumber;
    return field.validity.valid && (field.value === "" || (Number.isInteger(n) && n >= 0 && n <= 1000000));
  }

  function stockError(prefix) {
    const invalid = stockFields.some(field => field.id.startsWith(prefix + "stock-") && !validStock(field));
    return invalid ? "请填 0～1,000,000 的整数，或留空。" : "";
  }

  function fitStockFields() {
    for (const prefix of ["", "ev-"]) {
      const wide = stockFields.some(field => field.id.startsWith(prefix + "stock-") && String(field.value).length > 5);
      $(prefix + "inventory-controls").classList.toggle("wide-values", wide);
    }
  }

  function syncStockFields() {
    for (const field of stockFields) {
      field.value = remainingByTier[field.dataset.stock] ?? "";
      field.setAttribute("aria-invalid", "false");
    }
    fitStockFields();
    $("inventory-error").textContent = "";
    $("ev-inventory-error").textContent = "";
  }

  function updateStock() {
    latestEventSummary = null;
    if (activeTab === "events") {
      calcDirty = true;
      scheduleSave();
    } else updateCalc();
  }

  for (const field of stockFields) {
    field.addEventListener("input", () => {
      const prefix = field.id.startsWith("ev-") ? "ev-" : "";
      const valid = validStock(field);
      field.setAttribute("aria-invalid", String(!valid));
      const message = stockError(prefix);
      $(prefix + "inventory-error").textContent = message && !prefix ? message + "结果暂用上次有效件数。" : message;
      if (!valid) {
        if (activeTab === "calc") renderMetalTotal();
        return fitStockFields();
      }
      const tier = Number(field.dataset.stock);
      remainingByTier = remainingByTier.slice();
      remainingByTier[tier] = field.value === "" ? null : field.valueAsNumber;
      for (const other of stockFields) {
        if (other !== field && other.dataset.stock === field.dataset.stock) other.value = field.value;
      }
      fitStockFields();
      updateStock();
    });
  }
  for (const btn of document.querySelectorAll("[data-reset-stock]")) {
    btn.addEventListener("click", () => {
      remainingByTier = [null, null, null, null];
      syncStockFields();
      updateStock();
      if (activeTab === "events") eventCalculator.refresh();
    });
  }

  function syncDropControls() {
    for (const field of document.querySelectorAll("[data-drop]")) field.value = hintValue(field.dataset.drop);
    const count = adjustedTiers().length;
    $("drop-count").textContent = count ? "已调整 " + count + " 项" : "选填";
    $("ev-drop-count").textContent = count ? "已调整 " + count + " 项掉落" : "调整近期掉落";
  }

  function updateDropHint(key, value) {
    if (key === "rare") blueFeel = value;
    else qualityHints = { ...qualityHints, [key]: value };
    syncDropControls();
    latestEventSummary = null;
    if (activeTab === "events") {
      calcDirty = true;
      scheduleSave();
    } else updateCalc();
  }

  for (const field of document.querySelectorAll("[data-drop]")) {
    for (const [value, label] of Object.entries(hintLabels)) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      field.append(option);
    }
    field.addEventListener("input", () => updateDropHint(field.dataset.drop, field.value));
  }
  for (const btn of document.querySelectorAll("[data-reset-drops]")) {
    btn.addEventListener("click", () => {
      qualityHints = {};
      updateDropHint("rare", "auto");
      if (activeTab === "events") eventCalculator.refresh();
    });
  }
  syncDropControls();

  function showLimits() {
    if (!$("stock-guide").open || !latestEstimate) return;
    const limits = completionLimits(latestEstimate.packs);
    const usable = limits.map((k, i) => k ? tierNames[i] + "色 " + k + " 件" : "").filter(Boolean);
    $("completion-note").textContent = usable.length ?
      "想让某一品质有至少九成机会在这批收齐，开箱前最多可缺" + usable.join("、") +
        "。各色单独计算。" + (usable.length < 4 ? "未列出的品质即使只缺 1 件也不足九成。" : "") :
      "这批箱数较少，任何品质即使只缺 1 件，收齐概率也不到九成。";
  }
  $("stock-guide").addEventListener("toggle", showLimits);

  function renderProgress(res) {
    const { attempts, means } = stockReference(res.packs);
    $("guide-example").textContent = "假设白、紫、金都开不完，开 " + res.packs + " 箱的平均金属";
    $("guide-none").textContent = num(means.none);
    $("guide-blue").textContent = num(means.blue);
    $("guide-range").textContent = "按当前设置，" + res.packs + " 箱的常见范围是 " +
      num(res.low) + "～" + num(res.high) + " 金属。实际可能超过上限，也可能低于下限。";
    const labels = { none: "均未收齐", blue: "仅蓝齐", whiteBlue: "白蓝齐", throughEpic: "白蓝紫齐", full: "四色全齐" };
    const chances = [1, 0, 2, 3].map(i => tierNames[i] + "色 " + attempts[i].toFixed(1));
    $("opportunity-note").textContent = "开 " + res.packs + " 箱，若各色外观充足，平均可获得" +
      chances.join(" 件、") + " 件新外观。若只有蓝色已收齐，这批平均多得 " +
      num(means.blue - means.none) + " 金属。";
    showLimits();
    $("stage-means").replaceChildren(...Object.entries(labels).map(([mode, label]) => {
      const row = document.createElement("div");
      if (mode === res.poolMode && res.legendaryLeft === null) row.className = "current";
      const name = document.createElement("span");
      name.textContent = label;
      const bar = document.createElement("i");
      bar.style.width = (100 * means[mode] / means.full).toFixed(1) + "%";
      const mean = document.createElement("strong");
      mean.textContent = num(means[mode]);
      row.append(name, bar, mean);
      return row;
    }));

    const visible = res.poolMode === "inventory" || res.legendaryLeft !== null;
    $("stock-outcome").hidden = !visible;
    if (!visible) return;
    const stats = res.projection.inventory;
    $("stock-new").textContent = "平均新增 " + stats.reduce((a, r) => a + r.newItems, 0).toFixed(1) + " 件外观";
    $("stock-rows").replaceChildren(...stats.map(({remaining, completion, newItems, converted}, i) => {
      const row = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      const dot = document.createElement("i");
      dot.className = "dot " + "wbpg"[i];
      name.append(dot, tierNames[i]);
      row.append(name);
      const chance = remaining === null ? "—" : remaining === 0 ? "已齐" :
        remaining > res.packs * (i === 0 ? 2 : 3) ? "0%" :
        completion < 0.001 ? "<0.1%" : completion > 0.999 ? ">99.9%" : (100 * completion).toFixed(1) + "%";
      for (const v of [newItems.toFixed(1), chance, num(converted)]) {
        const cell = document.createElement("td");
        cell.textContent = v;
        row.append(cell);
      }
      return row;
    }));
    $("stock-explain").textContent = "收齐概率指开完这批时已拿到最后一件。留空按本批开不完算。转化金属只计收齐后替代新外观的部分，已计入总量。各行分别取整。";
  }

  function highlightQuickPacks(val) {
    document.querySelectorAll("[data-packs]").forEach((btn) => {
      const active = Number(btn.dataset.packs) === Number(val);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  let histogramIndex = 0;
  function selectBin(index, show = true) {
    const plot = $("hist-bars");
    const bars = plot.children;
    if (!bars.length) return;
    bars[histogramIndex]?.classList.remove("selected");
    histogramIndex = Math.max(0, Math.min(bars.length - 1, index));
    const bar = bars[histogramIndex];
    bar.classList.toggle("selected", show);
    plot.setAttribute("aria-valuemax", bars.length);
    plot.setAttribute("aria-valuenow", histogramIndex + 1);
    plot.setAttribute("aria-valuetext", bar.title);
    $("hist-tip").textContent = show ? bar.title : histogramHint;
  }

  // Both budget routes start from the player's balance. Only preview the sum here.
  function metalPreview() {
    const owned = $("ev-metals").valueAsNumber;
    if (!Number.isInteger(owned) || owned <= 0 || owned > 10000000) return null;
    return { owned, total: owned + latestEstimate.median };
  }

  function renderMetalTotal() {
    const button = $("add-metals");
    const preview = metalPreview();
    if (!preview) includeOwnedMetals = false;
    button.hidden = !preview;
    button.disabled = Boolean(invalidForecastField());
    // A temporarily empty pack count hides the result but keeps the player's choice.
    const show = includeOwnedMetals && !button.disabled;
    button.setAttribute("aria-expanded", String(show));
    button.textContent = show ? "只看本次新增" : "加上已有金属";
    $("metal-owned").textContent = show ? num(preview.owned) : "";
    $("metal-sum").textContent = show ? num(preview.total) : "";
    $("metal-total").hidden = !show;
  }

  $("add-metals").addEventListener("click", () => {
    flushSlides();
    includeOwnedMetals = !includeOwnedMetals;
    renderMetalTotal();
  });

  $("goal-amount").addEventListener("input", ({ target }) => {
    if (target.validity.valid) goalAmount = target.value === "" ? null : target.valueAsNumber;
    scheduleSave();
  });

  function updateCalc() {
    paintRange($("packs-slider"));
    paintRange($("rate-slider"));
    const packs = Number($("packs-slider").value);
    const rate = Math.min(100, Math.max(0, Math.round(Number($("rate-slider").value) || 0)));

    const rough = poolMode() === "estimate";
    const tracked = poolMode() === "throughEpic";
    const manual = poolMode() === "inventory";
    $("inventory-controls").hidden = !manual;
    $("legendary-left-field").hidden = !tracked;
    $("rate-field").hidden = !rough;
    $("drop-settings").hidden = !rough;
    $("pool-hint").textContent = rough
      ? "知道哪些品质收齐时，直接选对应状态更准。"
      : manual ? "只统计普通箱能开出的外观，收齐填 0。"
      : tracked ? "只计普通箱能开出的金装。收齐后，每次金色掉落给 600 金属。"
      : "按选定奖池计算。假设未收齐的品质在这批箱子里仍有新物品可开。";
    if (tracked && !$("legendary-left").validity.valid) {
      $("pool-hint").textContent = "请输入 0～1,000,000 的整数。当前仍按" +
        (legendaryLeft === null ? "本批金装开不完" : "还差 " + num(legendaryLeft) + " 件金装") + "计算。";
    }
    $("result-packs").textContent = packs;
    $("guide-title").textContent = "同开 " + packs + " 箱，金属为什么有多有少？";
    showPackError();
    $("rate-display").textContent = `${rate}%`;
    const adjusted = adjustedTiers();
    $("rate-hint").textContent = adjusted.length === 4 ? "四种品质均按近期掉落估算，收藏率不影响结果。" :
      adjusted.length ? adjusted.map(key => tierLabels[key]).join("、") + "色按近期掉落估算，其余品质按收藏率粗估。" :
      "心愿单和普通箱奖池不同，收藏率只能粗估。";
    highlightQuickPacks(packs);
    document.querySelectorAll("[data-rate]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(Number(btn.dataset.rate) === rate));
    });

    const res = estimateByCollection({
      packs,
      collectionRate: rate,
      blueFeel,
      qualityHints,
      poolMode: poolMode(),
      legendaryLeft: activeLegendaryLeft(),
      remainingByTier,
      particles: 3500,
      seed: 20260101,
    });

    if (!calcDirty && latestEstimate && (latestEstimate.collectionRate !== rate ||
        latestEstimate.blueFeel !== blueFeel || latestEstimate.qualityHints !== qualityHints || latestEstimate.poolMode !== poolMode() ||
        latestEstimate.legendaryLeft !== activeLegendaryLeft() || latestEstimate.packs !== packs)) latestEventSummary = null;
    latestEstimate = res;
    calcDirty = false;
    renderProgress(res);
    const average = res.projection || res;
    $("forecast-method").textContent = (res.pmf ?
      "这批百箱按白、蓝、紫已收齐计算，逐箱推算金装库存和各金属结果的概率。" :
      res.projection ? "平均收益和各品质的收齐概率按逐箱递推计算，中位数和区间来自 3,500 轮联合模拟。" :
      "我们用蒙特卡洛方法模拟 3,500 轮普通箱。") +
      "每箱有三个奖励位，计入 30 箱出金保底。起始保底进度按长期分布估算，未单独计算升级心愿单箱。";
    $("forecast-basis").textContent = accountLabel().replace("心愿单收藏率", "收藏率");
    $("mini-count").textContent = packs + " 箱";
    $("mini-median").textContent = num(res.median);
    renderMetalTotal();
    $("res-mid").textContent = num(res.median);
    $("res-mean").textContent = num(average.mean);
    $("res-common-range").textContent = $("res-range").textContent = `${num(res.low)} – ${num(res.high)}`;
    $("res-wide-range").textContent = `${num(res.wideLow)} – ${num(res.wideHigh)}`;
    $("res-per-pack").textContent = `${average.perPack.toFixed(1)} 金属`;

    const total = Math.max(1, average.mean);
    const shares = average.components.map((v) => (v / total) * 100);
    $("bar-w").style.width = `${shares[0].toFixed(1)}%`;
    $("bar-b").style.width = `${shares[1].toFixed(1)}%`;
    $("bar-p").style.width = `${shares[2].toFixed(1)}%`;
    $("bar-g").style.width = `${shares[3].toFixed(1)}%`;

    $("c-w").textContent = num(average.components[0]);
    $("c-b").textContent = num(average.components[1]);
    $("c-p").textContent = num(average.components[2]);
    $("c-g").textContent = num(average.components[3]);

    const basePct = (shares[0] + shares[1]).toFixed(0);
    $("comp-summary").textContent = `白+蓝占 ${basePct}%，紫+金占 ${100 - Number(basePct)}%`;

    const { edges, probability } = res.histogram;
    const peak = Math.max(...probability, 1e-12);
    const bars = probability.map((p, idx) => {
      const lo = edges[idx];
      const hi = edges[idx + 1];
      const mid = (lo + hi) / 2;
      const bar = document.createElement("i");
      bar.style.setProperty("--bar-index", idx);
      bar.style.height = `${p > 0 ? Math.max(1, (100 * p) / peak) : 0}%`;
      if (mid >= res.low && mid <= res.high) bar.className = "core";
      const limit = idx === probability.length - 1 ? hi : hi - 1;
      const odds = p > 0 && p < 0.001 ? "<0.1%" : (p * 100).toFixed(1) + "%";
      const txt = `${num(lo)}–${num(limit)} 金属（${odds}）`;
      bar.title = txt;
      return bar;
    });
    $("hist-bars").replaceChildren(...bars);
    histogramIndex = probability.indexOf(peak);
    selectBin(histogramIndex, false);

    const tickVals = [edges[0], edges[Math.floor(edges.length / 2)], edges[edges.length - 1]];
    $("hist-ticks").replaceChildren(...tickVals.map((v) => {
      const s = document.createElement("span");
      s.textContent = num(v);
      return s;
    }));
    renderSimSubtitle(simulator.setInventory({ poolMode: poolMode(), legendaryLeft: activeLegendaryLeft(), remainingByTier }));
    scheduleSave();
  }

  const plot = $("hist-bars");
  function inspectBin(event) {
    const rect = plot.getBoundingClientRect();
    if (rect.width) selectBin(Math.floor((event.clientX - rect.left) / rect.width * plot.children.length));
  }
  plot.addEventListener("pointerdown", inspectBin);
  plot.addEventListener("pointermove", inspectBin);
  plot.addEventListener("pointerleave", event => {
    if (event.pointerType === "mouse") selectBin(histogramIndex, false);
  });
  plot.addEventListener("focus", () => selectBin(histogramIndex));
  plot.addEventListener("blur", () => selectBin(histogramIndex, false));
  plot.addEventListener("keydown", e => {
    const next = { Home: 0, End: plot.children.length - 1, ArrowRight: histogramIndex + 1,
      ArrowLeft: histogramIndex - 1, ArrowUp: histogramIndex + 1, ArrowDown: histogramIndex - 1 };
    if (!Object.hasOwn(next, e.key)) return;
    e.preventDefault();
    selectBin(next[e.key]);
  });

  function getHomePacks() {
    const field = $("packs");
    const n = field.valueAsNumber;
    return field.validity.valid && Number.isInteger(n) && n >= 1 && n <= 500 ? n : null;
  }

  function showPackError() {
    const field = $("packs");
    const valid = getHomePacks() !== null;
    field.setAttribute("aria-invalid", String(!valid));
    $("packs-error").textContent = valid ? "" : "请填 1～500 的整数，暂按 " + $("packs-slider").value + " 箱计算。";
    return !valid;
  }

  bindRange("packs-slider", value => {
    $("packs").value = value;
    highlightQuickPacks(value);
    showPackError();
  }, updateCalc);
  $("packs").addEventListener("input", e => {
    if (showPackError()) return renderMetalTotal();
    $("packs-slider").value = e.target.value;
    updateCalc();
  });
  $("packs").addEventListener("blur", () => {
    if ($("packs").value === "" && !$("packs").validity.badInput) {
      $("packs").value = $("packs-slider").value;
      showPackError();
      renderMetalTotal();
    }
  });

  document.querySelectorAll("[data-packs]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("packs").value = btn.dataset.packs;
      $("packs-slider").value = btn.dataset.packs;
      updateCalc();
    });
  });

  $("pool-mode").addEventListener("input", updateCalc);
  $("legendary-left").addEventListener("input", e => {
    if (e.target.validity.valid) legendaryLeft = e.target.value === "" ? null : e.target.valueAsNumber;
    updateCalc();
  });
  bindRange("rate-slider", value => { $("rate-display").textContent = value + "%"; }, updateCalc);

  document.querySelectorAll("[data-rate]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("rate-slider").value = btn.dataset.rate;
      updateCalc();
    });
  });

  $("calc-go-heirloom").addEventListener("click", () => {
    switchTab("heirloom");
    window.scrollTo(0, 0);
  });

  // ---------------- Tab 3: Heirloom 500-Pack Pity & Live Simulator ----------------
  function linkedPromoPackCount() {
    if (linkedPreview !== null) return linkedPreview;
    const count = lastPromoTab === "events" ? eventCalculator.getPromoPacks() : $("packs").valueAsNumber;
    return Number.isInteger(count) && count >= 1 && count <= 500 ? count : null;
  }

  function fieldError(key, value) {
    const [id, name] = hlFields[key];
    const el = $("hl-" + id);
    const min = key === "tier" ? 0 : Number(el.getAttribute("min"));
    const max = key === "tier" ? 3 : Number(el.getAttribute("max"));
    return Number.isInteger(value) && value >= min && value <= max ? "" :
      name + "请填 " + num(min) + "～" + num(max) + " 的整数。";
  }

  function computeHeirloomState(h) {
    return calculateHeirloomProgress({
      mode: h.mode, tier: h.tier, level: h.level,
      paidBpSeasons: h.paidBp, paidBpPacksPerSeason: h.paidPer,
      freeBpSeasons: h.freeBp, freeBpPacksPerSeason: h.freePer,
      purchasedPacks: h.bought, extraPacks: h.extra,
      deductedPacks: h.deducted, unopenedPacks: h.unopened,
      directOpened: h.direct, promoPacks: linkedPromoPackCount(),
    });
  }

  // Keep the full count in the input and storage. Expand the range on typed
  // values or restore, never change its scale under a dragging finger.
  function syncDirectSlider(opened) {
    const slider = $("hl-direct-slider");
    slider.max = Math.max(2, Math.ceil(opened / HEIRLOOM_GUARANTEE)) * HEIRLOOM_GUARANTEE;
    slider.value = opened;
  }

  function restoreProgress(saved, interrupted) {
    hlMode = saved.mode === "direct" ? "direct" : "account";
    let corrected = false;
    savedProgress = { ...hlDefaults, mode: hlMode };
    for (const key of Object.keys(hlFields)) {
      if (saved[key] === undefined) continue;
      if (fieldError(key, saved[key])) corrected = true;
      else savedProgress[key] = saved[key];
    }
    try {
      computeHeirloomState({ ...savedProgress, mode: "account" });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      savedProgress.deducted = savedProgress.unopened = 0;
      corrected = true;
    }
    for (const [key, [id]] of Object.entries(hlFields)) $("hl-" + id).value = savedProgress[key];
    $("hl-level-slider").value = savedProgress.level;
    syncDirectSlider(savedProgress.direct);
    $("hl-restore-note").hidden = !corrected && !interrupted;
    $("hl-restore-note").textContent = corrected ?
      "旧记录中有无效数字，相关项已恢复默认值，请重新核对。" :
      "上次输入未完成，已恢复最近一次有效进度。";
  }

  function readProgress() {
    const draft = { ...savedProgress, mode: hlMode };
    let error = "";
    let primary = false;
    for (const [key, [id]] of Object.entries(hlFields)) {
      const field = $("hl-" + id);
      const active = (hlMode === "direct") === (key === "direct");
      const value = field.value === "" ? NaN : Number(field.value);
      const message = active ? fieldError(key, value) : "";
      field.setAttribute("aria-invalid", String(Boolean(message)));
      if (active && !message) draft[key] = value;
      if (!error && message) {
        error = message;
        primary = ["direct", "tier", "level"].includes(key);
        if (key === "paidPer" || key === "freePer") $("hl-pass-settings").open = true;
      }
    }
    let result = null;
    if (!error) {
      try {
        result = computeHeirloomState(draft);
        savedProgress = draft;
      } catch (cause) {
        if (!(cause instanceof RangeError)) throw cause;
        error = cause.message;
        $("hl-deducted").setAttribute("aria-invalid", "true");
        $("hl-unopened").setAttribute("aria-invalid", "true");
      }
    }
    progressError = error;
    $("hl-primary-error").hidden = !primary;
    $("hl-extra-error").hidden = !error || primary;
    $(primary ? "hl-primary-error" : "hl-extra-error").textContent = error;
    return result;
  }

  function updateHeirloom() {
    const account = hlMode === "account";
    $("hl-account-box").hidden = !account;
    $("hl-more").hidden = !account;
    $("hl-more-jump").hidden = !account;
    $("hl-direct-box").hidden = account;
    document.querySelectorAll("[data-hl-mode]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.hlMode === hlMode));
    });
    paintRange($(account ? "hl-level-slider" : "hl-direct-slider"));
    document.querySelectorAll("[data-hl-direct]").forEach(btn => {
      btn.setAttribute("aria-pressed", String(btn.dataset.hlDirect === $("hl-direct").value));
    });
    const res = readProgress();
    latestHeirloom = res;
    syncSimStart();
    scheduleSave();
    $("hl-breakdown").hidden = !account || !res;
    $("hl-progress").hidden = !res;
    $("hl-overflow-note").hidden = Boolean(res);
    $("hl-overflow-note").textContent = progressError;
    $("hl-result-title").textContent = res?.completedGuarantees ?
      "估算已有 " + res.completedGuarantees + " 次保底 · 第 " + (res.completedGuarantees + 1) + " 轮" :
      account ? "本轮进度 · 等级估算" : "本轮进度 · 直接填写";
    $("hl-current").textContent = res ? num(res.current) : "—";
    $("hl-remain").textContent = res ? num(res.remaining) + " 箱" : "待核对";
    $("hl-legend-pct").textContent = $("hl-pct").textContent = res ? res.pct.toFixed(1) + "%" : "—";
    $("hl-after-label").textContent = res?.hitsGuaranteeWithPromo ? "下轮预估" : "再开后";
    $("hl-after-promo").textContent = res?.afterPromo != null ? num(res.afterPromo) + " / 500" : "—";
    $("hl-calculation").textContent = "";
    $("hl-level-note").textContent = "";
    if (!res) return;
    const lvl = res.levelInfo;
    const nextHint = lvl.nextGainIn
      ? " · 再升 " + lvl.nextGainIn + " 级拿下一箱"
      : " · 已达 2,000 级满级上限";
    $("hl-level-note").textContent = "总等级 " + num(lvl.totalLevel) + " 级，累计送 " + num(lvl.packs) + " 箱" + nextHint;
    const totals = res.breakdown;
    $("hl-calculation").hidden = !account;
    $("hl-calculation").textContent = account ? "共 " + num(totals.lifetimePacks) + " − 未开 " +
      num(totals.unopenedPacks) + " − 历史已开 " + num(totals.deductedPacks) + " = " + num(res.rawCycle) + " 箱" :
      "";

    const source = linkedPreview !== null ? "活动预览" : lastPromoTab === "events" ? "活动页" : "首页";
    $("hl-promo-source").textContent = source;
    $("hl-promo-count").textContent = res.promoPacks === null ? "—" : num(res.promoPacks);
    // The striped segment fills only the current round. The preview shows the carry.
    const promoDelta = Math.min(res.promoPacks ?? 0, res.remaining);
    $("hl-bar-current").style.width = res.pct.toFixed(2) + "%";
    $("hl-bar-promo").style.width = (promoDelta / HEIRLOOM_GUARANTEE * 100).toFixed(2) + "%";
    $("hl-promo-tip").textContent = res.promoPacks === null ?
      "请在" + source + "填写 1～500 的普通箱数后再看推进预览。" :
      res.hitsGuaranteeWithPromo ? "若未提前出红，第 " + res.remaining + " 箱到保底，" +
        (res.afterPromo ? "余下 " + res.afterPromo + " 箱计入下一轮。" : "下一轮从 0 箱开始。") :
      "若未提前出红，届时还差 " + num(res.remainingAfterPromo) + " 箱到保底。";
    $("hl-b-level").textContent = num(totals.levelPacks) + " 箱";
    $("hl-b-bp").textContent = num(totals.bpPacks) + " 箱";
    $("hl-b-bought").textContent = num(totals.purchasedPacks) + " 箱";
    $("hl-b-extra").textContent = num(totals.extraPacks) + " 箱";
  }

  document.querySelectorAll("[data-hl-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      hlMode = btn.dataset.hlMode;
      updateHeirloom();
    });
  });

  document.querySelectorAll("[data-hl-direct]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("hl-restore-note").hidden = true;
      $("hl-direct").value = btn.dataset.hlDirect;
      syncDirectSlider(Number(btn.dataset.hlDirect));
      updateHeirloom();
    });
  });

  $("hl-input").addEventListener("input", ({ target }) => {
    $("hl-restore-note").hidden = true;
    if (target.id === "hl-level-slider" || target.id === "hl-direct-slider") {
      $(target.id.replace("-slider", "")).value = target.value;
    } else if (target.id === "hl-direct" && !fieldError("direct", target.valueAsNumber)) {
      syncDirectSlider(target.valueAsNumber);
    } else if (target.id === "hl-level" && !fieldError("level", target.valueAsNumber)) {
      $("hl-level-slider").value = target.value;
    }
    updateHeirloom();
  });

  // Live Pack Simulator UI
  function renderSimSubtitle(snap) {
    if (snap.opened && poolMode() === "inventory" && snap.remainingByTier) {
      $("sim-subtitle").textContent = "模拟剩余 · " + stockLabel(snap.remainingByTier);
    } else if (snap.opened && activeLegendaryLeft() !== null && snap.legendaryLeft !== null) {
      $("sim-subtitle").textContent = accountLabel() + " · 本次模拟还可开出 " + num(snap.legendaryLeft) + " 件新金装";
    } else {
      $("sim-subtitle").textContent = accountLabel();
    }
  }

  function renderSimSnapshot(snap) {
    renderSimSubtitle(snap);
    $("sim-pity").textContent = `${snap.pity500} / 500`;
    $("sim-gold-pity").textContent = `${snap.goldAge} / 30`;
    $("sim-opened").textContent = `${num(snap.opened)} 箱`;
    $("sim-metals").textContent = `+${num(snap.metals)}`;
    $("sim-items").textContent = `${num(snap.newItems)} 件`;
    $("sim-heirlooms").textContent = `${snap.heirlooms} 次`;

    const summary = $("sim-summary");
    const drops = snap.lastPacks.filter(pack => pack.heirloom);
    const total = snap.lastPacks.reduce((sum, pack) => sum + pack.packMetals, 0);
    summary.hidden = snap.lastPacks.length === 0;
    summary.classList.toggle("is-heirloom", drops.length > 0);
    summary.textContent = summary.hidden ? "" : "本批 " + snap.lastPacks.length + " 箱 · +" + num(total) +
      " 金属 · " + (drops.length ? "本轮第 " + drops.map(p => p.index).join("、") + " 箱出红" : "未出红") +
      " · 模拟进度 " + snap.pity500 + " / 500";
    const stage = $("sim-stage");
    if (!snap.lastPacks.length) {
      stage.replaceChildren();
      const p = document.createElement("p");
      p.className = "sim-placeholder";
      p.textContent = "已就绪。点击上方「开 1 箱 / 十连开 / 批量 50 箱」开始模拟。";
      stage.appendChild(p);
      return;
    }

    function shardBonus(pack) {
      const bonus = document.createElement("strong");
      bonus.className = "sim-pill rarity-heirloom";
      bonus.textContent = `额外获得传家宝碎片 ×${pack.shards}`;
      return bonus;
    }

    if (snap.lastPacks.length === 1) {
      const pack = snap.lastPacks[0];
      const wrap = document.createElement("div");
      wrap.className = "sim-single-cards";
      if (pack.heirloom) wrap.appendChild(shardBonus(pack));
      pack.slots.forEach((slot) => {
        const card = document.createElement("div");
        card.className = `sim-card rarity-${slot.rarity}`;
        const tag = document.createElement("span");
        tag.className = "sim-card-type";
        tag.textContent = tierNames[slot.tier] + (slot.isMetal ? "色金属" : "色外观");
        const title = document.createElement("strong");
        title.textContent = slot.isMetal ? "+" + slot.amount : "新解锁";
        card.append(tag, title);
        wrap.appendChild(card);
      });
      stage.replaceChildren(wrap);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "sim-batch-list";
    snap.lastPacks.forEach((pack) => {
      const item = document.createElement("div");
      const hasGold = pack.slots.some((s) => s.rarity === "legendary");
      item.className = "sim-batch-row" + (pack.heirloom ? " is-heirloom" : hasGold ? " is-gold" : "");
      const idx = document.createElement("span");
      idx.className = "sim-pack-no";
      idx.textContent = `#${pack.index}`;
      const pills = document.createElement("div");
      pills.className = "sim-slot-pills";
      if (pack.heirloom) pills.appendChild(shardBonus(pack));
      pack.slots.forEach((slot) => {
        const pill = document.createElement("span");
        pill.className = `sim-pill rarity-${slot.rarity}`;
        pill.title = slot.label;
        pill.setAttribute("aria-label", slot.label);
        pill.textContent = tierNames[slot.tier] + (slot.isMetal ? " +" + slot.amount : "外观");
        pills.appendChild(pill);
      });
      const sum = document.createElement("strong");
      sum.className = "sim-pack-metal";
      sum.textContent = pack.packMetals ? `+${pack.packMetals}` : "全外观";
      item.append(idx, pills, sum);
      grid.appendChild(item);
    });
    stage.replaceChildren(grid);
  }

  function runSim(count) {
    const profile = accountLabel();
    if (simProfile && simProfile !== profile) mixedSim = true;
    simProfile = profile;
    const rate = Math.min(100, Math.max(0, Math.round(Number($("rate-slider").value))));
    const snap = simulator.open(count, { collectionRate: rate, blueFeel, qualityHints, poolMode: poolMode(),
      legendaryLeft: activeLegendaryLeft(), remainingByTier });
    renderSimSnapshot(snap);
  }

  $("sim-open-1").addEventListener("click", () => runSim(1));
  $("sim-open-10").addEventListener("click", () => runSim(10));
  $("sim-open-50").addEventListener("click", () => runSim(50));

  function syncSimStart() {
    const canLink = Boolean(latestHeirloom);
    const button = $("sim-sync-pity");
    button.disabled = !canLink;
    button.textContent = canLink ? "从当前 " + latestHeirloom.current + " 箱开始" : "当前进度待核对";
    button.setAttribute("aria-pressed", String(Boolean(canLink && simLinked && simOrigin === latestHeirloom.current)));
    $("sim-reset").setAttribute("aria-pressed", String(!simLinked));
    $("sim-origin").textContent = "起点 " + simOrigin + " 箱 · " +
      (canLink ? "重选会清空模拟，不改实际进度。" : "请先核对输入的箱数。");
  }

  function restartSim(linked) {
    if (linked && !latestHeirloom) return;
    simLinked = linked;
    simProfile = "";
    mixedSim = false;
    simOrigin = linked ? latestHeirloom.current : 0;
    renderSimSnapshot(simulator.reset(simOrigin));
    syncSimStart();
  }
  $("sim-sync-pity").addEventListener("click", () => restartSim(true));
  $("sim-reset").addEventListener("click", () => restartSim(false));

  // ---------------- Tab 2 Mounting & Cross-Tab Wiring ----------------
  const eventCalculator = window.mountEventCalculator({
    bindRange, paintRange, getHomePacks,
    getQualityHints: () => qualityHints,
    getRemainingByTier: () => remainingByTier,
    getInventoryError: () => stockError("ev-"),
    inventoryLabel: () => stockLabel(remainingByTier),
    onAccountChange(rate, blue, mode, stock) {
      $("pool-mode").value = mode;
      if (stock !== undefined) legendaryLeft = stock;
      $("legendary-left").value = legendaryLeft ?? "";
      $("rate-slider").value = rate;
      blueFeel = blue;
      syncDropControls();
      calcDirty = true;
      scheduleSave();
    },
    onGoHeirloom(preview) {
      linkedPreview = preview;
      switchTab("heirloom");
      window.scrollTo(0, 0);
    },
    getPityCurrent() {
      return latestHeirloom?.current ?? null;
    },
    onSummaryUpdate(summary) {
      latestEventSummary = summary;
      scheduleSave();
    },
  });

  // The forecast keeps its last valid values during editing. Do not send
  // that stale forecast to the event page or clipboard after invalid input.
  function invalidForecastField() {
    return getHomePacks() === null ? $("packs") :
      poolMode() === "throughEpic" && !$("legendary-left").validity.valid ? $("legendary-left") :
      poolMode() === "inventory" && stockFields.find(field => field.id.startsWith("stock-") && !validStock(field));
  }

  function checkForecastInputs() {
    showPackError();
    const invalid = invalidForecastField();
    if (!invalid) return true;
    invalid.focus?.({ preventScroll: true });
    invalid.scrollIntoView?.({ block: "center" });
    invalid.reportValidity?.();
    return false;
  }

  // ---------------- Report preview ----------------
  const reportDialog = $("report-dialog");
  const reportModes = document.querySelectorAll("[data-report]");
  let reportText = "";
  let reportRevision = 0;
  const disclaimer = "玩家自制工具，仅供参考。开箱看运气，不保证收益或省钱，请以游戏内为准。";

  function reportLines(scope) {
    const all = scope === "all";
    const lines = ["【ApexLootLab 算账战报】"];
    if (scope === "sim") {
      const sim = simulator.snapshot();
      if (!sim.opened) throw new RangeError("本轮还没有模拟记录。");
      lines.push("【模拟开箱 · 非实际掉落】", mixedSim ? "模拟中途调整过奖池。" : simProfile,
        "起点 " + simOrigin + " 箱，模拟开 " + num(sim.opened) + " 箱，当前模拟进度 " + sim.pity500 + " / 500。",
        "获得 " + num(sim.metals) + " 金属、" + num(sim.newItems) + " 件新外观，出碎片 " + sim.heirlooms + " 次。");
      return [...lines, disclaimer];
    }
    if (all || activeTab === "calc") {
      if (invalidForecastField()) throw new RangeError("请先检查首页的普通箱数和奖池设置。");
      if (calcDirty) updateCalc();
      const est = latestEstimate;
      lines.push("【普通箱】" + accountLabel(),
        "开 " + est.packs + " 个普通箱，预计中位数 " + num(est.median) + " 金属，常见 " +
        num(est.low) + "～" + num(est.high) + "。");
      const preview = includeOwnedMetals && metalPreview();
      if (preview) lines.push("已有 " + num(preview.owned) + " 金属，预计合计 " + num(preview.total) + " 金属。");
    }
    if (all || activeTab === "events") {
      if (activeTab !== "events") {
        eventCalculator.sync(Number($("rate-slider").value), blueFeel, latestEstimate, poolMode(), legendaryLeft);
      }
      const ev = latestEventSummary;
      if (!ev) throw new RangeError("请先检查活动页的参数，再生成含活动预算的战报。");
      lines.push("【活动】" + ev.modeLabel + (ev.order ? " · " + ev.order : ""));
      if (ev.done) lines.push("本次目标已完成，无需再买包。");
      else {
        const cost = ev.packPrice ? num(ev.packPrice) + " 金币" : "已持有";
        lines.push("直冲还差 " + num(ev.directGap) + " 金币，预计补款 " + ev.directCash + "。");
        if (ev.estimate && !all) lines.push(accountLabel());
        lines.push("先开 " + ev.packCount + " 个普通箱（" + cost + " · " + ev.sourceLabel + "）",
          ev.coinDelta + (ev.cashDelta ? "，" + ev.cashDelta : "") + "。");
        if (ev.valueLine && (all || !ev.estimate)) lines.push(ev.valueLine + "。");
        if (ev.planLine) lines.push("全收集对比　" + (all ? ev.planLine.replace(/。$/, "") : ev.planLine.split("。")[0]) + "。");
      }
    }
    if (all || activeTab === "heirloom") {
      const hl = latestHeirloom;
      if (!hl) throw new RangeError("请先检查传家宝进度。" + progressError);
      lines.push("【传家宝保底】" + (hl.mode === "direct" ? "直接填写" : "按等级估算"));
      if (hl.mode === "account") lines.push($("hl-calculation").textContent);
      if (hl.completedGuarantees) lines.push((hl.mode === "direct" ? "已开 " + num(hl.rawCycle) + " 箱，" : "") +
        $("hl-result-title").textContent + "（按每 500 箱一轮、未提前出红估算）。");
      lines.push("本轮已垫 " + hl.current + " / 500，距保底还差 " + hl.remaining + " 箱。");
      if (!all && hl.promoPacks !== null) lines.push($("hl-promo-source").textContent +
        " · 再开 " + hl.promoPacks + " 箱，" + $("hl-promo-tip").textContent);
    }
    return [...lines, disclaimer];
  }

  function displayReport(scope) {
    reportRevision++;
    if (activeTab === "events") eventCalculator.flushPending();
    reportModes.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.report === scope)));
    $("report-status").textContent = "";
    const preview = activeTab === "events" && eventCalculator.getPreviewCount();
    const note = preview ? "当前只在预览 " + preview + " 箱，战报使用已选的 " + eventCalculator.getPromoPacks() + " 箱。" :
      scope === "all" ? "首页和活动按各自的箱数列出，不含模拟记录。" : "";
    $("report-note").hidden = !note;
    $("report-note").textContent = note;
    try {
      reportText = reportLines(scope).join("\n");
      $("report-body").textContent = reportText;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      reportText = "";
      $("report-body").textContent = error.message;
    }
    $("report-body").scrollTop = 0;
    $("report-copy").disabled = $("report-share").disabled = !reportText;
    $("report-share").hidden = !bridge.canShare();
  }

  function dismissReport() {
    reportRevision++;
    reportDialog.hidden = true;
    if (reportDialog.open) reportDialog.close();
    reportText = "";
    $("report-body").textContent = $("report-note").textContent = $("report-status").textContent = "";
  }

  $("share-report").addEventListener("click", () => {
    flushSlides();
    if (activeTab === "calc" && !checkForecastInputs()) return;
    reportModes.forEach(b => {
      if (b.dataset.report === "sim") b.hidden = activeTab !== "heirloom" || !simulator.snapshot().opened;
    });
    displayReport("page");
    reportDialog.hidden = false;
    if (typeof reportDialog.showModal === "function") reportDialog.showModal();
    else $("report-close").focus?.();
  });
  reportModes.forEach(b => b.addEventListener("click", () => displayReport(b.dataset.report)));
  $("report-close").addEventListener("click", dismissReport);
  reportDialog.addEventListener("cancel", dismissReport);
  reportDialog.addEventListener("click", event => {
    if (event.target !== reportDialog) return;
    const r = reportDialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dismissReport();
  });

  async function sendReport(copy) {
    if (!reportText) return;
    const revision = reportRevision;
    $("report-copy").disabled = $("report-share").disabled = true;
    const ok = copy ? await bridge.copyText(reportText, reportDialog) : await bridge.shareSummary(reportText);
    if (revision !== reportRevision) return;
    $("report-copy").disabled = $("report-share").disabled = false;
    $("report-status").textContent = copy ? ok ? "已复制战报" : "未能自动复制，请长按正文复制。" :
      ok ? "" : "未完成分享，可选择复制文字。";
  }

  $("report-copy").addEventListener("click", () => sendReport(true));
  $("report-share").addEventListener("click", () => sendReport(false));

  // ---------------- Restore Saved State (Heybox / Browser) ----------------
  function applySavedState(saved) {
    if (!saved || typeof saved !== "object") return;
    flushSlides(false);
    restoring = true;
    try {
      if (Number.isFinite(saved.packs) && saved.packs >= 1 && saved.packs <= 500) {
        $("packs").value = saved.packs;
        $("packs-slider").value = saved.packs;
      }
      if (Number.isFinite(saved.rate) && saved.rate >= 0 && saved.rate <= 100) {
        $("rate-slider").value = saved.rate;
      }
      if (["estimate", "inventory", "none", "blue", "whiteBlue", "throughEpic", "full"].includes(saved.poolMode)) {
        $("pool-mode").value = saved.poolMode;
      }
      remainingByTier = tierNames.map((_, i) => {
        const k = Array.isArray(saved.remainingByTier) ? saved.remainingByTier[i] : null;
        return Number.isInteger(k) && k >= 0 && k <= 1000000 ? k : null;
      });
      syncStockFields();
      legendaryLeft = Number.isInteger(saved.legendaryLeft) && saved.legendaryLeft >= 0 &&
        saved.legendaryLeft <= 1000000 ? saved.legendaryLeft : null;
      $("legendary-left").value = legendaryLeft ?? "";
      blueFeel = typeof saved.blueFeel === "string" && Object.hasOwn(hintLabels, saved.blueFeel) ? saved.blueFeel : "auto";
      qualityHints = Object.fromEntries(["common", "epic", "legendary"].map(key => {
        const v = saved.qualityHints?.[key];
        return [key, typeof v === "string" && Object.hasOwn(hintLabels, v) ? v : "auto"];
      }));
      syncDropControls();
      goalAmount = Number.isInteger(saved.goalAmount) && saved.goalAmount >= 1 &&
        saved.goalAmount <= 10000000 ? saved.goalAmount : null;
      $("goal-amount").value = goalAmount ?? "";
      includeOwnedMetals = false;
      restoreProgress(saved.hl || {}, saved.hlInterrupted);
      if (saved.ev) {
        eventCalculator.importConfig(saved.ev);
      }
    } finally {
      restoring = false;
    }
    updateCalc();
    updateHeirloom();
    if (activeTab === "events" || saved.ev) eventCalculator.sync(Number($("rate-slider").value), blueFeel, latestEstimate, poolMode(), legendaryLeft);
  }

  // Initial render + async Heybox SDK handshake
  updateCalc();
  updateHeirloom();
  if (location.hash === "#events") switchTab("events");
  else if (location.hash === "#heirloom") switchTab("heirloom");

  if (bridge) {
    const defaults = JSON.parse(JSON.stringify(currentSettings()));
    let switched = false;
    function loadingSettings(loading) {
      settingsReady = !loading;
      $("settings-status").hidden = !loading;
      $("app-content").hidden = loading;
      $("share-report").disabled = loading;
    }
    function restoreAccount(state) {
      try {
        if (!switched) {
          if (state) applySavedState(state);
          return;
        }
        // A new or older account may have no saved inventory. Start missing
        // fields from the neutral defaults, including the simulated rewards.
        const saved = state || {};
        applySavedState({ ...defaults, ...saved,
          hl: { ...defaults.hl, ...saved.hl },
          ev: { ...defaults.ev, ...saved.ev, followsHome: saved.ev?.followsHome, tiers: saved.ev?.tiers,
            numbers: { ...defaults.ev.numbers, ...saved.ev?.numbers } },
        });
        restartSim(false);
      } finally {
        loadingSettings(false);
      }
    }
    if (bridge.isHeyboxEnv()) loadingSettings(true);
    bridge.init(restoreAccount, () => {
      switched = true;
      dismissReport();
      flushSlides(false);
      if (saveTimer !== null) commitSettings();
      latestEventSummary = null;
      linkedPreview = null;
      loadingSettings(true);
    }, currentSettings).then(async () => {
      if (switched) return;
      const saved = await bridge.loadState();
      if (!switched) restoreAccount(saved);
    });
  }
})();
