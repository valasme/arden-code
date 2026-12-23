import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { cn } from "cn";

/**
 * A slider with a thumb for each of its values, held from outside (`value`) or by the slider itself
 * from `defaultValue`. The track stands out 3:1 from the page. Each thumb holds the hidden range
 * input that has the slider's role, its keys and its focus; the outline is drawn round the thumb
 * (styles/base.css). Both follow the Corner radius setting: they are so small that its whole radius
 * makes a pill of the track at every choice but None, and a circle of the thumb at Large (#432).
 */
function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  step = 1,
  "aria-label": label,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
  getValueText,
  ...props
}: SliderPrimitive.Root.Props<number[]> & {
  /** Says a value in words for a screen reader, such as "110%". */
  getValueText?: (value: number) => string;
}) {
  const start = defaultValue ?? [min];

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      {...(value === undefined ? { defaultValue: start } : { value })}
      min={min}
      max={max}
      step={step}
      // Page Up, Page Down, and an arrow with Shift.
      largeStep={step * 10}
      thumbAlignment="edge"
      className={cn(
        "relative w-full data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto",
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Control
        className="flex h-4 w-full touch-none items-center select-none data-vertical:h-full data-vertical:w-4 data-vertical:justify-center"
        // WebKitGTK starts to select text at the press, and carries on over whatever text the drag
        // passes: `select-none` keeps it from none of that (#431). The slider moves its focus itself.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
      >
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative overflow-hidden rounded-lg bg-input data-horizontal:h-1 data-horizontal:w-full data-vertical:h-full data-vertical:w-1 forced-colors:bg-[CanvasText]"
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className="bg-primary select-none forced-colors:bg-[Highlight]"
          />
        </SliderPrimitive.Track>
        {(value ?? start).map((_, index) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            // A thumb is where it is in the list: values never trade places.
            // oxlint-disable-next-line react/no-array-index-key
            key={index}
            index={index}
            aria-label={label}
            aria-labelledby={labelledBy}
            aria-describedby={describedBy}
            {...(getValueText
              ? { getAriaValueText: (_formatted: string, at: number) => getValueText(at) }
              : {})}
            className="block size-4 shrink-0 rounded-lg border border-primary bg-background shadow-sm select-none after:absolute after:-inset-2 data-disabled:pointer-events-none forced-colors:border-[CanvasText]"
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}

export { Slider };
