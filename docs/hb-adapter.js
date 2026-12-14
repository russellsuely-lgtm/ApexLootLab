(function (global) {
  "use strict";

  const STORAGE_SUFFIX = "apexlootlab:v2";
  let accountKey = "local";
  let accountRevision = 0;
  let toastTimer = null;
  let browserSettings = null;

  function getSdk() {
    return global.hbSDK || null;
  }

  function isHeyboxEnv() {
    return Boolean(getSdk()) || /heybox|xiaoheihe/i.test(navigator.userAgent || "");
  }

  function applyViewportVars(info) {
    if (!info || typeof info !== "object") return;
    const root = document.documentElement;
    const safeTop = Number(info.statusBarHeight || info.safeArea?.top || 0);
    const windowWidth = Number(info.windowWidth || global.innerWidth || 0);
    const capsule = info.menuButton || info.capsuleRect || info.capsule;
    let capsuleRight = 0;
    if (capsule && windowWidth > 0 && Number.isFinite(capsule.left)) {
      capsuleRight = Math.max(0, Math.ceil(windowWidth - capsule.left + 8));
    } else if (isHeyboxEnv()) {
      capsuleRight = 96; // Conservative fallback clearance for native top-right capsule
    }
    const windowHeight = Number(info.windowHeight || global.innerHeight || 0);
    const safeBottom = info.safeArea && windowHeight > 0 && Number.isFinite(info.safeArea.bottom)
      ? Math.max(0, Math.ceil(windowHeight - info.safeArea.bottom))
      : 0;

    // A rotation can explicitly remove an inset. Do not retain portrait
    // padding when the client reports zero in landscape.
    if (info.statusBarHeight != null || info.safeArea?.top != null) {
      root.style.setProperty("--hb-safe-top", `${Math.max(0, safeTop)}px`);
    }
    if (capsule && Number.isFinite(capsule.bottom)) {
      root.style.setProperty("--hb-capsule-height", `${Math.max(0, capsule.bottom - safeTop)}px`);
    }
    if (capsuleRight > 0) root.style.setProperty("--hb-capsule-right", `${capsuleRight}px`);
    if (Number.isFinite(info.safeArea?.bottom)) root.style.setProperty("--hb-safe-bottom", `${safeBottom}px`);
  }

  // This adapter runs on the static site. The workshop has its own account
  // store and consent control, so it never mounts this browser-only setting.
  function browserStore(snapshot) {
    const key = storageKey();
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.id = "browser-remember";
    toggle.autocomplete = "off";
    const label = document.createElement("label");
    label.className = "ev-check";
    label.append(toggle, "在此浏览器记住设置");
    const note = document.createElement("p");
    note.setAttribute("role", "status");
    note.id = "browser-storage-note";
    toggle.setAttribute("aria-describedby", note.id);
    document.querySelector("footer").prepend(label, note);

    const hint = "开启后保存余额、进度和偏好。取消勾选会清除保存的设置。";
    let enabled = false;
    let storage;
    function status(checked, message = hint) {
      enabled = toggle.checked = checked;
      if (note.textContent !== message) note.textContent = message;
    }
    function load() {
      try {
        storage = global.localStorage;
        const raw = storage.getItem(key);
        status(raw !== null);
        if (raw === null) return null;
        const data = JSON.parse(raw);
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
        return data;
      } catch {
        if (enabled) {
          enabled = false;
          note.textContent = "保存的设置无法读取，已暂停写入。取消勾选可清除旧记录。";
        } else {
          toggle.disabled = true;
          status(false, "浏览器存储不可用，本次仅临时计算。");
        }
        return null;
      }
    }
    function save(settings, explicit = false) {
      if (!explicit && !enabled) return false;
      try {
        // A delayed autosave must not recreate a record cleared in another tab.
        if (!explicit && storage.getItem(key) === null) {
          status(false);
          return false;
        }
        storage.setItem(key, JSON.stringify({ ...settings, updatedAt: Date.now() }));
        status(true);
        return true;
      } catch {
        status(enabled, "未能保存最新设置，请检查浏览器存储权限或空间。");
        return false;
      }
    }
    toggle.addEventListener("change", () => {
      if (toggle.checked) return save(snapshot(), true);
      try {
        storage.removeItem(key);
        status(false, "已清除保存的设置。当前输入可继续使用，刷新后恢复默认。");
      } catch {
        toggle.checked = true;
        note.textContent = "清除失败，请重试或在浏览器中清除此网站的数据。";
      }
    });
    global.addEventListener("storage", event => {
      if (event.storageArea === storage && (event.key === key || event.key === null) && event.newValue === null) {
        status(false);
      }
    });
    return { load, save };
  }

  async function init(onAccountSwitch, beforeAccountSwitch, snapshot) {
    const sdk = getSdk();
    const root = document.documentElement;
    if (isHeyboxEnv()) {
      root.classList.add("is-heybox");
      root.style.setProperty("--hb-capsule-right", "96px");
    }
    if (!sdk) {
      browserSettings = browserStore(snapshot);
      return { inHeybox: isHeyboxEnv(), accountKey };
    }

    try {
      await sdk.viewport?.setNavigationBarStyle?.({
        style: "dark",
        textStyle: "light",
        backgroundColor: "#12151b",
      });
    } catch (_) {
      try {
        await sdk.viewport?.setNavigationBarStyle?.("dark");
      } catch (__) { /* ignore signature mismatch in browser mock */ }
    }

    try {
      const winInfo = await sdk.viewport?.getWindowInfo?.();
      applyViewportVars(winInfo);
    } catch (_) { /* fallback CSS vars remain active */ }

    try {
      sdk.on?.("viewport_change", (info) => applyViewportVars(info));
    } catch (_) { /* optional */ }

    try {
      const authState = await sdk.auth?.getAccountState?.();
      if (authState?.accountKey) accountKey = String(authState.accountKey);
    } catch (_) { /* anonymous or undeclared auth */ }

    try {
      sdk.on?.("heybox_app_login_change", async (nextState) => {
        const nextKey = nextState?.accountKey ? String(nextState.accountKey) : "guest";
        if (nextKey !== accountKey) {
          // The pending form belongs to the old key. Finish capturing it
          // before reading from the next account's storage.
          beforeAccountSwitch?.();
          const revision = ++accountRevision;
          accountKey = nextKey;
          if (typeof onAccountSwitch === "function") {
            const state = await loadState();
            // The player can switch again while a native read is pending.
            if (revision === accountRevision) onAccountSwitch(state);
          }
        }
      });
    } catch (_) { /* optional */ }

    return { inHeybox: true, accountKey };
  }

  function storageKey() {
    return `${accountKey}:${STORAGE_SUFFIX}`;
  }

  async function loadState() {
    if (browserSettings) return browserSettings.load();
    const key = storageKey();
    const sdk = getSdk();
    if (sdk?.storage?.getStorage) {
      try {
        const res = await sdk.storage.getStorage({ key });
        const raw = res && typeof res === "object" && "data" in res ? res.data : res;
        if (!raw) return null;
        return typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch (_) { /* fallback to localStorage */ }
    }
    try {
      const raw = global.localStorage?.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  // Strictly await storage completion before confirming success (per Heybox audit guideline)
  async function saveState(patch, { notify = false } = {}) {
    if (browserSettings) return browserSettings.save(patch);
    const key = storageKey();
    const prev = (await loadState()) || {};
    const next = { ...prev, ...patch, updatedAt: Date.now() };
    const serialized = JSON.stringify(next);
    const sdk = getSdk();
    let saved = false;

    if (sdk?.storage?.setStorage) {
      try {
        await sdk.storage.setStorage({ key, data: serialized });
        saved = true;
      } catch (_) { /* fallback */ }
    }
    if (!saved) {
      try {
        global.localStorage.setItem(key, serialized);
        saved = true;
      } catch (_) {
        saved = false;
      }
    }

    if (notify) {
      toast(saved ? "配置已保存" : "当前环境暂无法写入本地缓存");
    }
    return saved;
  }

  function toast(message) {
    const sdk = getSdk();
    if (sdk?.ui?.showToast) {
      try {
        sdk.ui.showToast({ title: message, message, duration: 1800 });
        return;
      } catch (_) { /* fallback to DOM toast */ }
    }
    let el = document.getElementById("hb-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "hb-toast";
      el.className = "hb-toast";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("visible"), 2000);
  }

  async function copyText(text, container = document.body) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) { /* fallback */ }
    }
    const area = document.createElement("textarea");
    const previous = document.activeElement;
    area.value = text;
    area.readOnly = true;
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.opacity = "0";
    container.appendChild(area);
    try {
      area.select();
      return Boolean(document.execCommand("copy"));
    } catch (_) {
      return false;
    } finally {
      area.remove();
      previous?.focus?.({ preventScroll: true });
    }
  }

  function canShare() {
    return typeof getSdk()?.share?.showShareMenu === "function";
  }

  async function shareSummary(summaryText) {
    if (!canShare()) return false;
    try {
      await getSdk().share.showShareMenu({ title: "ApexLootLab · 算账战报", content: summaryText });
      return true;
    } catch (_) {
      return false;
    }
  }

  global.HeyboxBridge = {
    isHeyboxEnv,
    init,
    loadState,
    saveState,
    toast,
    copyText,
    canShare,
    shareSummary,
  };
})(window);
