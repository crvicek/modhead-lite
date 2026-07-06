let state = { profiles: [], activeProfileId: null, paused: false };

const $ = (id) => document.getElementById(id);

function activeProfile() {
  return state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0];
}

function newProfile(title) {
  return {
    id: crypto.randomUUID(),
    title,
    headers: [{ enabled: true, name: '', value: '' }],
    urlFilters: []
  };
}

// ---------- persistence ----------

let saveTimer = null;
let dirty = false;

function save(immediate = false) {
  clearTimeout(saveTimer);
  dirty = true;
  const write = () => {
    dirty = false;
    chrome.storage.local.set({
      profiles: state.profiles,
      activeProfileId: state.activeProfileId,
      paused: state.paused
    });
  };
  if (immediate) write();
  else saveTimer = setTimeout(write, 250);
}

// Flush pending debounced edits when the popup closes.
window.addEventListener('pagehide', () => {
  if (dirty) save(true);
});

async function load() {
  const stored = await chrome.storage.local.get(['profiles', 'activeProfileId', 'paused']);
  state.profiles = stored.profiles || [];
  state.activeProfileId = stored.activeProfileId || null;
  state.paused = stored.paused || false;
  if (state.profiles.length === 0) {
    const profile = newProfile('Profile 1');
    state.profiles = [profile];
    state.activeProfileId = profile.id;
    save(true);
  }
  if (!state.profiles.some((p) => p.id === state.activeProfileId)) {
    state.activeProfileId = state.profiles[0].id;
    save(true);
  }
}

// ---------- rendering ----------

function render() {
  const profile = activeProfile();

  const select = $('profileSelect');
  select.innerHTML = '';
  for (const p of state.profiles) {
    const option = document.createElement('option');
    option.value = p.id;
    option.textContent = p.title || '(untitled)';
    option.selected = p.id === profile.id;
    select.appendChild(option);
  }

  $('profileTitle').value = profile.title;

  const pauseBtn = $('pauseBtn');
  pauseBtn.textContent = state.paused ? '▶ Resume' : '⏸ Pause';
  pauseBtn.classList.toggle('paused', state.paused);

  renderHeaders(profile);
  renderFilters(profile);
  renderError();
}

function renderHeaders(profile) {
  const list = $('headerList');
  list.innerHTML = '';
  profile.headers.forEach((header, i) => {
    const row = document.createElement('div');
    row.className = 'row' + (header.enabled ? '' : ' disabled');

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = header.enabled;
    check.addEventListener('change', () => {
      header.enabled = check.checked;
      save(true);
      render();
    });

    const name = document.createElement('input');
    name.className = 'name-input';
    name.placeholder = 'Header name';
    name.value = header.name;
    name.addEventListener('input', () => {
      header.name = name.value;
      save();
    });

    const value = document.createElement('input');
    value.placeholder = 'Value (empty = remove header)';
    value.value = header.value;
    value.addEventListener('input', () => {
      header.value = value.value;
      save();
    });

    row.append(check, name, value, removeButton(() => {
      profile.headers.splice(i, 1);
      save(true);
      render();
    }));
    list.appendChild(row);
  });
}

function renderFilters(profile) {
  const list = $('filterList');
  list.innerHTML = '';
  profile.urlFilters.forEach((filter, i) => {
    const row = document.createElement('div');
    row.className = 'row' + (filter.enabled ? '' : ' disabled');

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = filter.enabled;
    check.addEventListener('change', () => {
      filter.enabled = check.checked;
      save(true);
      render();
    });

    const type = document.createElement('select');
    for (const t of ['include', 'exclude']) {
      const option = document.createElement('option');
      option.value = t;
      option.textContent = t === 'include' ? 'Include' : 'Exclude';
      option.selected = filter.type === t;
      type.appendChild(option);
    }
    type.addEventListener('change', () => {
      filter.type = type.value;
      save(true);
    });

    const pattern = document.createElement('input');
    pattern.placeholder = 'URL regex, e.g. .*\\.example\\.com.*';
    pattern.value = filter.pattern;
    pattern.addEventListener('input', () => {
      filter.pattern = pattern.value;
      save();
    });

    row.append(check, type, pattern, removeButton(() => {
      profile.urlFilters.splice(i, 1);
      save(true);
      render();
    }));
    list.appendChild(row);
  });
}

function removeButton(onClick) {
  const btn = document.createElement('button');
  btn.className = 'remove-btn';
  btn.title = 'Remove';
  btn.textContent = '×';
  btn.addEventListener('click', onClick);
  return btn;
}

