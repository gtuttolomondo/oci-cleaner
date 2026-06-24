const state = {
  resources: [],
  summary: null,
  inventoryLoaded: false,
  inventoryScopeId: "",
  inventoryScopeKind: "",
  scannedCompartmentId: "",
  scannedCompartmentLabel: "",
  deletePlanMode: "all",
  deletePlanGeneratedAt: "",
  deletePlanCompartmentId: "",
  deleteProgress: {},
  activeDeleteJobId: "",
  deleteJobStatus: "",
  lastGeneratedQuery: "",
  configProfiles: [],
  subscribedRegions: [],
  compartments: [],
  rootCompartmentId: "",
  activePage: "inventory",
  activeTypeCategory: "",
  collapsedTypeCategories: new Set(),
  selectedIds: new Set(),
  detailResourceId: "",
  sortKey: "deletePriority",
  sortDirection: "asc",
  pollTimer: null,
};

const STORAGE_KEY = "oci-cleaner-ui-settings-v1";

const RESOURCE_SERVICE_CATEGORIES = [
  {
    id: "network",
    label: "Network",
    exact: [
      "vcn",
      "subnet",
      "securitylist",
      "routetable",
      "dhcpoptions",
      "internetgateway",
      "natgateway",
      "servicegateway",
      "localpeeringgateway",
      "remotepeeringconnection",
      "ipsecconnection",
      "drgattachment",
      "drg",
      "cpe",
      "publicip",
      "privateip",
      "vnic",
      "vnicattachment",
      "networksecuritygroup",
      "vlan",
      "vtap",
      "capturefilter",
      "dnsresolver",
      "dnsview",
    ],
  },
  {
    id: "compute",
    label: "Compute",
    exact: [
      "instance",
      "consolehistory",
      "instanceconsoleconnection",
      "image",
      "customimage",
      "resourceschedule",
    ],
  },
  {
    id: "storage",
    label: "Storage",
    exact: [
      "bucket",
      "bootvolume",
      "volume",
      "volumebackup",
      "bootvolumebackup",
      "volumegroup",
      "volumegroupbackup",
      "volumebackuppolicy",
      "filesystem",
      "mounttarget",
      "export",
      "snapshot",
    ],
  },
  {
    id: "database",
    label: "Database",
    exact: ["autonomousdatabase", "dbsystem", "backup", "databasebackup"],
  },
  {
    id: "security",
    label: "Security",
    exact: [
      "vault",
      "key",
      "webappfirewallpolicy",
      "cloudguardtarget",
      "cloudguarddetectorrecipe",
      "cloudguardresponderrecipe",
      "cloudguardmanagedlist",
      "datasafemaskpolicyhealthreport",
      "datasafemaskingpolicyhealthreport",
      "datasafediscoveryjob",
      "datasafemaskingreport",
      "datasafemaskingpolicy",
      "datasafesensitivedatamodel",
      "datasafelibrarymaskingformat",
    ],
    prefixes: ["datasafe", "cloudguard"],
  },
  {
    id: "identity",
    label: "Identity",
    exact: [
      "policy",
      "user",
      "group",
      "compartment",
      "dynamicresourcegroup",
      "identityprovider",
    ],
  },
  {
    id: "containers",
    label: "Containers",
    exact: ["containerimage", "containerrepo", "cluster", "nodepool"],
  },
  {
    id: "apps",
    label: "Apps & Dev",
    exact: [
      "app",
      "function",
      "functionsfunction",
      "application",
      "functionsapplication",
      "apideployment",
      "apigateway",
      "gateway",
      "devopsrepository",
      "datascienceproject",
    ],
  },
  {
    id: "observability",
    label: "Observability",
    exact: [
      "log",
      "loggroup",
      "serviceconnector",
      "topic",
      "onstopic",
      "onssubscription",
      "stream",
      "streampool",
    ],
  },
  {
    id: "dns",
    label: "DNS",
    exact: ["zone", "dnszone", "customerdnszone", "emaildomain", "emailsender"],
  },
  {
    id: "governance",
    label: "Governance",
    exact: [
      "tagnamespace",
      "tagdefault",
      "aqcsgovernanceinstance",
      "osmhsoftwareresource",
      "osmhprofile",
    ],
    prefixes: ["osmh"],
  },
];

const RESOURCE_CATEGORY_FALLBACK = {
  id: "other",
  label: "Altro",
  exact: [],
};

const DELETE_PLAN_NOTES = {
  apideployment: {
    reason: "Deployment prima del gateway API che lo espone.",
    dependencies: ["apiGateway/gateway"],
  },
  function: {
    reason: "Function prima dell'application contenitore.",
    dependencies: ["application"],
  },
  loadbalancer: {
    reason: "Load balancer prima di subnet e VCN per liberare le dipendenze di rete.",
    dependencies: ["subnet", "vcn", "privateIp"],
  },
  networkloadbalancer: {
    reason: "Network load balancer prima di subnet e VCN per liberare le dipendenze di rete.",
    dependencies: ["subnet", "vcn", "privateIp"],
  },
  application: {
    reason: "Application dopo le function e prima delle dipendenze di rete.",
    dependencies: ["function", "subnet", "vcn"],
  },
  apigateway: {
    reason: "Gateway API dopo i deployment e prima delle dipendenze di rete.",
    dependencies: ["apiDeployment", "subnet", "vcn"],
  },
  gateway: {
    reason: "Gateway API dopo i deployment e prima delle dipendenze di rete.",
    dependencies: ["apiDeployment", "subnet", "vcn"],
  },
  nodepool: {
    reason: "Node pool prima del cluster OKE.",
    dependencies: ["cluster", "subnet", "vcn"],
  },
  cluster: {
    reason: "Cluster OKE dopo i node pool e prima delle risorse di rete.",
    dependencies: ["nodePool", "subnet", "vcn"],
  },
  instance: {
    reason: "Compute instance prima di attachment, volumi e risorse di rete.",
    dependencies: ["vnicAttachment", "volumeAttachment", "bootVolumeAttachment", "subnet"],
  },
  vnicattachment: {
    reason: "Detach VNIC prima di cancellare IP, subnet e VCN.",
    dependencies: ["instance", "privateIp", "subnet", "vcn"],
  },
  volumeattachment: {
    reason: "Detach volume prima di cancellare il volume.",
    dependencies: ["instance", "volume"],
  },
  bootvolumeattachment: {
    reason: "Detach boot volume prima di cancellare il boot volume.",
    dependencies: ["instance", "bootVolume"],
  },
  dbsystem: {
    reason: "DB system prima di subnet e VCN.",
    dependencies: ["subnet", "vcn", "backup"],
  },
  autonomousdatabase: {
    reason: "Autonomous Database prima di backup e dipendenze di rete.",
    dependencies: ["backup", "subnet", "vcn"],
  },
  datasafemaskpolicyhealthreport: {
    reason: "Health report Data Safe prima della masking policy che lo ha generato.",
    dependencies: ["dataSafeMaskingPolicy"],
  },
  datasafemaskingpolicyhealthreport: {
    reason: "Health report Data Safe prima della masking policy che lo ha generato.",
    dependencies: ["dataSafeMaskingPolicy"],
  },
  maskingpolicyhealthreport: {
    reason: "Health report Data Safe prima della masking policy che lo ha generato.",
    dependencies: ["maskingPolicy"],
  },
  datasafemaskingreport: {
    reason: "Masking report Data Safe prima della masking policy correlata.",
    dependencies: ["dataSafeMaskingPolicy"],
  },
  maskingreport: {
    reason: "Masking report Data Safe prima della masking policy correlata.",
    dependencies: ["maskingPolicy"],
  },
  datasafediscoveryjob: {
    reason: "Discovery job Data Safe prima del sensitive data model prodotto o aggiornato.",
    dependencies: ["dataSafeSensitiveDataModel"],
  },
  discoveryjob: {
    reason: "Discovery job Data Safe prima del sensitive data model prodotto o aggiornato.",
    dependencies: ["sensitiveDataModel"],
  },
  datasafemaskingpolicy: {
    reason: "Masking policy Data Safe prima di sensitive data model e library masking format referenziati.",
    dependencies: ["dataSafeSensitiveDataModel", "dataSafeLibraryMaskingFormat"],
  },
  maskingpolicy: {
    reason: "Masking policy Data Safe prima di sensitive data model e library masking format referenziati.",
    dependencies: ["sensitiveDataModel", "libraryMaskingFormat"],
  },
  datasafesensitivedatamodel: {
    reason: "Sensitive data model Data Safe dopo discovery job e masking policy che lo usano.",
    dependencies: ["dataSafeDiscoveryJob", "dataSafeMaskingPolicy"],
  },
  sensitivedatamodel: {
    reason: "Sensitive data model Data Safe dopo discovery job e masking policy che lo usano.",
    dependencies: ["discoveryJob", "maskingPolicy"],
  },
  datasafelibrarymaskingformat: {
    reason: "Library masking format Data Safe dopo le masking policy che possono referenziarlo.",
    dependencies: ["dataSafeMaskingPolicy"],
  },
  librarymaskingformat: {
    reason: "Library masking format Data Safe dopo le masking policy che possono referenziarlo.",
    dependencies: ["maskingPolicy"],
  },
  bucket: {
    reason: "Bucket dopo la pulizia best-effort dei contenuti quando purge e' attivo.",
    dependencies: ["objects", "object versions", "retention rules", "pre-auth requests"],
  },
  stream: {
    reason: "Stream prima dello stream pool.",
    dependencies: ["streamPool"],
  },
  topic: {
    reason: "Topic Notifications indipendente, cancellabile prima delle risorse contenitore.",
    dependencies: [],
  },
  backup: {
    reason: "Backup prima delle risorse principali correlate.",
    dependencies: ["database", "dbSystem"],
  },
  databasebackup: {
    reason: "Database backup prima delle risorse database correlate.",
    dependencies: ["database", "dbSystem"],
  },
  volumegroupbackup: {
    reason: "Backup del volume group prima del volume group.",
    dependencies: ["volumeGroup"],
  },
  volumegroup: {
    reason: "Volume group prima dei singoli volumi.",
    dependencies: ["volume"],
  },
  bootvolumebackup: {
    reason: "Boot volume backup prima del boot volume.",
    dependencies: ["bootVolume"],
  },
  volumebackup: {
    reason: "Volume backup prima del volume.",
    dependencies: ["volume"],
  },
  bootvolume: {
    reason: "Boot volume dopo detach e backup.",
    dependencies: ["bootVolumeAttachment", "bootVolumeBackup"],
  },
  volume: {
    reason: "Volume dopo detach e backup.",
    dependencies: ["volumeAttachment", "volumeBackup"],
  },
  mounttarget: {
    reason: "Mount target dopo File Storage export e prima della rete.",
    dependencies: ["export", "subnet", "vcn"],
  },
  export: {
    reason: "Export File Storage prima di file system e mount target.",
    dependencies: ["fileSystem", "mountTarget"],
  },
  snapshot: {
    reason: "Snapshot File Storage prima del file system.",
    dependencies: ["fileSystem"],
  },
  filesystem: {
    reason: "File system dopo export e snapshot.",
    dependencies: ["export", "snapshot", "mountTarget"],
  },
  privateip: {
    reason: "Private IP prima di subnet e VCN.",
    dependencies: ["subnet", "vcn"],
  },
  publicip: {
    reason: "Public IP prima di gateway e VCN.",
    dependencies: ["internetGateway", "vcn"],
  },
  subnet: {
    reason: "Subnet dopo workload, IP, load balancer e mount target; prima del VCN.",
    dependencies: ["instance", "loadBalancer", "mountTarget", "privateIp", "vcn"],
  },
  networksecuritygroup: {
    reason: "Network Security Group dopo le risorse che lo usano e prima del VCN.",
    dependencies: ["vnicAttachment", "loadBalancer", "vcn"],
  },
  ipsecconnection: {
    reason: "IPSec connection prima di CPE e DRG.",
    dependencies: ["cpe", "drg"],
  },
  localpeeringgateway: {
    reason: "Local peering gateway prima del VCN.",
    dependencies: ["vcn"],
  },
  remotepeeringconnection: {
    reason: "Remote peering connection prima del DRG.",
    dependencies: ["drg"],
  },
  drgattachment: {
    reason: "DRG attachment prima del DRG.",
    dependencies: ["drg"],
  },
  internetgateway: {
    reason: "Gateway di rete dopo subnet e route dipendenti; prima del VCN.",
    dependencies: ["routeTable", "vcn"],
  },
  natgateway: {
    reason: "NAT gateway dopo subnet e route dipendenti; prima del VCN.",
    dependencies: ["routeTable", "vcn"],
  },
  servicegateway: {
    reason: "Service gateway dopo subnet e route dipendenti; prima del VCN.",
    dependencies: ["routeTable", "vcn"],
  },
  routetable: {
    reason: "Route table dopo gateway e prima del VCN.",
    dependencies: ["internetGateway", "natGateway", "serviceGateway", "vcn"],
  },
  securitylist: {
    reason: "Security list dopo subnet e prima del VCN.",
    dependencies: ["subnet", "vcn"],
  },
  dhcpoptions: {
    reason: "DHCP options dopo subnet e prima del VCN.",
    dependencies: ["subnet", "vcn"],
  },
  cpe: {
    reason: "CPE dopo IPSec connection.",
    dependencies: ["ipSecConnection"],
  },
  drg: {
    reason: "DRG dopo attachment e peering.",
    dependencies: ["drgAttachment", "remotePeeringConnection"],
  },
  vcn: {
    reason: "VCN per ultimo, dopo subnet, gateway, route, security list e DHCP options.",
    dependencies: ["subnet", "internetGateway", "natGateway", "routeTable", "securityList", "dhcpOptions"],
  },
  zone: {
    reason: "DNS zone dopo le risorse che possono referenziarla.",
    dependencies: [],
  },
  dnszone: {
    reason: "DNS zone dopo le risorse che possono referenziarla.",
    dependencies: [],
  },
  streampool: {
    reason: "Stream pool dopo gli stream.",
    dependencies: ["stream"],
  },
};

