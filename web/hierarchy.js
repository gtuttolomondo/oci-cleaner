const STORAGE_KEY = "oci-cleaner-ui-settings-v1";

const state = {
  configProfiles: [],
  subscribedRegions: [],
  compartments: [],
  rootCompartmentId: "",
  selectedCompartmentId: "",
};

const el = {
  runtimeStatus: document.querySelector("#runtimeStatus"),
  menuButton: document.querySelector("#menuButton"),
  appMenu: document.querySelector("#appMenu"),
  configBadge: document.querySelector("#configBadge"),
  auth: document.querySelector("#auth"),
  region: document.querySelector("#region"),
  profile: document.querySelector("#profile"),
  profileOptions: document.querySelector("#profileOptions"),
  configFile: document.querySelector("#configFile"),
  configBrowseButton: document.querySelector("#configBrowseButton"),
  configFilePicker: document.querySelector("#configFilePicker"),
  rootCompartmentId: document.querySelector("#rootCompartmentId"),
  selectedCompartmentLabel: document.querySelector("#selectedCompartmentLabel"),
  selectedCompartmentId: document.querySelector("#selectedCompartmentId"),
  hierarchyLoadButton: document.querySelector("#hierarchyLoadButton"),
  refreshHierarchyButton: document.querySelector("#refreshHierarchyButton"),
  useInventoryButton: document.querySelector("#useInventoryButton"),
  openInventoryButton: document.querySelector("#openInventoryButton"),
  healthButton: document.querySelector("#healthButton"),
  hierarchyStats: document.querySelector("#hierarchyStats"),
  hierarchyMeta: document.querySelector("#hierarchyMeta"),
  hierarchyCount: document.querySelector("#hierarchyCount"),
  compartmentHierarchy: document.querySelector("#compartmentHierarchy"),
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

async function apiPost(path, payload) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
}

async function apiGet(path) {
  const response = await fetch(path);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
}

function storedSettings() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) || {} : {};
  } catch {
    return {};
  }
}

function readOptions() {
  return {
    auth: el.auth.value,
    region: el.region.value.trim(),
    profile: el.profile.value.trim(),
    configFile: el.configFile.value.trim(),
    rootCompartmentId: el.rootCompartmentId.value.trim(),
    compartmentId: state.selectedCompartmentId || storedSettings().compartmentId || "",
  };
}

function persistSettings(extra = {}) {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...storedSettings(),
        ...readOptions(),
        ...extra,
      }),
    );
  } catch {
    // Local persistence is a convenience only.
  }
}

function assignValue(element, value) {
  if (element && value !== undefined && value !== null) {
    element.value = String(value);
  }
}

function restoreSettings() {
  const settings = storedSettings();
  assignValue(el.auth, settings.auth);
  setRegionValue(settings.region || "");
  assignValue(el.profile, settings.profile || "DEFAULT");
  assignValue(el.configFile, settings.configFile);
  assignValue(el.rootCompartmentId, settings.rootCompartmentId);
  state.rootCompartmentId = settings.rootCompartmentId || "";
  state.selectedCompartmentId = settings.compartmentId || "";
  renderSelectedCompartment();
}

function regionOptionLabel(region) {
  const pieces = [region.name];
  if (region.key) {
    pieces.push(region.key);
  }
  if (region.isHomeRegion) {
    pieces.push("home");
  }
  if (region.status && region.status !== "READY") {
    pieces.push(region.status);
  }
  return pieces.join(" - ");
}

function renderRegionOptions(selectedRegion = el.region.value.trim()) {
  const selected = selectedRegion || "";
  const seen = new Set();
  const options = [`<option value="">Seleziona region</option>`];

  state.subscribedRegions.forEach((region) => {
    if (!region.name || seen.has(region.name)) {
      return;
    }
    seen.add(region.name);
    const selectedAttr = region.name === selected ? " selected" : "";
    options.push(
      `<option value="${escapeHtml(region.name)}"${selectedAttr}>${escapeHtml(regionOptionLabel(region))}</option>`,
    );
  });

  if (selected && !seen.has(selected)) {
    options.push(`<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)} (config)</option>`);
  }

  el.region.innerHTML = options.join("");
  el.region.value = selected;
}

function setRegionValue(region) {
  renderRegionOptions(String(region || "").trim());
}

function preferredRegionFromSubscriptions(fallback = "") {
  const current = String(fallback || "").trim();
  if (!state.subscribedRegions.length) {
    return current;
  }
  if (current && state.subscribedRegions.some((region) => region.name === current)) {
    return current;
  }
  const home = state.subscribedRegions.find((region) => region.isHomeRegion);
  return home?.name || state.subscribedRegions[0]?.name || "";
}