async function renderError() {
  const { ruleError = '' } = await chrome.storage.local.get('ruleError');
  const bar = $('errorBar');
  bar.textContent = ruleError;
  bar.classList.toggle('hidden', !ruleError);
}

// ---------- import / export ----------

function normalizeImportedProfile(raw) {
  const headers = (raw.headers || []).map((h) => ({
    enabled: h.enabled !== false,
    name: String(h.name ?? ''),
    value: String(h.value ?? '')
  }));

  const filters = [];
  const add = (f, type) => {
    const pattern = f.urlRegex ?? f.pattern ?? '';
    if (pattern) filters.push({ enabled: f.enabled !== false, type, pattern: String(pattern) });
  };
  for (const f of raw.urlFilters || []) add(f, f.type === 'exclude' ? 'exclude' : 'include');
  for (const f of raw.excludeUrlFilters || []) add(f, 'exclude');
  // Legacy ModHeader format kept filters of mixed types in one array.
  for (const f of raw.filters || []) {
    if (f.type === 'urls') add(f, 'include');
    else if (f.type === 'excludeUrls') add(f, 'exclude');
  }

  return {
    id: crypto.randomUUID(),
    title: String(raw.title || 'Imported profile'),
    headers: headers.length ? headers : [{ enabled: true, name: '', value: '' }],
    urlFilters: filters
  };
}

function importProfiles(json) {
  let parsed = JSON.parse(json);
  if (!Array.isArray(parsed)) parsed = [parsed];
  if (parsed.length === 0) throw new Error('No profiles found in JSON.');
  const imported = parsed.map(normalizeImportedProfile);
  state.profiles.push(...imported);
  state.activeProfileId = imported[0].id;
  save(true);
  render();
}

function exportProfiles() {
  const data = state.profiles.map((p) => ({
    title: p.title,
    headers: p.headers.map(({ enabled, name, value }) => ({ enabled, name, value })),
    urlFilters: p.urlFilters
      .filter((f) => f.type === 'include')
      .map((f) => ({ enabled: f.enabled, urlRegex: f.pattern })),
    excludeUrlFilters: p.urlFilters
      .filter((f) => f.type === 'exclude')
      .map((f) => ({ enabled: f.enabled, urlRegex: f.pattern }))
  }));
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'modheader-lite-profiles.json';
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- event wiring ----------

function wireEvents() {
  $('profileSelect').addEventListener('change', (e) => {
    state.activeProfileId = e.target.value;
    save(true);
    render();
  });

  $('profileTitle').addEventListener('input', (e) => {
    activeProfile().title = e.target.value;
    save();
    const option = $('profileSelect').selectedOptions[0];
    if (option) option.textContent = e.target.value || '(untitled)';
  });

  $('addProfileBtn').addEventListener('click', () => {
    const profile = newProfile(`Profile ${state.profiles.length + 1}`);
    state.profiles.push(profile);
    state.activeProfileId = profile.id;
    save(true);
    render();
  });

  $('deleteProfileBtn').addEventListener('click', () => {
    const profile = activeProfile();
    if (!confirm(`Delete profile "${profile.title}"?`)) return;
    state.profiles = state.profiles.filter((p) => p.id !== profile.id);
    if (state.profiles.length === 0) state.profiles = [newProfile('Profile 1')];
    state.activeProfileId = state.profiles[0].id;
    save(true);
    render();
  });

  $('pauseBtn').addEventListener('click', () => {
    state.paused = !state.paused;
    save(true);
    render();
  });

  $('addHeaderBtn').addEventListener('click', () => {
    activeProfile().headers.push({ enabled: true, name: '', value: '' });
    save(true);
    render();
  });

  $('addFilterBtn').addEventListener('click', () => {
    activeProfile().urlFilters.push({ enabled: true, type: 'include', pattern: '' });
    save(true);
    render();
  });

  $('exportBtn').addEventListener('click', exportProfiles);

  $('importBtn').addEventListener('click', () => {
    $('importText').value = '';
    $('importError').textContent = '';
    $('importFile').value = '';
    $('importModal').classList.remove('hidden');
  });

  $('importCancelBtn').addEventListener('click', () => {
    $('importModal').classList.add('hidden');
  });

  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (file) $('importText').value = await file.text();
  });

  $('importConfirmBtn').addEventListener('click', () => {
    try {
      importProfiles($('importText').value);
      $('importModal').classList.add('hidden');
    } catch (err) {
      $('importError').textContent = `Import failed: ${err.message}`;
    }
  });

  // Background writes ruleError after rebuilding rules; keep the popup in sync.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.ruleError) renderError();
  });
}

(async function init() {
  await load();
  wireEvents();
  render();
})();