const DEFAULT_DELETE_PLAN_NOTE = {
  reason: "Ordine derivato dalla priorita di delete configurata.",
  dependencies: [],
};

const el = {
  runtimeStatus: document.querySelector("#runtimeStatus"),
  menuButton: document.querySelector("#menuButton"),
  appMenu: document.querySelector("#appMenu"),
  menuItems: document.querySelectorAll(".menu-item"),
  appShell: document.querySelector("#appShell"),
  hierarchyPage: document.querySelector("#hierarchyPage"),
  hierarchyLoadButton: document.querySelector("#hierarchyLoadButton"),
  hierarchyBackButton: document.querySelector("#hierarchyBackButton"),
  hierarchyStats: document.querySelector("#hierarchyStats"),
  hierarchyMeta: document.querySelector("#hierarchyMeta"),
  hierarchyCount: document.querySelector("#hierarchyCount"),
  compartmentHierarchy: document.querySelector("#compartmentHierarchy"),
  configBadge: document.querySelector("#configBadge"),
  modeBadge: document.querySelector("#modeBadge"),
  rootCompartmentId: document.querySelector("#rootCompartmentId"),
  compartmentId: document.querySelector("#compartmentId"),
  compartmentSelect: document.querySelector("#compartmentSelect"),
  compartmentCount: document.querySelector("#compartmentCount"),
  loadCompartmentsButton: document.querySelector("#loadCompartmentsButton"),
  auth: document.querySelector("#auth"),
  region: document.querySelector("#region"),
  profile: document.querySelector("#profile"),
  profileOptions: document.querySelector("#profileOptions"),
  configFile: document.querySelector("#configFile"),
  configBrowseButton: document.querySelector("#configBrowseButton"),
  configFilePicker: document.querySelector("#configFilePicker"),
  includeChildCompartments: document.querySelector("#includeChildCompartments"),
  verbose: document.querySelector("#verbose"),
  maxPasses: document.querySelector("#maxPasses"),
  waitSeconds: document.querySelector("#waitSeconds"),
  purgeBucketContents: document.querySelector("#purgeBucketContents"),
  execute: document.querySelector("#execute"),
  confirm: document.querySelector("#confirm"),
  inventoryButton: document.querySelector("#inventoryButton"),
  deleteSelectedButton: document.querySelector("#deleteSelectedButton"),
  deleteAllButton: document.querySelector("#deleteAllButton"),
  singleResourceLookup: document.querySelector("#singleResourceLookup"),
  singleResourceSearchButton: document.querySelector("#singleResourceSearchButton"),
  singleResourceHint: document.querySelector("#singleResourceHint"),
  selectedCount: document.querySelector("#selectedCount"),
  planGuard: document.querySelector("#planGuard"),
  selectVisibleResources: document.querySelector("#selectVisibleResources"),
  exportJsonButton: document.querySelector("#exportJsonButton"),
  exportCsvButton: document.querySelector("#exportCsvButton"),
  healthButton: document.querySelector("#healthButton"),
  inventoryUpdated: document.querySelector("#inventoryUpdated"),
  scanScope: document.querySelector("#scanScope"),
  metrics: document.querySelector("#metrics"),
  typeCounters: document.querySelector("#typeCounters"),
  resourceFilter: document.querySelector("#resourceFilter"),
  typeFilter: document.querySelector("#typeFilter"),
  nameFilter: document.querySelector("#nameFilter"),
  ocidFilter: document.querySelector("#ocidFilter"),
  lifecycleFilter: document.querySelector("#lifecycleFilter"),
  compartmentFilter: document.querySelector("#compartmentFilter"),
  supportFilter: document.querySelector("#supportFilter"),
  stateFilter: document.querySelector("#stateFilter"),
  sortButtons: document.querySelectorAll("[data-sort]"),
  resourceRows: document.querySelector("#resourceRows"),
  resourceDetail: document.querySelector("#resourceDetail"),
  detailStatus: document.querySelector("#detailStatus"),
  planStatus: document.querySelector("#planStatus"),
  planMeta: document.querySelector("#planMeta"),
  planSummary: document.querySelector("#planSummary"),
  deletePlan: document.querySelector("#deletePlan"),
  planAllButton: document.querySelector("#planAllButton"),
  planSelectedButton: document.querySelector("#planSelectedButton"),
  refreshPlanButton: document.querySelector("#refreshPlanButton"),
  ociQuery: document.querySelector("#ociQuery"),
  queryLimit: document.querySelector("#queryLimit"),
  searchButton: document.querySelector("#searchButton"),
  queryCount: document.querySelector("#queryCount"),
  jobStatus: document.querySelector("#jobStatus"),
  jobMeta: document.querySelector("#jobMeta"),
  jobLog: document.querySelector("#jobLog"),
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

function activateMenuItem(page, scrollTarget = "") {
  const normalizedPage = page || "inventory";
  const normalizedTarget = normalizedPage === "inventory" ? (scrollTarget || ".summary-panel") : "";
  el.menuItems.forEach((item) => {
    const itemPage = item.dataset.pageTarget || "inventory";
    const itemTarget = item.dataset.scrollTarget || "";
    const active = normalizedPage === "inventory"
      ? itemPage === "inventory" && itemTarget === normalizedTarget
      : itemPage === normalizedPage;
    item.classList.toggle("active", active);
  });
}

function showPage(page = "inventory", scrollTarget = "") {
  state.activePage = page;
  const isHierarchy = page === "hierarchy";
  if (isHierarchy && !el.hierarchyPage) {
    window.location.href = "/hierarchy.html";
    return;
  }
  if (el.appShell) {
    el.appShell.hidden = isHierarchy;
  }
  if (el.hierarchyPage) {
    el.hierarchyPage.hidden = !isHierarchy;
  }
  activateMenuItem(page, scrollTarget);

  if (isHierarchy) {
    renderCompartmentHierarchy();
    if (!state.compartments.length && el.rootCompartmentId.value.trim()) {
      loadCompartments({ silent: true });
    }
    return;
  }

  if (scrollTarget) {
    window.requestAnimationFrame(() => {
      const target = document.querySelector(scrollTarget);
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
}

function readOptions() {
  return {
    compartmentId: el.compartmentId.value.trim(),
    rootCompartmentId: el.rootCompartmentId.value.trim(),
    auth: el.auth.value,
    region: el.region.value.trim(),
    profile: el.profile.value.trim(),
    configFile: el.configFile.value.trim(),
    includeChildCompartments: el.includeChildCompartments.checked,
    allowRootTenancy: true,
    verbose: el.verbose.checked,
    maxPasses: Number(el.maxPasses.value || 5),
    waitSeconds: Number(el.waitSeconds.value || 20),
    purgeBucketContents: el.purgeBucketContents.checked,
    execute: el.execute.checked,
    confirm: el.confirm.value.trim(),
  };
}

function persistSettings() {
  const settings = readOptions();
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Local persistence is a convenience only.
  }
}

function restoreSettings() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return;
    }
    const settings = JSON.parse(raw);
    if (!settings || typeof settings !== "object") {
      return;
    }
    const assignValue = (element, value) => {
      if (element && value !== undefined && value !== null) {
        element.value = String(value);
      }
    };
    assignValue(el.auth, settings.auth);
    setRegionValue(settings.region);
    assignValue(el.profile, settings.profile);
    assignValue(el.configFile, settings.configFile);
    assignValue(el.rootCompartmentId, settings.rootCompartmentId);
    assignValue(el.compartmentId, settings.compartmentId);
    el.includeChildCompartments.checked = Boolean(settings.includeChildCompartments);
    el.verbose.checked = Boolean(settings.verbose);
    el.purgeBucketContents.checked = settings.purgeBucketContents !== false;
    el.execute.checked = Boolean(settings.execute);
    assignValue(el.maxPasses, settings.maxPasses);
    assignValue(el.waitSeconds, settings.waitSeconds);
  } catch {
    // Ignore stale or malformed local settings.
  }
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
    // The app can still run with manually entered config values.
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
    applyConfigMetadata(data, { force: true, notify: true });
    state.compartments = [];
    renderCompartments();
  } catch (error) {
    toast(error.message);
  } finally {
    el.configFilePicker.value = "";
    setButtonBusy(el.configBrowseButton, false);
  }
}

