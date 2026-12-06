// Tremor Tracker [v1.0.0] (https://github.com/tremorlabs/tremor)
// Source licensed under the Apache License, Version 2.0.

"use client"

import React from "react"
import { HoverCard as HoverCardPrimitives } from "radix-ui"

import { cn } from "@/lib/utils"

interface TrackerBlockProps {
  key?: string | number
  color?: string
  tooltip?: string
  hoverEffect?: boolean
  defaultBackgroundColor?: string
}

const Block = ({
  color,
  tooltip,
  defaultBackgroundColor,
  hoverEffect,
}: TrackerBlockProps) => {
  const [open, setOpen] = React.useState(false)
  return (
    <HoverCardPrimitives.Root
      open={open}
      onOpenChange={setOpen}
      openDelay={0}
      closeDelay={0}
      tremor-id="tremor-raw"
    >
      <HoverCardPrimitives.Trigger onClick={() => setOpen(true)} asChild>
        <div className="size-full overflow-hidden px-[0.5px] first:rounded-l-md first:pl-0 last:rounded-r-md last:pr-0 sm:px-px">
          <div
            className={cn(
              "size-full rounded-[1px] transition-opacity duration-150 ease-out-expo",
              color || defaultBackgroundColor,
              hoverEffect ? "hover:opacity-50" : "",
            )}
          />
        </div>
      </HoverCardPrimitives.Trigger>
      <HoverCardPrimitives.Portal>
        <HoverCardPrimitives.Content
          sideOffset={10}
          side="top"
          align="center"
          avoidCollisions
          className={cn(
            // base
            "w-auto rounded-md px-2 py-1 font-mono text-xs tabular-nums shadow-md",
            // token colors
            "bg-popover text-popover-foreground ring-1 ring-border",
          )}
        >
          {tooltip}
        </HoverCardPrimitives.Content>
      </HoverCardPrimitives.Portal>
    </HoverCardPrimitives.Root>
  )
}

Block.displayName = "Block"

interface TrackerProps extends React.HTMLAttributes<HTMLDivElement> {
  data: TrackerBlockProps[]
  defaultBackgroundColor?: string
  hoverEffect?: boolean
}

const Tracker = React.forwardRef<HTMLDivElement, TrackerProps>(
  (
    {
      data = [],
      defaultBackgroundColor = "bg-muted",
      className,
      hoverEffect,
      ...props
    },
    forwardedRef,
  ) => {
    return (
      <div
        ref={forwardedRef}
        className={cn("group flex h-8 w-full items-center", className)}
        {...props}
      >
        {data.map((props, index) => {
          // The key rides `props` (tremor's block contract), so it is
          // destructured out before the spread: React 19 rejects a key that
          // arrives inside a spread object.
          const { key: blockKey, ...block } = props;
          return (
            <Block
              key={blockKey ?? index}
              defaultBackgroundColor={defaultBackgroundColor}
              hoverEffect={hoverEffect}
              {...block}
            />
          );
        })}
      </div>
    )
  },
)

Tracker.displayName = "Tracker"

export { Tracker, type TrackerBlockProps }
