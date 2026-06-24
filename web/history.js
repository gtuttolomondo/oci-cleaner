const state = {
  items: [],
  selectedId: "",
};

const el = {
  runtimeStatus: document.querySelector("#runtimeStatus"),
  menuButton: document.querySelector("#menuButton"),
  appMenu: document.querySelector("#appMenu"),
  refreshHistoryButton: document.querySelector("#refreshHistoryButton"),
  openInventoryButton: document.querySelector("#openInventoryButton"),
  historyCount: document.querySelector("#historyCount"),
  historyMetrics: document.querySelector("#historyMetrics"),
  historyFilter: document.querySelector("#historyFilter"),
  historyStatusFilter: document.querySelector("#historyStatusFilter"),
  historyRows: document.querySelector("#historyRows"),
  historyDetailStatus: document.querySelector("#historyDetailStatus"),
  historyDetail: document.querySelector("#historyDetail"),
  historyLog: document.querySelector("#historyLog"),
  toast: document.querySelector("#toast"),
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toast(message) {
  el.toast.textContent = message;
  el.toast.classList.add("visible");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => el.toast.classList.remove("visible"), 2600);
}

function setMenuOpen(open) {
  el.appMenu.hidden = !open;
  el.menuButton.classList.toggle("open", open);
  el.menuButton.setAttribute("aria-expanded", String(open));
}

function toggleMenu() {
  setMenuOpen(el.appMenu.hidden);
}

async function apiGet(path) {
  const response = await fetch(path);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
}

