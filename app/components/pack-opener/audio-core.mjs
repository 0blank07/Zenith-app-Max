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
export const DEFAULT_WHITE_FLASH_GAIN = 1.8;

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

function getDefaultAudioContextCtor() {
  if (typeof globalThis.AudioContext === 'function') return globalThis.AudioContext;
  if (typeof globalThis.webkitAudioContext === 'function') return globalThis.webkitAudioContext;
  return null;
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

function clampGain(rawGain, fallback) {
  if (typeof rawGain !== 'number' || !Number.isFinite(rawGain)) {
    return fallback;
  }
  return Math.min(3, Math.max(0, rawGain));
}

export function createPackAudioManager({
  AudioCtor,
  AudioContextCtor,
  storage,
  nowFn = () => Date.now()
} = {}) {
  const resolvedAudioCtor = AudioCtor === undefined ? getDefaultAudioCtor() : AudioCtor;
  const resolvedAudioCtxCtor = AudioContextCtor === undefined
    ? getDefaultAudioContextCtor()
    : AudioContextCtor;
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const instances = new Map();
  const gainNodes = new Map();

  let audioCtx = null;
  let limiterNode = null;
  let muted = readPersistedMute(resolvedStorage);
  let lastMenuClickAt = null;
  let unlocked = false;

  function ensureAudioContext() {
    if (audioCtx) return audioCtx;
    if (typeof resolvedAudioCtxCtor !== 'function') return null;
    try {
      audioCtx = new resolvedAudioCtxCtor();
      if (typeof audioCtx.createDynamicsCompressor === 'function') {
        limiterNode = audioCtx.createDynamicsCompressor();
        limiterNode.threshold.value = -6;
        limiterNode.knee.value = 12;
        limiterNode.ratio.value = 4;
        limiterNode.attack.value = 0.005;
        limiterNode.release.value = 0.15;
        limiterNode.connect(audioCtx.destination);
      }
      return audioCtx;
    } catch {
      audioCtx = null;
      limiterNode = null;
      return null;
    }
  }

  function resumeAudioContext() {
    if (!audioCtx || typeof audioCtx.resume !== 'function') return;
    if (audioCtx.state === 'suspended') {
      try {
        const res = audioCtx.resume();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {
        // Ignore resume restrictions.
      }
    }
  }

  function getOrCreateGainNode(key, audio) {
    if (gainNodes.has(key)) return gainNodes.get(key);
    const ctx = ensureAudioContext();
    if (!ctx || typeof ctx.createMediaElementSource !== 'function' || typeof ctx.createGain !== 'function') {
      return null;
    }
    try {
      const source = ctx.createMediaElementSource(audio);
      const gainNode = ctx.createGain();
      source.connect(gainNode);
      gainNode.connect(limiterNode || ctx.destination);
      gainNodes.set(key, gainNode);
      return gainNode;
    } catch {
      return null;
    }
  }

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
    resumeAudioContext();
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

  function play(key, { volume, gain } = {}) {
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

    // Boost whiteFlash past the HTMLAudioElement 1.0 ceiling via a soft-limited GainNode.
    const desiredGain = key === 'whiteFlash'
      ? clampGain(gain, DEFAULT_WHITE_FLASH_GAIN)
      : (gain !== undefined ? clampGain(gain, 1) : null);
    if (desiredGain !== null) {
      const gainNode = getOrCreateGainNode(key, audio);
      if (gainNode) {
        gainNode.gain.value = desiredGain;
        resumeAudioContext();
      }
    }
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

  function getCurrentTime(key) {
    const audio = instances.get(key);
    if (!audio) return null;
    const t = Number(audio.currentTime);
    return Number.isFinite(t) && t >= 0 ? t : null;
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
    getCurrentTime,
    isMuted,
    setMuted
  };
}
