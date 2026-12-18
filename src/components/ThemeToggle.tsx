"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import SwitchButton from "@/components/kokonutui/switch-button";

const THEME_STORAGE_KEY = "inferencache.theme";

function applyTheme(next: "dark" | "light") {
  const el = document.documentElement;
  el.setAttribute("data-theme", next);
  el.classList.toggle("dark", next === "dark");
  el.classList.toggle("light", next === "light");
  el.style.colorScheme = next;
}

function resolveCurrentTheme(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage failures
  }
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "light" || attr === "dark") return attr;
  return "dark";
}

function getThemeSnapshot(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function getServerSnapshot(): "dark" | "light" {
  return "dark";
}

function subscribeTheme(onStoreChange: () => void) {
  if (typeof document === "undefined") return () => {};

  const observer = new MutationObserver(() => onStoreChange());
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "class"],
  });

  const onStorage = (e: StorageEvent) => {
    if (e.key !== THEME_STORAGE_KEY) return;
    const next = e.newValue === "light" ? "light" : "dark";
    applyTheme(next);
    onStoreChange();
  };

  window.addEventListener("storage", onStorage);

  return () => {
    observer.disconnect();
    window.removeEventListener("storage", onStorage);
  };
}

/** The dashboard's theme switch: the sun turns into a moon, and the new theme spreads from the button as a circle. */
export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getServerSnapshot);

  useLayoutEffect(() => {
    const resolved = resolveCurrentTheme();
    applyTheme(resolved);
  }, []);

  return (
    <SwitchButton
      showLabel={false}
      theme={theme}
      onThemeChange={(next) => {
        // Applied right away: the reveal takes its picture of the new page as soon as this returns.
        applyTheme(next);
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // ignore storage failures
        }
      }}
      title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      className="rounded-full"
      suppressHydrationWarning
    />
  );
}
