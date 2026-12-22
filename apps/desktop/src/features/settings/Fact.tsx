import type { ReactNode } from "react";

/**
 * One thing the app found out, such as a program's version, in a `dl`: its name, and what it is
 * beside it. In a narrow session view (ADR 0106) what it is goes on the next line.
 */
export function Fact({
  name,
  path = false,
  children,
}: {
  name: string;
  /** Whether it is a path, which breaks anywhere. */
  path?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex gap-x-2 py-0.5 narrow:flex-wrap">
      <dt className="w-20 shrink-0 text-muted-foreground">{name}</dt>
      <dd className={path ? "min-w-0 break-all" : "tabular-nums"}>
        {path ? <code>{children}</code> : children}
      </dd>
    </div>
  );
}
