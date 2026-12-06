import { cn } from "cn";

/**
 * Required CoinGecko attribution, rendered on every surface that shows
 * CoinGecko-derived data. Text-only — no logos, so none can be altered.
 */
export function CgAttribution({ className }: { className?: string }) {
  return (
    <p className={cn("text-xs text-subtle", className)}>
      On-chain data provided by{" "}
      <a
        href="https://www.coingecko.com/en/api/"
        target="_blank"
        rel="noopener noreferrer"
        className="text-subtle underline decoration-border-subtle underline-offset-2 transition-colors duration-150 ease-out-expo hover:text-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        CoinGecko API
      </a>
    </p>
  );
}