function dateTime(value) {
  if (!value) {
    return "";
  }
  const date = new Date(Number(value) * 1000);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function shortOcid(value) {
  const text = String(value || "");
  if (text.length <= 44) {
    return text;
  }
  return `${text.slice(0, 24)}...${text.slice(-14)}`;
}

function statusClass(status) {
  if (status === "completed") {
    return "safe";
  }
  if (status === "failed") {
    return "danger";
  }
  if (status === "needs_attention") {
    return "warn";
  }
  return "";
}

function modeLabel(item) {
  return item.result?.mode || `${item.options?.execute ? "execute" : "dry-run"}-${item.options?.deleteMode || "all"}`;
}

function deletedTotal(item) {
  return Number(item.counts?.deleted || 0) + Number(item.counts?.alreadyGone || 0);
}

function historyHaystack(item) {
  return [
    item.id,
    item.status,
    modeLabel(item),
    item.options?.compartmentId,
    item.options?.profile,
    item.options?.region,
    item.error,
  ].join(" ").toLowerCase();
}

function filteredItems() {
  const needle = el.historyFilter.value.trim().toLowerCase();
  const status = el.historyStatusFilter.value;
  return state.items.filter((item) => {
    if (status !== "all" && item.status !== status) {
      return false;
    }
    return !needle || historyHaystack(item).includes(needle);
  });
}

function metric(label, value, className = "") {
  return `
    <div class="history-metric ${className}">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
    </div>
  `;
}

function renderMetrics(items = state.items) {
  const completed = items.filter((item) => item.status === "completed").length;
  const attention = items.filter((item) => item.status === "needs_attention").length;
  const failed = items.filter((item) => item.status === "failed").length;
  const deleted = items.reduce((sum, item) => sum + deletedTotal(item), 0);
  el.historyMetrics.innerHTML = [
    metric("Job", items.length),
    metric("Completed", completed, "safe"),
    metric("Attention", attention, attention ? "warn" : ""),
    metric("Failed", failed, failed ? "danger" : ""),
    metric("Deleted", deleted, "safe"),
  ].join("");
}

function renderRows() {
  const items = filteredItems();
  el.historyCount.textContent = String(items.length);
  renderMetrics(items);

  if (!state.items.length) {
    el.historyRows.innerHTML = `<tr><td colspan="7" class="empty">Nessuna cancellazione registrata.</td></tr>`;
    return;
  }
  if (!items.length) {
    el.historyRows.innerHTML = `<tr><td colspan="7" class="empty">Nessun job trovato.</td></tr>`;
    return;
  }

  el.historyRows.innerHTML = items.map((item) => {
    const selected = item.id === state.selectedId ? " row-selected" : "";
    const counts = item.counts || {};
    const compartment = item.options?.compartmentId || "";
    return `
      <tr class="${selected}" data-history-id="${escapeHtml(item.id)}">
        <td>${escapeHtml(dateTime(item.updatedAt || item.createdAt))}</td>
        <td><span class="mono">${escapeHtml(modeLabel(item))}</span></td>
        <td><span class="badge ${escapeHtml(statusClass(item.status))}">${escapeHtml(item.status || "")}</span></td>
        <td><code title="${escapeHtml(compartment)}">${escapeHtml(shortOcid(compartment))}</code></td>
        <td>${escapeHtml(deletedTotal(item))}</td>
        <td>${escapeHtml(Number(counts.failed || 0))}</td>
        <td><code>${escapeHtml(item.id)}</code></td>
      </tr>
    `;
  }).join("");
}

function renderDetail(record) {
  state.selectedId = record.id || "";
  el.historyDetailStatus.textContent = record.status || "unknown";
  el.historyDetailStatus.className = `badge ${statusClass(record.status)}`;
  const counts = record.counts || {};
  const options = record.options || {};
  const result = record.result || {};
  el.historyDetail.innerHTML = `
    <div class="detail-grid">
      <div class="detail-row"><span>Job</span><code>${escapeHtml(record.id || "")}</code></div>
      <div class="detail-row"><span>Data</span><code>${escapeHtml(dateTime(record.updatedAt || record.createdAt))}</code></div>
      <div class="detail-row"><span>Mode</span><code>${escapeHtml(result.mode || modeLabel(record))}</code></div>
      <div class="detail-row"><span>Compartment</span><code>${escapeHtml(options.compartmentId || "")}</code></div>
      <div class="detail-row"><span>Profilo / region</span><code>${escapeHtml([options.profile, options.region].filter(Boolean).join(" / "))}</code></div>
      <div class="detail-row"><span>Conteggi</span><code>deleted=${escapeHtml(counts.deleted || 0)}, alreadyGone=${escapeHtml(counts.alreadyGone || 0)}, failed=${escapeHtml(counts.failed || 0)}, unsupported=${escapeHtml(counts.unsupported || 0)}</code></div>
      <div class="detail-row"><span>Selected</span><code>${escapeHtml(options.selectedResourceCount || 0)}</code></div>
      ${record.error ? `<div class="detail-row"><span>Errore</span><code>${escapeHtml(record.error)}</code></div>` : ""}
    </div>
  `;
  el.historyLog.textContent = (record.logs || [])
    .map((entry) => `${dateTime(entry.time)} ${entry.level || ""} ${entry.message || ""}`)
    .join("\n");
  renderRows();
}

async function loadHistory() {
  el.refreshHistoryButton.disabled = true;
  try {
    const data = await apiGet("/api/delete-history");
    state.items = data.items || [];
    if (state.selectedId && !state.items.some((item) => item.id === state.selectedId)) {
      state.selectedId = "";
      el.historyDetailStatus.textContent = "nessuno";
      el.historyDetailStatus.className = "badge";
      el.historyDetail.textContent = "Seleziona un job dallo storico.";
      el.historyLog.textContent = "";
    }
    renderRows();
    el.runtimeStatus.textContent = `Tracciamento locale, ${state.items.length} job`;
  } catch (error) {
    toast(error.message);
  } finally {
    el.refreshHistoryButton.disabled = false;
  }
}

async function loadHistoryDetail(historyId) {
  try {
    const record = await apiGet(`/api/delete-history/${encodeURIComponent(historyId)}`);
    renderDetail(record);
  } catch (error) {
    toast(error.message);
  }
}

el.menuButton.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleMenu();
});

el.appMenu.addEventListener("click", (event) => {
  const item = event.target.closest(".menu-item");
  if (item?.dataset.href) {
    window.location.href = item.dataset.href;
  }
  setMenuOpen(false);
});

document.addEventListener("click", (event) => {
  if (el.appMenu.hidden) {
    return;
  }
  if (!event.target.closest(".topbar")) {
    setMenuOpen(false);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setMenuOpen(false);
  }
});

el.refreshHistoryButton.addEventListener("click", loadHistory);
el.openInventoryButton.addEventListener("click", () => {
  window.location.href = "/";
});
el.historyFilter.addEventListener("input", renderRows);
el.historyStatusFilter.addEventListener("change", renderRows);
el.historyRows.addEventListener("click", (event) => {
  const row = event.target.closest("[data-history-id]");
  if (row) {
    loadHistoryDetail(row.dataset.historyId);
  }
});

loadHistory();
