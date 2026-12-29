"use client";

import * as React from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";

interface SliderProps {
  value: number;
  /** Called ONCE when the user releases the thumb (commit), not per drag tick. */
  onValueChange: (value: number) => void;
  /** Live scrub position while dragging (for time labels), null on release. */
  onScrub?: (value: number | null) => void;
  max?: number;
  min?: number;
  step?: number;
  className?: string;
  trackClassName?: string;
  rangeClassName?: string;
  thumbClassName?: string;
}

export function Slider({
  value, onValueChange, onScrub, max = 100, min = 0, step = 1,
  className = "", trackClassName = "", rangeClassName = "", thumbClassName = "",
}: SliderProps) {
  // While scrubbing, the thumb follows the finger locally. Feeding every
  // drag tick into audio.currentTime + a socket seek thrashes buffering
  // and the controlled value snaps back from timeupdate — seek looked
  // broken. Commit exactly once on release.
  const [scrub, setScrub] = React.useState<number | null>(null);
  return (
    <SliderPrimitive.Root
      data-no-sheet-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      className={`relative flex w-full group touch-none select-none items-center ${className}`}
      value={[scrub ?? value]}
      onValueChange={([v]) => { setScrub(v); onScrub?.(v); }}
      onValueCommit={([v]) => { setScrub(null); onScrub?.(null); onValueChange(v); }}
      max={max} min={min} step={step}
    >
      <SliderPrimitive.Track className={`relative h-1 w-full grow overflow-hidden rounded-full ${trackClassName}`}>
        <SliderPrimitive.Range className={`absolute h-full ${rangeClassName}`} />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        aria-label="Seek"
        className={`block h-3 w-3 rounded-full shadow transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 ${thumbClassName}`}
      />
    </SliderPrimitive.Root>
  );
}
