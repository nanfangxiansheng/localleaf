/* LocalLeaf — Overleaf-Style Local LaTeX Studio Frontend */
(function () {
  "use strict";

  const state = {
    info: null,
    mainTex: "main.tex",
    showAux: false,
    treeData: [],
    expandedDirs: new Set(),
    openTabs: [], // [{path, name, isText, content, savedContent, dirty, scrollTop}]
    activeTab: null,
    fontSize: 14,
    lineWrapping: true,
    compiling: false,
    lastCompile: null,
    showRawLog: false,
    pdfDoc: null,
    pdfPath: "main.pdf",
    pdfScale: 1.0,
    pdfFitWidth: true,
    pdfInverted: false,
    currentPage: 1,
    renderEpoch: 0,
  };

  let cm = null;
  let suppressChange = false;
  let outlineTimer = null;
  let toastTimer = null;

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function showToast(msg, kind = "info", ms = 2600) {
    const el = $("toast");
    el.textContent = msg;
    el.className = `toast ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
  }

  async function apiGet(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function apiPost(url, payload) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return res.json();
  }

  // ===== CodeMirror Initialization =====
  function initEditor() {
    cm = CodeMirror($("cm-host"), {
      value: "",
      mode: "stex",
      theme: "overleaf-light",
      lineNumbers: true,
      lineWrapping: state.lineWrapping,
      styleActiveLine: true,
      matchBrackets: true,
      autoCloseBrackets: true,
      indentUnit: 2,
      tabSize: 2,
      extraKeys: {
        "Ctrl-S": () => saveActiveTab(),
        "Cmd-S": () => saveActiveTab(),
        "Ctrl-Enter": () => triggerCompile(),
        "Cmd-Enter": () => triggerCompile(),
      },
    });

    cm.on("change", () => {
      if (suppressChange) return;
      const tab = getActiveTab();
      if (!tab || !tab.isText) return;
      tab.content = cm.getValue();
      tab.dirty = tab.content !== tab.savedContent;
      updateSaveBadge();
      renderTabs();
      clearTimeout(outlineTimer);
      outlineTimer = setTimeout(() => updateOutline(tab.content), 220);
    });

    cm.on("cursorActivity", () => {
      const pos = cm.getCursor();
      $("cursor-pos").textContent = `行 ${pos.line + 1}, 列 ${pos.ch + 1}`;
    });
  }

  function getActiveTab() {
    return state.openTabs.find((t) => t.path === state.activeTab) || null;
  }

  function updateSaveBadge() {
    const tab = getActiveTab();
    const badge = $("save-badge");
    if (tab && tab.dirty) {
      badge.textContent = "未保存 • Ctrl+S";
      badge.className = "status-pill dirty";
    } else {
      badge.textContent = "已保存";
      badge.className = "status-pill saved";
    }
  }

  // ===== File Tree =====
  function fileIcon(item) {
    if (item.type === "dir") return state.expandedDirs.has(item.path) ? "▾" : "▸";
    const ext = (item.ext || "").toLowerCase();
    if (ext === ".tex") return "T";
    if (ext === ".bib") return "B";
    if (ext === ".pdf") return "P";
    if ([".png", ".jpg", ".jpeg", ".svg", ".webp"].includes(ext)) return "▣";
    return "≡";
  }

  function filterTree(items, query) {
    if (!query) return items;
    const q = query.toLowerCase();
    const out = [];
    for (const it of items) {
      if (it.type === "dir") {
        const sub = filterTree(it.children || [], q);
        if (sub.length || it.name.toLowerCase().includes(q)) {
          out.push({ ...it, children: sub, forceOpen: true });
        }
      } else if (it.name.toLowerCase().includes(q) || it.path.toLowerCase().includes(q)) {
        out.push(it);
      }
    }
    return out;
  }

  function renderTree() {
    const host = $("file-tree");
    host.innerHTML = "";
    const query = $("tree-search").value.trim();
    const items = filterTree(state.treeData, query);

    function walk(list, depth) {
      for (const it of list) {
        const row = document.createElement("div");
        row.className = "tree-row" + (it.path === state.activeTab ? " active" : "");
        row.style.paddingLeft = `${10 + depth * 14}px`;
        row.title = it.path;

        const ic = document.createElement("span");
        ic.className = "tree-icon";
        ic.textContent = it.type === "dir" && it.forceOpen ? "▾" : fileIcon(it);
        const nm = document.createElement("span");
        nm.className = "tree-name";
        nm.textContent = it.name;

        row.appendChild(ic);
        row.appendChild(nm);

        row.addEventListener("click", () => {
          if (it.type === "dir") {
            if (state.expandedDirs.has(it.path)) state.expandedDirs.delete(it.path);
            else state.expandedDirs.add(it.path);
            renderTree();
          } else {
            openFile(it.path, it.is_text);
          }
        });
        host.appendChild(row);

        if (it.type === "dir" && (it.forceOpen || state.expandedDirs.has(it.path))) {
          walk(it.children || [], depth + 1);
        }
      }
    }
    walk(items, 0);
  }

  async function refreshTree() {
    const data = await apiGet(`/api/tree?show_aux=${state.showAux ? 1 : 0}`);
    state.treeData = data.items || [];
    renderTree();
  }

  // ===== Tabs & File Opening =====
  function renderTabs() {
    const bar = $("tabs-bar");
    bar.innerHTML = "";
    for (const tab of state.openTabs) {
      const el = document.createElement("div");
      el.className = "tab" + (tab.path === state.activeTab ? " active" : "");
      el.title = tab.path;
      const nameSpan = document.createElement("span");
      nameSpan.textContent = tab.name;
      el.appendChild(nameSpan);

      if (tab.dirty) {
        const dot = document.createElement("span");
        dot.className = "tab-dot";
        el.appendChild(dot);
      }

      const closeBtn = document.createElement("button");
      closeBtn.className = "tab-close";
      closeBtn.textContent = "×";
      closeBtn.title = "关闭标签";
      closeBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeTab(tab.path);
      });
      el.appendChild(closeBtn);

      el.addEventListener("click", () => activateTab(tab.path));
      bar.appendChild(el);
    }
  }

  async function openFile(relPath, isTextHint = null) {
    const existing = state.openTabs.find((t) => t.path === relPath);
    if (existing) {
      activateTab(relPath);
      return;
    }

    const ext = "." + relPath.split(".").pop().toLowerCase();
    const isText = isTextHint !== null
      ? isTextHint
      : [".tex", ".bib", ".cls", ".sty", ".bst", ".md", ".txt", ".py", ".json", ".log"].includes(ext);

    const name = relPath.split("/").pop();
    if (!isText) {
      state.openTabs.push({ path: relPath, name, isText: false, ext, dirty: false });
      activateTab(relPath);
      return;
    }

    try {
      const data = await apiGet(`/api/file?path=${encodeURIComponent(relPath)}`);
      state.openTabs.push({
        path: data.path,
        name: data.name,
        isText: true,
        ext,
        content: data.content,
        savedContent: data.content,
        dirty: false,
        cursor: { line: 0, ch: 0 },
        scrollTop: 0,
      });
      activateTab(data.path);
    } catch (err) {
      showToast(`无法打开文件：${err.message}`, "err");
    }
  }

  function activateTab(relPath) {
    // Save scroll/cursor of previous tab
    const prev = getActiveTab();
    if (prev && prev.isText && cm) {
      prev.cursor = cm.getCursor();
      prev.scrollTop = cm.getScrollInfo().top;
    }

    state.activeTab = relPath;
    const tab = getActiveTab();
    renderTabs();
    renderTree();
    updateSaveBadge();

    if (!tab) {
      $("cm-host").classList.add("hidden");
      $("asset-preview").classList.add("hidden");
      return;
    }

    if (tab.isText) {
      $("asset-preview").classList.add("hidden");
      $("cm-host").classList.remove("hidden");
      $("editor-toolbar").classList.remove("hidden");
      suppressChange = true;
      cm.setOption("mode", tab.ext === ".tex" || tab.ext === ".sty" || tab.ext === ".cls" ? "stex" : "text/plain");
      cm.setValue(tab.content);
      cm.clearHistory();
      cm.setCursor(tab.cursor || { line: 0, ch: 0 });
      cm.scrollTo(null, tab.scrollTop || 0);
      cm.refresh();
      suppressChange = false;
      updateOutline(tab.content);
    } else {
      $("cm-host").classList.add("hidden");
      $("editor-toolbar").classList.add("hidden");
      const pv = $("asset-preview");
      pv.classList.remove("hidden");
      pv.innerHTML = "";
      const rawUrl = `/api/raw?path=${encodeURIComponent(tab.path)}&t=${Date.now()}`;
      if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].includes(tab.ext)) {
        const img = document.createElement("img");
        img.src = rawUrl;
        img.alt = tab.name;
        const meta = document.createElement("div");
        meta.className = "asset-meta";
        meta.textContent = tab.path;
        pv.appendChild(img);
        pv.appendChild(meta);
      } else if (tab.ext === ".pdf") {
        const iframe = document.createElement("iframe");
        iframe.src = rawUrl;
        pv.appendChild(iframe);
      } else {
        const meta = document.createElement("div");
        meta.className = "asset-meta";
        meta.textContent = `二进制文件：${tab.path}（不支持文本预览）`;
        pv.appendChild(meta);
      }
    }
  }

  function closeTab(relPath) {
    const idx = state.openTabs.findIndex((t) => t.path === relPath);
    if (idx < 0) return;
    const tab = state.openTabs[idx];
    if (tab.dirty && !window.confirm(`文件 ${tab.name} 有未保存修改，确定关闭吗？`)) {
      return;
    }
    state.openTabs.splice(idx, 1);
    if (state.activeTab === relPath) {
      const next = state.openTabs[Math.min(idx, state.openTabs.length - 1)];
      activateTab(next ? next.path : null);
    } else {
      renderTabs();
    }
  }

  async function saveActiveTab(silent = false) {
    const tab = getActiveTab();
    if (!tab || !tab.isText) return true;
    tab.content = cm.getValue();
    try {
      const res = await apiPost("/api/save", { path: tab.path, content: tab.content });
      if (!res.ok) throw new Error(res.error || "保存失败");
      tab.savedContent = tab.content;
      tab.dirty = false;
      if (res.title) $("paper-title").textContent = res.title;
      updateSaveBadge();
      renderTabs();
      if (!silent) showToast(`已保存 ${tab.name}`, "ok", 1600);
      return true;
    } catch (err) {
      showToast(`保存失败：${err.message}`, "err");
      return false;
    }
  }

  // ===== Document Outline Parser =====
  function cleanLatexInline(s) {
    return s
      .replace(/\\texttt\{([^}]*)\}/g, "$1")
      .replace(/\\textbf\{([^}]*)\}/g, "$1")
      .replace(/\\emph\{([^}]*)\}/g, "$1")
      .replace(/\$[^$]*\$/g, (m) => m.replace(/\$/g, ""))
      .replace(/\\[a-zA-Z]+\s*/g, "")
      .replace(/[{}]/g, "")
      .trim();
  }

  function updateOutline(text) {
    const host = $("doc-outline");
    host.innerHTML = "";
    const lines = (text || "").split(/\r?\n/);
    const entries = [];
    let figIdx = 0;
    let tabIdx = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*%/.test(line)) continue;
      let m;
      if ((m = line.match(/\\section\*?\{(.+)\}/))) {
        entries.push({ kind: "sec", lvl: 1, title: cleanLatexInline(m[1]), line: i + 1 });
      } else if ((m = line.match(/\\subsection\*?\{(.+)\}/))) {
        entries.push({ kind: "sec", lvl: 2, title: cleanLatexInline(m[1]), line: i + 1 });
      } else if ((m = line.match(/\\subsubsection\*?\{(.+)\}/))) {
        entries.push({ kind: "sec", lvl: 3, title: cleanLatexInline(m[1]), line: i + 1 });
      } else if (/\\begin\{figure\*?\}/.test(line)) {
        figIdx += 1;
        let lbl = `Fig. ${figIdx}`;
        for (let k = i; k < Math.min(i + 15, lines.length); k++) {
          const ml = lines[k].match(/\\label\{([^}]+)\}/);
          if (ml) { lbl = `Fig. ${figIdx} (${ml[1].replace(/^fig:/, "")})`; break; }
        }
        entries.push({ kind: "fig", title: lbl, line: i + 1 });
      } else if (/\\begin\{table\*?\}/.test(line)) {
        tabIdx += 1;
        let lbl = `Table ${tabIdx}`;
        for (let k = i; k < Math.min(i + 12, lines.length); k++) {
          const ml = lines[k].match(/\\label\{([^}]+)\}/);
          if (ml) { lbl = `Table ${tabIdx} (${ml[1].replace(/^tab:/, "")})`; break; }
        }
        entries.push({ kind: "tab", title: lbl, line: i + 1 });
      }
    }

    $("outline-count").textContent = String(entries.length);
    for (const ent of entries) {
      const el = document.createElement("div");
      el.className =
        "outline-item " +
        (ent.kind === "sec" ? `lvl-${ent.lvl}` : ent.kind === "fig" ? "kind-fig" : "kind-tab");
      const t = document.createElement("span");
      t.textContent = ent.title;
      const ln = document.createElement("span");
      ln.className = "outline-line";
      ln.textContent = `L${ent.line}`;
      el.appendChild(t);
      el.appendChild(ln);
      el.addEventListener("click", () => jumpToLine(ent.line));
      host.appendChild(el);
    }
  }

  function jumpToLine(lineNo) {
    if (!cm) return;
    const idx = Math.max(0, Math.min(cm.lineCount() - 1, lineNo - 1));
    cm.focus();
    cm.setCursor({ line: idx, ch: 0 });
    const coords = cm.charCoords({ line: idx, ch: 0 }, "local");
    cm.scrollTo(null, Math.max(0, coords.top - 120));
  }

  // ===== PDF.js Renderer =====
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.js";
  }

  async function loadPdf(preserveScroll = true) {
    const wrap = $("pdf-viewer-wrap");
    const prevScrollRatio =
      preserveScroll && wrap.scrollHeight > wrap.clientHeight
        ? wrap.scrollTop / (wrap.scrollHeight - wrap.clientHeight)
        : 0;
    const prevPage = state.currentPage;

    const url = `/api/raw?path=${encodeURIComponent(state.pdfPath)}&t=${Date.now()}`;
    $("btn-download-pdf").href = `/api/raw?path=${encodeURIComponent(state.pdfPath)}&download=1`;

    if (!window.pdfjsLib) {
      $("pdf-pages").innerHTML = `<iframe src="${url}" style="width:100%;height:calc(100vh - 100px);border:none;"></iframe>`;
      return;
    }

    try {
      const loadingTask = window.pdfjsLib.getDocument(url);
      const pdf = await loadingTask.promise;
      state.pdfDoc = pdf;
      $("page-total").textContent = String(pdf.numPages);
      $("page-input").max = String(pdf.numPages);
      await renderAllPages();

      if (preserveScroll) {
        if (prevScrollRatio > 0) {
          wrap.scrollTop = prevScrollRatio * (wrap.scrollHeight - wrap.clientHeight);
        } else if (prevPage > 1 && prevPage <= pdf.numPages) {
          scrollToPdfPage(prevPage, false);
        }
      }
      updateCurrentPageFromScroll();
    } catch (err) {
      $("pdf-pages").innerHTML = `<div class="pdf-empty">PDF 尚未生成或加载失败（${err.message}），请点击左上角「重新编译」。</div>`;
    }
  }

  async function renderAllPages() {
    if (!state.pdfDoc) return;
    const epoch = ++state.renderEpoch;
    const pdf = state.pdfDoc;
    const container = $("pdf-pages");
    const wrap = $("pdf-viewer-wrap");

    const firstPage = await pdf.getPage(1);
    const baseViewport = firstPage.getViewport({ scale: 1.0 });
    if (state.pdfFitWidth) {
      const avail = Math.max(320, wrap.clientWidth - 44);
      state.pdfScale = Math.min(2.4, Math.max(0.55, avail / baseViewport.width));
    }
    $("btn-zoom-fit").textContent = `${Math.round(state.pdfScale * 100)}%`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2.25);
    container.innerHTML = "";

    for (let p = 1; p <= pdf.numPages; p++) {
      if (epoch !== state.renderEpoch) return;
      const page = p === 1 ? firstPage : await pdf.getPage(p);
      const vp = page.getViewport({ scale: state.pdfScale });

      const card = document.createElement("div");
      card.className = "pdf-page-card";
      card.dataset.page = String(p);
      card.style.width = `${Math.floor(vp.width)}px`;
      card.style.height = `${Math.floor(vp.height)}px`;

      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      canvas.style.width = `${Math.floor(vp.width)}px`;
      canvas.style.height = `${Math.floor(vp.height)}px`;

      const tag = document.createElement("span");
      tag.className = "pdf-page-num-tag";
      tag.textContent = `${p} / ${pdf.numPages}`;

      // Double-click PDF page -> SyncTeX backward jump to TeX line
      card.addEventListener("dblclick", async (ev) => {
        const rect = card.getBoundingClientRect();
        const ptX = (ev.clientX - rect.left) / state.pdfScale;
        const ptY = (ev.clientY - rect.top) / state.pdfScale;
        await syncPdfToTex(p, ptX, ptY);
      });

      card.appendChild(canvas);
      card.appendChild(tag);
      container.appendChild(card);

      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    }
  }

  function scrollToPdfPage(pageNum, flash = true) {
    if (!state.pdfDoc) return;
    const p = Math.max(1, Math.min(state.pdfDoc.numPages, pageNum));
    const card = document.querySelector(`.pdf-page-card[data-page="${p}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "start" });
    state.currentPage = p;
    $("page-input").value = String(p);
    if (flash) {
      card.classList.remove("sync-flash");
      void card.offsetWidth;
      card.classList.add("sync-flash");
      setTimeout(() => card.classList.remove("sync-flash"), 1400);
    }
  }

  function updateCurrentPageFromScroll() {
    const wrap = $("pdf-viewer-wrap");
    const cards = document.querySelectorAll(".pdf-page-card");
    if (!cards.length) return;
    const mid = wrap.getBoundingClientRect().top + wrap.clientHeight * 0.35;
    let best = 1;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (r.top <= mid) best = Number(c.dataset.page);
    }
    state.currentPage = best;
    if (document.activeElement !== $("page-input")) {
      $("page-input").value = String(best);
    }
  }

  // ===== Compile Workflow =====
  async function triggerCompile() {
    if (state.compiling) return;
    state.compiling = true;

    const btn = $("btn-compile");
    btn.classList.add("compiling");
    $("compile-label").textContent = "编译中...";

    const active = getActiveTab();
    const payload = {
      main_tex: state.mainTex,
      mode: $("compile-mode").value,
    };
    if (active && active.isText) {
      active.content = cm.getValue();
      payload.save_path = active.path;
      payload.save_content = active.content;
    }

    try {
      const res = await apiPost("/api/compile", payload);
      state.lastCompile = res;

      if (active && active.isText && payload.save_path === active.path && !res.busy) {
        active.savedContent = active.content;
        active.dirty = false;
        updateSaveBadge();
        renderTabs();
      }

      renderCompileStatus(res);
      if (res.pdf_path) {
        state.pdfPath = res.pdf_path;
        await loadPdf(true);
      }
      if (res.ok) {
        showToast(`编译成功：${res.pages || "?"} 页（耗时 ${res.elapsed_s}s）`, "ok");
      } else {
        showToast(res.message || `编译出错（${(res.errors || []).length} 个错误）`, "err", 4200);
        $("log-drawer").classList.remove("hidden");
      }
    } catch (err) {
      showToast(`编译请求失败：${err.message}`, "err", 4200);
    } finally {
      state.compiling = false;
      btn.classList.remove("compiling");
      $("compile-label").textContent = "重新编译";
    }
  }

  function renderCompileStatus(res) {
    if (!res) return;
    const errs = res.errors || [];
    const warns = res.warnings || [];
    const badge = $("log-badge");
    if (errs.length > 0 || !res.ok) {
      badge.textContent = String(errs.length || "!");
      badge.className = "log-badge err";
    } else if (warns.length > 0) {
      badge.textContent = String(warns.length);
      badge.className = "log-badge warn";
    } else {
      badge.textContent = "0";
      badge.className = "log-badge ok";
    }

    $("btn-toggle-log").title = res.ok
      ? `编译通过：${res.pages || "-"}页 · ${res.elapsed_s}s (${res.timestamp || ""})，点击查看日志`
      : `编译失败：${errs.length}错/${warns.length}警，点击查看日志`;

    renderLogDrawer();
  }

  function renderLogDrawer() {
    const res = state.lastCompile;
    const body = $("log-drawer-body");
    body.innerHTML = "";
    if (!res) {
      body.innerHTML = `<div class="log-card ok">尚未执行本次会话编译。点击「重新编译」即可生成最新 PDF 与日志。</div>`;
      return;
    }

    const errs = res.errors || [];
    const warns = res.warnings || [];
    $("log-summary-text").textContent =
      `编译结果（${res.mode === "fast" ? "快速" : "完整"} · ${res.elapsed_s}s）：${errs.length} 错误，${warns.length} 警告`;

    if (state.showRawLog) {
      const pre = document.createElement("pre");
      pre.className = "log-raw";
      pre.textContent = res.log_tail || res.cmd_summary || "(无日志)";
      body.appendChild(pre);
      return;
    }

    if (errs.length === 0 && warns.length === 0) {
      const okCard = document.createElement("div");
      okCard.className = "log-card ok";
      okCard.textContent = `✓ 编译通过，0 错误、0 警告（共 ${res.pages || "?"} 页，耗时 ${res.elapsed_s}s）。`;
      body.appendChild(okCard);
      return;
    }

    for (const e of errs) {
      const div = document.createElement("div");
      div.className = "log-card err";
      div.textContent = `[错误${e.line ? ` L${e.line}` : ""}] ${e.message}`;
      if (e.line) div.addEventListener("click", () => jumpToMainLine(e.line));
      body.appendChild(div);
    }

    for (const w of warns) {
      const div = document.createElement("div");
      div.className = "log-card warn";
      div.textContent = `[警告${w.line ? ` L${w.line}` : ""}] ${w.message}`;
      if (w.line) div.addEventListener("click", () => jumpToMainLine(w.line));
      body.appendChild(div);
    }
  }

  async function jumpToMainLine(lineNo) {
    if (state.activeTab !== state.mainTex) {
      await openFile(state.mainTex, true);
    }
    jumpToLine(lineNo);
  }

  // ===== SyncTeX Forward & Backward =====
  async function syncTexToPdf() {
    const tab = getActiveTab();
    if (!tab || !tab.isText) return;
    const line = cm.getCursor().line + 1;
    try {
      const res = await apiGet(`/api/synctex/forward?file=${encodeURIComponent(tab.path)}&line=${line}`);
      if (res.ok && res.page) {
        scrollToPdfPage(res.page, true);
        showToast(`SyncTeX：第 ${line} 行 → PDF 第 ${res.page} 页`, "ok", 1800);
      } else {
        showToast("SyncTeX 尚未生成，请先点击「重新编译」生成 .synctex.gz", "info", 2400);
      }
    } catch (err) {
      showToast(`跳转失败：${err.message}`, "err");
    }
  }

  async function syncPdfToTex(page, x, y) {
    try {
      const res = await apiGet(`/api/synctex/backward?page=${page}&x=${x.toFixed(1)}&y=${y.toFixed(1)}`);
      if (res.ok && res.file && res.line) {
        await openFile(res.file, true);
        jumpToLine(res.line);
        showToast(`SyncTeX：PDF 第 ${page} 页 → ${res.file}:${res.line}`, "ok", 1800);
      } else {
        showToast("当前 PDF 尚无 SyncTeX 索引，请先点击「重新编译」一次", "info", 2200);
      }
    } catch (_) {}
  }

  // ===== Resizable Splitters =====
  function setupResizers() {
    // Left sidebar resizer
    const leftResizer = $("resizer-left");
    const sidebar = $("sidebar");
    leftResizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      leftResizer.classList.add("dragging");
      const startX = e.clientX;
      const startW = sidebar.getBoundingClientRect().width;
      const onMove = (ev) => {
        const w = Math.max(170, Math.min(420, startW + (ev.clientX - startX)));
        sidebar.style.width = `${w}px`;
      };
      const onUp = () => {
        leftResizer.classList.remove("dragging");
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (cm) cm.refresh();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    // Middle editor / PDF resizer
    const midResizer = $("resizer-mid");
    const editorPane = $("editor-pane");
    const pdfPane = $("pdf-pane");
    midResizer.addEventListener("mousedown", (e) => {
      if (e.target.closest(".synctex-pill")) return;
      e.preventDefault();
      midResizer.classList.add("dragging");
      const startX = e.clientX;
      const startEdW = editorPane.getBoundingClientRect().width;
      const startPdfW = pdfPane.getBoundingClientRect().width;
      const total = startEdW + startPdfW;
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const newEd = Math.max(260, Math.min(total - 280, startEdW + dx));
        editorPane.style.flex = `0 0 ${(newEd / total) * 100}%`;
        pdfPane.style.flex = `1 1 ${((total - newEd) / total) * 100}%`;
      };
      const onUp = () => {
        midResizer.classList.remove("dragging");
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        if (cm) cm.refresh();
        if (state.pdfFitWidth) renderAllPages();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    // Outline vertical resizer
    const outResizer = $("outline-resizer");
    const outSec = $("outline-section");
    outResizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = outSec.getBoundingClientRect().height;
      const onMove = (ev) => {
        const h = Math.max(90, Math.min(500, startH - (ev.clientY - startY)));
        outSec.style.flex = `0 0 ${h}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });
  }

  // ===== Toolbar & Controls Binding =====
  function bindControls() {
    $("btn-toggle-sidebar").addEventListener("click", () => {
      $("workspace").classList.toggle("sidebar-hidden");
      if (cm) setTimeout(() => cm.refresh(), 40);
      if (state.pdfFitWidth) setTimeout(() => renderAllPages(), 60);
    });

    $("btn-save-top").addEventListener("click", () => saveActiveTab());
    $("btn-find-top").addEventListener("click", () => cm && cm.execCommand("find"));
    $("tb-find").addEventListener("click", () => cm && cm.execCommand("find"));
    $("tb-undo").addEventListener("click", () => cm && cm.undo());
    $("tb-redo").addEventListener("click", () => cm && cm.redo());

    $("btn-toggle-aux").addEventListener("click", async () => {
      state.showAux = !state.showAux;
      $("btn-toggle-aux").classList.toggle("active", state.showAux);
      await refreshTree();
    });

    $("btn-refresh-tree").addEventListener("click", refreshTree);
    $("tree-search").addEventListener("input", renderTree);

    $("btn-new-file").addEventListener("click", async () => {
      const rel = window.prompt("输入新建文件的相对路径（如 sections/intro.tex）：");
      if (!rel || !rel.trim()) return;
      const res = await apiPost("/api/create", { path: rel.trim(), type: "file" });
      if (!res.ok) {
        showToast(res.error || "创建失败", "err");
        return;
      }
      await refreshTree();
      await openFile(res.path, true);
      showToast(`已新建 ${res.path}`, "ok");
    });

    $("btn-toggle-outline").addEventListener("click", () => {
      const sec = $("outline-section");
      const collapsed = sec.classList.toggle("collapsed");
      $("outline-caret").textContent = collapsed ? "▸" : "▾";
    });

    // Layout buttons
    document.querySelectorAll(".layout-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".layout-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const ws = $("workspace");
        ws.classList.remove("layout-editor", "layout-pdf");
        const mode = btn.dataset.layout;
        if (mode === "editor") ws.classList.add("layout-editor");
        if (mode === "pdf") ws.classList.add("layout-pdf");
        if (cm) setTimeout(() => cm.refresh(), 50);
        if (mode !== "editor" && state.pdfFitWidth) setTimeout(() => renderAllPages(), 60);
      });
    });

    // Editor light/dark theme toggle
    $("btn-editor-theme").addEventListener("click", () => {
      const dark = document.body.classList.toggle("editor-dark");
      $("btn-editor-theme").textContent = dark ? "☾ 暗色编辑" : "☀ 亮色编辑";
    });

    // Font size controls
    const setFont = (sz) => {
      state.fontSize = Math.max(11, Math.min(22, sz));
      document.documentElement.style.setProperty("--editor-font-size", `${state.fontSize}px`);
      $("tb-font-val").textContent = `${state.fontSize}px`;
      if (cm) cm.refresh();
    };
    $("tb-font-dec").addEventListener("click", () => setFont(state.fontSize - 1));
    $("tb-font-inc").addEventListener("click", () => setFont(state.fontSize + 1));

    // Line wrapping toggle
    $("tb-wrap").addEventListener("click", () => {
      state.lineWrapping = !state.lineWrapping;
      $("tb-wrap").classList.toggle("active", state.lineWrapping);
      if (cm) cm.setOption("lineWrapping", state.lineWrapping);
    });

    // LaTeX snippet wrap buttons
    document.querySelectorAll("[data-wrap]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!cm) return;
        const [pre, post] = btn.dataset.wrap.split("|");
        const sel = cm.getSelection();
        cm.replaceSelection(`${pre}${sel}${post}`);
        if (!sel) {
          const cur = cm.getCursor();
          cm.setCursor({ line: cur.line, ch: cur.ch - post.length });
        }
        cm.focus();
      });
    });

    // Compile & Log
    $("btn-compile").addEventListener("click", triggerCompile);
    $("btn-toggle-log").addEventListener("click", () => {
      $("log-drawer").classList.toggle("hidden");
      renderLogDrawer();
    });
    $("btn-close-log").addEventListener("click", () => $("log-drawer").classList.add("hidden"));
    $("btn-log-raw").addEventListener("click", () => {
      state.showRawLog = !state.showRawLog;
      $("btn-log-raw").textContent = state.showRawLog ? "摘要视图" : "原始日志";
      renderLogDrawer();
    });

    // SyncTeX buttons
    $("btn-sync-to-pdf").addEventListener("click", syncTexToPdf);
    $("btn-sync-to-tex").addEventListener("click", () => {
      showToast("提示：在右侧 PDF 任意位置双击即可反跳回对应 TeX 代码行", "info", 2800);
    });

    // PDF navigation & zoom
    $("btn-pdf-invert").addEventListener("click", () => {
      state.pdfInverted = !state.pdfInverted;
      $("pdf-viewer-wrap").classList.toggle("pdf-inverted", state.pdfInverted);
      $("btn-pdf-invert").classList.toggle("active", state.pdfInverted);
    });
    $("btn-prev-page").addEventListener("click", () => scrollToPdfPage(state.currentPage - 1, false));
    $("btn-next-page").addEventListener("click", () => scrollToPdfPage(state.currentPage + 1, false));
    $("page-input").addEventListener("change", () => scrollToPdfPage(Number($("page-input").value) || 1, false));
    $("btn-zoom-out").addEventListener("click", () => {
      state.pdfFitWidth = false;
      state.pdfScale = Math.max(0.5, +(state.pdfScale - 0.15).toFixed(2));
      renderAllPages();
    });
    $("btn-zoom-in").addEventListener("click", () => {
      state.pdfFitWidth = false;
      state.pdfScale = Math.min(2.6, +(state.pdfScale + 0.15).toFixed(2));
      renderAllPages();
    });
    $("btn-zoom-fit").addEventListener("click", () => {
      state.pdfFitWidth = true;
      renderAllPages();
    });

    $("pdf-viewer-wrap").addEventListener("scroll", updateCurrentPageFromScroll);

    // Global keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveActiveTab();
      } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        triggerCompile();
      }
    });

    window.addEventListener("resize", () => {
      if (state.pdfFitWidth && state.pdfDoc) {
        renderAllPages();
      }
    });
  }

  // ===== Bootstrap =====
  async function boot() {
    initEditor();
    bindControls();
    setupResizers();

    try {
      const info = await apiGet("/api/info");
      state.info = info;
      state.mainTex = info.main_tex || "main.tex";
      state.pdfPath = info.pdf_path || "main.pdf";
      $("paper-title").textContent = info.title || info.project_name;
      if (info.last_compile) {
        state.lastCompile = info.last_compile;
        renderCompileStatus(info.last_compile);
      }

      await refreshTree();
      await openFile(state.mainTex, true);
      await loadPdf(false);
    } catch (err) {
      showToast(`初始化失败：${err.message}`, "err", 5000);
    }
  }

  boot();
})();
