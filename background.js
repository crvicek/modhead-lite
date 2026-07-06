// Rebuilds declarativeNetRequest dynamic rules from the active profile.

async function getState() {
  const { profiles = [], activeProfileId = null, paused = false } =
    await chrome.storage.local.get(['profiles', 'activeProfileId', 'paused']);
  return { profiles, activeProfileId, paused };
}

function defaultProfile(title = 'Profile 1') {
  return {
    id: crypto.randomUUID(),
    title,
    headers: [{ enabled: true, name: '', value: '' }],
    urlFilters: []
  };
}

async function ensureDefaults() {
  const state = await getState();
  if (state.profiles.length === 0) {
    const profile = defaultProfile();
    await chrome.storage.local.set({ profiles: [profile], activeProfileId: profile.id });
  } else if (!state.profiles.some((p) => p.id === state.activeProfileId)) {
    await chrome.storage.local.set({ activeProfileId: state.profiles[0].id });
  }
}

async function isRegexSupported(pattern) {
  try {
    const result = await chrome.declarativeNetRequest.isRegexSupported({ regex: pattern });
    return result.isSupported;
  } catch {
    return false;
  }
}

// When resourceTypes is omitted, Chrome matches everything EXCEPT main_frame,
// so top-level page loads would never get the headers. List every type.
const ALL_RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font',
  'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket',
  'webtransport', 'webbundle', 'other'
];

// Header modifications go in priority-1 rules (one per include filter, or a
// single match-all rule). Exclude filters become priority-2 "allow" rules,
// which suppress lower-priority modifyHeaders rules for matching URLs.
async function buildRules(profile) {
  const errors = [];

  const headerActions = (profile.headers || [])
    .filter((h) => h.enabled && h.name.trim())
    .map((h) =>
      h.value === ''
        ? { header: h.name.trim(), operation: 'remove' }
        : { header: h.name.trim(), operation: 'set', value: h.value }
    );
  if (headerActions.length === 0) return { rules: [], errors };

  const activeFilters = (profile.urlFilters || []).filter((f) => f.enabled && f.pattern.trim());
  const includes = [];
  const excludes = [];
  for (const filter of activeFilters) {
    const pattern = filter.pattern.trim();
    if (!(await isRegexSupported(pattern))) {
      errors.push(`Unsupported regex: ${pattern}`);
      continue;
    }
    (filter.type === 'exclude' ? excludes : includes).push(pattern);
  }

  const rules = [];
  let id = 1;
  const includeConditions = includes.length
    ? includes.map((pattern) => ({ regexFilter: pattern }))
    : [{}];
  for (const condition of includeConditions) {
    rules.push({
      id: id++,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: headerActions },
      condition: { ...condition, resourceTypes: ALL_RESOURCE_TYPES }
    });
  }
  for (const pattern of excludes) {
    rules.push({
      id: id++,
      priority: 2,
      action: { type: 'allow' },
      condition: { regexFilter: pattern, resourceTypes: ALL_RESOURCE_TYPES }
    });
  }
  return { rules, errors };
}

async function updateBadge(profile, paused, headerCount) {
  if (paused) {
    await chrome.action.setBadgeText({ text: 'OFF' });
    await chrome.action.setBadgeBackgroundColor({ color: '#9e9e9e' });
  } else if (headerCount > 0) {
    await chrome.action.setBadgeText({ text: String(headerCount) });
    await chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' });
  } else {
    await chrome.action.setBadgeText({ text: '' });
  }
}

async function rebuild() {
  const { profiles, activeProfileId, paused } = await getState();
  const profile = profiles.find((p) => p.id === activeProfileId) || profiles[0];

  let rules = [];
  let errors = [];
  if (!paused && profile) {
    ({ rules, errors } = await buildRules(profile));
  }

  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id);
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules: rules });
  } catch (e) {
    errors.push(e.message);
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    rules = [];
  }

  const headerCount = rules.length
    ? rules.find((r) => r.action.type === 'modifyHeaders').action.requestHeaders.length
    : 0;
  await updateBadge(profile, paused, headerCount);
  await chrome.storage.local.set({ ruleError: errors.join('\n') });
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureDefaults();
  await rebuild();
});

chrome.runtime.onStartup.addListener(rebuild);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // Only rebuild on data changes; writing ruleError must not retrigger us.
  if (changes.profiles || changes.activeProfileId || changes.paused) {
    rebuild();
  }
});
