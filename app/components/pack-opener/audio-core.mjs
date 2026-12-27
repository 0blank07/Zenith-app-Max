export const PACK_AUDIO_PATHS = Object.freeze({
  whiteFlash: '/assets/audio/pack-opener/pack-white-flash.m4a',
  poolA: '/assets/audio/pack-opener/cardpool-book-rare.m4a',
  normalReveal: '/assets/audio/pack-opener/normal-card-reveal.m4a',
  menuClick: '/assets/audio/pack-opener/menu-click.m4a',
  walkoutStart: '/assets/audio/pack-opener/winter-wonders-start.m4a',
  walkoutApplause: '/assets/audio/pack-opener/winter-wonders-applause.m4a'
});

export const MUTE_STORAGE_KEY = 'zenith_pack_opener_muted';
export const MENU_CLICK_THROTTLE_MS = 60;
export const DEFAULT_MENU_CLICK_VOLUME = 0.4;

function getDefaultStorage() {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function getDefaultAudioCtor() {
  return typeof globalThis.Audio === 'function' ? globalThis.Audio : null;
}

function readPersistedMute(storage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return false;
  }
  try {
    const raw = storage.getItem(MUTE_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

function writePersistedMute(storage, muted) {
  if (!storage || typeof storage.setItem !== 'function') {
    return;
  }
  try {
    storage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // Ignore quota or storage access errors in private browsing modes.
  }
}

function clampVolume(rawVolume, fallback) {
  if (typeof rawVolume !== 'number' || !Number.isFinite(rawVolume)) {
    return fallback;
  }
  return Math.min(1, Math.max(0, rawVolume));
}

export function createPackAudioManager({ AudioCtor, storage, nowFn = () => Date.now() } = {}) {
  const resolvedAudioCtor = AudioCtor === undefined ? getDefaultAudioCtor() : AudioCtor;
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const instances = new Map();

  let muted = readPersistedMute(resolvedStorage);
  let lastMenuClickAt = null;
  let unlocked = false;

  function getOrCreateAudio(key) {
    if (!Object.hasOwn(PACK_AUDIO_PATHS, key)) {
      return null;
    }
    if (instances.has(key)) {
      return instances.get(key);
    }
    if (typeof resolvedAudioCtor !== 'function') {
      return null;
    }
    try {
      const audio = new resolvedAudioCtor(PACK_AUDIO_PATHS[key]);
      audio.preload = 'auto';
      instances.set(key, audio);
      return audio;
    } catch {
      return null;
    }
  }

  function stopAll() {
    for (const audio of instances.values()) {
      try {
        if (typeof audio.pause === 'function') {
          audio.pause();
        }
      } catch {
        // Ignore pause errors on uninitialized media elements.
      }
      try {
        audio.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata is loaded.
      }
    }
  }

  function unlock() {
    if (unlocked) {
      return;
    }
    unlocked = true;
    for (const key of Object.keys(PACK_AUDIO_PATHS)) {
      const audio = getOrCreateAudio(key);
      if (audio && typeof audio.load === 'function') {
        try {
          audio.load();
        } catch {
          // Ignore browser preload restrictions.
        }
      }
    }
  }

  function play(key, { volume } = {}) {
    if (!Object.hasOwn(PACK_AUDIO_PATHS, key) || muted) {
      return Promise.resolve(false);
    }

    if (key === 'menuClick') {
      const now = Number(nowFn());
      if (lastMenuClickAt !== null && Number.isFinite(now) && now - lastMenuClickAt < MENU_CLICK_THROTTLE_MS) {
        return Promise.resolve(false);
      }
      if (Number.isFinite(now)) {
        lastMenuClickAt = now;
      }
    }

    const audio = getOrCreateAudio(key);
    if (!audio || typeof audio.play !== 'function') {
      return Promise.resolve(false);
    }

    const defaultVolume = key === 'menuClick' ? DEFAULT_MENU_CLICK_VOLUME : 1;
    audio.volume = clampVolume(volume, defaultVolume);
    try {
      audio.currentTime = 0;
    } catch {
      // Ignore seek errors before metadata is loaded.
    }

    try {
      const maybePromise = audio.play();
      if (maybePromise && typeof maybePromise.then === 'function') {
        return maybePromise.then(
          () => true,
          () => false
        );
      }
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }

  function isMuted() {
    return muted;
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    writePersistedMute(resolvedStorage, muted);
    if (muted) {
      stopAll();
    }
    return muted;
  }

  return {
    unlock,
    play,
    stopAll,
    isMuted,
    setMuted
  };
}