function renderCompartments() {
  const selected = el.compartmentId.value.trim();
  const options = [
    `<option value="">Carica o inserisci un compartment</option>`,
    ...state.compartments.map((compartment) => {
      const label = `${compartment.path}${compartment.isRoot ? " (root)" : ""}`;
      const selectedAttr = compartment.id === selected ? " selected" : "";
      return `<option value="${escapeHtml(compartment.id)}"${selectedAttr}>${escapeHtml(label)}</option>`;
    }),
  ];
  el.compartmentSelect.innerHTML = options.join("");
  el.compartmentCount.textContent = String(state.compartments.length);
  renderCompartmentHierarchy();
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
  const selected = id === el.compartmentId.value.trim();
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
  if (!el.compartmentHierarchy) {
    return;
  }

  const items = state.compartments || [];
  el.hierarchyCount.textContent = String(items.length);

  if (!items.length) {
    el.hierarchyStats.innerHTML = "";
    const rootId = el.rootCompartmentId.value.trim();
    el.hierarchyMeta.textContent = rootId
      ? "Nessun dato caricato. Usa Carica gerarchia per recuperare i compartments dal config selezionato."
      : "Seleziona o carica un config OCI con tenancy OCID prima di recuperare la gerarchia.";
    el.compartmentHierarchy.innerHTML = `<div class="empty">Nessuna gerarchia caricata.</div>`;
    return;
  }

  const { roots, childrenByParent, byId } = buildCompartmentTree();
  const root = roots.find((item) => item.isRoot) || roots[0];
  const selected = items.find((item) => item.id === el.compartmentId.value.trim());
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
    &middot; Selezionato: <strong>${escapeHtml(selected?.path || selectedCompartmentLabel())}</strong>
  `;
  el.compartmentHierarchy.innerHTML = `
    <ul class="hierarchy-tree">
      ${roots.map((item) => renderCompartmentNode(item, childrenByParent)).join("")}
    </ul>
  `;
}

async function loadCompartments({ silent = false } = {}) {
  const options = readOptions();
  if (!options.rootCompartmentId) {
    toast("Root tenancy OCID mancante nel config.");
    return;
  }

  [el.loadCompartmentsButton, el.hierarchyLoadButton].forEach((button) => setButtonBusy(button, true, "Carico..."));
  try {
    const data = await apiPost("/api/compartments", options);
    state.rootCompartmentId = data.rootCompartmentId || options.rootCompartmentId;
    el.rootCompartmentId.value = state.rootCompartmentId;
    if (data.region && !el.region.value.trim()) {
      setRegionValue(data.region);
    }
    state.compartments = data.compartments || [];
    renderCompartments();
    if (!el.compartmentId.value.trim() && state.compartments.length) {
      const defaultCompartment = state.compartments.find((compartment) => !compartment.isRoot) || state.compartments[0];
      setCompartment(defaultCompartment.id);
    }
    persistSettings();
    if (!silent) {
      toast(`Compartments: ${state.compartments.length}.`);
    }
  } catch (error) {
    if (!silent) {
      toast(error.message);
    }
    renderCompartmentHierarchy();
    if (state.activePage === "hierarchy") {
      el.hierarchyMeta.textContent = `Errore recupero compartments: ${error.message}`;
    }
  } finally {
    [el.loadCompartmentsButton, el.hierarchyLoadButton].forEach((button) => setButtonBusy(button, false));
  }
}

function setCompartment(compartmentId) {
  el.compartmentId.value = compartmentId || "";
  el.compartmentSelect.value = compartmentId || "";
  el.confirm.value = "";
  syncGeneratedQuery(true);
  updateScanScope();
  renderDeletePlan();
  renderCompartmentHierarchy();
  persistSettings();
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

function generatedQuery() {
  const compartment = el.compartmentId.value.trim();
  if (!compartment) {
    return "query all resources";
  }
  return `query all resources where compartmentId = '${compartment}'`;
}

function syncGeneratedQuery(force = false) {
  if (force || !el.ociQuery.value.trim() || el.ociQuery.value === state.lastGeneratedQuery) {
    state.lastGeneratedQuery = generatedQuery();
    el.ociQuery.value = state.lastGeneratedQuery;
  }
}

function selectedCompartmentLabel() {
  const id = el.compartmentId.value.trim();
  const compartment = state.compartments.find((item) => item.id === id);
  return compartment?.path || shortOcid(id) || "Compartment non selezionato";
}

function compartmentPathForId(compartmentId) {
  const compartment = state.compartments.find((item) => item.id === compartmentId);
  return compartment?.path || "";
}

function currentScanIsStale() {
  return Boolean(state.scannedCompartmentId && state.scannedCompartmentId !== el.compartmentId.value.trim());
}

function currentInventoryIsScan() {
  return Boolean(state.inventoryScopeId && state.inventoryScopeId === state.scannedCompartmentId);
}

function currentInventoryIsFullScan() {
  return currentInventoryIsScan() && state.inventoryScopeKind === "scan";
}

function deletePlanIsReady() {
  return Boolean(
    state.deletePlanGeneratedAt
      && state.deletePlanCompartmentId
      && state.deletePlanCompartmentId === state.scannedCompartmentId
      && currentInventoryIsScan()
      && !currentScanIsStale()
  );
}

function deleteJobIsActive() {
  return ["queued", "running"].includes(state.deleteJobStatus);
}

function planModeLabel(mode = state.deletePlanMode) {
  return mode === "selected" ? "selezionate" : "tutto";
}

function planScopedResources() {
  if (state.deletePlanMode !== "selected") {
    return state.resources;
  }
  return state.resources.filter((resource) => state.selectedIds.has(resource.identifier));
}

function sortedPlanResources(resources) {
  return [...resources].sort((left, right) => {
    const priorityDelta = Number(left.deletePriority || 0) - Number(right.deletePriority || 0);
    if (priorityDelta !== 0) {
      return priorityDelta;
    }
    const typeDelta = String(left.normalizedType || "").localeCompare(String(right.normalizedType || ""));
    if (typeDelta !== 0) {
      return typeDelta;
    }
    return String(left.identifier || "").localeCompare(String(right.identifier || ""));
  });
}

function plannedResources() {
  return sortedPlanResources(planScopedResources().filter((resource) => resource.supported && !resource.terminal));
}

function progressForResource(resource) {
  return state.deleteProgress[resource.identifier] || { status: "idle", message: "" };
}

function isProgressDone(resource) {
  return progressForResource(resource).status === "deleted";
}

function actionablePlannedResources() {
  return plannedResources().filter((resource) => !isProgressDone(resource));
}

function deleteProgressCounts(resources = plannedResources()) {
  return resources.reduce(
    (counts, resource) => {
      const status = progressForResource(resource).status;
      if (status === "deleted") {
        counts.deleted += 1;
      } else if (status === "failed") {
        counts.failed += 1;
      } else if (status === "running") {
        counts.running += 1;
      } else {
        counts.pending += 1;
      }
      return counts;
    },
    { deleted: 0, failed: 0, running: 0, pending: 0 },
  );
}

function progressPresentation(resource, index) {
  const progress = progressForResource(resource);
  const values = {
    idle: {
      className: "idle",
      label: "pianificata",
      step: String(index + 1),
    },
    queued: {
      className: "queued",
      label: "in attesa",
      step: String(index + 1),
    },
    running: {
      className: "running",
      label: "in corso",
      step: "...",
    },
    deleted: {
      className: "deleted",
      label: "cancellata",
      step: "&#10003;",
    },
    failed: {
      className: "failed",
      label: "errore",
      step: "!",
    },
    skipped: {
      className: "skipped",
      label: "saltata",
      step: "-",
    },
  };
  return values[progress.status] || values.idle;
}

function skippedPlanResources() {
  return planScopedResources().filter((resource) => !resource.supported || resource.terminal);
}

function planNote(resource) {
  if (resource.terminal) {
    return {
      reason: "Risorsa in stato terminale: non verra cancellata.",
      dependencies: [],
    };
  }
  if (!resource.supported) {
    return {
      reason: "Nessun handler di delete registrato: esclusa dal piano automatico.",
      dependencies: [],
    };
  }
  return DELETE_PLAN_NOTES[resource.normalizedType] || DEFAULT_DELETE_PLAN_NOTE;
}

function invalidateDeletePlan() {
  state.deletePlanGeneratedAt = "";
  state.deletePlanCompartmentId = "";
  state.deleteProgress = {};
  state.activeDeleteJobId = "";
  state.deleteJobStatus = "";
  renderDeletePlan();
}

function generateDeletePlan(mode = state.deletePlanMode) {
  state.deletePlanMode = mode;
  state.deleteProgress = {};
  state.activeDeleteJobId = "";
  state.deleteJobStatus = "";
  if (!state.inventoryLoaded || !state.scannedCompartmentId || currentScanIsStale() || !currentInventoryIsScan()) {
    invalidateDeletePlan();
    return;
  }
  state.deletePlanGeneratedAt = new Date().toISOString();
  state.deletePlanCompartmentId = state.scannedCompartmentId;
  renderDeletePlan();
}

function syncDeletePlanWithSelection() {
  if (deleteJobIsActive()) {
    renderDeletePlan();
    return;
  }
  if (!state.inventoryLoaded || !state.scannedCompartmentId || currentScanIsStale() || !currentInventoryIsScan()) {
    renderDeletePlan();
    return;
  }
  const mode = state.inventoryScopeKind === "resource-search"
    ? "selected"
    : selectedResources().length ? "selected" : "all";
  generateDeletePlan(mode);
}

function prepareDeleteProgress() {
  const entries = {};
  plannedResources().forEach((resource) => {
    entries[resource.identifier] = {
      status: "queued",
      message: "In attesa",
    };
  });
  state.deleteProgress = entries;
  state.deleteJobStatus = "queued";
}

function progressFromLog(message) {
  const text = String(message || "").toLowerCase();
  if (text.includes("deleted:")) {
    return { status: "deleted", message: "Cancellata" };
  }
  if (text.includes("already gone:") || text.includes("already-gone:")) {
    return { status: "deleted", message: "Gia assente" };
  }
  if (text.includes("failed")) {
    return { status: "failed", message: "Errore durante la delete" };
  }
  if (text.includes("unsupported:")) {
    return { status: "skipped", message: "Unsupported" };
  }
  return null;
}

function syncDeleteProgress(job) {
  if (!job || !state.activeDeleteJobId || job.id !== state.activeDeleteJobId) {
    return;
  }

  state.deleteJobStatus = job.status || "";
  const nextProgress = { ...state.deleteProgress };
  const planned = plannedResources();
  planned.forEach((resource) => {
    if (!nextProgress[resource.identifier]) {
      nextProgress[resource.identifier] = {
        status: "queued",
        message: "In attesa",
      };
    }
  });

  (job.logs || []).forEach((entry) => {
    const message = String(entry.message || "");
    const parsed = progressFromLog(message);
    if (!parsed) {
      return;
    }
    planned.forEach((resource) => {
      if (message.includes(resource.identifier)) {
        nextProgress[resource.identifier] = {
          ...parsed,
          message: parsed.message,
        };
      }
    });
  });

  if (deleteJobIsActive()) {
    const runningResource = planned.find((resource) => {
      const status = nextProgress[resource.identifier]?.status || "queued";
      return !["deleted", "failed", "skipped"].includes(status);
    });
    if (runningResource) {
      nextProgress[runningResource.identifier] = {
        status: "running",
        message: "Cancellazione in corso",
      };
    }
  }

  if (job.status === "failed") {
    const runningResource = planned.find((resource) => nextProgress[resource.identifier]?.status === "running");
    if (runningResource) {
      nextProgress[runningResource.identifier] = {
        status: "failed",
        message: job.error || "Job fallito",
      };
    }
  }

  if (["completed", "needs_attention", "failed"].includes(job.status || "")) {
    const success = job.status === "completed" && Number(job.exitCode || 0) === 0;
    planned.forEach((resource) => {
      const status = nextProgress[resource.identifier]?.status || "queued";
      if (["deleted", "failed", "skipped"].includes(status)) {
        return;
      }
      nextProgress[resource.identifier] = success
        ? {
            status: "deleted",
            message: "Cancellata",
          }
        : {
            status: "failed",
            message: "Non completata dal job",
          };
    });
  }

  state.deleteProgress = nextProgress;
}

function renderPlanSummary(total, planned, skipped) {
  el.planSummary.innerHTML = [
    ["Scope", total, ""],
    ["Da cancellare", planned, ""],
    ["Saltate", skipped, skipped ? "warn" : ""],
  ]
    .map(([label, value, tone]) => `
      <div class="plan-metric ${tone}">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(value)}</strong>
      </div>
    `)
    .join("");
}

function renderDeletePlan() {
  el.planAllButton.classList.toggle("active", state.deletePlanMode === "all");
  el.planSelectedButton.classList.toggle("active", state.deletePlanMode === "selected");

  const selectedCount = selectedResources().length;
  const generatedAt = state.deletePlanGeneratedAt
    ? new Date(state.deletePlanGeneratedAt).toLocaleString()
    : "";

  if (!state.inventoryLoaded || !state.scannedCompartmentId) {
    el.planStatus.textContent = "non pronto";
    el.planStatus.className = "badge";
    el.planMeta.textContent = "Esegui uno scan Inventory per generare il piano.";
    el.planSummary.innerHTML = "";
    el.deletePlan.innerHTML = `<div class="empty">Nessun piano generato.</div>`;
    updateSelectionControls();
    return;
  }

  if (currentScanIsStale()) {
    el.planStatus.textContent = "stale";
    el.planStatus.className = "badge warn";
    el.planMeta.textContent = "Il compartment selezionato e' diverso dallo scan corrente.";
    renderPlanSummary(0, 0, 0);
    el.deletePlan.innerHTML = `<div class="empty">Riesegui lo scan o torna al compartment dello scan.</div>`;
    updateSelectionControls();
    return;
  }

  if (!currentInventoryIsScan()) {
    el.planStatus.textContent = "non pronto";
    el.planStatus.className = "badge warn";
    el.planMeta.textContent = "Il piano richiede uno scan Inventory, non una OCI Query libera.";
    renderPlanSummary(0, 0, 0);
    el.deletePlan.innerHTML = `<div class="empty">Esegui Scan risorse per generare un piano di delete.</div>`;
    updateSelectionControls();
    return;
  }

  if (!state.deletePlanGeneratedAt) {
    el.planStatus.textContent = "da generare";
    el.planStatus.className = "badge warn";
    el.planMeta.textContent = "Genera o rigenera il piano prima della delete.";
    renderPlanSummary(0, 0, 0);
    el.deletePlan.innerHTML = `<div class="empty">Piano non ancora generato.</div>`;
    updateSelectionControls();
    return;
  }

  const scoped = planScopedResources();
  const planned = plannedResources();
  const skipped = skippedPlanResources();
  const unsupported = skipped.filter((resource) => !resource.supported && !resource.terminal).length;
  const terminal = skipped.filter((resource) => resource.terminal).length;
  const scanLabel = state.scannedCompartmentLabel || shortOcid(state.scannedCompartmentId);
  const isReady = deletePlanIsReady();
  const progressCounts = deleteProgressCounts(planned);
  const progressStarted = Boolean(state.activeDeleteJobId || Object.keys(state.deleteProgress).length);

  if (deleteJobIsActive()) {
    el.planStatus.textContent = "in corso";
    el.planStatus.className = "badge warn";
  } else if (progressStarted && planned.length && progressCounts.deleted === planned.length) {
    el.planStatus.textContent = "completato";
    el.planStatus.className = "badge safe";
  } else if (progressCounts.failed) {
    el.planStatus.textContent = "attenzione";
    el.planStatus.className = "badge danger";
  } else {
    el.planStatus.textContent = planned.length ? "pronto" : "vuoto";
    el.planStatus.className = `badge ${planned.length ? "safe" : "warn"}`;
  }

  const progressText = progressStarted && planned.length
    ? ` Eliminate: ${progressCounts.deleted}/${planned.length}.`
    : "";
  el.planMeta.textContent = `Piano ${planModeLabel()} per ${scanLabel}. Generato: ${generatedAt}.${progressText}`;
  renderPlanSummary(scoped.length, planned.length, skipped.length);

  if (state.deletePlanMode === "selected" && selectedCount === 0) {
    el.deletePlan.innerHTML = `<div class="empty">Seleziona una o piu risorse supportate per vedere il piano selezionate.</div>`;
    updateSelectionControls();
    return;
  }

  if (!planned.length) {
    el.deletePlan.innerHTML = `<div class="empty">Nessuna risorsa supportata attiva da cancellare in questo piano.</div>`;
    updateSelectionControls();
    return;
  }

  const skippedText = skipped.length
    ? `<div class="plan-skipped">${escapeHtml(skipped.length)} risorse saltate: ${escapeHtml(unsupported)} unsupported, ${escapeHtml(terminal)} terminali.</div>`
    : "";

  el.deletePlan.innerHTML = `
    <ol class="plan-list">
      ${planned.map((resource, index) => {
        const note = planNote(resource);
        const progress = progressForResource(resource);
        const progressView = progressPresentation(resource, index);
        const dependencies = note.dependencies.length
          ? note.dependencies.map((dependency) => `<span class="dependency-pill">${escapeHtml(dependency)}</span>`).join("")
          : `<span class="dependency-pill muted">nessuna dipendenza nota</span>`;
        const name = resource.displayName || "<no display name>";
        const progressNote = progress.message
          ? `<div class="plan-progress-note">${escapeHtml(progress.message)}</div>`
          : "";
        return `
          <li class="plan-item ${escapeHtml(progressView.className)}">
            <div class="plan-step ${escapeHtml(progressView.className)}">${progressView.step}</div>
            <div class="plan-content">
              <div class="plan-heading">
                <div class="plan-title">
                  <span class="mono">${escapeHtml(resource.normalizedType)}</span>
                  <strong>${escapeHtml(name)}</strong>
                </div>
                <div class="status-badges">
                  <span class="status-badge ${escapeHtml(progressView.className)}">${escapeHtml(progressView.label)}</span>
                  <span class="status-badge supported">priority ${escapeHtml(resource.deletePriority)}</span>
                </div>
              </div>
              ${progressNote}
              <div class="plan-reason">${escapeHtml(note.reason)}</div>
              <div class="plan-dependencies">
                <span>Dipendenze note</span>
                <div class="dependency-list">${dependencies}</div>
              </div>
              <code title="${escapeHtml(resource.identifier)}">${escapeHtml(shortOcid(resource.identifier))}</code>
            </div>
          </li>
        `;
      }).join("")}
    </ol>
    ${skippedText}
  `;

  if (!isReady) {
    el.planStatus.textContent = "non pronto";
    el.planStatus.className = "badge warn";
  }
  updateSelectionControls();
}

function updateScanScope() {
  if (!state.scannedCompartmentId) {
    el.scanScope.textContent = "Nessuno scan eseguito.";
    el.scanScope.className = "scan-scope";
    updateSelectionControls();
    return;
  }
  const currentId = el.compartmentId.value.trim();
  const stale = currentId !== state.scannedCompartmentId;
  const label = state.scannedCompartmentLabel || shortOcid(state.scannedCompartmentId);
  const scopeLabel = state.inventoryScopeKind === "resource-search" ? "Ricerca singola" : "Scan corrente";
  el.scanScope.textContent = stale
    ? `${scopeLabel}: ${label}. Il compartment selezionato e' cambiato.`
    : `${scopeLabel}: ${label}.`;
  el.scanScope.className = `scan-scope ${stale ? "stale" : "current"}`;
  updateSelectionControls();
}

