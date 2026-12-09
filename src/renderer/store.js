// Persistence in localStorage: app-wide settings and one small session record per file.

const SETTINGS_KEY = 'mt.settings';
const SESSION_PREFIX = 'mt.session:';
const MAX_RECENT = 8;

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: settings simply do not persist
  }
}

export const settings = {
  lang: null,
  theme: null,
  volume: 1,
  channelMode: 'stereo',
  ramp: { on: false, step: 5, target: 100 },
  /** [{ path, title }] most recent first */
  recent: [],
  ...read(SETTINGS_KEY, {}),
};

export function saveSettings() {
  write(SETTINGS_KEY, settings);
}

export function addRecent(path, title) {
  settings.recent = [{ path, title }, ...settings.recent.filter((r) => r.path !== path)].slice(0, MAX_RECENT);
  saveSettings();
}

export function removeRecent(path) {
  settings.recent = settings.recent.filter((r) => r.path !== path);
  saveSettings();
}

export function loadSession(path) {
  return read(SESSION_PREFIX + path, null);
}

export function saveSession(path, session) {
  write(SESSION_PREFIX + path, session);
}
