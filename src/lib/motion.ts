"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

const REDUCED = "(prefers-reduced-motion: reduce)";

export function useReducedMotion() {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(REDUCED);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(REDUCED).matches,
    () => false
  );
}

/** True once a good part of the element has been on screen. */
export function useSeen(ref: RefObject<HTMLElement | null>, share = 0.35) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setSeen(true);
        observer.disconnect();
      },
      { threshold: share }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, share]);
  return seen;
}

/** Rolls a number to its new value. */
export function useRoll(target: number, ms = 450) {
  const still = useReducedMotion();
  const [value, setValue] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    const from = shown.current;
    if (from === target) return;
    const began = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const part = still ? 1 : Math.min(1, Math.max(0, (now - began) / ms));
      shown.current = from + (target - from) * (1 - (1 - part) ** 3);
      setValue(shown.current);
      if (part < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, ms, still]);
  return value;
}