function renderProfileOptions() {
  el.profileOptions.innerHTML = state.configProfiles
    .map((profile) => {
      const label = profile.region ? ` label="${escapeHtml(profile.region)}"` : "";
      return `<option value="${escapeHtml(profile.name)}"${label}></option>`;
    })
    .join("");
}

function profileMetadata(name = el.profile.value.trim()) {
  return state.configProfiles.find((profile) => profile.name === name);
}

function syncRegionFromProfile(force = false) {
  const profile = profileMetadata();
  if (profile?.region && (force || !el.region.value.trim())) {
    setRegionValue(profile.region);
  }
}

function syncRootFromProfile(force = false) {
  const profile = profileMetadata();
  const rootId = profile?.tenancy || state.rootCompartmentId || "";
  if (rootId && (force || !el.rootCompartmentId.value.trim())) {
    el.rootCompartmentId.value = rootId;
    state.rootCompartmentId = rootId;
  }
}

async function loadSubscribedRegions({ silent = false } = {}) {
  syncRootFromProfile(false);
  const previousRegion = el.region.value.trim() || profileMetadata()?.region || "";
  renderRegionOptions(previousRegion);

  const options = readOptions();
  if (!options.rootCompartmentId) {
    state.subscribedRegions = [];
    renderRegionOptions(previousRegion);
    return;
  }

  el.region.disabled = true;
  try {
    const data = await apiPost("/api/regions", options);
    state.rootCompartmentId = data.rootCompartmentId || options.rootCompartmentId;
    el.rootCompartmentId.value = state.rootCompartmentId;
    state.subscribedRegions = data.regions || [];
    renderRegionOptions(preferredRegionFromSubscriptions(previousRegion || data.region));
    persistSettings();
    if (!silent) {
      toast(`Regioni disponibili: ${state.subscribedRegions.length}.`);
    }
  } catch (error) {
    state.subscribedRegions = [];
    renderRegionOptions(previousRegion);
    if (!silent) {
      toast(error.message);
    }
  } finally {
    el.region.disabled = false;
  }
}

function applyConfigMetadata(data, { force = false, notify = false } = {}) {
  if (data.configFile && (force || !el.configFile.value.trim())) {
    el.configFile.value = data.configFile;
  }

  state.configProfiles = data.profiles || [];
  renderProfileOptions();

  if (data.selectedProfile && (force || !el.profile.value.trim() || el.profile.value === "DEFAULT")) {
    el.profile.value = data.selectedProfile;
  }

  syncRegionFromProfile(force);
  state.rootCompartmentId = data.rootCompartmentId || profileMetadata()?.tenancy || "";
  syncRootFromProfile(force);
  loadSubscribedRegions({ silent: !notify });

  if (notify) {
    const profile = el.profile.value.trim() || "DEFAULT";
    toast(`Config caricato: ${profile}.`);
  }
  persistSettings();
}

async function loadDefaultConfig() {
  try {
    const data = await apiGet("/api/config-file/default");
    applyConfigMetadata(data);
  } catch {
    // The page can still run with manually entered config values.
  }
}

async function uploadConfigFile(file) {
  if (!file) {
    return;
  }
  if (file.size > 480 * 1024) {
    toast("Config troppo grande.");
    return;
  }

  setButtonBusy(el.configBrowseButton, true, "Load...");
  try {
    const content = await file.text();
    const data = await apiPost("/api/config-file", {
      filename: file.name,
      content,
    });
    state.compartments = [];
    state.selectedCompartmentId = "";
    applyConfigMetadata(data, { force: true, notify: true });
    renderCompartmentHierarchy();
    renderSelectedCompartment();
  } catch (error) {
    toast(error.message);
  } finally {
    el.configFilePicker.value = "";
    setButtonBusy(el.configBrowseButton, false);
  }
}

function setButtonBusy(button, busy, label) {
  if (!button) {
    return;
  }
  if (!button.dataset.label) {
    button.dataset.label = button.textContent;
  }
  button.disabled = busy;
  button.textContent = busy ? label : button.dataset.label;
}

function shortOcid(value) {
  const text = String(value || "");
  if (text.length <= 44) {
    return text;
  }
  return `${text.slice(0, 24)}...${text.slice(-14)}`;
}

function compartmentLabelById(compartmentId) {
  const compartment = state.compartments.find((item) => item.id === compartmentId);
  return compartment?.path || shortOcid(compartmentId) || "nessuno";
}

function renderSelectedCompartment() {
  const selected = state.selectedCompartmentId || "";
  el.selectedCompartmentLabel.textContent = selected ? compartmentLabelById(selected) : "nessuno";
  el.selectedCompartmentId.textContent = selected ? shortOcid(selected) : "";
  el.selectedCompartmentId.title = selected;
}