function renderMetrics(summary) {
  const values = [
    ["Totale", summary?.total ?? 0, ""],
    ["Attive", summary?.active ?? 0, ""],
    ["Supportate", summary?.supported ?? 0, ""],
    ["Unsupported", summary?.unsupported ?? 0, "warn"],
    ["Terminali", summary?.terminal ?? 0, ""],
  ];
  el.metrics.innerHTML = values
    .map(([label, value, tone]) => `
      <div class="metric ${tone}">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(value)}</strong>
      </div>
    `)
    .join("");
}

function categoryForResourceType(type) {
  const normalized = String(type || "").toLowerCase();
  return RESOURCE_SERVICE_CATEGORIES.find((category) => (
    (category.exact || []).includes(normalized)
    || (category.prefixes || []).some((prefix) => normalized.startsWith(prefix))
    || (category.includes || []).some((needle) => normalized.includes(needle))
  )) || RESOURCE_CATEGORY_FALLBACK;
}

function activeCounterFilterLabel() {
  if (state.activeTypeCategory) {
    const category = [...RESOURCE_SERVICE_CATEGORIES, RESOURCE_CATEGORY_FALLBACK]
      .find((item) => item.id === state.activeTypeCategory);
    return category?.label || "";
  }
  return el.typeFilter.value.trim();
}

