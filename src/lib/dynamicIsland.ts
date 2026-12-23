/**
 * iPhone Dynamic Island & Lock Screen Live Monitor (via Web Media Session API)
 *
 * Keeps the Media Session / Dynamic Island clean & idle when zero stations are
 * running (so the Dynamic Island does NOT stay unnecessarily expanded all day).
 * The instant any station starts running or alarms, it activates silently with
 * a compact countdown title & live progress state so Anowara Gaming stays live
 * in the background alongside high-priority Web Push alerts.
 */

const STORAGE_KEY = 'agz_dynamic_island_enabled';

function createKeepAliveWavUrl(): string | null {
  try {
    const sampleRate = 8000;
    const durationSec = 2;
    const numSamples = sampleRate * durationSec;
    const dataSize = numSamples * 2;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const writeStr = (off: number, str: string) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    // Ultra-low-amplitude 25Hz carrier so iOS keeps the session alive quietly
    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const sample = Math.round(Math.sin(2 * Math.PI * 25 * t) * 44);
      view.setInt16(44 + i * 2, sample, true);
    }

    const blob = new Blob([buffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export interface DynamicIslandMeta {
  title: string;
  artist: string;
  isAlarming?: boolean;
  durationSec?: number;
  elapsedSec?: number;
}

type Listener = (active: boolean) => void;

class DynamicIslandController {
  private audioEl: HTMLAudioElement | null = null;
  private wavUrl: string | null = null;
  private enabled = false;
  private pausedForAlarm = false;
  private listeners = new Set<Listener>();
  private lastMetaSig = '';
  private handlersBound = false;

  public getPreference(): boolean {
    try {
      const val = window.localStorage.getItem(STORAGE_KEY);
      return val === null ? true : val === '1';
    } catch {
      return true;
    }
  }

  public setPreference(val: boolean): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, val ? '1' : '0');
    } catch {
      // Non-fatal
    }
  }

  public isActive(): boolean {
    return this.enabled;
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.enabled);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const l of this.listeners) l(this.enabled);
  }

  private ensureAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.audioEl) {
      this.wavUrl = createKeepAliveWavUrl();
      if (!this.wavUrl) return null;
      const el = new Audio(this.wavUrl);
      el.loop = true;
      el.preload = 'auto';
      el.volume = 0.05;
      (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      this.audioEl = el;
    }
    return this.audioEl;
  }

  private bindMediaSessionHandlers(): void {
    if (this.handlersBound || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    this.handlersBound = true;
    try {
      navigator.mediaSession.setActionHandler('play', () => {
        this.setPreference(true);
        void this.start();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        this.setIdle();
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        this.stop(false);
      });
    } catch {
      // Unsupported on some browsers
    }
  }

  /** Prime audio element silently on user gesture WITHOUT expanding Dynamic Island when idle */
  public prime(): void {
    this.bindMediaSessionHandlers();
    const el = this.ensureAudio();
    if (!el || this.enabled || this.pausedForAlarm) return;
    const prevVol = el.volume;
    el.volume = 0;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (!this.enabled) {
          el.pause();
          el.currentTime = 0;
        }
        el.volume = prevVol;
      }).catch(() => {
        el.volume = prevVol;
      });
    } else {
      el.volume = prevVol;
    }
  }

  public async start(initialMeta?: DynamicIslandMeta): Promise<boolean> {
    this.bindMediaSessionHandlers();
    const el = this.ensureAudio();
    if (!el) return false;

    this.enabled = true;
    this.setPreference(true);

    if (initialMeta) {
      this.updateMetadata(initialMeta);
    }

    if (!this.pausedForAlarm) {
      el.volume = 0.05;
      try {
        await el.play();
      } catch {
        this.emit();
        return false;
      }
    }

    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'playing';
    }
    this.emit();
    return true;
  }

  /** Collapse Dynamic Island quietly when zero stations are active (push alerts remain 100% live) */
  public setIdle(): void {
    if (!this.enabled && (!this.audioEl || this.audioEl.paused)) return;
    this.enabled = false;
    this.lastMetaSig = '';
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch {
        // Non-fatal
      }
    }
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.metadata = null;
      } catch {
        // Ignore
      }
    }
    this.emit();
  }

  public stop(persistOff = false): void {
    if (persistOff) {
      this.setPreference(false);
    }
    this.pausedForAlarm = false;
    this.setIdle();
  }

  public setAlarmOverride(alarming: boolean): void {
    this.pausedForAlarm = alarming;
    if (!this.enabled || !this.audioEl) return;
    if (alarming) {
      try {
        this.audioEl.pause();
      } catch {
        // Non-fatal
      }
    } else {
      void this.audioEl.play().catch(() => undefined);
    }
  }

  public updateMetadata(meta: DynamicIslandMeta): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const sig = `${meta.title}|${meta.artist}|${meta.isAlarming ? 1 : 0}`;
    if (sig !== this.lastMetaSig) {
      this.lastMetaSig = sig;
      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        navigator.mediaSession.metadata = new MediaMetadata({
          title: meta.title,
          artist: meta.artist,
          album: 'Anowara Gaming',
          artwork: [
            { src: `${origin}/pwa-192x192.png`, sizes: '192x192', type: 'image/png' },
            { src: `${origin}/pwa-512x512.png`, sizes: '512x512', type: 'image/png' },
          ],
        });
        if (this.enabled) {
          navigator.mediaSession.playbackState = 'playing';
        }
      } catch {
        // Ignore unsupported browsers
      }
    }

    // Update live progress bar inside Dynamic Island & Lock Screen when duration is known
    if (
      this.enabled &&
      typeof meta.durationSec === 'number' &&
      meta.durationSec > 0 &&
      typeof meta.elapsedSec === 'number' &&
      typeof navigator.mediaSession.setPositionState === 'function'
    ) {
      try {
        navigator.mediaSession.setPositionState({
          duration: Math.max(1, meta.durationSec),
          playbackRate: 1,
          position: Math.max(0, Math.min(meta.durationSec, meta.elapsedSec)),
        });
      } catch {
        // Ignore invalid range errors
      }
    }
  }
}

export const dynamicIsland = new DynamicIslandController();