function sortedCompartmentItems(items) {
  return [...items].sort((left, right) => {
    if (left.isRoot !== right.isRoot) {
      return left.isRoot ? -1 : 1;
    }
    return String(left.path || left.name || left.id).localeCompare(String(right.path || right.name || right.id));
  });
}

function buildCompartmentTree() {
  const items = sortedCompartmentItems(state.compartments);
  const byId = new Map(items.map((item) => [item.id, item]));
  const childrenByParent = new Map();
  const roots = [];

  items.forEach((item) => {
    const parentId = item.parentId || "";
    if (item.isRoot || !parentId || parentId === item.id || !byId.has(parentId)) {
      roots.push(item);
      return;
    }
    if (!childrenByParent.has(parentId)) {
      childrenByParent.set(parentId, []);
    }
    childrenByParent.get(parentId).push(item);
  });

  childrenByParent.forEach((children) => {
    children.sort((left, right) => String(left.name || left.path).localeCompare(String(right.name || right.path)));
  });

  return { roots, childrenByParent, byId };
}

function compartmentDepth(item, byId) {
  let depth = 0;
  let current = item;
  const seen = new Set([item.id]);
  while (current?.parentId && byId.has(current.parentId) && !seen.has(current.parentId)) {
    depth += 1;
    current = byId.get(current.parentId);
    seen.add(current.id);
    if (depth > 50) {
      break;
    }
  }
  return depth;
}

function hierarchyStateClass(lifecycleState) {
  const normalized = String(lifecycleState || "").toLowerCase();
  if (normalized === "active") {
    return "active";
  }
  if (["deleted", "deleting", "terminated", "terminating"].includes(normalized)) {
    return "terminal";
  }
  return "";
}

function renderCompartmentNode(item, childrenByParent, seen = new Set()) {
  const id = String(item.id || "");
  if (!id || seen.has(id)) {
    return "";
  }

  const branchSeen = new Set(seen);
  branchSeen.add(id);
  const children = childrenByParent.get(id) || [];
  const selected = id === state.selectedCompartmentId;
  const lifecycle = item.lifecycleState || "UNKNOWN";
  const stateClass = hierarchyStateClass(lifecycle);
  const childLabel = children.length === 1 ? "1 child" : `${children.length} child`;
  const childrenHtml = children.length
    ? `<ul>${children.map((child) => renderCompartmentNode(child, childrenByParent, branchSeen)).join("")}</ul>`
    : "";

  return `
    <li>
      <div class="hierarchy-node${item.isRoot ? " root" : ""}${selected ? " selected" : ""}">
        <button class="hierarchy-select" type="button" data-hierarchy-select="${escapeHtml(id)}">
          <span>${escapeHtml(item.name || id)}</span>
          <small>${escapeHtml(item.path || item.name || id)}</small>
        </button>
        <div class="hierarchy-node-meta">
          ${item.isRoot ? `<span class="status-badge root">root</span>` : ""}
          <span class="status-badge ${escapeHtml(stateClass)}">${escapeHtml(lifecycle)}</span>
          ${children.length ? `<span class="status-badge child-count">${escapeHtml(childLabel)}</span>` : ""}
          <code title="${escapeHtml(id)}">${escapeHtml(shortOcid(id))}</code>
        </div>
      </div>
      ${childrenHtml}
    </li>
  `;
}

function renderCompartmentHierarchy() {
  const items = state.compartments || [];
  el.hierarchyCount.textContent = String(items.length);

  if (!items.length) {
    el.hierarchyStats.innerHTML = "";
    const rootId = el.rootCompartmentId.value.trim();
    el.hierarchyMeta.textContent = rootId
      ? "Nessun dato caricato. Usa Carica gerarchia per recuperare i compartments dal config selezionato."
      : "Seleziona o carica un config OCI con tenancy OCID prima di recuperare la gerarchia.";
    el.compartmentHierarchy.innerHTML = `<div class="empty">Nessuna gerarchia caricata.</div>`;
    renderSelectedCompartment();
    return;
  }

  const { roots, childrenByParent, byId } = buildCompartmentTree();
  const root = roots.find((item) => item.isRoot) || roots[0];
  const activeCount = items.filter((item) => String(item.lifecycleState || "").toLowerCase() === "active").length;
  const maxDepth = Math.max(0, ...items.map((item) => compartmentDepth(item, byId)));
  const leafCount = items.filter((item) => !(childrenByParent.get(item.id) || []).length).length;

  el.hierarchyStats.innerHTML = `
    <div class="hierarchy-stat"><span>Totale</span><strong>${items.length}</strong></div>
    <div class="hierarchy-stat"><span>Attivi</span><strong>${activeCount}</strong></div>
    <div class="hierarchy-stat"><span>Foglie</span><strong>${leafCount}</strong></div>
    <div class="hierarchy-stat"><span>Livelli</span><strong>${maxDepth + 1}</strong></div>
  `;
  el.hierarchyMeta.innerHTML = `
    Root: <strong>${escapeHtml(root?.name || shortOcid(state.rootCompartmentId))}</strong>
    &middot; Region: <strong>${escapeHtml(el.region.value.trim() || "non impostata")}</strong>
    &middot; Selezionato: <strong>${escapeHtml(compartmentLabelById(state.selectedCompartmentId))}</strong>
  `;
  el.compartmentHierarchy.innerHTML = `
    <ul class="hierarchy-tree">
      ${roots.map((item) => renderCompartmentNode(item, childrenByParent)).join("")}
    </ul>
  `;
  renderSelectedCompartment();
}

