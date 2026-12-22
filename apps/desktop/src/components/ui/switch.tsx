import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

/**
 * On or off. Off is a muted thumb at the start of a bordered track; on fills the track and slides
 * the thumb to the end, so the two states differ by more than where the thumb is. Its shape comes
 * from the classes below (the stock shapes, ADR 0056). `--travel` is how far the thumb goes: the
 * track's width less its height, as the thumb is round and as far from every edge.
 */
function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default";
}) {
  return (
    <SwitchPrimitive.Root
      nativeButton
      render={(button) => <button type="button" {...button} />}
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-input bg-background p-0.5 outline-none after:absolute after:-inset-x-3 after:-inset-y-2 aria-invalid:border-destructive data-[size=default]:h-4.5 data-[size=default]:w-8 data-[size=default]:[--travel:0.875rem] data-[size=sm]:h-3.5 data-[size=sm]:w-6 data-[size=sm]:[--travel:0.625rem] data-checked:border-primary data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 forced-colors:border-[CanvasText] forced-colors:data-checked:bg-[Highlight]",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block aspect-square h-full rounded-full bg-muted-foreground transition-[translate,background-color] duration-(--motion-travel-duration) ease-travel data-checked:translate-x-(--travel) data-checked:bg-primary-foreground rtl:data-checked:-translate-x-(--travel) forced-colors:bg-[CanvasText] forced-colors:data-checked:bg-[HighlightText]"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
