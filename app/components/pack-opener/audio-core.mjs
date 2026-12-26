export const PACK_AUDIO_PATHS = Object.freeze({
  whiteFlash: '/assets/audio/pack-opener/pack-white-flash.m4a',
  poolA: '/assets/audio/pack-opener/cardpool-book-rare.m4a',
  normalReveal: '/assets/audio/pack-opener/normal-card-reveal.m4a',
  menuClick: '/assets/audio/pack-opener/menu-click.m4a'
});

const SYNTH_KEYS = new Set(['packTear', 'beatTick', 'cardSlam']);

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

function getDefaultAudioContextCtor() {
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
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

export function createPackAudioManager({
  AudioCtor,
  AudioContextCtor,
  storage,
  nowFn = () => Date.now()
} = {}) {
  const resolvedAudioCtor = AudioCtor === undefined ? getDefaultAudioCtor() : AudioCtor;
  const resolvedCtxCtor = AudioContextCtor === undefined ? getDefaultAudioContextCtor() : AudioContextCtor;
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const instances = new Map();
  const activeSynthNodes = new Set();

  let muted = readPersistedMute(resolvedStorage);
  let lastMenuClickAt = null;
  let unlocked = false;
  let audioCtx = null;

  function ensureAudioContext() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        try {
          const maybe = audioCtx.resume();
          if (maybe && typeof maybe.catch === 'function') maybe.catch(() => {});
        } catch {
          // Ignore resume errors before user gesture.
        }
      }
      return audioCtx;
    }
    if (typeof resolvedCtxCtor !== 'function') {
      return null;
    }
    try {
      audioCtx = new resolvedCtxCtor();
      return audioCtx;
    } catch {
      return null;
    }
  }

  function trackSynthNode(node) {
    activeSynthNodes.add(node);
    const cleanup = () => activeSynthNodes.delete(node);
    try {
      node.onended = cleanup;
    } catch {
      // Some fake nodes may not accept onended.
    }
  }

  function stopAllSynth() {
    for (const node of Array.from(activeSynthNodes)) {
      try {
        if (typeof node.stop === 'function') node.stop();
      } catch {
        // Ignore nodes already stopped.
      }
      try {
        if (typeof node.disconnect === 'function') node.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      activeSynthNodes.delete(node);
    }
  }

  function playPackTear(ctx) {
    const now = ctx.currentTime;
    // 1. Crisp foil-rip noise sweep (bandpass noise burst).
    const duration = 0.28;
    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      const env = Math.pow(1 - i / sampleCount, 1.4);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.exponentialRampToValueAtTime(4200, now + 0.24);
    filter.Q.setValueAtTime(1.2, now);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.001, now);
    noiseGain.gain.linearRampToValueAtTime(0.24, now + 0.03);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    trackSynthNode(noise);
    noise.start(now);
    noise.stop(now + duration + 0.02);

    // 2. Low-end stadium burst thump.
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(125, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.26);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.28, now + 0.015);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    sub.connect(subGain);
    subGain.connect(ctx.destination);
    trackSynthNode(sub);
    sub.start(now);
    sub.stop(now + 0.36);
  }

  function playBeatTick(ctx, step = 0) {
    const now = ctx.currentTime;
    const freqs = [440, 554.37, 659.25];
    const base = freqs[Math.min(freqs.length - 1, Math.max(0, Math.floor(Number(step) || 0)))];
    const osc = ctx.createOscillator();
    const shimmer = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    shimmer.type = 'sine';
    osc.frequency.setValueAtTime(base, now);
    shimmer.frequency.setValueAtTime(base * 2, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(gain);
    shimmer.connect(gain);
    gain.connect(ctx.destination);
    trackSynthNode(osc);
    trackSynthNode(shimmer);
    osc.start(now);
    shimmer.start(now);
    osc.stop(now + 0.45);
    shimmer.stop(now + 0.45);
  }

  function playCardSlam(ctx, tier = 'A') {
    const now = ctx.currentTime;
    // Punchy bass drop.
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(tier === 'A' ? 140 : 110, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + 0.38);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(tier === 'A' ? 0.34 : 0.2, now + 0.014);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    sub.connect(subGain);
    subGain.connect(ctx.destination);
    trackSynthNode(sub);
    sub.start(now);
    sub.stop(now + 0.5);

    // Tier-scaled triumphant chord swell.
    const notes = tier === 'A'
      ? [261.63, 329.63, 392.0, 493.88, 587.33] // Cmaj9 stadium fanfare shimmer
      : tier === 'B'
        ? [293.66, 440.0, 587.33]
        : [392.0, 587.33];
    const sustain = tier === 'A' ? 1.15 : tier === 'B' ? 0.72 : 0.42;
    const peak = tier === 'A' ? 0.07 : tier === 'B' ? 0.055 : 0.04;

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.018);
      gain.gain.setValueAtTime(0.001, now + idx * 0.018);
      gain.gain.linearRampToValueAtTime(peak, now + idx * 0.018 + 0.045);
      gain.gain.exponentialRampToValueAtTime(0.001, now + sustain);
      osc.connect(gain);
      gain.connect(ctx.destination);
      trackSynthNode(osc);
      osc.start(now + idx * 0.018);
      osc.stop(now + sustain + 0.05);
    });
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
    stopAllSynth();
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
    ensureAudioContext();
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

  function play(key, { volume, step, tier } = {}) {
    if (muted) {
      return Promise.resolve(false);
    }

    if (SYNTH_KEYS.has(key)) {
      const ctx = ensureAudioContext();
      if (!ctx) {
        return Promise.resolve(false);
      }
      try {
        if (key === 'packTear') playPackTear(ctx);
        else if (key === 'beatTick') playBeatTick(ctx, step);
        else if (key === 'cardSlam') playCardSlam(ctx, tier);
        return Promise.resolve(true);
      } catch {
        return Promise.resolve(false);
      }
    }

    if (!Object.hasOwn(PACK_AUDIO_PATHS, key)) {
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