function collapsedCategoriesForSummary(summary) {
  return new Set(
    (summary?.types || []).map((item) => categoryForResourceType(item.type).id),
  );
}

function renderTypeCounters(summary) {
  const types = [...(summary?.types || [])].sort((left, right) => {
    if (right.count !== left.count) {
      return right.count - left.count;
    }
    return left.type.localeCompare(right.type);
  });

  if (!types.length) {
    el.typeCounters.innerHTML = `<span class="muted">${state.inventoryLoaded ? "Nessun tipo attivo." : "Inventario non caricato."}</span>`;
    return;
  }

  const groupsById = new Map();
  types.forEach((item) => {
    const category = categoryForResourceType(item.type);
    if (!groupsById.has(category.id)) {
      groupsById.set(category.id, {
        ...category,
        count: 0,
        supported: 0,
        unsupported: 0,
        types: [],
      });
    }
    const group = groupsById.get(category.id);
    group.count += Number(item.count || 0);
    group[item.supported ? "supported" : "unsupported"] += Number(item.count || 0);
    group.types.push(item);
  });

  const knownOrder = RESOURCE_SERVICE_CATEGORIES.map((category) => category.id);
  const groups = [...groupsById.values()].sort((left, right) => {
    const leftIndex = knownOrder.includes(left.id) ? knownOrder.indexOf(left.id) : knownOrder.length;
    const rightIndex = knownOrder.includes(right.id) ? knownOrder.indexOf(right.id) : knownOrder.length;
    if (leftIndex !== rightIndex) {
      return leftIndex - rightIndex;
    }
    return left.label.localeCompare(right.label);
  });
  const activeType = el.typeFilter.value.trim();
  const activeLabel = activeCounterFilterLabel();
  const total = types.reduce((sum, item) => sum + Number(item.count || 0), 0);
  const clearActive = !state.activeTypeCategory && !activeType ? " active" : "";
  const groupIds = groups.map((group) => group.id);
  const allCollapsed = groupIds.length > 0 && groupIds.every((id) => state.collapsedTypeCategories.has(id));
  const collapseLabel = allCollapsed ? "Espandi gruppi" : "Comprimi gruppi";
  const filterBadge = activeLabel
    ? `<span class="counter-filter-label">Filtro: ${escapeHtml(activeLabel)}</span>`
    : "";

  el.typeCounters.innerHTML = `
    <div class="counter-filter-bar">
      <button class="counter-clear${clearActive}" type="button" data-counter-clear="true">
        <span>Tutti i servizi</span>
        <strong>${escapeHtml(total)}</strong>
      </button>
      <button class="counter-collapse-all" type="button" data-counter-toggle-all="${allCollapsed ? "expand" : "collapse"}">
        ${escapeHtml(collapseLabel)}
      </button>
      ${filterBadge}
    </div>
    <div class="service-counter-groups">
      ${groups.map((group) => {
        const groupActive = state.activeTypeCategory === group.id ? " active" : "";
        const collapsed = state.collapsedTypeCategories.has(group.id);
        const collapsedClass = collapsed ? " collapsed" : "";
        const toggleLabel = collapsed ? "+" : "-";
        const toggleTitle = collapsed ? "Espandi gruppo" : "Comprimi gruppo";
        const unsupportedText = group.unsupported ? `, ${group.unsupported} unsupported` : "";
        return `
          <section class="service-counter-group${groupActive}${collapsedClass}">
            <div class="service-counter-header">
              <button class="service-counter-filter" type="button" data-counter-category="${escapeHtml(group.id)}">
                <span>${escapeHtml(group.label)}</span>
                <strong>${escapeHtml(group.count)}</strong>
                <small>${escapeHtml(group.types.length)} tipi${escapeHtml(unsupportedText)}</small>
              </button>
              <button
                class="service-counter-toggle"
                type="button"
                data-counter-toggle="${escapeHtml(group.id)}"
                aria-expanded="${escapeHtml(String(!collapsed))}"
                title="${escapeHtml(toggleTitle)}"
              >${escapeHtml(toggleLabel)}</button>
            </div>
            <div class="service-type-list"${collapsed ? " hidden" : ""}>
              ${group.types.map((item) => {
                const tone = item.supported ? "supported" : "unsupported";
                const active = activeType === item.type ? " active" : "";
                const supportLabel = item.supported ? "supported" : "unsupported";
                return `
                  <button class="type-counter ${tone}${active}" type="button" data-counter-type="${escapeHtml(item.type)}" title="${escapeHtml(supportLabel)}">
                    <span class="mono">${escapeHtml(item.type)}</span>
                    <strong>${escapeHtml(item.count)}</strong>
                  </button>
                `;
              }).join("")}
            </div>
          </section>
        `;
      }).join("")}
    </div>
  `;
}

