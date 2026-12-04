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
  const local = pageUrl.protocol === "file:" || (!preview && ["localhost", "127.0.0.1", "[::1]"].includes(pageUrl.hostname));
  const publicFeedService = "https://policy-radar-live-9serendipity.shadymint257.chatgpt.site";
  const feedService = preview
    ? "https://policy-preview-gxqekpovvi.cn-hangzhou.fcapp.run"
    : publicFeedService;
  const previewKey = preview ? readPreviewKey(pageUrl) : null;
  const feedHeaders = previewKey ? { "X-Policy-Preview": previewKey } : undefined;
  const previewSnapshotStorage = "policyRadarPreviewSnapshot";
  const loadingFeed = "正在读取上次刷新结果…";
  const pageSize = 8;
  let limit = pageSize;
  let currentView = "";
  let previousFocus;
  const hotlistStorage = "policyRadarHotlists";
  const hotlistPreviewCount = 8;
  let hotlistsOpened = false;
  let hotlists = new Map();

  const byId = id => document.getElementById(id);
  const dialog = byId("detail-dialog");
  const dialogContent = byId("dialog-content");
  const refreshButton = byId("refresh-feed");
  const refreshLabel = refreshButton.querySelector("span");
  const refreshStatus = byId("refresh-feed-status");
  const refreshHotlistsButton = byId("refresh-hotlists");
  const refreshHotlistsLabel = refreshHotlistsButton.querySelector("span");
  const hotlistStatus = byId("hotlist-status");
  const hotlistCards = [...document.querySelectorAll("[data-hotlist]")];

  function node(tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value) element.textContent = value;
    return element;
  }

  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "ui-icon");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#icon-" + name);
    svg.append(use);
    return svg;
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

  function externalLink(url, label, className, iconName) {
    if (typeof url !== "string" || !url.startsWith("https://")) return node("span", "", "");
    const anchor = node("a", className, label);
    anchor.href = url;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    if (iconName) anchor.append(icon(iconName));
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
    if (!records.length && feed !== empty) records.push(node("p", "empty", "近 7 天暂无资讯。"));
    byId("feed-list").replaceChildren(...records);
    byId("load-more").hidden = items.length <= limit;
  }

  function hotlistItems(items, start, includeAnalysis) {
    const list = node("ol", "hotlist-items");
    list.start = start;
    for (const item of items) {
      const row = node("li");
      const link = externalLink(item.url, item.title, "");
      const repo = includeAnalysis && /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?$/i.exec(item.url)?.[1];
      if (repo) {
        const project = node("div", "hotlist-project");
        const button = node("button", "hotlist-analysis", "解读");
        button.type = "button";
        button.dataset.githubRepo = repo;
        button.setAttribute("aria-label", repo + " 的 DeepSeek 解读");
        project.append(link, button);
        row.append(project);
      } else row.append(link);
      list.append(row);
    }
    return list;
  }

  function renderHotlists(loading = false) {
    for (const card of hotlistCards) {
      const id = card.dataset.hotlist;
      const board = hotlists.get(id);
      const includeAnalysis = id === "github" && Boolean(previewKey);
      const entries = (board?.items ?? []).filter(item =>
        typeof item?.title === "string" && typeof item.url === "string" && item.url.startsWith("https://"));
      const content = card.querySelector(".hotlist-content");
      const wasOpen = content.querySelector("details")?.open;
      const elements = [];
      if (entries.length) {
        elements.push(hotlistItems(entries.slice(0, hotlistPreviewCount), 1, includeAnalysis));
        if (entries.length > hotlistPreviewCount) {
          const more = node("details", "hotlist-more");
          more.open = Boolean(wasOpen);
          const remaining = entries.slice(hotlistPreviewCount);
          const summary = node("summary");
          summary.append(
            icon("chevron"),
            node("span", "when-closed", "展开其余 " + count.format(remaining.length) + " 条"),
            node("span", "when-open", "收起")
          );
          more.append(summary, hotlistItems(remaining, hotlistPreviewCount + 1, includeAnalysis));
          elements.push(more);
        }
      }
      if (!entries.length || board?.status !== "ok") {
        let text = "暂时无法加载";
        if (loading && !entries.length) text = "正在加载…";
        if (entries.length) {
          const timestamp = Date.parse(board.updatedAt);
          text = Number.isFinite(timestamp) ? "显示 " + stampFormat.format(timestamp) + " 的榜单" : "显示上次保存的榜单";
        }
        elements.push(node("p", "hotlist-note", text));
      }
      content.replaceChildren(...elements);
    }
  }

  function hotlistBoards(payload) {
    const boards = Array.isArray(payload?.boards) ? payload.boards : [];
    return boards.filter(board => Array.isArray(board?.items) && board.items.length);
  }

  async function readHotlistUpdates() {
    const result = local ? null : await fetchJson(new URL("/hotlists", publicFeedService)).catch(() => null);
    const updates = new Map(hotlistBoards(result).map(board => [board.id, board]));
    const missing = hotlistCards.map(card => card.dataset.hotlist)
      .filter(id => !updates.has(id) && (local || !hotlists.has(id)));
    if (missing.length) {
      const saved = window.POLICY_HOTLISTS ?? await fetchJson(new URL("./hotlists.json", pageUrl)).catch(() => null);
      for (const board of hotlistBoards(saved)) {
        if (missing.includes(board.id)) updates.set(board.id, { ...board, status: "stale" });
      }
    }
    return updates;
  }

  async function refreshHotlists() {
    if (refreshHotlistsButton.disabled) return;
    refreshHotlistsButton.disabled = true;
    refreshHotlistsButton.setAttribute("aria-busy", "true");
    refreshHotlistsLabel.textContent = "刷新中…";
    hotlistStatus.textContent = "正在读取热榜";
    byId("hotlist-grid").setAttribute("aria-busy", "true");
    try {
      const updates = await readHotlistUpdates();
      for (const card of hotlistCards) {
        const id = card.dataset.hotlist;
        const board = updates.get(id);
        if (board) hotlists.set(id, board);
        else if (hotlists.has(id)) hotlists.set(id, { ...hotlists.get(id), status: "stale" });
      }
      const updatedCount = [...hotlists.values()].filter(board => board.status === "ok").length;
      if (local && updates.size === hotlistCards.length) hotlistStatus.textContent = "已读取保存的榜单";
      else if (updatedCount === hotlistCards.length) hotlistStatus.textContent = "热榜已更新";
      else hotlistStatus.textContent = updatedCount ? "部分榜单暂时无法更新" : "暂时无法刷新热榜";
    } finally {
      try { localStorage.setItem(hotlistStorage, JSON.stringify([...hotlists.values()])); } catch {}
      renderHotlists();
      byId("hotlist-grid").setAttribute("aria-busy", "false");
      refreshHotlistsLabel.textContent = local ? "重读榜单" : "刷新热榜";
      refreshHotlistsButton.disabled = false;
      refreshHotlistsButton.removeAttribute("aria-busy");
    }
  }

  function openHotlists() {
    if (hotlistsOpened) return;
    hotlistsOpened = true;
    try {
      const saved = JSON.parse(localStorage.getItem(hotlistStorage));
      if (Array.isArray(saved)) {
        hotlists = new Map(saved.filter(board => Array.isArray(board?.items)).map(board => [board.id, board]));
      }
    } catch {}
    renderHotlists(true);
    void refreshHotlists();
  }

  function showView() {
    const hash = location.hash.slice(1);
    const anchor = /^(overview|newsnow|sources|main)(?:&|$)/.exec(hash)?.[1];
    if (previewKey && new URLSearchParams(hash).get("access") !== previewKey) {
      // The Home Screen shortcut keeps this URL, including the private fragment.
      const shortcut = new URL(location.href);
      shortcut.hash = (anchor ? anchor + "&" : "") + "access=" + previewKey;
      history.replaceState(null, "", shortcut);
    }
    let view = "overview";
    if (anchor === "newsnow" || anchor === "sources") view = "newsnow";
    if (anchor === "main" && currentView) view = currentView;
    if (view === currentView) return;
    const first = !currentView;
    currentView = view;
    const newsnow = view === "newsnow";
    byId("overview").hidden = newsnow;
    byId("newsnow-view").hidden = !newsnow;
    byId("feed-mode").hidden = newsnow;
    byId("policy-footer").hidden = newsnow;
    for (const link of document.querySelectorAll("[data-view]")) {
      if (link.dataset.view === view) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    if (newsnow) openHotlists();
    else {
      limit = pageSize;
      renderRecords();
    }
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

  async function githubAnalysisProof() {
    const encoder = new TextEncoder();
    const sha256 = async value => {
      const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    };
    const fingerprint = await sha256(previewKey);
    return sha256("policy-radar:github-analysis:v1:" + fingerprint);
  }

  async function showGithubAnalysis(repo) {
    const content = node("section", "dialog-section");
    content.setAttribute("aria-live", "polite");
    const status = node("p", "", "正在读取项目资料…");
    content.append(status);
    displayDialog(repo, "DeepSeek 解读", content);
    try {
      const url = new URL("/github-analysis", publicFeedService);
      url.searchParams.set("repo", repo);
      const proof = await githubAnalysisProof();
      const result = await fetchJson(url, "POST", { Authorization: "Bearer " + proof }, 45_000);
      if (result.state !== "done") {
        const messages = {
          running: "正在生成解读，请稍后再点一次查看。",
          no_source: "这个项目暂时没有可读取的公开简介或 README。"
        };
        status.textContent = messages[result.state] ?? "暂时无法生成解读，请稍后再试。";
        return;
      }
      const fields = node("dl", "analysis-fields");
      const { summary, audience, gettingStarted } = result.analysis;
      for (const [label, value] of [["项目用途", summary], ["适合谁", audience], ["怎么上手", gettingStarted]]) {
        fields.append(node("dt", "", label), node("dd", "", value));
      }
      content.replaceChildren(fields, externalLink("https://github.com/" + repo, "打开 GitHub 仓库", "button button-subtle", "external"));
      if (result.cached && dialog.open && content.isConnected) byId("dialog-eyebrow").textContent = "DeepSeek 解读 · 已保存";
    } catch {
      status.textContent = "暂时无法读取项目解读，请稍后再试。";
    }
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
    content.append(externalLink(item.url, "查看官方原文", "button button-accent", "external"));
    displayDialog(item.title, sourceName(item) + " · " + dateText(item.day), content);
  }

  function updateText() {
    if (feed.mode !== "live") return feed.days?.length ? "演示快照 · 截至" + dateText(feed.days.at(-1)) : "演示快照";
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

    const demo = feed.mode !== "live";
    byId("feed-mode").textContent = demo ? "演示数据" : "官方资讯";
    byId("feed-mode").classList.toggle("demo", demo);
    const statusRows = sourceList.map(source => {
      const row = node("li");
      row.append(node("span", "", source.shortName), sourceStatus(source));
      return row;
    });
    byId("source-status-list").replaceChildren(...statusRows);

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
    if (previous?.checkedAt > snapshot.checkedAt) return previous;

    const retained = (previous?.items ?? []).filter(item => snapshot.days.includes(item.day));
    const merged = new Map(retained.map(item => [item.id, item]));
    for (const item of snapshot.items) {
      const older = merged.get(item.id);
      const analysis = item.analysis ?? (older?.title === item.title && older.day === item.day ? older.analysis : undefined);
      merged.set(item.id, analysis ? { ...item, analysis } : item);
    }
    const items = [...merged.values()].sort(
      (first, second) => second.day.localeCompare(first.day) || first.sourceId.localeCompare(second.sourceId)
    );
    const current = { ...snapshot, items };
    try { localStorage.setItem(previewSnapshotStorage, JSON.stringify(current)); } catch {}
    return current;
  }

  async function fetchJson(url, method = "GET", headers, timeout = method === "POST" ? 22_000 : 8_000) {
    const response = await fetch(url, {
      method,
      headers,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeout)
    });
    if (!response.ok) throw new Error("资讯服务暂不可用");
    return response.json();
  }

  async function loadFeed(path, method = "GET") {
    const snapshot = await fetchJson(new URL(path, feedService), method, feedHeaders);
    if ((snapshot?.checkedAt !== null && !Number.isFinite(Date.parse(snapshot?.checkedAt)))
      || !Array.isArray(snapshot.days) || !Array.isArray(snapshot.sources) || !Array.isArray(snapshot.items)) {
      throw new Error("资讯数据格式有误");
    }
    return savePreviewFeed({ ...snapshot, mode: "live", generatedAt: snapshot.checkedAt });
  }

  async function refreshFeed() {
    if (refreshButton.disabled) return;
    if (local) {
      location.reload();
      return;
    }
    refreshButton.disabled = true;
    refreshButton.setAttribute("aria-busy", "true");
    refreshLabel.textContent = "刷新中…";
    refreshStatus.textContent = "正在查询官方信源…";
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
      refreshStatus.textContent = message;
      if (!pending.length) return;

      refreshLabel.textContent = "解读中…";
      refreshStatus.textContent = message + " 正在解读 " + count.format(pending.length) + " 条资讯…";
      try {
        const { requestAnalyses } = await import("./analysis-client.js?v=4");
        const articles = snapshot.versionedAnalyses ? pending.map(id => itemsById.get(id)) : pending;
        const completed = await requestAnalyses(feedService, articles, results => {
          const ready = new Map(results.map(result => [result.id, result]));
          showFeed(savePreviewFeed({
            ...feed,
            items: feed.items.map(item => {
              const row = ready.get(item.id);
              if (!row || (snapshot.versionedAnalyses && (row.title !== item.title || row.day !== item.day))) return item;
              return { ...item, analysis: row.analysis };
            })
          }));
        }, feedHeaders);
        const finished = completed ? " 已显示 " + count.format(completed) + " 条 AI 解读。" : "";
        const retry = completed < pending.length ? " 部分资讯可在下次刷新时重试解读。" : "";
        refreshStatus.textContent = message + finished + retry;
      } catch {
        refreshStatus.textContent = message + " 下次手动刷新时可重试 AI 解读。";
      }
    } catch {
      refreshStatus.textContent = items.length ? "刷新未完成，当前显示已保存的资讯。" : "刷新未完成，请稍后重试。";
    } finally {
      refreshButton.disabled = false;
      refreshButton.removeAttribute("aria-busy");
      refreshLabel.textContent = "刷新资讯";
    }
  }

  document.addEventListener("click", event => {
    const button = event.target.closest("button[data-article], button[data-github-repo]");
    if (!button) return;
    if (button.dataset.githubRepo && previewKey) {
      void showGithubAnalysis(button.dataset.githubRepo);
      return;
    }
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
  refreshHotlistsButton.addEventListener("click", refreshHotlists);
  window.addEventListener("hashchange", showView);
  const bundled = window.POLICY_FEED;
  if (local) {
    refreshLabel.textContent = "重读快照";
    refreshHotlistsLabel.textContent = "重读榜单";
    if (bundled && performance.getEntriesByType("navigation")[0]?.type === "reload") {
      refreshStatus.textContent = "已重新读取本地快照。";
    }
  }
  const empty = { mode: "live", days: [], sources: [], items: [], aiEnabled: !preview };
  const savedPreview = previewKey ? readSavedFeed() : null;
  showFeed(savedPreview ?? ((local || bundled?.mode === "live") && bundled ? bundled : empty));
  showView();
  if (preview && !previewKey) {
    refreshButton.disabled = true;
    refreshStatus.textContent = "请通过你的政策雷达专用链接打开。";
  } else if (!local) {
    const initialFeed = feed;
    refreshStatus.textContent = loadingFeed;
    loadFeed("/latest").then(snapshot => {
      if (!feed.generatedAt || Date.parse(snapshot.generatedAt) > Date.parse(feed.generatedAt)
        || (feed === initialFeed && snapshot.generatedAt === feed.generatedAt)) showFeed(snapshot);
      else if (feed === initialFeed && feed.aiEnabled !== snapshot.aiEnabled) {
        showFeed(savePreviewFeed({ ...feed, aiEnabled: snapshot.aiEnabled }));
      }
      if (refreshStatus.textContent === loadingFeed) refreshStatus.textContent = "";
    }).catch(() => {
      if (refreshStatus.textContent === loadingFeed) refreshStatus.textContent = "暂时无法读取已保存的资讯。";
    });
  }
})();
