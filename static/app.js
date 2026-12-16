(function () {
  "use strict";

  const SESSION_KEY = "ntust_smart_lunch_session_v1";
  const DAILY_BUDGET_REF = 150;
  const PAGE_SIZE = 24;

  const CROWD_META = {
    smooth: { label: "順暢", badge: "🟢 順暢", cls: "traffic-green", penalty: 0 },
    moderate: { label: "略微排隊", badge: "🟡 略微排隊", cls: "traffic-yellow", penalty: 3 },
    crowded: { label: "大排長龍", badge: "🔴 大排長龍", cls: "traffic-red", penalty: 6 }
  };

  const STATUS_META = {
    open: { label: "營業中", badge: "🟢 營業中", cls: "traffic-green" },
    early_close: { label: "提早休息", badge: "🟡 提早休息", cls: "traffic-yellow" },
    closed: { label: "休息中", badge: "⚫ 休息中", cls: "traffic-gray" }
  };

  const ORDER_STEPS = [
    { key: "received", label: "已送出訂單" },
    { key: "preparing", label: "餐點製作中" },
    { key: "ready", label: "可取餐" },
    { key: "picked_up", label: "已取餐" }
  ];

  const ORDER_STATUS_META = {
    received: { label: "已接單排隊中", badge: "📝 已接單排隊中", stepIndex: 0 },
    preparing: { label: "餐點製作中", badge: "🍳 餐點製作中", stepIndex: 1 },
    ready: { label: "可取餐", badge: "🔔 可取餐囉", stepIndex: 2 },
    picked_up: { label: "已取餐完成", badge: "✅ 已取餐", stepIndex: 3 }
  };

  const WHEEL_COLORS = [
    "#1E40AF",
    "#F97316",
    "#2563EB",
    "#EA580C",
    "#0D9488",
    "#D97706",
    "#4338CA",
    "#DC2626"
  ];

  // ==================== 工具函式 ====================
  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    if (!container) return;
    const el = document.createElement("div");
    el.className = `toast ${type === "success" ? "toast-success" : type === "warning" ? "toast-warning" : ""}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(payload.error || `請求失敗 (${res.status})`);
    }
    return payload;
  }

  // ==================== 狀態與工作階段管理 ====================
  let state = {
    dayMode: "weekday",
    stores: [],
    dishes: [],
    reviews: {},
    orderQueue: [],
    studentProfile: {
      favoriteStoreIds: [],
      todayOrders: [],
      weeklyHistory: []
    }
  };

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveSession(newSession) {
    session = newSession;
    if (newSession) {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(newSession));
    } else {
      sessionStorage.removeItem(SESSION_KEY);
    }
  }

  let session = loadSession();

  const syncChannel = typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("ntust_smart_lunch_sync")
    : null;

  function notifyOtherTabs() {
    if (syncChannel) {
      syncChannel.postMessage({ type: "refresh", ts: Date.now() });
    }
  }

  function applyServerState(serverState, detectProgressChanges = false) {
    if (!serverState) return;
    const prevStatuses = ui.lastOrderStatuses || {};
    state = {
      dayMode: serverState.dayMode || "weekday",
      stores: serverState.stores || [],
      dishes: serverState.dishes || [],
      reviews: serverState.reviews || {},
      orderQueue: serverState.orderQueue || [],
      studentProfile: serverState.studentProfile || state.studentProfile || {
        favoriteStoreIds: [],
        todayOrders: [],
        weeklyHistory: []
      }
    };

    if (session?.role === "student" && serverState.studentProfile) {
      const nextMap = {};
      (serverState.studentProfile.todayOrders || []).forEach((o) => {
        if (!o.id) return;
        const status = o.status || (o.completed ? "ready" : "received");
        nextMap[o.id] = status;
        if (detectProgressChanges && prevStatuses[o.id] && prevStatuses[o.id] !== status) {
          if (status === "preparing") {
            showToast(`🍳【${o.storeName} - ${o.dishName}】店家已開始製作！`, "info");
          } else if (status === "ready") {
            showToast(`🔔【${o.storeName} - ${o.dishName}】已完成製作，可以取餐囉！`, "success");
          }
        }
      });
      ui.lastOrderStatuses = nextMap;
    } else if (!session) {
      ui.lastOrderStatuses = {};
    }
  }

  async function fetchAndRenderState(detectProgressChanges = false) {
    const qs = session?.role === "student" && session.studentId
      ? `?student_id=${encodeURIComponent(session.studentId)}`
      : "";
    const data = await apiRequest(`/api/state${qs}`);
    applyServerState(data, detectProgressChanges);
    renderViewRouter();
  }

  // 學生端 UI 暫存狀態
  const ui = {
    activeTab: "finder",
    cafeteria: "all",
    category: "全部",
    search: "",
    budget: 300,
    openOnly: false,
    lowCrowdOnly: false,
    vegOnly: false,
    halalOnly: false,
    sort: "recommended",
    page: 1,
    wheelPoolIds: [],
    wheelSliceIds: [],
    wheelRotation: 0,
    isSpinning: false,
    wheelWinnerId: null,
    reportCafeFilter: "all",
    vendorMenuSearch: "",
    reviewModalStoreId: null,
    selectedStars: 5,
    lastOrderStatuses: {},
    confirmOrderDishId: null,
    isSubmittingOrder: false,
    openStoresExpanded: true,
    showClosedStoresInPanel: true
  };

  function getStudentProfile() {
    return state.studentProfile || {
      favoriteStoreIds: [],
      todayOrders: [],
      weeklyHistory: []
    };
  }

  function getStoreById(storeId) {
    return state.stores.find((s) => s.id === storeId);
  }

  function isStoreEffectivelyOpen(store) {
    if (!store) return false;
    if (store.status !== "open") return false;
    if (state.dayMode === "holiday") {
      return Boolean(store.holidayOpen);
    }
    return true;
  }

  function getStoreStatusBadge(store) {
    if (state.dayMode === "holiday" && store.status === "open" && !store.holidayOpen) {
      return { label: "假日未開", badge: "⚫ 假日未開", cls: "traffic-gray" };
    }
    if (state.dayMode === "holiday" && store.status === "open" && store.holidayOpen) {
      return { label: "假日營業中", badge: "🟢 假日營業中", cls: "traffic-green" };
    }
    return STATUS_META[store.status] || STATUS_META.closed;
  }

  function calcWaitMinutes(store) {
    const penalty = CROWD_META[store.crowd]?.penalty ?? 0;
    return store.basePrepMinutes + store.activeOrders * 2 + penalty;
  }

  function getStoreRatingStats(storeId) {
    const list = state.reviews[storeId] || [];
    if (list.length === 0) return { avg: 0, count: 0 };
    const sum = list.reduce((acc, r) => acc + Number(r.stars || 0), 0);
    return { avg: (sum / list.length).toFixed(1), count: list.length };
  }

  function getMealPeriodLabel(now = new Date()) {
    const mins = now.getHours() * 60 + now.getMinutes();
    if (mins < 10 * 60 + 30) return "早餐時段";
    if (mins < 14 * 60 + 30) return "午餐時段";
    if (mins < 17 * 60) return "下午時段";
    if (mins < 20 * 60 + 30) return "晚餐時段";
    return "宵夜／非正餐時段";
  }

  function parseHmMinutes(hm) {
    const [h, m] = hm.split(":").map(Number);
    return h * 60 + m;
  }

  function getStoreScheduleInfo(store, now = new Date()) {
    const note = String(store?.hoursNote || "");
    const mins = now.getHours() * 60 + now.getMinutes();
    const rangeMatch = note.match(/(\d{1,2}:\d{2})\s*[–\-~]\s*(\d{1,2}:\d{2})/);

    if (rangeMatch) {
      const start = parseHmMinutes(rangeMatch[1]);
      const end = parseHmMinutes(rangeMatch[2]);
      return {
        rangeText: `${rangeMatch[1]}–${rangeMatch[2]}`,
        inSchedule: mins >= start && mins <= end
      };
    }

    if (note.includes("午晚餐")) {
      const inLunch = mins >= 11 * 60 && mins <= 14 * 60 + 30;
      const inDinner = mins >= 17 * 60 && mins <= 20 * 60;
      return {
        rangeText: "午晚餐 11:00–14:30 / 17:00–20:00",
        inSchedule: inLunch || inDinner
      };
    }

    return {
      rangeText: note || "依店家公告",
      inSchedule: true
    };
  }

  // ==================== 登入 / 登出與角色隔離 ====================
  function renderLoginCredentialsHelper() {
    const demoSelect = document.getElementById("vendor-demo-select");
    const grid = document.getElementById("credentials-table-container");
    if (!demoSelect || !grid) return;

    const currentVal = demoSelect.value || "opass";
    demoSelect.innerHTML = state.stores
      .map(
        (s) =>
          `<option value="${s.id}" ${s.id === currentVal ? "selected" : ""}>${escapeHtml(s.displayName)}（${s.account}）</option>`
      )
      .join("");

    grid.innerHTML = state.stores
      .map(
        (s) => `
      <div class="cred-item">
        <strong>${escapeHtml(s.displayName)}</strong><br />
        帳號：<code>${escapeHtml(s.account)}</code> ／ 密碼：<code>${escapeHtml(s.password)}</code>
      </div>`
      )
      .join("");
  }

  function renderViewRouter() {
    const loginView = document.getElementById("login-view");
    const studentView = document.getElementById("student-view");
    const vendorView = document.getElementById("vendor-view");

    loginView.classList.add("hidden");
    studentView.classList.add("hidden");
    vendorView.classList.add("hidden");

    if (!session) {
      loginView.classList.remove("hidden");
      renderLoginCredentialsHelper();
      return;
    }

    if (session.role === "student" && session.studentId) {
      studentView.classList.remove("hidden");
      renderStudentPortal();
      return;
    }

    if (session.role === "vendor" && session.storeId) {
      const store = getStoreById(session.storeId);
      if (!store) {
        saveSession(null);
        loginView.classList.remove("hidden");
        renderLoginCredentialsHelper();
        return;
      }
      vendorView.classList.remove("hidden");
      renderVendorPortal();
      return;
    }

    saveSession(null);
    loginView.classList.remove("hidden");
    renderLoginCredentialsHelper();
  }

  function bindAuthEvents() {
    const studentInput = document.getElementById("student-id-input");
    const studentErr = document.getElementById("student-login-error");
    const vendorAccInput = document.getElementById("vendor-account-input");
    const vendorPwdInput = document.getElementById("vendor-password-input");
    const vendorSelect = document.getElementById("vendor-demo-select");
    const vendorErr = document.getElementById("vendor-login-error");

    document.getElementById("fill-student-demo-btn").addEventListener("click", () => {
      studentInput.value = "B11404129";
      studentErr.textContent = "";
    });

    document.getElementById("student-login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const rawId = studentInput.value.trim().toUpperCase();
      try {
        const res = await apiRequest("/api/auth/student", {
          method: "POST",
          body: JSON.stringify({ studentId: rawId })
        });
        studentErr.textContent = "";
        applyServerState(res.state);
        saveSession({ role: "student", studentId: res.studentId });
        ui.activeTab = "finder";
        renderViewRouter();
        showToast(`歡迎 ${res.studentId} 登入台科大智能午餐導航員！`, "success");
      } catch (err) {
        studentErr.textContent = err.message;
      }
    });

    document.getElementById("fill-vendor-demo-btn").addEventListener("click", () => {
      const selected = getStoreById(vendorSelect.value) || state.stores[0];
      if (!selected) return;
      vendorAccInput.value = selected.account;
      vendorPwdInput.value = selected.password;
      vendorErr.textContent = "";
    });

    document.getElementById("vendor-login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const acc = vendorAccInput.value.trim();
      const pwd = vendorPwdInput.value.trim();
      try {
        const res = await apiRequest("/api/auth/vendor", {
          method: "POST",
          body: JSON.stringify({ account: acc, password: pwd })
        });
        vendorErr.textContent = "";
        applyServerState(res.state);
        saveSession({ role: "vendor", storeId: res.store.id });
        renderViewRouter();
        showToast(`已登入【${res.store.displayName}】管理後台`, "success");
      } catch (err) {
        vendorErr.textContent = err.message;
      }
    });

    document.getElementById("student-logout-btn").addEventListener("click", () => {
      ui.lastOrderStatuses = {};
      saveSession(null);
      renderViewRouter();
      showToast("已登出學生端帳號");
    });

    document.getElementById("vendor-logout-btn").addEventListener("click", () => {
      saveSession(null);
      renderViewRouter();
      showToast("已登出店家管理後台");
    });

    document.getElementById("reset-demo-data-btn").addEventListener("click", async () => {
      try {
        ui.lastOrderStatuses = {};
        const res = await apiRequest("/api/reset", { method: "POST" });
        applyServerState(res.state);
        renderLoginCredentialsHelper();
        notifyOtherTabs();
        showToast("已重置 SQLite 資料庫所有店家狀態、庫存與點餐數據", "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });
  }

  // ==================== 學生端：篩選與渲染 ====================
  function getFilteredDishes() {
    const kw = ui.search.trim().toLowerCase();
    const list = state.dishes.filter((dish) => {
      const store = getStoreById(dish.storeId);
      if (!store) return false;
      if (ui.cafeteria !== "all" && store.cafeteria !== ui.cafeteria) return false;
      if (ui.category !== "全部" && dish.category !== ui.category) return false;
      if (dish.price > ui.budget) return false;
      if (ui.openOnly && !isStoreEffectivelyOpen(store)) return false;
      if (ui.lowCrowdOnly && store.crowd !== "smooth") return false;
      if (ui.vegOnly && !dish.vegetarian) return false;
      if (ui.halalOnly && !dish.muslimFriendly) return false;
      if (kw) {
        const hay = `${store.displayName} ${dish.name} ${dish.category} ${dish.note}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      const sa = getStoreById(a.storeId);
      const sb = getStoreById(b.storeId);
      if (ui.sort === "price-asc") return a.price - b.price;
      if (ui.sort === "price-desc") return b.price - a.price;
      if (ui.sort === "protein-desc") return b.protein - a.protein;
      if (ui.sort === "wait-asc") return calcWaitMinutes(sa) - calcWaitMinutes(sb);
      const scoreA = (isStoreEffectivelyOpen(sa) && !a.soldOut ? 0 : 100) + calcWaitMinutes(sa);
      const scoreB = (isStoreEffectivelyOpen(sb) && !b.soldOut ? 0 : 100) + calcWaitMinutes(sb);
      return scoreA - scoreB;
    });

    return list;
  }

  function renderCafeteriaOverview() {
    const configs = [
      { key: "第一學餐", openEl: "cafe1-open-count", badgeEl: "cafe1-crowd-badge", noteEl: "cafe1-holiday-note" },
      { key: "第三學餐", openEl: "cafe3-open-count", badgeEl: "cafe3-crowd-badge", noteEl: "cafe3-holiday-note" }
    ];

    configs.forEach((cfg) => {
      const storesInCafe = state.stores.filter((s) => s.cafeteria === cfg.key);
      const openStores = storesInCafe.filter((s) => isStoreEffectivelyOpen(s));
      const holidayCount = storesInCafe.filter((s) => s.status === "open" && s.holidayOpen).length;

      document.getElementById(cfg.openEl).textContent = `營業中 ${openStores.length} / ${storesInCafe.length} 間`;

      const badge = document.getElementById(cfg.badgeEl);
      if (openStores.length === 0) {
        badge.textContent = "⚫ 休息中";
        badge.className = "traffic-badge traffic-gray";
      } else {
        const score = openStores.reduce((sum, s) => {
          return sum + (s.crowd === "crowded" ? 3 : s.crowd === "moderate" ? 2 : 1);
        }, 0) / openStores.length;
        if (score <= 1.55) {
          badge.textContent = "🟢 順暢";
          badge.className = "traffic-badge traffic-green";
        } else if (score <= 2.3) {
          badge.textContent = "🟡 適中";
          badge.className = "traffic-badge traffic-yellow";
        } else {
          badge.textContent = "🔴 爆滿";
          badge.className = "traffic-badge traffic-red";
        }
      }

      const noteEl = document.getElementById(cfg.noteEl);
      if (state.dayMode === "holiday") {
        noteEl.textContent = `✨ 假日模式：${holidayCount} 間店家手動開啟營業`;
      } else {
        noteEl.textContent = `假日有開店家預告：${holidayCount} 間`;
      }
    });
  }

  function renderOpenStoresPanel() {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const periodLabel = getMealPeriodLabel(now);
    const openStoresAll = state.stores.filter((s) => isStoreEffectivelyOpen(s));

    const periodBadge = document.getElementById("current-period-badge");
    const totalBadge = document.getElementById("open-stores-total-badge");
    const bodyEl = document.getElementById("open-stores-body");
    const collapseBtn = document.getElementById("toggle-open-stores-collapse");
    if (!periodBadge || !totalBadge || !bodyEl || !collapseBtn) return;

    periodBadge.textContent = `現在 ${hhmm}（${periodLabel}）`;
    totalBadge.textContent = `營業中 ${openStoresAll.length} / ${state.stores.length} 間`;

    collapseBtn.textContent = ui.openStoresExpanded ? "收合" : "展開";
    bodyEl.classList.toggle("hidden", !ui.openStoresExpanded);
    if (!ui.openStoresExpanded) return;

    const cafes = ["第一學餐", "第三學餐"];
    bodyEl.innerHTML = cafes
      .map((cafeName) => {
        const storesInCafe = state.stores.filter((s) => s.cafeteria === cafeName);
        const openCount = storesInCafe.filter((s) => isStoreEffectivelyOpen(s)).length;
        const visibleStores = storesInCafe.filter((s) => ui.showClosedStoresInPanel || isStoreEffectivelyOpen(s));

        const chipsHtml = visibleStores.length === 0
          ? `<span class="muted-text">此學餐目前沒有顯示中的營業店家</span>`
          : visibleStores
              .map((store) => {
                const openNow = isStoreEffectivelyOpen(store);
                const statusInfo = getStoreStatusBadge(store);
                const schedule = getStoreScheduleInfo(store, now);
                const waitMin = calcWaitMinutes(store);

                let chipCls = "is-closed";
                let icon = "⚫";
                if (openNow) {
                  chipCls = schedule.inSchedule ? "is-open" : "is-open is-offhours";
                  icon = "🟢";
                } else if (store.status === "early_close") {
                  chipCls = "is-early-close";
                  icon = "🟡";
                }

                const metaText = openNow
                  ? `約${waitMin}分 · ${schedule.rangeText}`
                  : `${statusInfo.label} · ${schedule.rangeText}`;

                return `
                  <button
                    type="button"
                    class="store-status-chip ${chipCls}"
                    data-action="jump-store"
                    data-store-name="${escapeHtml(store.name)}"
                    title="${escapeHtml(store.hoursNote || "")}（點擊篩選本店菜單）"
                  >
                    <span>${icon}</span>
                    <strong>${escapeHtml(store.name)}</strong>
                    <span class="store-chip-meta">${escapeHtml(metaText)}</span>
                    ${openNow && !schedule.inSchedule ? '<span class="store-chip-tag">非表定時段</span>' : ""}
                  </button>`;
              })
              .join("");

        return `
          <div class="open-stores-col">
            <div class="open-stores-col-head">
              <span>🏛️ ${escapeHtml(cafeName)}</span>
              <span class="muted-text">營業中 ${openCount} / ${storesInCafe.length} 間</span>
            </div>
            <div class="open-stores-chips">${chipsHtml}</div>
          </div>`;
      })
      .join("");
  }

  function renderLiveAlerts() {
    const banner = document.getElementById("live-alerts-banner");
    const alerts = [];

    state.stores.forEach((s) => {
      if (s.status === "early_close") {
        alerts.push(`⚠️ ${s.displayName} 目前提早休息中，請改選其他攤位。`);
      }
    });

    state.dishes.forEach((d) => {
      if (d.soldOut) {
        const s = getStoreById(d.storeId);
        if (s) {
          alerts.push(`⚠️ ${s.displayName} - ${d.name} 今日已售完`);
        }
      }
    });

    if (alerts.length === 0) {
      banner.classList.add("hidden");
      banner.innerHTML = "";
      return;
    }

    banner.classList.remove("hidden");
    banner.innerHTML = alerts
      .slice(0, 6)
      .map((msg) => `<div class="alert-item">${escapeHtml(msg)}</div>`)
      .join("");
  }

  function renderTodayTracker() {
    const profile = getStudentProfile();
    const todayOrders = profile.todayOrders || [];
    const totalSpend = todayOrders.reduce((s, o) => s + o.price, 0);
    const totalKcal = todayOrders.reduce((s, o) => s + o.kcal, 0);
    const totalProtein = todayOrders.reduce((s, o) => s + o.protein, 0);

    document.getElementById("today-order-count-badge").textContent = `${todayOrders.length} 份`;
    document.getElementById("today-spend").textContent = `$${totalSpend}`;
    document.getElementById("today-kcal").textContent = `${totalKcal} kcal`;
    document.getElementById("today-protein").textContent = `${totalProtein} g`;

    const pct = Math.min(100, Math.round((totalSpend / DAILY_BUDGET_REF) * 100));
    const fill = document.getElementById("today-budget-fill");
    fill.style.width = `${pct}%`;
    fill.classList.toggle("over-budget", totalSpend > DAILY_BUDGET_REF);

    const remain = DAILY_BUDGET_REF - totalSpend;
    document.getElementById("today-budget-label").textContent =
      remain >= 0
        ? `今日預算參考 $${DAILY_BUDGET_REF}（剩餘 $${remain}）`
        : `已超出今日預算參考 $${Math.abs(remain)}`;

    const normalizedOrders = todayOrders.map((o) => ({
      ...o,
      status: o.status || (o.completed ? "ready" : "received")
    }));
    const inProgressOrders = normalizedOrders
      .filter((o) => o.status !== "picked_up")
      .slice()
      .reverse();
    const pickedUpOrders = normalizedOrders.filter((o) => o.status === "picked_up");

    const pill = document.getElementById("student-progress-pill");
    const pillText = document.getElementById("student-progress-pill-text");
    if (pill && pillText) {
      if (inProgressOrders.length > 0) {
        const readyCount = inProgressOrders.filter((o) => o.status === "ready").length;
        pill.classList.remove("hidden");
        pill.classList.toggle("is-ready", readyCount > 0);
        pillText.textContent = readyCount > 0
          ? `可取餐 (${readyCount})`
          : `餐點進度 (${inProgressOrders.length})`;
      } else {
        pill.classList.add("hidden");
        pill.classList.remove("is-ready");
      }
    }

    const progressEl = document.getElementById("today-orders-progress");
    if (progressEl) {
      if (todayOrders.length === 0) {
        progressEl.innerHTML = `<div class="order-progress-empty">尚未線上點餐，點擊下方任一餐點的「🛒 模擬線上點餐 (+1)」即可在此即時追蹤製作與取餐進度！</div>`;
      } else if (inProgressOrders.length === 0) {
        progressEl.innerHTML = `<div class="order-progress-empty">✅ 今日線上點餐已全數取餐完成！</div>`;
      } else {
        const statusPriority = { ready: 0, preparing: 1, received: 2 };
        const sortedActive = [...inProgressOrders].sort(
          (a, b) => (statusPriority[a.status] ?? 9) - (statusPriority[b.status] ?? 9)
        );
        progressEl.innerHTML = sortedActive
          .map((o) => {
            const meta = ORDER_STATUS_META[o.status] || ORDER_STATUS_META.received;
            const currentIdx = meta.stepIndex;
            const statusTime = o.statusTime || o.time;

            let footerText = "";
            let actionHtml = "";
            if (o.status === "received") {
              const ahead = Number(o.queueAhead || 0);
              const wait = Number(o.estimatedWaitMinutes || 0);
              footerText = `前方還有 <strong>${ahead} 單</strong> ｜ 預估約 <strong>${wait} 分鐘</strong> 後可取餐`;
            } else if (o.status === "preparing") {
              const wait = Number(o.estimatedWaitMinutes || 1);
              footerText = `店家於 ${escapeHtml(statusTime)} 開始製作 ｜ 預估約 <strong>${wait} 分鐘</strong> 後可取餐`;
            } else if (o.status === "ready") {
              footerText = `已於 ${escapeHtml(statusTime)} 備妥，請至「<strong>${escapeHtml(o.storeName)}</strong>」取餐`;
              if (o.id) {
                actionHtml = `<button type="button" class="btn btn-pickup btn-sm" data-action="pickup-order" data-order-id="${escapeHtml(o.id)}">🎉 我已取餐</button>`;
              }
            }

            const stepperHtml = ORDER_STEPS.map((step, idx) => {
              const stepCls = idx < currentIdx ? "is-done" : idx === currentIdx ? "is-current" : "";
              const icon = idx < currentIdx ? "✓" : String(idx + 1);
              return `
                <div class="order-step ${stepCls}">
                  <span class="order-step-dot">${icon}</span>
                  <span class="order-step-label">${escapeHtml(step.label)}</span>
                </div>`;
            }).join("");

            return `
            <div class="order-progress-card status-${escapeHtml(o.status)}">
              <div class="order-progress-card-top">
                <div>
                  <div class="order-progress-dish">${escapeHtml(o.storeName)} - ${escapeHtml(o.dishName)}</div>
                  <div class="order-progress-meta">校內價 $${o.price} ｜ ${escapeHtml(o.time)} 下單</div>
                </div>
                <span class="order-status-badge is-${escapeHtml(o.status)}">${meta.badge}</span>
              </div>
              <div class="order-stepper" aria-label="餐點製作進度">${stepperHtml}</div>
              <div class="order-progress-footer">
                <span>${footerText}</span>
                ${actionHtml}
              </div>
            </div>`;
          })
          .join("");
      }
    }

    const chips = document.getElementById("today-orders-chips");
    chips.innerHTML = pickedUpOrders
      .slice(-6)
      .map(
        (o) =>
          `<span class="today-order-chip">✅ ${escapeHtml(o.storeName)} - ${escapeHtml(o.dishName)} ($${o.price} · 已於 ${escapeHtml(o.statusTime || o.time)} 取餐)</span>`
      )
      .join("");
  }

  function renderCategoryChips() {
    const container = document.getElementById("filter-category-chips");
    const categories = ["全部"];
    state.dishes.forEach((d) => {
      if (!categories.includes(d.category)) categories.push(d.category);
    });

    container.innerHTML = categories
      .map(
        (cat) => `
      <button type="button" class="filter-chip ${ui.category === cat ? "active" : ""}" data-category="${escapeHtml(cat)}">
        ${escapeHtml(cat)}
      </button>`
      )
      .join("");
  }

  function renderFinderList() {
    const profile = getStudentProfile();
    const filtered = getFilteredDishes();
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (ui.page > totalPages) ui.page = totalPages;

    document.getElementById("results-count").textContent = total;
    document.getElementById("filtered-wheel-count").textContent = total;

    document.getElementById("results-store-note").textContent = "";

    const grid = document.getElementById("meals-grid");
    if (total === 0) {
      grid.innerHTML = `
        <div class="card" style="padding:28px; text-align:center; grid-column: 1 / -1;">
          <p style="font-size:1.05rem; font-weight:700; margin:0 0 6px;">找不到符合目前條件的餐點</p>
          <p class="muted-text">試著調高預算上限、切換平日/假日模式，或清除部分條件。</p>
        </div>`;
      document.getElementById("meals-pagination").innerHTML = "";
      return;
    }

    const start = (ui.page - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    grid.innerHTML = pageItems
      .map((dish) => {
        const store = getStoreById(dish.storeId);
        const isFav = profile.favoriteStoreIds.includes(store.id);
        const openNow = isStoreEffectivelyOpen(store);
        const statusInfo = getStoreStatusBadge(store);
        const crowdInfo = CROWD_META[store.crowd] || CROWD_META.smooth;
        const waitMin = calcWaitMinutes(store);
        const schedule = getStoreScheduleInfo(store);
        const rating = getStoreRatingStats(store.id);
        const disabled = !openNow || dish.soldOut;

        return `
        <article class="meal-card ${disabled ? "is-unavailable" : ""}">
          <div class="meal-card-head">
            <h3 class="meal-title">${escapeHtml(store.displayName)} - ${escapeHtml(dish.name)}</h3>
            <button
              type="button"
              class="fav-heart-btn ${isFav ? "is-fav" : ""}"
              data-action="toggle-fav"
              data-store-id="${store.id}"
              title="收藏／取消收藏此店家"
            >
              ${isFav ? "❤️ 已收藏" : "🤍 收藏店家"}
            </button>
          </div>

          <div class="meal-badges-row">
            <span class="traffic-badge ${statusInfo.cls}">${statusInfo.badge}</span>
            <span class="tag-badge tag-category">${escapeHtml(dish.category)}</span>
            ${dish.soldOut ? '<span class="tag-badge tag-soldout">🔴 今日售完</span>' : ""}
            ${dish.vegetarian ? '<span class="tag-badge tag-veg">🌿 素食/可素</span>' : ""}
            ${dish.muslimFriendly ? '<span class="tag-badge tag-halal">☪️ 清真友善</span>' : ""}
            ${state.dayMode === "holiday" && store.holidayOpen ? '<span class="tag-badge tag-holiday">✨ 假日特開</span>' : ""}
          </div>

          <div class="meal-metrics-row">
            <span class="meal-price">$${dish.price} <small style="font-size:0.72rem;color:#64748b;font-weight:600;">校內價</small></span>
            <span class="meal-nutrition">🔥 ${dish.kcal} kcal ｜ 💪 蛋白質 ${dish.protein}g</span>
          </div>

          <div class="meal-flow-box">
            <div>📦 線上點餐：<strong>${store.activeOrders} 單製作中</strong></div>
            <div>👥 現場排隊：<strong class="${crowdInfo.cls}" style="padding:1px 6px;border-radius:6px;">${crowdInfo.label}</strong></div>
            <div class="meal-wait-estimate">
              ⏱️ ${openNow ? `預計約 ${waitMin} 分鐘後可取餐` : "目前非營業時段，暫停取餐"}
              <div style="margin-top:3px;font-size:0.76rem;color:${openNow && !schedule.inSchedule ? "#b45309" : "#64748b"};font-weight:600;">
                🕒 營業時段：${escapeHtml(schedule.rangeText)}${openNow && !schedule.inSchedule ? "（目前非表定時段）" : ""}
              </div>
            </div>
          </div>

          ${dish.note ? `<div class="meal-note">💡 ${escapeHtml(dish.note)}</div>` : ""}

          <div class="meal-actions-row">
            <button
              type="button"
              class="btn btn-accent btn-sm"
              data-action="order"
              data-dish-id="${dish.id}"
              ${disabled ? "disabled" : ""}
            >
              ${dish.soldOut ? "今日已售完" : !openNow ? "休息中暫停點餐" : "🛒 模擬線上點餐 (+1)"}
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              data-action="open-reviews"
              data-store-id="${store.id}"
              data-dish-name="${escapeHtml(dish.name)}"
            >
              ⭐ ${rating.count > 0 ? `${rating.avg} (${rating.count})` : "評價 (0)"}
            </button>
          </div>
        </article>`;
      })
      .join("");

    const pagEl = document.getElementById("meals-pagination");
    if (totalPages <= 1) {
      pagEl.innerHTML = "";
    } else {
      pagEl.innerHTML = `
        <button type="button" class="btn btn-ghost btn-sm" data-page="${ui.page - 1}" ${ui.page <= 1 ? "disabled" : ""}>上一頁</button>
        <span class="muted-text">第 ${ui.page} / ${totalPages} 頁（每頁 ${PAGE_SIZE} 項）</span>
        <button type="button" class="btn btn-ghost btn-sm" data-page="${ui.page + 1}" ${ui.page >= totalPages ? "disabled" : ""}>下一頁</button>
      `;
    }
  }

  // ==================== 線上點餐與收藏邏輯 ====================
  function openOrderConfirmModal(dishId) {
    if (!session || session.role !== "student") return;
    const dish = state.dishes.find((d) => d.id === dishId);
    if (!dish) return;
    const store = getStoreById(dish.storeId);
    if (!store) return;

    if (!isStoreEffectivelyOpen(store) || dish.soldOut) {
      showToast("該餐點目前休息中或已售完，無法點餐！", "warning");
      return;
    }

    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const schedule = getStoreScheduleInfo(store, now);
    const statusInfo = getStoreStatusBadge(store);
    const crowdInfo = CROWD_META[store.crowd] || CROWD_META.smooth;
    const waitMin = calcWaitMinutes(store);
    const profile = getStudentProfile();
    const todaySpend = (profile.todayOrders || []).reduce((s, o) => s + o.price, 0);

    ui.confirmOrderDishId = dish.id;
    ui.isSubmittingOrder = false;

    const bodyEl = document.getElementById("order-confirm-body");
    bodyEl.innerHTML = `
      <div class="confirm-store-line">
        <strong>🏪 ${escapeHtml(store.displayName)}</strong>
        <span>
          <span class="traffic-badge ${statusInfo.cls}" style="padding:2px 8px;font-size:0.74rem;">${statusInfo.badge}</span>
          <span class="traffic-badge ${crowdInfo.cls}" style="padding:2px 8px;font-size:0.74rem;">${crowdInfo.badge}</span>
        </span>
      </div>
      <h4 class="confirm-dish-title">${escapeHtml(dish.name)}</h4>
      <div class="meal-badges-row">
        <span class="tag-badge tag-category">${escapeHtml(dish.category)}</span>
        ${dish.vegetarian ? '<span class="tag-badge tag-veg">🌿 素食/可素</span>' : ""}
        ${dish.muslimFriendly ? '<span class="tag-badge tag-halal">☪️ 清真友善</span>' : ""}
      </div>
      <div class="confirm-meta-grid">
        <div>💰 價格：<strong class="text-orange">$${dish.price}</strong>（校內價）</div>
        <div>⏱️ 預估等待：<strong>約 ${waitMin} 分鐘</strong></div>
        <div>🔥 熱量營養：<strong>${dish.kcal} kcal · ${dish.protein}g 蛋白</strong></div>
        <div>📦 製作佇列：<strong>${store.activeOrders} 單製作中</strong></div>
      </div>
    `;

    const warnings = [];
    if (!schedule.inSchedule) {
      warnings.push(`⏰ 目前時間（${hhmm}）非本店表定時段（${schedule.rangeText}），送出前請確認現場有營業。`);
    }
    if (todaySpend + dish.price > DAILY_BUDGET_REF) {
      warnings.push(`💰 預算提醒：點完此餐後今日累計花費為 $${todaySpend + dish.price}，將超出每日參考預算 $${DAILY_BUDGET_REF}。`);
    }

    const warnEl = document.getElementById("order-confirm-warnings");
    if (warnings.length > 0) {
      warnEl.classList.remove("hidden");
      warnEl.innerHTML = warnings.map((w) => `<div class="confirm-warning-item">${escapeHtml(w)}</div>`).join("");
    } else {
      warnEl.classList.add("hidden");
      warnEl.innerHTML = "";
    }

    const submitBtn = document.getElementById("submit-order-confirm-btn");
    submitBtn.disabled = false;
    submitBtn.textContent = "✅ 確認送出訂單";
    document.getElementById("order-confirm-modal").classList.remove("hidden");
  }

  function closeOrderConfirmModal() {
    ui.confirmOrderDishId = null;
    ui.isSubmittingOrder = false;
    document.getElementById("order-confirm-modal").classList.add("hidden");
  }

  async function confirmAndSubmitOrder() {
    if (!session || session.role !== "student" || !ui.confirmOrderDishId || ui.isSubmittingOrder) return;
    const dishId = ui.confirmOrderDishId;
    const dish = state.dishes.find((d) => d.id === dishId);
    if (!dish) {
      closeOrderConfirmModal();
      return;
    }

    const submitBtn = document.getElementById("submit-order-confirm-btn");
    ui.isSubmittingOrder = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "送出中...";

    try {
      const res = await apiRequest("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          studentId: session.studentId,
          dishId
        })
      });
      closeOrderConfirmModal();
      applyServerState(res.state);
      renderStudentPortal();
      notifyOtherTabs();
      showToast(
        `點餐成功！${res.storeName} - ${dish.name}（已送出訂單，約 ${res.waitMinutes} 分鐘可取餐）`,
        "success"
      );
    } catch (err) {
      ui.isSubmittingOrder = false;
      submitBtn.disabled = false;
      submitBtn.textContent = "✅ 確認送出訂單";
      showToast(err.message, "warning");
    }
  }

  function placeOnlineOrder(dishId) {
    openOrderConfirmModal(dishId);
  }

  async function confirmPickupOrder(orderId) {
    if (!session || session.role !== "student" || !orderId) return;
    try {
      const res = await apiRequest(`/api/orders/${encodeURIComponent(orderId)}/pickup`, {
        method: "POST",
        body: JSON.stringify({ studentId: session.studentId })
      });
      applyServerState(res.state);
      renderStudentPortal();
      notifyOtherTabs();
      showToast(`已確認取餐：${res.order.dishName}，祝用餐愉快！`, "success");
    } catch (err) {
      showToast(err.message, "warning");
    }
  }

  async function toggleFavoriteStore(storeId) {
    if (!session || session.role !== "student") return;
    try {
      const res = await apiRequest("/api/favorites/toggle", {
        method: "POST",
        body: JSON.stringify({
          studentId: session.studentId,
          storeId
        })
      });
      applyServerState(res.state);
      renderStudentPortal();
      if (res.isFavorite) {
        showToast(`已收藏店家「${res.storeName}」❤️`, "success");
      } else {
        showToast(`已將「${res.storeName}」從我的最愛移除`);
      }
    } catch (err) {
      showToast(err.message, "warning");
    }
  }

  // ==================== 選擇障礙轉盤 ====================
  function syncWheelFromFiltered(showFeedback = false) {
    const filtered = getFilteredDishes().filter((dish) => {
      const store = getStoreById(dish.storeId);
      return store && isStoreEffectivelyOpen(store) && !dish.soldOut;
    });
    const fallbackPool = filtered.length > 0 ? filtered : getFilteredDishes();
    ui.wheelPoolIds = fallbackPool.map((d) => d.id);
    sampleWheelSlices();

    if (showFeedback) {
      showToast(`已將符合條件的 ${ui.wheelPoolIds.length} 項餐點同步至轉盤！`, "success");
    }
  }

  function sampleWheelSlices() {
    const pool = [...ui.wheelPoolIds];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    ui.wheelSliceIds = pool.slice(0, 12);
    ui.wheelWinnerId = null;
    document.getElementById("wheel-result-box").classList.add("hidden");
    renderWheelView();
  }

  function drawWheelCanvas() {
    const canvas = document.getElementById("wheel-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const radius = cx - 8;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const items = ui.wheelSliceIds
      .map((id) => state.dishes.find((d) => d.id === id))
      .filter(Boolean);

    if (items.length === 0) {
      ctx.fillStyle = "#e2e8f0";
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#475569";
      ctx.font = "bold 16px 'Noto Sans TC', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("目前無符合條件的候選餐點", cx, cy);
      return;
    }

    const sliceAngle = (Math.PI * 2) / items.length;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ui.wheelRotation);

    items.forEach((dish, i) => {
      const startAngle = i * sliceAngle;
      const endAngle = startAngle + sliceAngle;

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, radius, startAngle, endAngle);
      ctx.closePath();
      ctx.fillStyle = WHEEL_COLORS[i % WHEEL_COLORS.length];
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();

      ctx.save();
      ctx.rotate(startAngle + sliceAngle / 2);
      ctx.textAlign = "right";
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 12px 'Noto Sans TC', sans-serif";
      const label = dish.name.length > 9 ? `${dish.name.slice(0, 8)}…` : dish.name;
      ctx.fillText(`${label} $${dish.price}`, radius - 16, 4);
      ctx.restore();
    });

    ctx.restore();
  }

  function renderWheelView() {
    if (ui.wheelPoolIds.length === 0) {
      const available = getFilteredDishes().filter((d) => {
        const s = getStoreById(d.storeId);
        return s && isStoreEffectivelyOpen(s) && !d.soldOut;
      });
      ui.wheelPoolIds = available.map((d) => d.id);
      ui.wheelSliceIds = ui.wheelPoolIds.slice(0, 12);
    }

    const items = ui.wheelSliceIds
      .map((id) => state.dishes.find((d) => d.id === id))
      .filter(Boolean);

    document.getElementById("wheel-slice-count").textContent = items.length;
    document.getElementById("wheel-pool-total").textContent = ui.wheelPoolIds.length;
    document.getElementById("wheel-source-desc").textContent =
      `條件池共有 ${ui.wheelPoolIds.length} 項可選餐點，轉盤目前載入 ${items.length} 項候選。`;

    document.getElementById("spin-wheel-btn").disabled = items.length === 0 || ui.isSpinning;

    const listEl = document.getElementById("wheel-candidates-list");
    if (items.length === 0) {
      listEl.innerHTML = `<li class="muted-text">請回到「智慧找餐」放寬篩選條件後再同步至轉盤。</li>`;
    } else {
      listEl.innerHTML = items
        .map((dish, idx) => {
          const store = getStoreById(dish.storeId);
          return `
          <li class="candidate-item">
            <div>
              <strong>${idx + 1}. ${escapeHtml(dish.name)}</strong>
              <div class="muted-text">${escapeHtml(store.displayName)}</div>
            </div>
            <strong class="text-orange">$${dish.price}</strong>
          </li>`;
        })
        .join("");
    }

    drawWheelCanvas();
    renderWheelWinnerBox();
  }

  function renderWheelWinnerBox() {
    const box = document.getElementById("wheel-result-box");
    if (!ui.wheelWinnerId) {
      box.classList.add("hidden");
      return;
    }
    const dish = state.dishes.find((d) => d.id === ui.wheelWinnerId);
    if (!dish) {
      box.classList.add("hidden");
      return;
    }
    const store = getStoreById(dish.storeId);
    const openNow = isStoreEffectivelyOpen(store);
    const waitMin = calcWaitMinutes(store);
    const disabled = !openNow || dish.soldOut;

    box.classList.remove("hidden");
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
        <div>
          <div style="font-size:0.82rem;font-weight:800;color:var(--orange-600);">🎉 今天午餐就是它了！</div>
          <h3 style="margin:4px 0;color:var(--blue-900);">${escapeHtml(store.displayName)} - ${escapeHtml(dish.name)}</h3>
          <p class="muted-text">校內價 <strong>$${dish.price}</strong> ｜ 🔥 ${dish.kcal} kcal ｜ 💪 蛋白質 ${dish.protein}g ｜ ⏱️ 約 ${waitMin} 分鐘可取餐</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-ghost btn-sm" id="wheel-spin-again-btn">🔄 再轉一次</button>
          <button type="button" class="btn btn-accent btn-sm" id="wheel-order-winner-btn" ${disabled ? "disabled" : ""}>
            ${disabled ? "目前無法點餐" : "🛒 立即模擬線上點餐 (+1)"}
          </button>
        </div>
      </div>
    `;

    document.getElementById("wheel-spin-again-btn").addEventListener("click", spinWheel);
    const orderBtn = document.getElementById("wheel-order-winner-btn");
    if (orderBtn && !disabled) {
      orderBtn.addEventListener("click", () => placeOnlineOrder(dish.id));
    }
  }

  function spinWheel() {
    const items = ui.wheelSliceIds
      .map((id) => state.dishes.find((d) => d.id === id))
      .filter(Boolean);
    if (items.length === 0 || ui.isSpinning) return;

    ui.isSpinning = true;
    ui.wheelWinnerId = null;
    document.getElementById("wheel-result-box").classList.add("hidden");
    document.getElementById("spin-wheel-btn").disabled = true;

    const extraTurns = (5 + Math.random() * 3) * Math.PI * 2;
    const startRot = ui.wheelRotation;
    const targetRot = startRot + extraTurns;
    const duration = 3400;
    const startTime = performance.now();

    function easeOutCubic(t) {
      return 1 - Math.pow(1 - t, 3);
    }

    function frame(now) {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / duration);
      ui.wheelRotation = startRot + (targetRot - startRot) * easeOutCubic(t);
      drawWheelCanvas();

      if (t < 1) {
        requestAnimationFrame(frame);
      } else {
        ui.isSpinning = false;
        ui.wheelRotation = ui.wheelRotation % (Math.PI * 2);
        const sliceAngle = (Math.PI * 2) / items.length;
        const pointerAngle = (-Math.PI / 2 - ui.wheelRotation + Math.PI * 10) % (Math.PI * 2);
        const winnerIndex = Math.floor(pointerAngle / sliceAngle) % items.length;
        ui.wheelWinnerId = items[winnerIndex].id;
        renderWheelView();
        showToast(`轉盤結果：${items[winnerIndex].name}！`, "success");
      }
    }

    requestAnimationFrame(frame);
  }

  // ==================== 我的最愛（店家收藏） ====================
  function renderFavoritesView() {
    const profile = getStudentProfile();
    const favIds = profile.favoriteStoreIds || [];
    document.getElementById("fav-count-pill").textContent = favIds.length;
    document.getElementById("fav-summary-badge").textContent = `已收藏 ${favIds.length} 間店家`;

    const grid = document.getElementById("favorites-stores-grid");
    if (favIds.length === 0) {
      grid.innerHTML = `
        <div class="card" style="padding:28px;text-align:center;grid-column:1 / -1;">
          <p style="font-size:1.05rem;font-weight:700;margin:0 0 6px;">還沒有收藏任何店家</p>
          <p class="muted-text">在「🔍 智慧找餐」點擊任一卡片右上角的「🤍 收藏店家」，即可在此快速追蹤愛店！</p>
        </div>`;
      return;
    }

    grid.innerHTML = favIds
      .map((storeId) => {
        const store = getStoreById(storeId);
        if (!store) return "";
        const openNow = isStoreEffectivelyOpen(store);
        const statusInfo = getStoreStatusBadge(store);
        const crowdInfo = CROWD_META[store.crowd] || CROWD_META.smooth;
        const waitMin = calcWaitMinutes(store);
        const rating = getStoreRatingStats(store.id);
        const storeDishes = state.dishes.filter((d) => d.storeId === store.id && !d.soldOut).slice(0, 3);

        return `
        <article class="card fav-store-card">
          <div class="fav-store-top">
            <div>
              <h3 style="margin:0 0 4px;color:var(--blue-900);">${escapeHtml(store.displayName)}</h3>
              <p class="muted-text">${escapeHtml(store.hoursNote)}</p>
            </div>
            <button type="button" class="fav-heart-btn is-fav" data-action="toggle-fav" data-store-id="${store.id}">
              ❤️ 取消收藏
            </button>
          </div>

          <div class="meal-badges-row">
            <span class="traffic-badge ${statusInfo.cls}">${statusInfo.badge}</span>
            <span class="traffic-badge ${crowdInfo.cls}">${crowdInfo.badge}</span>
            <span class="tag-badge">📦 ${store.activeOrders} 單製作中</span>
            <span class="tag-badge">⭐ ${rating.count > 0 ? `${rating.avg} (${rating.count})` : "尚無評價"}</span>
          </div>

          <div class="muted-text" style="font-weight:700;color:var(--blue-800);">
            ⏱️ ${openNow ? `預計約 ${waitMin} 分鐘可取餐` : "目前非營業時段"} ｜ 本週已售 ${store.weeklySales} 份
          </div>

          <div class="fav-store-dishes">
            <strong style="font-size:0.84rem;">推薦餐點快速點餐：</strong>
            ${
              storeDishes.length === 0
                ? `<span class="muted-text">目前尚無可點選品項</span>`
                : storeDishes
                    .map(
                      (dish) => `
                  <div class="fav-dish-row">
                    <span>${escapeHtml(dish.name)} <strong>($${dish.price})</strong></span>
                    <button
                      type="button"
                      class="btn btn-accent btn-sm"
                      data-action="order"
                      data-dish-id="${dish.id}"
                      ${!openNow ? "disabled" : ""}
                    >
                      +1 點餐
                    </button>
                  </div>`
                    )
                    .join("")
            }
          </div>

          <div style="display:flex;gap:8px;margin-top:auto;">
            <button type="button" class="btn btn-outline btn-sm" style="flex:1;" data-action="jump-store" data-store-name="${escapeHtml(store.name)}">
              🔍 看本店全部菜單
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="open-reviews" data-store-id="${store.id}" data-dish-name="店家總評">
              💬 評價
            </button>
          </div>
        </article>`;
      })
      .join("");
  }

  // ==================== 我的週報表（個人統計 + 店家銷量排行） ====================
  function renderWeeklyReport() {
    const profile = getStudentProfile();
    const history = profile.weeklyHistory || [];
    const todayOrders = profile.todayOrders || [];

    const totalOrders = history.length;
    const totalSpend = history.reduce((s, o) => s + o.price, 0);
    const totalKcal = history.reduce((s, o) => s + o.kcal, 0);
    const totalProtein = history.reduce((s, o) => s + o.protein, 0);

    document.getElementById("report-total-spend").textContent = `$${totalSpend}`;
    document.getElementById("report-avg-spend").textContent = `平均每餐 $${totalOrders ? Math.round(totalSpend / totalOrders) : 0}`;
    document.getElementById("report-total-orders").textContent = `${totalOrders} 份`;
    document.getElementById("report-today-orders").textContent = `含今日線上點餐 ${todayOrders.length} 份`;
    document.getElementById("report-total-kcal").textContent = `${totalKcal.toLocaleString()} kcal`;
    document.getElementById("report-avg-kcal").textContent = `平均每餐 ${totalOrders ? Math.round(totalKcal / totalOrders) : 0} kcal`;
    document.getElementById("report-total-protein").textContent = `${totalProtein} g`;
    document.getElementById("report-avg-protein").textContent = `平均每餐 ${totalOrders ? Math.round(totalProtein / totalOrders) : 0} g`;

    const days = ["週一", "週二", "週三", "週四", "今日", "週六", "週日"];
    const daySums = days.map((day) => {
      const spend = history.filter((h) => h.day === day).reduce((s, h) => s + h.price, 0);
      return { day, spend };
    });
    const maxSpend = Math.max(120, ...daySums.map((d) => d.spend));

    document.getElementById("weekly-daily-chart").innerHTML = daySums
      .map((item) => {
        const pct = Math.round((item.spend / maxSpend) * 100);
        return `
        <div class="daily-bar-col">
          <span class="daily-bar-val">${item.spend > 0 ? `$${item.spend}` : ""}</span>
          <div class="daily-bar-fill" style="height:${Math.max(4, pct)}%"></div>
          <span class="daily-bar-day">${item.day}</span>
        </div>`;
      })
      .join("");

    const recentEl = document.getElementById("recent-orders-list");
    recentEl.innerHTML = [...history]
      .reverse()
      .slice(0, 10)
      .map(
        (h) => `
        <div class="order-log-item">
          <div>
            <strong>${escapeHtml(h.storeName)} - ${escapeHtml(h.dishName)}</strong>
            <div class="muted-text">${escapeHtml(h.day)} ｜ 🔥 ${h.kcal} kcal · 💪 ${h.protein}g</div>
          </div>
          <strong class="text-orange">$${h.price}</strong>
        </div>`
      )
      .join("");

    const filteredStores = state.stores
      .filter((s) => ui.reportCafeFilter === "all" || s.cafeteria === ui.reportCafeFilter)
      .sort((a, b) => b.weeklySales - a.weeklySales);

    const maxSales = Math.max(1, ...filteredStores.map((s) => s.weeklySales));
    document.getElementById("vendor-sales-leaderboard").innerHTML = filteredStores
      .map((s, idx) => {
        const pct = Math.round((s.weeklySales / maxSales) * 100);
        const statusInfo = getStoreStatusBadge(s);
        return `
        <div class="leaderboard-row">
          <div class="leaderboard-top">
            <span>#${idx + 1} ${escapeHtml(s.displayName)} <small class="traffic-badge ${statusInfo.cls}" style="padding:1px 6px;font-size:0.7rem;">${statusInfo.label}</small></span>
            <span class="text-blue">累計賣出 ${s.weeklySales} 份</span>
          </div>
          <div class="leaderboard-bar-track">
            <div class="leaderboard-bar-fill" style="width:${pct}%"></div>
          </div>
        </div>`;
      })
      .join("");
  }

  function renderStudentPortal() {
    document.getElementById("student-badge-id").textContent = session.studentId;
    const dayBtn = document.getElementById("student-daymode-toggle");
    const dayLabel = document.getElementById("student-daymode-label");
    dayBtn.classList.toggle("is-holiday", state.dayMode === "holiday");
    dayLabel.textContent = state.dayMode === "holiday" ? "假日營業模式" : "平日午餐模式";

    renderCafeteriaOverview();
    renderOpenStoresPanel();
    renderLiveAlerts();
    renderTodayTracker();
    renderCategoryChips();
    renderFinderList();
    renderFavoritesView();
    renderWeeklyReport();

    if (ui.activeTab === "wheel") {
      renderWheelView();
    }
  }

  // ==================== 評價彈窗 ====================
  function openReviewModal(storeId, dishName) {
    const store = getStoreById(storeId);
    if (!store) return;
    ui.reviewModalStoreId = storeId;
    ui.selectedStars = 5;
    updateStarPickerUI();

    const stats = getStoreRatingStats(storeId);
    document.getElementById("review-modal-title").textContent = `${store.displayName}｜學生評價與官方回覆`;
    document.getElementById("review-modal-subtitle").textContent =
      `目前平均 ★ ${stats.count > 0 ? stats.avg : "尚無評分"}（共 ${stats.count} 則）${dishName ? ` · 瀏覽品項：${dishName}` : ""}`;
    document.getElementById("review-comment-input").value = "";

    renderModalReviewsList();
    document.getElementById("review-modal").classList.remove("hidden");
  }

  function updateStarPickerUI() {
    document.querySelectorAll("#star-picker .star-btn").forEach((btn) => {
      const s = Number(btn.dataset.star);
      btn.classList.toggle("active", s <= ui.selectedStars);
    });
    document.getElementById("selected-star-text").textContent = `${ui.selectedStars} 顆星`;
  }

  function renderModalReviewsList() {
    const list = state.reviews[ui.reviewModalStoreId] || [];
    const container = document.getElementById("modal-reviews-list");
    if (list.length === 0) {
      container.innerHTML = `<p class="muted-text" style="text-align:center;padding:12px;">目前尚無學生評價，搶頭香分享你的心得吧！</p>`;
      return;
    }

    container.innerHTML = list
      .map(
        (rev) => `
      <div class="review-item-card">
        <div class="review-item-top">
          <strong>🎓 ${escapeHtml(rev.studentId)}</strong>
          <span style="color:#f59e0b;font-weight:800;">${"★".repeat(rev.stars)}${"☆".repeat(5 - rev.stars)} · <span class="muted-text">${escapeHtml(rev.createdAt)}</span></span>
        </div>
        <p style="margin:4px 0 0;font-size:0.9rem;">${escapeHtml(rev.comment)}</p>
        ${
          rev.vendorReply
            ? `<div class="official-reply-box"><strong>🏪 店家官方回覆：</strong>${escapeHtml(rev.vendorReply)}</div>`
            : ""
        }
      </div>`
      )
      .join("");
  }

  // ==================== 店家端 (Vendor Portal) ====================
  function renderVendorPortal() {
    const store = getStoreById(session.storeId);
    if (!store) return;

    document.getElementById("vendor-header-store-name").textContent = store.displayName;
    document.getElementById("vendor-header-account").textContent = store.account;

    const statusInfo = STATUS_META[store.status] || STATUS_META.open;
    const rating = getStoreRatingStats(store.id);
    const waitMin = calcWaitMinutes(store);

    document.getElementById("vendor-kpi-status").textContent = statusInfo.label;
    document.getElementById("vendor-kpi-holiday").textContent = store.holidayOpen
      ? "✨ 假日手動開張：開啟中"
      : "假日手動開張：關閉";
    document.getElementById("vendor-kpi-active").textContent = `${store.activeOrders} 單`;
    document.getElementById("vendor-kpi-wait").textContent = `預估學生取餐等待 ${waitMin} 分鐘`;
    document.getElementById("vendor-kpi-sales").textContent = `${store.weeklySales} 份`;
    document.getElementById("vendor-kpi-rating").textContent = rating.count > 0 ? `★ ${rating.avg}` : "尚無評分";
    document.getElementById("vendor-kpi-review-count").textContent = `共 ${rating.count} 則評價`;

    document.querySelectorAll("#vendor-status-buttons .status-choice-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.status === store.status);
    });
    document.getElementById("vendor-holiday-toggle").checked = Boolean(store.holidayOpen);
    document.querySelectorAll("#vendor-crowd-buttons .crowd-choice-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.crowd === store.crowd);
    });

    const pendingOrders = state.orderQueue.filter((o) => {
      if (o.storeId !== store.id) return false;
      const st = o.status || (o.completed ? "ready" : "received");
      return st !== "picked_up";
    });
    const queueEl = document.getElementById("vendor-orders-queue");
    if (pendingOrders.length === 0) {
      queueEl.innerHTML = `<p class="muted-text" style="text-align:center;padding:12px;">目前沒有待處理或待取餐的線上點餐訂單。</p>`;
    } else {
      const orderPriority = { received: 0, preparing: 1, ready: 2 };
      const sortedOrders = [...pendingOrders].sort((a, b) => {
        const sa = a.status || (a.completed ? "ready" : "received");
        const sb = b.status || (b.completed ? "ready" : "received");
        return (orderPriority[sa] ?? 9) - (orderPriority[sb] ?? 9);
      });
      queueEl.innerHTML = sortedOrders
        .map((ord) => {
          const st = ord.status || (ord.completed ? "ready" : "received");
          const meta = ORDER_STATUS_META[st] || ORDER_STATUS_META.received;
          let actionButtons = "";
          if (st === "received") {
            actionButtons = `
              <button type="button" class="btn btn-accent btn-sm" data-action="order-status" data-order-id="${escapeHtml(ord.id)}" data-next-status="preparing">
                👨‍🍳 開始製作
              </button>
              <button type="button" class="btn btn-primary btn-sm" data-action="order-status" data-order-id="${escapeHtml(ord.id)}" data-next-status="ready">
                🔔 直接出餐
              </button>`;
          } else if (st === "preparing") {
            actionButtons = `
              <button type="button" class="btn btn-primary btn-sm" data-action="order-status" data-order-id="${escapeHtml(ord.id)}" data-next-status="ready">
                🔔 通知可取餐
              </button>`;
          } else if (st === "ready") {
            actionButtons = `
              <button type="button" class="btn btn-pickup btn-sm" data-action="order-status" data-order-id="${escapeHtml(ord.id)}" data-next-status="picked_up">
                🎉 學生已取餐
              </button>`;
          }

          return `
        <div class="queue-order-card status-${escapeHtml(st)}">
          <div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong>${escapeHtml(ord.dishName)}</strong>
              <span class="text-orange">($${ord.price})</span>
              <span class="order-status-badge is-${escapeHtml(st)}">${meta.badge}</span>
            </div>
            <div class="muted-text">學號：${escapeHtml(ord.studentId)} ｜ 下單：${escapeHtml(ord.time)}${ord.statusTime && ord.statusTime !== ord.time ? ` ｜ 更新：${escapeHtml(ord.statusTime)}` : ""}</div>
          </div>
          <div class="queue-order-actions">
            ${actionButtons}
          </div>
        </div>`;
        })
        .join("");
    }

    const kw = ui.vendorMenuSearch.trim().toLowerCase();
    const myDishes = state.dishes.filter(
      (d) => d.storeId === store.id && (!kw || d.name.toLowerCase().includes(kw) || d.category.includes(kw))
    );
    const menuEl = document.getElementById("vendor-menu-list");
    if (myDishes.length === 0) {
      menuEl.innerHTML = `<p class="muted-text" style="text-align:center;padding:14px;">目前尚無品項（可點擊右上角「＋ 新增品項」上架餐點）。</p>`;
    } else {
      menuEl.innerHTML = myDishes
        .map(
          (dish) => `
        <div class="vendor-dish-row">
          <div>
            <strong>${escapeHtml(dish.name)}</strong>
            <span class="tag-badge tag-category">${escapeHtml(dish.category)}</span>
            <div class="muted-text">校內價 $${dish.price} ｜ ${dish.kcal} kcal ｜ 蛋白質 ${dish.protein}g</div>
          </div>
          <button
            type="button"
            class="btn btn-sm ${dish.soldOut ? "btn-outline-orange" : "btn-ghost"}"
            data-action="toggle-soldout"
            data-dish-id="${dish.id}"
          >
            ${dish.soldOut ? "🔴 今日售完（點擊補貨）" : "🟢 供應中（標記售完）"}
          </button>
        </div>`
        )
        .join("");
    }

    const revList = state.reviews[store.id] || [];
    const revEl = document.getElementById("vendor-reviews-list");
    if (revList.length === 0) {
      revEl.innerHTML = `<p class="muted-text" style="text-align:center;padding:14px;">尚無學生評價。</p>`;
    } else {
      revEl.innerHTML = revList
        .map(
          (rev) => `
        <div class="vendor-review-item">
          <div class="review-item-top">
            <strong>🎓 ${escapeHtml(rev.studentId)}</strong>
            <span style="color:#f59e0b;font-weight:800;">${"★".repeat(rev.stars)} · <span class="muted-text">${escapeHtml(rev.createdAt)}</span></span>
          </div>
          <p style="margin:4px 0;font-size:0.9rem;">${escapeHtml(rev.comment)}</p>
          ${
            rev.vendorReply
              ? `<div class="official-reply-box"><strong>已回覆：</strong>${escapeHtml(rev.vendorReply)}</div>`
              : ""
          }
          <form class="reply-inline-form" data-review-id="${rev.id}">
            <input type="text" placeholder="${rev.vendorReply ? "更新官方回覆..." : "輸入官方回覆給學生..."}" value="${escapeHtml(rev.vendorReply || "")}" required />
            <button type="submit" class="btn btn-primary btn-sm">回覆</button>
          </form>
        </div>`
        )
        .join("");
    }
  }

  // ==================== 事件綁定 ====================
  function bindStudentEvents() {
    document.querySelectorAll(".subnav-tab").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        ui.activeTab = tabBtn.dataset.tab;
        document.querySelectorAll(".subnav-tab").forEach((b) => b.classList.toggle("active", b === tabBtn));
        document.querySelectorAll(".tab-panel").forEach((panel) => {
          panel.classList.toggle("active", panel.id === `tab-${ui.activeTab}`);
        });
        if (ui.activeTab === "wheel") {
          renderWheelView();
        }
      });
    });

    document.getElementById("student-progress-pill").addEventListener("click", () => {
      const tracker = document.querySelector(".today-tracker-bar");
      if (tracker) {
        tracker.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });

    document.getElementById("student-refresh-progress-btn").addEventListener("click", async () => {
      try {
        await fetchAndRenderState(true);
        showToast("已同步最新餐點進度！", "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });

    document.getElementById("student-daymode-toggle").addEventListener("click", async () => {
      const nextMode = state.dayMode === "weekday" ? "holiday" : "weekday";
      try {
        const res = await apiRequest("/api/day-mode", {
          method: "POST",
          body: JSON.stringify({ dayMode: nextMode })
        });
        state.dayMode = res.dayMode;
        renderStudentPortal();
        notifyOtherTabs();
        showToast(
          state.dayMode === "holiday"
            ? "已切換至【假日營業模式】，僅顯示店家手動開張攤位"
            : "已切換至【平日午餐模式】"
        );
      } catch (err) {
        showToast(err.message, "warning");
      }
    });

    document.getElementById("filter-cafeteria-group").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-cafeteria]");
      if (!btn) return;
      ui.cafeteria = btn.dataset.cafeteria;
      ui.page = 1;
      document.querySelectorAll("#filter-cafeteria-group .filter-chip").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderFinderList();
    });

    document.getElementById("filter-category-chips").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-category]");
      if (!btn) return;
      ui.category = btn.dataset.category;
      ui.page = 1;
      renderCategoryChips();
      renderFinderList();
    });

    document.getElementById("filter-search-input").addEventListener("input", (e) => {
      ui.search = e.target.value;
      ui.page = 1;
      renderFinderList();
    });

    const rangeEl = document.getElementById("filter-budget-range");
    const numEl = document.getElementById("filter-budget-number");

    function updateBudget(val) {
      const parsed = Math.min(300, Math.max(30, Number(val) || 300));
      ui.budget = parsed;
      ui.page = 1;
      rangeEl.value = parsed;
      numEl.value = parsed;
      renderFinderList();
    }

    rangeEl.addEventListener("input", (e) => updateBudget(e.target.value));
    numEl.addEventListener("change", (e) => updateBudget(e.target.value));
    document.querySelectorAll(".budget-quick-btns [data-budget]").forEach((btn) => {
      btn.addEventListener("click", () => updateBudget(btn.dataset.budget));
    });

    document.getElementById("filter-open-only").addEventListener("change", (e) => {
      ui.openOnly = e.target.checked;
      ui.page = 1;
      renderFinderList();
    });
    document.getElementById("filter-low-crowd").addEventListener("change", (e) => {
      ui.lowCrowdOnly = e.target.checked;
      ui.page = 1;
      renderFinderList();
    });
    document.getElementById("filter-veg-only").addEventListener("change", (e) => {
      ui.vegOnly = e.target.checked;
      ui.page = 1;
      renderFinderList();
    });
    document.getElementById("filter-halal-only").addEventListener("change", (e) => {
      ui.halalOnly = e.target.checked;
      ui.page = 1;
      renderFinderList();
    });
    document.getElementById("sort-select").addEventListener("change", (e) => {
      ui.sort = e.target.value;
      ui.page = 1;
      renderFinderList();
    });

    document.getElementById("reset-filters-btn").addEventListener("click", () => {
      ui.cafeteria = "all";
      ui.category = "全部";
      ui.search = "";
      ui.budget = 300;
      ui.openOnly = false;
      ui.lowCrowdOnly = false;
      ui.vegOnly = false;
      ui.halalOnly = false;
      ui.page = 1;

      document.getElementById("filter-search-input").value = "";
      document.getElementById("filter-budget-range").value = 300;
      document.getElementById("filter-budget-number").value = 300;
      document.getElementById("filter-open-only").checked = false;
      document.getElementById("filter-low-crowd").checked = false;
      document.getElementById("filter-veg-only").checked = false;
      document.getElementById("filter-halal-only").checked = false;
      document.querySelectorAll("#filter-cafeteria-group .filter-chip").forEach((b) => {
        b.classList.toggle("active", b.dataset.cafeteria === "all");
      });
      renderCategoryChips();
      renderFinderList();
    });

    document.getElementById("send-to-wheel-btn").addEventListener("click", () => {
      syncWheelFromFiltered(true);
      document.querySelector('.subnav-tab[data-tab="wheel"]').click();
    });

    document.getElementById("wheel-sync-filter-btn").addEventListener("click", () => {
      syncWheelFromFiltered(true);
    });
    document.getElementById("wheel-resample-btn").addEventListener("click", () => {
      sampleWheelSlices();
      showToast("已重新抽取一組轉盤候選餐點");
    });
    document.getElementById("spin-wheel-btn").addEventListener("click", spinWheel);

    document.getElementById("student-view").addEventListener("click", (e) => {
      const actionBtn = e.target.closest("[data-action]");
      if (actionBtn) {
        const action = actionBtn.dataset.action;
        if (action === "toggle-fav") {
          toggleFavoriteStore(actionBtn.dataset.storeId);
        } else if (action === "order") {
          placeOnlineOrder(actionBtn.dataset.dishId);
        } else if (action === "pickup-order") {
          confirmPickupOrder(actionBtn.dataset.orderId);
        } else if (action === "open-reviews") {
          openReviewModal(actionBtn.dataset.storeId, actionBtn.dataset.dishName);
        } else if (action === "jump-store") {
          ui.search = actionBtn.dataset.storeName;
          ui.page = 1;
          document.getElementById("filter-search-input").value = ui.search;
          document.querySelector('.subnav-tab[data-tab="finder"]').click();
          renderFinderList();
        }
        return;
      }

      const pageBtn = e.target.closest("[data-page]");
      if (pageBtn && !pageBtn.disabled) {
        ui.page = Number(pageBtn.dataset.page);
        renderFinderList();
        window.scrollTo({ top: 180, behavior: "smooth" });
      }
    });

    document.getElementById("report-cafe-filter").addEventListener("change", (e) => {
      ui.reportCafeFilter = e.target.value;
      renderWeeklyReport();
    });

    document.getElementById("toggle-show-closed-stores").addEventListener("change", (e) => {
      ui.showClosedStoresInPanel = e.target.checked;
      renderOpenStoresPanel();
    });

    document.getElementById("toggle-open-stores-collapse").addEventListener("click", () => {
      ui.openStoresExpanded = !ui.openStoresExpanded;
      renderOpenStoresPanel();
    });

    document.getElementById("close-order-confirm-btn").addEventListener("click", closeOrderConfirmModal);
    document.getElementById("cancel-order-confirm-btn").addEventListener("click", closeOrderConfirmModal);
    document.getElementById("submit-order-confirm-btn").addEventListener("click", confirmAndSubmitOrder);
    document.getElementById("order-confirm-modal").addEventListener("click", (e) => {
      if (e.target.id === "order-confirm-modal") {
        closeOrderConfirmModal();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        const confirmModal = document.getElementById("order-confirm-modal");
        if (confirmModal && !confirmModal.classList.contains("hidden")) {
          closeOrderConfirmModal();
        }
      }
    });

    document.getElementById("close-review-modal-btn").addEventListener("click", () => {
      document.getElementById("review-modal").classList.add("hidden");
    });
    document.getElementById("review-modal").addEventListener("click", (e) => {
      if (e.target.id === "review-modal") {
        document.getElementById("review-modal").classList.add("hidden");
      }
    });
    document.getElementById("star-picker").addEventListener("click", (e) => {
      const btn = e.target.closest(".star-btn");
      if (!btn) return;
      ui.selectedStars = Number(btn.dataset.star);
      updateStarPickerUI();
    });
    document.getElementById("student-review-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const storeId = ui.reviewModalStoreId;
      const comment = document.getElementById("review-comment-input").value.trim();
      if (!storeId || !comment || !session || session.role !== "student") return;

      try {
        const res = await apiRequest("/api/reviews", {
          method: "POST",
          body: JSON.stringify({
            studentId: session.studentId,
            storeId,
            stars: ui.selectedStars,
            comment
          })
        });
        applyServerState(res.state);
        document.getElementById("review-comment-input").value = "";
        renderModalReviewsList();
        renderStudentPortal();
        notifyOtherTabs();
        showToast("評價已送出並寫入資料庫！", "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });
  }

  function bindVendorEvents() {
    document.getElementById("vendor-status-buttons").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-status]");
      if (!btn || session?.role !== "vendor") return;
      const nextStatus = btn.dataset.status;
      try {
        const res = await apiRequest("/api/vendor/status", {
          method: "PATCH",
          body: JSON.stringify({ storeId: session.storeId, status: nextStatus })
        });
        applyServerState(res.state);
        renderVendorPortal();
        notifyOtherTabs();
        showToast(`營業狀態已更新為「${STATUS_META[nextStatus].label}」`, "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });

    document.getElementById("vendor-holiday-toggle").addEventListener("change", async (e) => {
      if (session?.role !== "vendor") return;
      const holidayOpen = e.target.checked;
      try {
        const res = await apiRequest("/api/vendor/status", {
          method: "PATCH",
          body: JSON.stringify({ storeId: session.storeId, holidayOpen })
        });
        applyServerState(res.state);
        renderVendorPortal();
        notifyOtherTabs();
        showToast(
          holidayOpen
            ? "已開啟【假日營業中】，學生端假日模式將立即顯示本店！"
            : "已關閉假日手動開張狀態"
        );
      } catch (err) {
        showToast(err.message, "warning");
      }
    });

    document.getElementById("vendor-crowd-buttons").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-crowd]");
      if (!btn || session?.role !== "vendor") return;
      const crowd = btn.dataset.crowd;
      try {
        const res = await apiRequest("/api/vendor/status", {
          method: "PATCH",
          body: JSON.stringify({ storeId: session.storeId, crowd })
        });
        applyServerState(res.state);
        renderVendorPortal();
        notifyOtherTabs();
        showToast(`現場排隊狀況已更新為「${CROWD_META[crowd].label}」`, "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });

    document.getElementById("vendor-complete-all-btn").addEventListener("click", async () => {
      if (session?.role !== "vendor") return;
      try {
        const res = await apiRequest("/api/vendor/orders/complete-all", {
          method: "POST",
          body: JSON.stringify({ storeId: session.storeId })
        });
        applyServerState(res.state);
        renderVendorPortal();
        notifyOtherTabs();
        showToast("已將本店製作中訂單全數標記出餐完成！", "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });

    document.getElementById("vendor-menu-search-input").addEventListener("input", (e) => {
      ui.vendorMenuSearch = e.target.value;
      renderVendorPortal();
    });

    document.getElementById("vendor-add-dish-toggle").addEventListener("click", () => {
      document.getElementById("vendor-add-dish-form").classList.toggle("hidden");
    });
    document.getElementById("vendor-cancel-add-btn").addEventListener("click", () => {
      document.getElementById("vendor-add-dish-form").classList.add("hidden");
    });

    document.getElementById("vendor-add-dish-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (session?.role !== "vendor") return;
      const name = document.getElementById("new-dish-name").value.trim();
      const category = document.getElementById("new-dish-category").value;
      const price = Number(document.getElementById("new-dish-price").value);
      const kcal = Number(document.getElementById("new-dish-kcal").value);
      const protein = Number(document.getElementById("new-dish-protein").value);
      if (!name || price <= 0) return;

      try {
        const res = await apiRequest("/api/vendor/dishes", {
          method: "POST",
          body: JSON.stringify({
            storeId: session.storeId,
            name,
            category,
            price,
            kcal,
            protein
          })
        });
        e.target.reset();
        e.target.classList.add("hidden");
        applyServerState(res.state);
        renderVendorPortal();
        notifyOtherTabs();
        showToast(`已成功上架新品項「${name}」至資料庫！`, "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });

    document.getElementById("vendor-view").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn || session?.role !== "vendor") return;

      if (btn.dataset.action === "toggle-soldout") {
        try {
          const res = await apiRequest(
            `/api/vendor/dishes/${encodeURIComponent(btn.dataset.dishId)}/toggle-soldout`,
            {
              method: "POST",
              body: JSON.stringify({ storeId: session.storeId })
            }
          );
          applyServerState(res.state);
          renderVendorPortal();
          notifyOtherTabs();
          showToast(
            res.dish.soldOut
              ? `已標記「${res.dish.name}」今日售完（學生端已同步警示）`
              : `已恢復「${res.dish.name}」供應中`,
            res.dish.soldOut ? "warning" : "success"
          );
        } catch (err) {
          showToast(err.message, "warning");
        }
      } else if (btn.dataset.action === "order-status") {
        const nextStatus = btn.dataset.nextStatus;
        try {
          const res = await apiRequest(
            `/api/vendor/orders/${encodeURIComponent(btn.dataset.orderId)}/status`,
            {
              method: "PATCH",
              body: JSON.stringify({ storeId: session.storeId, status: nextStatus })
            }
          );
          applyServerState(res.state);
          renderVendorPortal();
          notifyOtherTabs();
          const statusLabel = ORDER_STATUS_META[nextStatus]?.label || nextStatus;
          showToast(`訂單已更新為「${statusLabel}」：${res.order.dishName}`, "success");
        } catch (err) {
          showToast(err.message, "warning");
        }
      } else if (btn.dataset.action === "complete-order") {
        try {
          const res = await apiRequest(
            `/api/vendor/orders/${encodeURIComponent(btn.dataset.orderId)}/complete`,
            {
              method: "POST",
              body: JSON.stringify({ storeId: session.storeId })
            }
          );
          applyServerState(res.state);
          renderVendorPortal();
          notifyOtherTabs();
          showToast(`已完成出餐：${res.order.dishName}`, "success");
        } catch (err) {
          showToast(err.message, "warning");
        }
      }
    });

    document.getElementById("vendor-reviews-list").addEventListener("submit", async (e) => {
      const form = e.target.closest(".reply-inline-form");
      if (!form || session?.role !== "vendor") return;
      e.preventDefault();
      const replyText = form.querySelector("input").value.trim();
      if (!replyText) return;

      try {
        const res = await apiRequest(
          `/api/vendor/reviews/${encodeURIComponent(form.dataset.reviewId)}/reply`,
          {
            method: "PATCH",
            body: JSON.stringify({
              storeId: session.storeId,
              vendorReply: replyText
            })
          }
        );
        applyServerState(res.state);
        renderVendorPortal();
        notifyOtherTabs();
        showToast("官方回覆已送出並寫入資料庫！", "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    });
  }

  // 跨分頁即時同步與定時更新
  if (syncChannel) {
    syncChannel.addEventListener("message", () => {
      fetchAndRenderState(true).catch(() => {});
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !ui.isSpinning) {
      fetchAndRenderState(true).catch(() => {});
    }
  });

  setInterval(() => {
    if (!document.hidden && session && !ui.isSpinning) {
      fetchAndRenderState(true).catch(() => {});
    }
  }, 5000);

  // 初始化
  document.addEventListener("DOMContentLoaded", async () => {
    bindAuthEvents();
    bindStudentEvents();
    bindVendorEvents();
    try {
      await fetchAndRenderState();
    } catch (err) {
      showToast(`載入後端資料失敗：${err.message}`, "warning");
    }
  });
})();
