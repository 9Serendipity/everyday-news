(() => {
  "use strict";

  let feed;
  let sources;
  let items;
  let itemsById;
  const beijingOffset = 8 * 60 * 60_000;
  const dayLength = 24 * 60 * 60_000;
  const feedDays = 7;
  const analysisLimit = 50;
  const count = new Intl.NumberFormat("zh-CN");
  const dayFormat = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric"
  });
  const stampFormat = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  const directions = { positive: "偏正面", negative: "偏负面", neutral: "中性", unclear: "待观察" };
  const statuses = { ok: "已采集", error: "采集异常", pending: "待采集", demo: "演示" };
  const pageUrl = new URL(location.href);
  const preview = pageUrl.searchParams.get("preview") === "aliyun";
  const feedService = preview
    ? "https://policy-preview-gxqekpovvi.cn-hangzhou.fcapp.run"
    : "https://policy-radar-live-9serendipity.shadymint257.chatgpt.site";
  const previewKey = preview ? readPreviewKey(pageUrl) : null;
  const feedHeaders = previewKey ? { "X-Policy-Preview": previewKey } : undefined;
  const previewSnapshotStorage = "policyRadarPreviewSnapshot";
  const loadingFeed = "正在读取上次刷新结果…";
  const pageSize = 8;
  let limit = pageSize;
  let currentView = "";
  let previousFocus;

  const byId = id => document.getElementById(id);
  const dialog = byId("detail-dialog");
  const dialogContent = byId("dialog-content");
  const refreshButton = byId("refresh-feed");
  const refreshStatus = byId("refresh-feed-status");

  function node(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value) element.textContent = value;
    return element;
  }

  function beijingDay(time = Date.now()) {
    return new Date(time + beijingOffset).toISOString().slice(0, 10);
  }

  function beijingDays(time = Date.now()) {
    const start = time - (feedDays - 1) * dayLength;
    return Array.from({ length: feedDays }, (_, index) => beijingDay(start + index * dayLength));
  }

  function dateText(day) {
    return day ? dayFormat.format(new Date(day + "T12:00:00+08:00")) : "暂无收录";
  }

  function setDay(element, day, text) {
    element.textContent = text ?? dateText(day);
    if (day) element.dateTime = day;
    else element.removeAttribute("datetime");
    return element;
  }

  function sourceName(item) {
    return sources.get(item.sourceId)?.shortName ?? item.sourceId;
  }

  function externalLink(url, label, className) {
    if (typeof url !== "string" || !url.startsWith("https://")) return node("span", "", "");
    const anchor = node("a", className, label);
    anchor.href = url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  }

  function directionBadge(direction) {
    return node("span", "direction " + direction, directions[direction] ?? directions.unclear);
  }

  function sourceStatus(source) {
    const status = node("span", "source-status", statuses[source.status] ?? statuses.pending);
    status.dataset.status = source.status;
    return status;
  }

  function createRecord(item) {
    const article = node("article", "feed-item");
    const main = node("div");
    const meta = node("div", "item-meta");
    const headline = node("h3");
    const tags = node("div", "tags");
    meta.append(
      node("span", "item-source", sourceName(item)),
      setDay(node("time"), item.day)
    );
    const titleButton = node("button", "article-title", item.title);
    titleButton.type = "button";
    titleButton.dataset.article = item.id;
    headline.append(titleButton);
    main.append(meta, headline);
    const excerpt = item.analysis?.summary || item.excerpt;
    if (excerpt) main.append(node("p", "excerpt", excerpt));
    const categories = new Set([item.category, ...(item.analysis?.industries ?? [])].filter(Boolean));
    tags.append(...[...categories].slice(0, 4).map(category => node("span", "tag", category)));
    if (tags.childElementCount) main.append(tags);
    article.append(main);
    if (item.analysis) article.append(directionBadge(item.analysis.direction));
    return article;
  }

  function renderRecords() {
    const records = items.slice(0, limit).map(createRecord);
    if (!records.length) records.push(node("p", "empty", "近 7 天暂无资讯。"));
    byId("feed-list").replaceChildren(...records);
    byId("load-more").hidden = items.length <= limit;
  }

  function showView() {
    const hash = location.hash.slice(1);
    const anchor = /^(overview|sources|main)(?:&|$)/.exec(hash)?.[1];
    if (previewKey && new URLSearchParams(hash).get("access") !== previewKey) {
      // The Home Screen shortcut keeps this URL, including the private fragment.
      const shortcut = new URL(location.href);
      shortcut.hash = (anchor ? anchor + "&" : "") + "access=" + previewKey;
      history.replaceState(null, "", shortcut);
    }
    const view = anchor === "sources" ? "sources" : "overview";
    if (view === currentView) return;
    const first = !currentView;
    currentView = view;
    const overview = view === "overview";
    byId("overview").hidden = !overview;
    byId("source-view").hidden = overview;
    for (const anchor of document.querySelectorAll("[data-view]")) {
      if (anchor.dataset.view === view) anchor.setAttribute("aria-current", "page");
      else anchor.removeAttribute("aria-current");
    }
    limit = pageSize;
    if (overview) renderRecords();
    if (!first) window.scrollTo(0, 0);
  }

  function displayDialog(title, eyebrow, content) {
    byId("dialog-eyebrow").textContent = eyebrow;
    const heading = byId("dialog-title");
    heading.textContent = title;
    dialogContent.replaceChildren(content);
    if (!dialog.open) {
      previousFocus = document.activeElement;
      dialog.showModal();
    }
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }

  function showRecord(item) {
    const content = document.createDocumentFragment();
    if (item.excerpt) {
      const original = node("section", "dialog-section");
      original.append(node("h3", "", feed.mode === "live" ? "原文摘录" : "原文要点"), node("p", "", item.excerpt));
      content.append(original);
    }
    if (item.analysis) {
      const analysis = node("section", "dialog-section");
      const fields = node("dl", "analysis-fields");
      const details = [
        ["影响方向", directions[item.analysis.direction]],
        ["涉及行业", item.analysis.industries?.join("、")],
        ["影响判断", item.analysis.impact],
        ["后续观察", item.analysis.watch?.join("；")]
      ];
      for (const [label, value] of details) {
        if (value) fields.append(node("dt", "", label), node("dd", "", value));
      }
      analysis.append(
        node("h3", "", item.analysis.origin === "demo" ? "示例解读" : "DeepSeek 解读"),
        node("p", "", item.analysis.summary),
        fields
      );
      content.append(analysis);
    } else {
      const status = feed.aiEnabled ? "这条资讯正在等待解读。" : "配置 DeepSeek 后可生成行业和市场解读。";
      const analysis = node("section", "dialog-section");
      analysis.append(node("h3", "", "AI 解读"), node("p", "", status));
      content.append(analysis);
    }
    content.append(externalLink(item.url, "查看官方原文", "button button-accent"));
    displayDialog(item.title, sourceName(item) + " · " + dateText(item.day), content);
  }

  function updateText() {
    if (feed.mode !== "live") return "演示快照";
    if (!feed.generatedAt) return items.length ? "上次发布的资讯" : "尚未刷新";
    return "上次刷新 " + stampFormat.format(new Date(feed.generatedAt)) + "（北京时间）";
  }

  function showFeed(snapshot) {
    feed = snapshot;
    const generatedTime = Date.parse(feed.generatedAt);
    const days = feed.days?.length ? feed.days : beijingDays(Number.isFinite(generatedTime) ? generatedTime : Date.now());
    const sourceList = feed.sources;
    sources = new Map(sourceList.map(source => [source.id, source]));
    items = feed.items.filter(item => days.includes(item.day));
    itemsById = new Map(items.map(item => [item.id, item]));

    const countsBySource = new Map();
    for (const item of items) {
      countsBySource.set(item.sourceId, (countsBySource.get(item.sourceId) ?? 0) + 1);
    }
    const demo = feed.mode !== "live";
    byId("feed-mode").textContent = demo ? "演示数据" : "官方资讯";
    byId("feed-mode").classList.toggle("demo", demo);
    const statusRows = sourceList.map(source => {
      const row = node("li");
      row.append(node("span", "", source.shortName), sourceStatus(source));
      return row;
    });
    byId("source-status-list").replaceChildren(...statusRows);

    const tiles = sourceList.map(source => {
      const tile = node("article", "source-tile");
      const checked = source.checkedAt ? " · " + stampFormat.format(new Date(source.checkedAt)) + " 检查" : "";
      const details = "7 天收录 " + count.format(countsBySource.get(source.id) ?? 0) + " 条" + checked;
      tile.append(
        node("h2", "", source.name),
        node("p", "", details),
        sourceStatus(source),
        node("br"),
        externalLink(source.url, "打开官方栏目", "side-action")
      );
      return tile;
    });
    byId("source-grid").replaceChildren(...tiles);
    byId("source-note").textContent = demo
      ? "正在查看演示快照。各栏目当前状态会随采集结果更新。"
      : "此处显示上次刷新的结果。点「刷新资讯」采集北京时间最近 7 天的发布（含当天）。";
    byId("footer-update").textContent = updateText();
    if (currentView === "overview") renderRecords();
  }

  function readPreviewKey(url) {
    const access = new URLSearchParams(url.hash.slice(1)).get("access");
    const key = /^[A-Za-z0-9_-]{43}$/.test(access ?? "") ? access : null;
    try {
      if (key) sessionStorage.setItem("policyRadarPreviewKey", key);
      return key ?? sessionStorage.getItem("policyRadarPreviewKey");
    } catch {
      return key;
    }
  }

  function readSavedFeed() {
    try {
      const saved = JSON.parse(localStorage.getItem(previewSnapshotStorage));
      if (Array.isArray(saved?.items) && Array.isArray(saved.sources) && Array.isArray(saved.days)) return saved;
    } catch {}
    return null;
  }

  function savePreviewFeed(snapshot) {
    if (!preview || !snapshot.checkedAt) return snapshot;
    const previous = readSavedFeed();
    if (previous?.checkedAt > snapshot.checkedAt) return snapshot;

    const retained = (previous?.items ?? []).filter(item => snapshot.days.includes(item.day));
    const merged = new Map(retained.map(item => [item.id, item]));
    for (const item of snapshot.items) {
      const older = merged.get(item.id);
      const analysis = item.analysis ?? (older?.title === item.title ? older?.analysis : undefined);
      merged.set(item.id, analysis ? { ...item, analysis } : item);
    }
    const items = [...merged.values()].sort(
      (first, second) => second.day.localeCompare(first.day) || first.sourceId.localeCompare(second.sourceId)
    );
    const current = { ...snapshot, items };
    try { localStorage.setItem(previewSnapshotStorage, JSON.stringify(current)); } catch {}
    return current;
  }

  async function loadFeed(path, method = "GET") {
    const response = await fetch(new URL(path, feedService), {
      method,
      headers: feedHeaders,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(method === "POST" ? 22_000 : 8_000)
    });
    if (!response.ok) throw new Error("资讯服务暂不可用");
    const snapshot = await response.json();
    if ((snapshot?.checkedAt !== null && !Number.isFinite(Date.parse(snapshot?.checkedAt)))
      || !Array.isArray(snapshot.days) || !Array.isArray(snapshot.sources) || !Array.isArray(snapshot.items)) {
      throw new Error("资讯数据格式有误");
    }
    return savePreviewFeed({ ...snapshot, mode: "live", generatedAt: snapshot.checkedAt });
  }

  function setRefreshStatus(message, visible = false) {
    refreshStatus.classList.toggle("sr-only", !visible);
    refreshStatus.textContent = message;
  }

  async function refreshFeed() {
    if (refreshButton.disabled) return;
    refreshButton.disabled = true;
    refreshButton.textContent = "刷新中…";
    setRefreshStatus("正在查询官方信源…");
    try {
      const snapshot = await loadFeed("/refresh", "POST");
      const knownIds = new Set(items.map(item => item.id));
      showFeed(snapshot);
      const newItems = items.filter(item => !knownIds.has(item.id)).length;
      const result = newItems ? "新增 " + count.format(newItems) + " 条资讯。"
        : items.length ? "暂无新增资讯。" : "近 7 天暂无资讯。";
      const unavailable = snapshot.sources.filter(source => source.status === "error").length;
      const partial = unavailable ? " " + count.format(unavailable) + " 个信源暂未响应。" : "";
      const message = "已刷新。" + result + partial;
      const pending = (snapshot.analysisCandidates ?? snapshot.analysisIds ?? [])
        .filter(id => itemsById.has(id) && !itemsById.get(id).analysis)
        .slice(0, analysisLimit);
      setRefreshStatus(message);
      if (!pending.length) return;

      refreshButton.textContent = "解读中…";
      setRefreshStatus(message + " 正在解读 " + count.format(pending.length) + " 条资讯…");
      try {
        const { requestAnalyses } = await import("./analysis-client.js?v=3");
        const completed = await requestAnalyses(feedService, pending, results => {
          const ready = new Map(results.map(({ id, analysis }) => [id, analysis]));
          showFeed(savePreviewFeed({
            ...feed,
            items: feed.items.map(item => ready.has(item.id) ? { ...item, analysis: ready.get(item.id) } : item)
          }));
        }, feedHeaders);
        const finished = completed ? " 已显示 " + count.format(completed) + " 条 AI 解读。" : "";
        if (completed < pending.length) setRefreshStatus("部分资讯可在下次刷新时重试解读。", true);
        else setRefreshStatus(message + finished);
      } catch {
        setRefreshStatus("下次手动刷新时可重试 AI 解读。", true);
      }
    } catch {
      setRefreshStatus("刷新未完成，当前显示已保存的资讯。", true);
    } finally {
      refreshButton.disabled = false;
      refreshButton.textContent = "刷新资讯";
    }
  }

  document.addEventListener("click", event => {
    const button = event.target.closest("button[data-article]");
    if (!button) return;
    const item = itemsById.get(button.dataset.article);
    if (item) showRecord(item);
  });
  dialog.addEventListener("close", () => {
    if (previousFocus?.isConnected) previousFocus.focus();
  });
  byId("load-more").addEventListener("click", () => {
    const previousLimit = limit;
    limit += pageSize;
    renderRecords();
    byId("feed-list").querySelectorAll(".article-title")[previousLimit]?.focus();
  });
  refreshButton.addEventListener("click", refreshFeed);
  window.addEventListener("hashchange", showView);
  const local = location.protocol === "file:";
  const bundled = window.POLICY_FEED;
  const empty = { mode: "live", days: [], sources: [], items: [], aiEnabled: !preview };
  const savedPreview = previewKey ? readSavedFeed() : null;
  showFeed(savedPreview ?? ((local || bundled?.mode === "live") && bundled ? bundled : empty));
  showView();
  if (preview && !previewKey) {
    refreshButton.disabled = true;
    setRefreshStatus("请通过你的政策雷达专用链接打开。", true);
  } else if (!local) {
    const initialFeed = feed;
    setRefreshStatus(loadingFeed);
    loadFeed("/latest").then(snapshot => {
      if (!feed.generatedAt || Date.parse(snapshot.generatedAt) > Date.parse(feed.generatedAt)) showFeed(snapshot);
      else if (feed === initialFeed && feed.aiEnabled !== snapshot.aiEnabled) {
        showFeed(savePreviewFeed({ ...feed, aiEnabled: snapshot.aiEnabled }));
      }
      if (refreshStatus.textContent === loadingFeed) setRefreshStatus("");
    }).catch(() => {
      if (refreshStatus.textContent === loadingFeed) setRefreshStatus("暂时无法读取已保存的资讯。", true);
    });
  }
})();