async function loadCompartments() {
  const options = readOptions();
  if (!options.rootCompartmentId) {
    toast("Root tenancy OCID mancante nel config.");
    renderCompartmentHierarchy();
    return;
  }

  [el.hierarchyLoadButton, el.refreshHierarchyButton].forEach((button) => setButtonBusy(button, true, "Carico..."));
  try {
    const data = await apiPost("/api/compartments", options);
    state.rootCompartmentId = data.rootCompartmentId || options.rootCompartmentId;
    el.rootCompartmentId.value = state.rootCompartmentId;
    if (data.region && !el.region.value.trim()) {
      setRegionValue(data.region);
    }
    state.compartments = data.compartments || [];
    if (state.selectedCompartmentId && !state.compartments.some((item) => item.id === state.selectedCompartmentId)) {
      state.selectedCompartmentId = "";
      persistSettings({ compartmentId: "" });
    }
    renderCompartmentHierarchy();
    persistSettings();
    toast(`Compartments: ${state.compartments.length}.`);
  } catch (error) {
    renderCompartmentHierarchy();
    el.hierarchyMeta.textContent = `Errore recupero compartments: ${error.message}`;
    toast(error.message);
  } finally {
    [el.hierarchyLoadButton, el.refreshHierarchyButton].forEach((button) => setButtonBusy(button, false));
  }
}

function selectCompartment(compartmentId) {
  state.selectedCompartmentId = compartmentId || "";
  persistSettings({ compartmentId: state.selectedCompartmentId });
  renderCompartmentHierarchy();
  toast("Compartment salvato per l'inventory.");
}

async function checkHealth() {
  try {
    const health = await apiGet("/api/health");
    el.runtimeStatus.textContent = `Pagina dedicata, ${health.status}`;
    toast("Health OK.");
  } catch (error) {
    el.runtimeStatus.textContent = "Health check failed";
    toast(error.message);
  }
}

function updateAuthBadge() {
  el.configBadge.textContent = el.auth.options[el.auth.selectedIndex].textContent;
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

el.configBrowseButton.addEventListener("click", () => el.configFilePicker.click());
el.configFilePicker.addEventListener("change", (event) => uploadConfigFile(event.target.files?.[0]));
el.hierarchyLoadButton.addEventListener("click", loadCompartments);
el.refreshHierarchyButton.addEventListener("click", loadCompartments);
el.useInventoryButton.addEventListener("click", () => {
  persistSettings();
  window.location.href = "/";
});
el.openInventoryButton.addEventListener("click", () => {
  persistSettings();
  window.location.href = "/";
});
el.healthButton.addEventListener("click", checkHealth);

el.compartmentHierarchy.addEventListener("click", (event) => {
  const selector = event.target.closest("[data-hierarchy-select]");
  if (selector) {
    selectCompartment(selector.dataset.hierarchySelect);
  }
});

el.auth.addEventListener("change", () => {
  updateAuthBadge();
  loadSubscribedRegions({ silent: false });
  persistSettings();
});
el.rootCompartmentId.addEventListener("input", () => {
  state.rootCompartmentId = el.rootCompartmentId.value.trim();
  persistSettings();
});
el.rootCompartmentId.addEventListener("change", () => loadSubscribedRegions({ silent: false }));
el.profile.addEventListener("change", () => {
  syncRegionFromProfile(true);
  syncRootFromProfile(true);
  loadSubscribedRegions({ silent: false });
  persistSettings();
});
el.region.addEventListener("change", persistSettings);
el.configFile.addEventListener("change", persistSettings);

restoreSettings();
updateAuthBadge();
renderCompartmentHierarchy();
loadDefaultConfig();
checkHealth();
