import { cn } from "cn";
import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";

/** Whether an element holds more than it shows, across or down. */
const overflows = (element: HTMLElement) =>
  element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth;

/**
 * A part of a page that scrolls by itself, such as a long plan or a list in a popover (#324). It is
 * a group named for what it holds, not a landmark, as a page can hold many of the same name (#400),
 * and it takes the keyboard's focus while what it holds does not fit, so the arrow keys and Page Up
 * and Down scroll it. While everything fits, it is no stop for Tab. Give it `aria-label` or
 * `aria-labelledby`.
 */
export function ScrollRegion({
  className,
  children,
  ...props
}: ComponentProps<"div"> & ({ "aria-label": string } | { "aria-labelledby": string })) {
  const region = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);

  useLayoutEffect(() => {
    const element = region.current;
    if (!element) return undefined;
    const measure = () => {
      setScrolls(overflows(element));
    };
    measure();
    // What it holds can grow or shrink, as the region itself can with the window and the zoom.
    const resizes = new ResizeObserver(measure);
    resizes.observe(element);
    for (const child of element.children) resizes.observe(child);
    const changes = new MutationObserver(() => {
      resizes.disconnect();
      resizes.observe(element);
      for (const child of element.children) resizes.observe(child);
      measure();
    });
    changes.observe(element, { childList: true });
    return () => {
      resizes.disconnect();
      changes.disconnect();
    };
  }, []);

  return (
    <div
      ref={region}
      role="group"
      // Only while it scrolls: the arrow keys then have something to move.
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={scrolls ? 0 : undefined}
      className={cn("overflow-auto overscroll-contain", className)}
      {...props}
    >
      {children}
    </div>
  );
}
