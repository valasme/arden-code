"use client";

import * as React from "react";
import { cn } from "cn";
import { Slider as SliderPrimitive } from "radix-ui";

/**
 * A slider with a thumb for each of its values. The thumbs, and what each says to a screen reader,
 * follow the values the control is at, held from outside (`value`) or by the slider itself from
 * `defaultValue` as it moves (#290). The track stands out 3:1 from the page.
 */
function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  "aria-label": label,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
  getValueText,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & {
  /** Says a value in words for a screen reader, such as "110%". */
  getValueText?: (value: number) => string;
}) {
  // Radix starts at the lowest value when given none, with one thumb.
  const [moved, setMoved] = React.useState<number[]>(() => defaultValue ?? [min]);
  const values = value ?? moved;

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      {...(defaultValue === undefined ? {} : { defaultValue })}
      {...(value === undefined ? {} : { value })}
      min={min}
      max={max}
      className={cn(
        "relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col",
        className,
      )}
      {...props}
      onValueChange={(next) => {
        setMoved(next);
        props.onValueChange?.(next);
      }}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="relative grow overflow-hidden rounded-full bg-input data-horizontal:h-1 data-horizontal:w-full data-vertical:h-full data-vertical:w-1 forced-colors:bg-[CanvasText]"
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className="absolute bg-primary select-none data-horizontal:h-full data-vertical:w-full forced-colors:bg-[Highlight]"
        />
      </SliderPrimitive.Track>
      {values.map((at, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          // A thumb is where it is in the list: values never trade places.
          // oxlint-disable-next-line react/no-array-index-key
          key={index}
          aria-label={label}
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          aria-valuetext={getValueText ? getValueText(at) : undefined}
          className="relative block size-4 shrink-0 rounded-full border border-primary bg-background shadow-sm select-none after:absolute after:-inset-2 disabled:pointer-events-none disabled:opacity-50 forced-colors:border-[CanvasText]"
        />
      ))}
    </SliderPrimitive.Root>
  );
}

export { Slider };
