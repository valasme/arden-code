import {
  type ComponentProps,
  createContext,
  type ReactNode,
  use,
  useLayoutEffect,
  useRef,
} from "react";

import { openInPlace } from "@/lib/settle";

/** Whether what is around is itself just coming into the page. Outside of any, it is there. */
const Arriving = createContext<{ readonly current: boolean }>({ current: false });

/**
 * Around what comes into the page whole, such as a page: what is in it from the start is there at
 * once, and only what comes later opens in place.
 */
export function ArrivesWhole({ children }: { children: ReactNode }) {
  const arriving = useRef(true);
  // The effects of what is in it, on its first paint, run before this one.
  useLayoutEffect(() => {
    arriving.current = false;
    return () => {
      arriving.current = true;
    };
  }, []);
  return <Arriving value={arriving}>{children}</Arriving>;
}

/** What comes into the page in one piece and moves down what is under it, such as an error. */
export function OpensInPlace({ children, ...props }: ComponentProps<"div">) {
  const around = use(Arriving);
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (element.current && !around.current) openInPlace(element.current);
  }, [around]);

  return (
    <div {...props} ref={element}>
      <ArrivesWhole>{children}</ArrivesWhole>
    </div>
  );
}
