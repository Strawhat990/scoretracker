'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Recipe } from './react-bits-sound';

const STORAGE_KEY = 'mba-tracker:sound-enabled';
const SYNC_EVENT = 'mba-tracker:sound-sync';

export interface UseUiSoundResult {
  enabled: boolean;
  toggle: () => void;
  playTap: () => void;
  playTick: () => void;
}

interface LoadedSoundEngine {
  playSound: (sound: Recipe, options?: { volume?: number; playbackRate?: number; variation?: number }) => Promise<void>;
  setSoundMuted: (muted: boolean) => void;
  pebble: Recipe;
  notch: Recipe;
}

let cachedEngine: LoadedSoundEngine | null = null;
let enginePromise: Promise<LoadedSoundEngine> | null = null;

function loadSoundEngine(): Promise<LoadedSoundEngine> {
  if (cachedEngine) return Promise.resolve(cachedEngine);
  if (!enginePromise) {
    enginePromise = Promise.all([
      import('./react-bits-sound'),
      import('./pebble'),
      import('./notch'),
    ]).then(([soundMod, pebbleMod, notchMod]) => {
      cachedEngine = {
        playSound: soundMod.playSound,
        setSoundMuted: soundMod.setSoundMuted,
        pebble: pebbleMod.default,
        notch: notchMod.default,
      };
      return cachedEngine;
    });
  }
  return enginePromise;
}

function readStoredPreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function useUiSound(): UseUiSoundResult {
  const [enabled, setEnabled] = useState(false);
  const enabledRef = useRef(false);

  useEffect(() => {
    const initial = readStoredPreference();
    enabledRef.current = initial;
    setEnabled(initial);
    if (initial) {
      void loadSoundEngine().then((eng) => {
        eng.setSoundMuted(!enabledRef.current);
      });
    }

    const onSync = (event: Event) => {
      const next = Boolean((event as CustomEvent<boolean>).detail);
      enabledRef.current = next;
      setEnabled(next);
      if (next || cachedEngine) {
        void loadSoundEngine().then((eng) => {
          eng.setSoundMuted(!enabledRef.current);
        });
      }
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const next = event.newValue === 'true';
      enabledRef.current = next;
      setEnabled(next);
      if (next || cachedEngine) {
        void loadSoundEngine().then((eng) => {
          eng.setSoundMuted(!enabledRef.current);
        });
      }
    };

    window.addEventListener(SYNC_EVENT, onSync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SYNC_EVENT, onSync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const toggle = useCallback(() => {
    const next = !enabledRef.current;
    enabledRef.current = next;
    setEnabled(next);
    if (next || cachedEngine) {
      void loadSoundEngine().then((eng) => {
        eng.setSoundMuted(!enabledRef.current);
      });
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // Ignore storage write errors in restricted browsing contexts
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<boolean>(SYNC_EVENT, { detail: next }));
    }
  }, []);

  const playTap = useCallback(() => {
    if (!enabledRef.current) return;
    void loadSoundEngine().then((eng) => {
      if (!enabledRef.current) return;
      eng.setSoundMuted(false);
      eng.playSound(eng.pebble, { variation: 0.06 }).catch(() => undefined);
    });
  }, []);

  const playTick = useCallback(() => {
    if (!enabledRef.current) return;
    void loadSoundEngine().then((eng) => {
      if (!enabledRef.current) return;
      eng.setSoundMuted(false);
      eng.playSound(eng.notch, { variation: 0.06 }).catch(() => undefined);
    });
  }, []);

  return { enabled, toggle, playTap, playTick };
}

export default useUiSound;
