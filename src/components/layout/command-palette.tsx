"use client";

import { useState, useSyncExternalStore } from "react";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { getRegisteredShortcuts, subscribeShortcuts, useShortcuts } from "@/lib/shortcuts";

/**
 * The command palette (SPEC-FE §1, Task 55): a cmdk Command inside a Dialog,
 * opened by the registry's `/` binding — the binding's component — and
 * mounted in the app shell, so it opens on `/` regardless of route. It lists
 * the run's registered actions live from the shortcut registry: a palette
 * row and its physical key deliver the same binding, and actions whose
 * surface is not mounted simply are not listed. Palette-only actions
 * (`key: null`) appear here without a shortcut chip.
 */

const PALETTE_ID = "command-palette";

export function CommandPalette() {
  const [open, setOpen] = useState(false);

  useShortcuts(
    [{ id: PALETTE_ID, key: "/", label: "Open command palette", run: () => setOpen(true) }],
    [],
  );
  const actions = useSyncExternalStore(
    subscribeShortcuts,
    getRegisteredShortcuts,
    getRegisteredShortcuts,
  );

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Command palette"
      description="Run actions for the current view"
    >
      <CommandInput placeholder="Type a command or search…" />
      <CommandList>
        <CommandEmpty>No run actions available: run a verdict first.</CommandEmpty>
        <CommandGroup heading="Run actions">
          {actions
            .filter((action) => action.id !== PALETTE_ID)
            .map((action) => (
              <CommandItem
                key={action.id}
                onSelect={() => {
                  setOpen(false);
                  action.run();
                }}
              >
                <span>{action.label}</span>
                {action.key !== null ? <CommandShortcut>{action.key}</CommandShortcut> : null}
              </CommandItem>
            ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