function resourceMatches(resource) {
  const needle = el.resourceFilter.value.trim().toLowerCase();
  const typeNeedle = el.typeFilter.value.trim().toLowerCase();
  const nameNeedle = el.nameFilter.value.trim().toLowerCase();
  const ocidNeedle = el.ocidFilter.value.trim().toLowerCase();
  const lifecycleNeedle = el.lifecycleFilter.value.trim().toLowerCase();
  const compartmentNeedle = el.compartmentFilter.value.trim().toLowerCase();
  const support = el.supportFilter.value;
  const stateFilter = el.stateFilter.value;

  if (support === "supported" && !resource.supported) {
    return false;
  }
  if (support === "unsupported" && resource.supported) {
    return false;
  }
  if (stateFilter === "active" && resource.terminal) {
    return false;
  }
  if (stateFilter === "terminal" && !resource.terminal) {
    return false;
  }
  if (state.activeTypeCategory && categoryForResourceType(resource.normalizedType).id !== state.activeTypeCategory) {
    return false;
  }
  if (typeNeedle && ![resource.resourceType, resource.normalizedType].join(" ").toLowerCase().includes(typeNeedle)) {
    return false;
  }
  if (nameNeedle && !String(resource.displayName || "").toLowerCase().includes(nameNeedle)) {
    return false;
  }
  if (ocidNeedle && !String(resource.identifier || "").toLowerCase().includes(ocidNeedle)) {
    return false;
  }
  if (lifecycleNeedle && !String(resource.lifecycleState || "").toLowerCase().includes(lifecycleNeedle)) {
    return false;
  }
  const compartmentHaystack = [resource.compartmentId, compartmentPathForId(resource.compartmentId)].join(" ").toLowerCase();
  if (compartmentNeedle && !compartmentHaystack.includes(compartmentNeedle)) {
    return false;
  }
  if (!needle) {
    return true;
  }

  const haystack = [
    resource.identifier,
    resource.resourceType,
    resource.normalizedType,
    resource.displayName,
    resource.lifecycleState,
    resource.compartmentId,
    compartmentPathForId(resource.compartmentId),
    resource.availabilityDomain,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

function shortOcid(value) {
  const text = String(value || "");
  if (text.length <= 44) {
    return text;
  }
  return `${text.slice(0, 24)}...${text.slice(-14)}`;
}

function canSelectResource(resource) {
  return resource.supported && !resource.terminal;
}

function filteredResources() {
  return state.resources.filter(resourceMatches);
}

function sortValue(resource, key) {
  if (key === "supported") {
    return resource.supported ? 0 : 1;
  }
  if (key === "deletePriority") {
    return Number(resource.deletePriority || 0);
  }
  return String(resource[key] ?? "").toLowerCase();
}

function sortedResources(resources) {
  const direction = state.sortDirection === "desc" ? -1 : 1;
  return [...resources].sort((left, right) => {
    const leftValue = sortValue(left, state.sortKey);
    const rightValue = sortValue(right, state.sortKey);
    if (leftValue < rightValue) {
      return -1 * direction;
    }
    if (leftValue > rightValue) {
      return 1 * direction;
    }
    return String(left.identifier).localeCompare(String(right.identifier));
  });
}

function updateSortButtons() {
  el.sortButtons.forEach((button) => {
    const active = button.dataset.sort === state.sortKey;
    button.classList.toggle("active", active);
    button.classList.toggle("desc", active && state.sortDirection === "desc");
    button.setAttribute("aria-sort", active ? (state.sortDirection === "desc" ? "descending" : "ascending") : "none");
  });
}

function selectedResources() {
  const visibleIds = new Set(state.resources.map((resource) => resource.identifier));
  return Array.from(state.selectedIds).filter((identifier) => visibleIds.has(identifier));
}

function updateSelectionControls() {
  const selectedCount = selectedResources().length;
  const planReady = deletePlanIsReady();
  const plannedTotal = planReady ? plannedResources().length : 0;
  const actionableCount = planReady ? actionablePlannedResources().length : 0;
  const deleteBlocked = !state.scannedCompartmentId || currentScanIsStale() || !el.execute.checked || !planReady || deleteJobIsActive();
  const deleteAllBlocked = !currentInventoryIsFullScan();
  el.selectedCount.textContent = String(selectedCount);
  el.planGuard.textContent = deleteJobIsActive()
    ? "in corso"
    : planReady
      ? (plannedTotal ? (actionableCount ? planModeLabel() : "completo") : "vuoto")
      : "non pronto";
  el.deleteSelectedButton.disabled = deleteBlocked || selectedCount === 0 || actionableCount === 0 || state.deletePlanMode !== "selected";
  el.deleteAllButton.disabled = deleteAllBlocked || deleteBlocked || actionableCount === 0 || state.deletePlanMode !== "all";

  const visibleSelectable = filteredResources().filter(canSelectResource);
  const selectedVisible = visibleSelectable.filter((resource) => state.selectedIds.has(resource.identifier));
  el.selectVisibleResources.checked = visibleSelectable.length > 0 && selectedVisible.length === visibleSelectable.length;
  el.selectVisibleResources.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visibleSelectable.length;
  el.selectVisibleResources.disabled = visibleSelectable.length === 0;
}

function renderTable() {
  const filtered = sortedResources(filteredResources());
  el.queryCount.textContent = String(filtered.length);

  if (!state.resources.length) {
    const message = state.inventoryLoaded ? "Nessuna risorsa trovata." : "Inventario non caricato.";
    el.resourceRows.innerHTML = `<tr><td colspan="8" class="empty">${message}</td></tr>`;
    updateSelectionControls();
    return;
  }
  if (!filtered.length) {
    el.resourceRows.innerHTML = `<tr><td colspan="8" class="empty">Nessuna risorsa trovata.</td></tr>`;
    updateSelectionControls();
    return;
  }

  el.resourceRows.innerHTML = filtered
    .map((resource) => {
      const supportLabel = resource.supported ? "supported" : "unsupported";
      const name = resource.displayName || "<no display name>";
      const stateLabel = resource.lifecycleState || "UNKNOWN";
      const selectable = canSelectResource(resource);
      const checked = state.selectedIds.has(resource.identifier) ? " checked" : "";
      const disabled = selectable ? "" : " disabled";
      const selected = state.selectedIds.has(resource.identifier);
      const rowClasses = [
        selected ? "row-selected" : "",
        resource.terminal ? "row-terminal" : "",
      ].filter(Boolean).join(" ");
      const badges = [
        `<span class="status-badge ${resource.supported ? "supported" : "unsupported"}">${supportLabel}</span>`,
        resource.terminal ? `<span class="status-badge terminal">terminal</span>` : "",
        selected ? `<span class="status-badge selected">selected</span>` : "",
      ].filter(Boolean).join("");
      return `
        <tr class="${rowClasses}" data-detail="${escapeHtml(resource.identifier)}">
          <td class="select-column">
            <input type="checkbox" data-select="${escapeHtml(resource.identifier)}"${checked}${disabled} aria-label="Seleziona risorsa">
          </td>
          <td>${escapeHtml(resource.deletePriority)}</td>
          <td><span class="mono">${escapeHtml(resource.normalizedType)}</span></td>
          <td>${escapeHtml(name)}</td>
          <td><span class="state-pill">${escapeHtml(stateLabel)}</span></td>
          <td><span class="mono">${escapeHtml(shortOcid(resource.compartmentId || ""))}</span></td>
          <td><div class="status-badges">${badges}</div></td>
          <td>
            <div class="ocid-cell">
              <code title="${escapeHtml(resource.identifier)}">${escapeHtml(shortOcid(resource.identifier))}</code>
              <button class="ghost copy-button" type="button" data-copy="${escapeHtml(resource.identifier)}">Copy</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
  updateSelectionControls();
}

function detailBadges(resource) {
  if (!resource) {
    return "";
  }
  return [
    `<span class="status-badge ${resource.supported ? "supported" : "unsupported"}">${resource.supported ? "supported" : "unsupported"}</span>`,
    resource.terminal ? `<span class="status-badge terminal">terminal</span>` : "",
    state.selectedIds.has(resource.identifier) ? `<span class="status-badge selected">selected</span>` : "",
  ].filter(Boolean).join("");
}

function renderResourceDetail() {
  const resource = state.resources.find((item) => item.identifier === state.detailResourceId);
  if (!resource) {
    el.detailStatus.textContent = "nessuna";
    el.detailStatus.className = "badge";
    el.resourceDetail.textContent = "Seleziona una riga dall'inventory.";
    return;
  }

  el.detailStatus.textContent = resource.supported ? "supported" : "unsupported";
  el.detailStatus.className = `badge ${resource.supported ? "safe" : "warn"}`;
  const name = resource.displayName || "<no display name>";
  const compartmentPath = compartmentPathForId(resource.compartmentId);
  el.resourceDetail.innerHTML = `
    <div class="detail-name">${escapeHtml(name)}</div>
    <div class="status-badges">${detailBadges(resource)}</div>
    <div class="detail-grid">
      <div class="detail-row"><span>Tipo</span><code>${escapeHtml(resource.resourceType)} / ${escapeHtml(resource.normalizedType)}</code></div>
      <div class="detail-row"><span>Stato</span><code>${escapeHtml(resource.lifecycleState || "UNKNOWN")}</code></div>
      <div class="detail-row"><span>Compartment</span><code>${escapeHtml(compartmentPath ? `${compartmentPath} - ${resource.compartmentId}` : resource.compartmentId || "")}</code></div>
      <div class="detail-row"><span>OCID</span><code>${escapeHtml(resource.identifier)}</code></div>
      <div class="detail-row"><span>Availability domain</span><code>${escapeHtml(resource.availabilityDomain || "")}</code></div>
      <div class="detail-row"><span>Time created</span><code>${escapeHtml(resource.timeCreated || "")}</code></div>
    </div>
  `;
}

function setInventory(data, sourceLabel, { trackScope = false, scopeKind = "scan", autoPlan = true } = {}) {
  state.resources = data.resources || [];
  state.summary = data.summary || null;
  state.inventoryLoaded = true;
  state.collapsedTypeCategories = collapsedCategoriesForSummary(state.summary);
  state.selectedIds = new Set();
  state.detailResourceId = "";
  if (trackScope) {
    state.scannedCompartmentId = el.compartmentId.value.trim();
    state.scannedCompartmentLabel = selectedCompartmentLabel();
    state.inventoryScopeId = state.scannedCompartmentId;
    state.deletePlanMode = "all";
    state.inventoryScopeKind = scopeKind;
  } else {
    state.inventoryScopeId = "";
    state.inventoryScopeKind = "";
    state.deletePlanGeneratedAt = "";
    state.deletePlanCompartmentId = "";
  }
  renderMetrics(state.summary);
  renderTypeCounters(state.summary);
  renderTable();
  renderResourceDetail();
  updateScanScope();
  if (trackScope && autoPlan) {
    generateDeletePlan("all");
  } else {
    renderDeletePlan();
  }
  el.inventoryUpdated.textContent = `${sourceLabel} - ${new Date().toLocaleString()}`;
  el.exportJsonButton.disabled = !state.resources.length;
  el.exportCsvButton.disabled = !state.resources.length;
}

async function loadInventory() {
  const options = readOptions();
  if (!options.compartmentId) {
    toast("Inserisci il compartment OCID.");
    return;
  }
  setButtonBusy(el.inventoryButton, true, "Scan...");
  try {
    const data = await apiPost("/api/inventory", options);
    setInventory(data, "Inventory", { trackScope: true });
    toast(`Inventario: ${data.summary?.total ?? 0} risorse.`);
  } catch (error) {
    toast(error.message);
  } finally {
    setButtonBusy(el.inventoryButton, false);
  }
}

async function runSearch() {
  const payload = {
    ...readOptions(),
    query: el.ociQuery.value.trim(),
    limit: Number(el.queryLimit.value || 500),
  };
  if (!payload.query) {
    toast("Inserisci una query.");
    return;
  }
  setButtonBusy(el.searchButton, true, "Search...");
  try {
    const data = await apiPost("/api/search", payload);
    setInventory(data, "OCI Query");
    toast(`Query: ${data.summary?.total ?? 0} risorse.`);
  } catch (error) {
    toast(error.message);
  } finally {
    setButtonBusy(el.searchButton, false);
  }
}

function selectableLookupMatches(lookup) {
  const needle = String(lookup || "").trim().toLowerCase();
  const exactOcid = needle.startsWith("ocid1.")
    ? state.resources.find((resource) => String(resource.identifier || "").toLowerCase() === needle)
    : null;
  if (exactOcid) {
    return [exactOcid];
  }
  const selectable = state.resources.filter(canSelectResource);
  return selectable.length === 1 ? selectable : [];
}

async function runSingleResourceSearch() {
  const lookup = el.singleResourceLookup.value.trim();
  const options = readOptions();
  if (!options.compartmentId) {
    toast("Seleziona un compartment prima della ricerca singola.");
    return;
  }
  if (!lookup) {
    toast("Inserisci OCID o nome della risorsa.");
    return;
  }

  setButtonBusy(el.singleResourceSearchButton, true, "Cerco...");
  try {
    const data = await apiPost("/api/resource-search", {
      ...options,
      lookup,
    });
    setInventory(data, "Ricerca singola", {
      trackScope: true,
      scopeKind: "resource-search",
      autoPlan: false,
    });

    const matches = state.resources;
    const autoSelectable = selectableLookupMatches(lookup).filter(canSelectResource);
    if (autoSelectable.length === 1) {
      const resource = autoSelectable[0];
      state.selectedIds = new Set([resource.identifier]);
      state.detailResourceId = resource.identifier;
      state.deletePlanMode = "selected";
      generateDeletePlan("selected");
      renderTable();
      renderResourceDetail();
      el.singleResourceHint.textContent = `Trovata e selezionata: ${resource.displayName || shortOcid(resource.identifier)}. Verifica il Delete plan e usa Delete selezionate.`;
      toast("Risorsa selezionata per delete singola.");
      return;
    }

    const exactMatch = lookup.toLowerCase().startsWith("ocid1.")
      ? matches.find((resource) => String(resource.identifier || "").toLowerCase() === lookup.toLowerCase())
      : null;
    if (exactMatch) {
      state.detailResourceId = exactMatch.identifier;
      state.deletePlanMode = "selected";
      generateDeletePlan("selected");
      renderTable();
      renderResourceDetail();
      el.singleResourceHint.textContent = "Risorsa trovata, ma non cancellabile automaticamente perche' unsupported o terminale.";
      toast("Risorsa trovata ma non cancellabile.");
      return;
    }

    state.deletePlanMode = "selected";
    generateDeletePlan("selected");
    renderTable();
    renderResourceDetail();
    el.singleResourceHint.textContent = matches.length
      ? `${matches.length} risorse trovate. Seleziona una o piu risorse supportate dalla tabella.`
      : "Nessuna risorsa trovata nello scope selezionato.";
    toast(`Ricerca singola: ${matches.length} risorse.`);
  } catch (error) {
    toast(error.message);
  } finally {
    setButtonBusy(el.singleResourceSearchButton, false);
  }
}

async function startDeleteJob(deleteMode) {
  const options = readOptions();
  if (!options.compartmentId) {
    toast("Seleziona un compartment per la delete.");
    return;
  }
  if (!state.scannedCompartmentId) {
    toast("Esegui prima uno scan del compartment.");
    return;
  }
  if (currentScanIsStale()) {
    toast("Il compartment selezionato e' diverso dallo scan corrente.");
    return;
  }
  if (deleteMode === "all" && !currentInventoryIsFullScan()) {
    toast("Delete tutto e' disponibile solo dopo uno scan completo del compartment.");
    return;
  }
  if (deleteMode === "selected" && state.deletePlanMode !== "selected" && selectedResources().length) {
    generateDeletePlan("selected");
    toast("Piano selezionate generato. Verificalo e premi di nuovo Delete selezionate.");
    return;
  }
  if (!deletePlanIsReady()) {
    toast("Genera e verifica il Delete plan prima della delete.");
    return;
  }
  if (state.deletePlanMode !== deleteMode) {
    toast(`Seleziona il piano ${planModeLabel(deleteMode)} prima della delete.`);
    return;
  }
  const actionableResources = actionablePlannedResources();
  if (!actionableResources.length) {
    toast("Il Delete plan non contiene risorse cancellabili.");
    return;
  }
  if (!options.execute) {
    toast("Abilita Execute delete per cancellare.");
    return;
  }
  if (options.confirm !== options.compartmentId) {
    toast("Confirm OCID deve combaciare.");
    return;
  }

  const selectedIds = deleteMode === "selected" ? selectedResources() : [];
  if (deleteMode === "selected" && !selectedIds.length) {
    toast("Seleziona almeno una risorsa supportata.");
    return;
  }

  const label = deleteMode === "selected" ? `${selectedIds.length} risorse selezionate` : "tutte le risorse supportate del compartment";
  const accepted = window.confirm(
    `Il Delete plan e' pronto e contiene ${actionableResources.length} risorse cancellabili.\n\nConfermi la cancellazione reale di ${label}?`,
  );
  if (!accepted) {
    return;
  }

  const button = deleteMode === "selected" ? el.deleteSelectedButton : el.deleteAllButton;
  prepareDeleteProgress();
  renderDeletePlan();
  updateSelectionControls();
  setButtonBusy(button, true, "Avvio...");
  try {
    const job = await apiPost("/api/clean-jobs", {
      ...options,
      execute: true,
      deleteMode,
      selectedResourceIds: selectedIds,
    });
    state.activeDeleteJobId = job.id;
    state.deleteJobStatus = job.status || "queued";
    renderJob(job);
    pollJob(job.id);
    toast(`Job ${job.id} avviato.`);
  } catch (error) {
    state.activeDeleteJobId = "";
    state.deleteJobStatus = "";
    state.deleteProgress = {};
    renderDeletePlan();
    toast(error.message);
    setButtonBusy(button, false);
    updateSelectionControls();
  }
}

function renderJob(job) {
  syncDeleteProgress(job);
  renderDeletePlan();

  const status = job.status || "idle";
  el.jobStatus.textContent = status;
  el.jobStatus.className = "badge";
  if (status === "failed") {
    el.jobStatus.classList.add("danger");
  } else if (status === "needs_attention") {
    el.jobStatus.classList.add("warn");
  } else if (status === "completed") {
    el.jobStatus.classList.add("safe");
  }

  const mode = job.result?.mode || (job.options?.execute ? "execute" : "dry-run");
  const exitText = job.exitCode === null || job.exitCode === undefined ? "" : ` exit=${job.exitCode}`;
  el.jobMeta.textContent = `Job ${job.id} - ${mode}${exitText}`;
  el.jobLog.textContent = (job.logs || []).map((entry) => entry.message).join("\n");
  el.jobLog.scrollTop = el.jobLog.scrollHeight;
}

async function pollJob(jobId) {
  window.clearInterval(state.pollTimer);
  state.pollTimer = window.setInterval(async () => {
    try {
      const job = await apiGet(`/api/clean-jobs/${jobId}`);
      renderJob(job);
      if (["completed", "needs_attention", "failed"].includes(job.status)) {
        window.clearInterval(state.pollTimer);
        setButtonBusy(el.deleteSelectedButton, false);
        setButtonBusy(el.deleteAllButton, false);
        updateSelectionControls();
      }
    } catch (error) {
      window.clearInterval(state.pollTimer);
      setButtonBusy(el.deleteSelectedButton, false);
      setButtonBusy(el.deleteAllButton, false);
      updateSelectionControls();
      toast(error.message);
    }
  }, 1500);
}

function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function exportJson() {
  const payload = {
    exportedAt: new Date().toISOString(),
    summary: state.summary,
    resources: state.resources,
  };
  download("oci-cleaner-inventory.json", JSON.stringify(payload, null, 2), "application/json");
}

function csvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function exportCsv() {
  const headers = [
    "deletePriority",
    "resourceType",
    "normalizedType",
    "displayName",
    "lifecycleState",
    "supported",
    "terminal",
    "compartmentId",
    "availabilityDomain",
    "timeCreated",
    "identifier",
  ];
  const rows = state.resources.map((resource) => headers.map((key) => csvCell(resource[key])).join(","));
  download("oci-cleaner-inventory.csv", [headers.join(","), ...rows].join("\n"), "text/csv");
}

async function checkHealth() {
  try {
    const health = await apiGet("/api/health");
    el.runtimeStatus.textContent = `Locale, ${health.status}`;
    toast("Health OK.");
  } catch (error) {
    el.runtimeStatus.textContent = "Health check failed";
    toast(error.message);
  }
}

function updateMode() {
  if (el.execute.checked) {
    el.modeBadge.textContent = "Execute";
    el.modeBadge.className = "badge danger";
  } else {
    el.modeBadge.textContent = "Bloccato";
    el.modeBadge.className = "badge safe";
  }
  updateSelectionControls();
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
  if (item && !item.disabled) {
    if (item.dataset.href) {
      window.location.href = item.dataset.href;
      return;
    }
    showPage(item.dataset.pageTarget || "inventory", item.dataset.scrollTarget || "");
    setMenuOpen(false);
  }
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
el.inventoryButton.addEventListener("click", loadInventory);
el.searchButton.addEventListener("click", runSearch);
el.singleResourceSearchButton.addEventListener("click", runSingleResourceSearch);
el.singleResourceLookup.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    runSingleResourceSearch();
  }
});
el.deleteSelectedButton.addEventListener("click", () => startDeleteJob("selected"));
el.deleteAllButton.addEventListener("click", () => startDeleteJob("all"));
el.planAllButton.addEventListener("click", () => generateDeletePlan("all"));
el.planSelectedButton.addEventListener("click", () => generateDeletePlan("selected"));
el.refreshPlanButton.addEventListener("click", () => generateDeletePlan(state.deletePlanMode));
el.loadCompartmentsButton.addEventListener("click", () => loadCompartments());
el.hierarchyLoadButton?.addEventListener("click", () => loadCompartments());
el.hierarchyBackButton?.addEventListener("click", () => showPage("inventory", ".summary-panel"));
el.compartmentHierarchy?.addEventListener("click", (event) => {
  const selector = event.target.closest("[data-hierarchy-select]");
  if (!selector) {
    return;
  }
  setCompartment(selector.dataset.hierarchySelect);
  showPage("inventory", ".scan-section");
  toast("Compartment selezionato per lo scan.");
});
el.healthButton.addEventListener("click", checkHealth);
el.exportJsonButton.addEventListener("click", exportJson);
el.exportCsvButton.addEventListener("click", exportCsv);
el.configBrowseButton.addEventListener("click", () => el.configFilePicker.click());
el.configFilePicker.addEventListener("change", (event) => uploadConfigFile(event.target.files?.[0]));
el.typeCounters.addEventListener("click", (event) => {
  const clearButton = event.target.closest("[data-counter-clear]");
  const toggleAllButton = event.target.closest("[data-counter-toggle-all]");
  const toggleButton = event.target.closest("[data-counter-toggle]");
  const categoryButton = event.target.closest("[data-counter-category]");
  const typeButton = event.target.closest("[data-counter-type]");

  if (clearButton) {
    state.activeTypeCategory = "";
    el.typeFilter.value = "";
  } else if (toggleAllButton) {
    const groupIds = [...el.typeCounters.querySelectorAll("[data-counter-category]")]
      .map((button) => button.dataset.counterCategory)
      .filter(Boolean);
    if (toggleAllButton.dataset.counterToggleAll === "collapse") {
      groupIds.forEach((id) => state.collapsedTypeCategories.add(id));
    } else {
      groupIds.forEach((id) => state.collapsedTypeCategories.delete(id));
    }
  } else if (toggleButton) {
    event.preventDefault();
    event.stopPropagation();
    const category = toggleButton.dataset.counterToggle || "";
    if (state.collapsedTypeCategories.has(category)) {
      state.collapsedTypeCategories.delete(category);
    } else {
      state.collapsedTypeCategories.add(category);
    }
  } else if (categoryButton) {
    const category = categoryButton.dataset.counterCategory || "";
    state.activeTypeCategory = state.activeTypeCategory === category ? "" : category;
    el.typeFilter.value = "";
  } else if (typeButton) {
    state.activeTypeCategory = "";
    el.typeFilter.value = typeButton.dataset.counterType || "";
  } else {
    return;
  }

  renderTypeCounters(state.summary);
  renderTable();
});
el.execute.addEventListener("change", updateMode);
el.auth.addEventListener("change", () => {
  updateAuthBadge();
  loadSubscribedRegions({ silent: false });
});
el.rootCompartmentId.addEventListener("input", () => {
  state.rootCompartmentId = el.rootCompartmentId.value.trim();
});
el.rootCompartmentId.addEventListener("change", () => loadSubscribedRegions({ silent: false }));
el.profile.addEventListener("change", () => {
  syncRegionFromProfile(true);
  syncRootFromProfile(true);
  loadSubscribedRegions({ silent: false });
});
el.compartmentSelect.addEventListener("change", () => setCompartment(el.compartmentSelect.value));
el.compartmentId.addEventListener("input", () => {
  el.compartmentSelect.value = el.compartmentId.value.trim();
  syncGeneratedQuery(false);
  updateScanScope();
  renderDeletePlan();
  persistSettings();
});
el.selectVisibleResources.addEventListener("change", () => {
  const checked = el.selectVisibleResources.checked;
  filteredResources().filter(canSelectResource).forEach((resource) => {
    if (checked) {
      state.selectedIds.add(resource.identifier);
    } else {
      state.selectedIds.delete(resource.identifier);
    }
  });
  renderTable();
  renderResourceDetail();
  syncDeletePlanWithSelection();
});
el.sortButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const key = button.dataset.sort;
    if (state.sortKey === key) {
      state.sortDirection = state.sortDirection === "asc" ? "desc" : "asc";
    } else {
      state.sortKey = key;
      state.sortDirection = key === "deletePriority" ? "asc" : "asc";
    }
    updateSortButtons();
    renderTable();
  });
});
[
  el.resourceFilter,
  el.nameFilter,
  el.ocidFilter,
  el.lifecycleFilter,
  el.compartmentFilter,
].forEach((input) => input.addEventListener("input", renderTable));
el.typeFilter.addEventListener("input", () => {
  state.activeTypeCategory = "";
  renderTypeCounters(state.summary);
  renderTable();
});
el.supportFilter.addEventListener("change", renderTable);
el.stateFilter.addEventListener("change", renderTable);
[
  el.auth,
  el.region,
  el.profile,
  el.configFile,
  el.rootCompartmentId,
  el.compartmentId,
  el.includeChildCompartments,
  el.verbose,
  el.maxPasses,
  el.waitSeconds,
  el.purgeBucketContents,
  el.execute,
].forEach((input) => {
  input.addEventListener("change", persistSettings);
});
el.resourceRows.addEventListener("click", async (event) => {
  const selector = event.target.closest("[data-select]");
  if (selector) {
    if (selector.checked) {
      state.selectedIds.add(selector.dataset.select);
    } else {
      state.selectedIds.delete(selector.dataset.select);
    }
    renderTable();
    renderResourceDetail();
    syncDeletePlanWithSelection();
    return;
  }

  const button = event.target.closest("[data-copy]");
  if (button) {
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      toast("OCID copiato.");
    } catch {
      toast("Clipboard non disponibile.");
    }
    return;
  }

  const row = event.target.closest("[data-detail]");
  if (row) {
    state.detailResourceId = row.dataset.detail;
    renderResourceDetail();
  }
});

restoreSettings();
syncGeneratedQuery(true);
updateMode();
updateAuthBadge();
renderMetrics(null);
renderTypeCounters(null);
renderCompartments();
updateSortButtons();
updateSelectionControls();
updateScanScope();
renderDeletePlan();
loadDefaultConfig();
checkHealth();
