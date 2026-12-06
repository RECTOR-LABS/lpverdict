"use client";

import { useEffect, type DependencyList } from "react";

/**
 * The managed keyboard-shortcut registry (SPEC-FE §1): one provider — a
 * single document-level keydown listener over one ordered registry — where
 * the highest-priority match fires (the most recently registered handler
 * for a key: the deepest-scoped surface shadows page-level ones) and typing
 * in inputs is always ignored. Components register on mount and unregister
 * on unmount; the command palette (Task 55) lists the registry live, so a
 * palette row and its physical key deliver the same binding.
 *
 * The registry is a client singleton by design: one listener for the whole
 * app, no provider tree, no duplicated bindings across surfaces.
 */

export interface ShortcutAction {
  /** Stable id within the registry; re-registering an id replaces it at top priority. */
  readonly id: string;
  /**
   * The physical key, matched case-insensitively, or `"mod+<key>"` for a
   * Cmd (macOS) / Ctrl (others) binding. `null` is a palette-only action:
   * listed in the command palette, never matched against keystrokes.
   */
  readonly key: string | null;
  /** What the binding does — the command palette's row label. */
  readonly label: string;
  run: () => void;
}

const registry = new Map<string, ShortcutAction>();
const listeners = new Set<() => void>();
let snapshotCache: ShortcutAction[] = [];
let listening = false;

function notify(): void {
  snapshotCache = [...registry.values()];
  for (const listener of listeners) listener();
}

/**
 * Registers one action and returns its unregister function. Re-registering
 * an id moves the action to the end of the registry: the newest scope wins
 * priority over an earlier one for the same key.
 */
export function registerShortcut(action: ShortcutAction): () => void {
  registry.delete(action.id);
  registry.set(action.id, action);
  notify();
  ensureListener();
  return () => {
    if (registry.get(action.id) === action) {
      registry.delete(action.id);
      notify();
    }
  };
}

/** Live subscription for `useSyncExternalStore` — the palette re-renders on changes. */
export function subscribeShortcuts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The stable registered-action snapshot, in priority (first = oldest) order. */
export function getRegisteredShortcuts(): ShortcutAction[] {
  return snapshotCache;
}

/** An editable target owns the keystroke: typing there never fires bindings. */
const TYPING_TARGET =
  "input, textarea, select, [contenteditable=''], [contenteditable='true']";

function matches(action: ShortcutAction, event: KeyboardEvent): boolean {
  if (action.key === null) return false;
  const mod = action.key.startsWith("mod+");
  const key = (mod ? action.key.slice(4) : action.key).toLowerCase();
  if (event.key.toLowerCase() !== key) return false;
  if (mod) {
    return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
  }
  return !event.metaKey && !event.ctrlKey && !event.altKey;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  if (event.target instanceof Element && event.target.closest(TYPING_TARGET) !== null) return;
  // Highest-priority match: the registry's last (most recently registered)
  // handler for the key fires; preventDefault stops the browser's own
  // meaning of the chord (quick-find for `/`, text undo for mod+z).
  const actions = [...registry.values()].reverse();
  for (const action of actions) {
    if (matches(action, event)) {
      event.preventDefault();
      action.run();
      return;
    }
  }
}

function ensureListener(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("keydown", onKeydown);
}

/**
 * Registers the given actions for the component's lifetime. The caller owns
 * the dependency list: pass the actions' identity inputs (a memoized array
 * or the values it closes over). The rule cannot verify a caller-supplied
 * deps array — that is this hook's contract, not a bug.
 */
export function useShortcuts(actions: readonly ShortcutAction[], deps: DependencyList): void {
  useEffect(() => {
    const unregister = actions.map(registerShortcut);
    return () => unregister.forEach((fn) => fn());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are the caller's contract
  }, deps);
}
