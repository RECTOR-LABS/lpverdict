// Tremor Badge [v1.0.0] (https://github.com/tremorlabs/tremor)
// Source licensed under the Apache License, Version 2.0.
// Variants carry the plan's status-tint recipe (token-only color).

import React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex items-center gap-x-1 whitespace-nowrap rounded-md px-2 py-1 text-xs font-semibold",
  {
    variants: {
      variant: {
        default: "bg-tint-neutral text-tint-neutral-label",
        neutral: "bg-tint-neutral text-tint-neutral-label",
        success: "bg-tint-success text-tint-success-label",
        error: "bg-tint-error text-tint-error-label",
        warning: "bg-tint-warning text-tint-warning-label",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
)

interface BadgeProps
  extends React.ComponentPropsWithoutRef<"span">,
    VariantProps<typeof badgeVariants> {}

const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant, ...props }: BadgeProps, forwardedRef) => {
    return (
      <span
        ref={forwardedRef}
        className={cn(badgeVariants({ variant }), className)}
        tremor-id="tremor-raw"
        {...props}
      />
    )
  },
)

Badge.displayName = "Badge"

export { Badge, badgeVariants, type BadgeProps }
