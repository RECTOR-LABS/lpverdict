import { cn } from "cn";

/**
 * The keyboard-chip primitive (SPEC-FE §1): a button that owns a managed
 * shortcut renders one inside itself, hidden on mobile where the physical
 * keyboard does not exist. The chip is presentational and hidden from
 * assistive tech — the button's own label carries the action.
 */
export function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      aria-hidden="true"
      className={cn(
        "hidden h-4 min-w-4 select-none items-center justify-center rounded-[4px] border border-border-emphasis px-1 font-mono text-[10px] font-medium leading-none text-subtle sm:inline-flex",
        className,
      )}
      {...props}
    />
  );
}
