'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { playSound, setSoundMuted } from './react-bits-sound';
import pebble from './pebble';
import notch from './notch';

const STORAGE_KEY = 'mba-tracker:sound-enabled';
const SYNC_EVENT = 'mba-tracker:sound-sync';

export interface UseUiSoundResult {
  enabled: boolean;
  toggle: () => void;
  playTap: () => void;
  playTick: () => void;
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
    setSoundMuted(!initial);

    const onSync = (event: Event) => {
      const next = Boolean((event as CustomEvent<boolean>).detail);
      enabledRef.current = next;
      setEnabled(next);
      setSoundMuted(!next);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const next = event.newValue === 'true';
      enabledRef.current = next;
      setEnabled(next);
      setSoundMuted(!next);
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
    setSoundMuted(!next);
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
    setSoundMuted(false);
    playSound(pebble, { variation: 0.06 }).catch(() => undefined);
  }, []);

  const playTick = useCallback(() => {
    if (!enabledRef.current) return;
    setSoundMuted(false);
    playSound(notch, { variation: 0.06 }).catch(() => undefined);
  }, []);

  return { enabled, toggle, playTap, playTick };
}

export default useUiSound;
