import * as React from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { cn } from "cn";
import { SearchIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { InputGroup, InputGroupAddon } from "@/components/ui/input-group";

/**
 * A search line over a list of things to choose from, all in view at once: the command palette. The
 * focus stays in the search line, and one row is always the current one, which Enter chooses. What
 * is in the list, and in which order, is up to whoever draws it.
 */
function Command({
  search,
  onSearchChange,
  className,
  children,
}: {
  search: string;
  onSearchChange: (search: string) => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Autocomplete.Root
      inline
      open
      autoHighlight="always"
      keepHighlight
      loopFocus={false}
      filter={null}
      value={search}
      onValueChange={(value, { reason }) => {
        // Choosing a row would write its name in the search line.
        if (reason !== "item-press") onSearchChange(value);
      }}
    >
      <div
        data-slot="command"
        className={cn(
          "flex size-full flex-col overflow-hidden rounded-lg bg-popover text-popover-foreground",
          className,
        )}
      >
        {children}
      </div>
    </Autocomplete.Root>
  );
}

const groupOf = (row: HTMLElement | undefined) => row?.closest('[role="group"]');

/** The row a key that jumps goes to, when it is one: the first, the last, or that of a group. */
function jumpsTo(event: React.KeyboardEvent, rows: HTMLElement[]): HTMLElement | undefined {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) {
    return undefined;
  }
  if (!event.altKey) {
    if (event.key === "Home") return rows[0];
    return event.key === "End" ? rows.at(-1) : undefined;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return undefined;
  const firsts = rows.filter((row, at) => groupOf(row) !== groupOf(rows[at - 1]));
  const current = groupOf(rows.find((row) => row.ariaSelected === "true"));
  const at = firsts.findIndex((row) => groupOf(row) === current);
  return firsts[event.key === "ArrowDown" ? at + 1 : at - 1];
}

function CommandInput({ placeholder }: { placeholder: string }) {
  return (
    <div data-slot="command-input-wrapper" className="border-b border-border">
      <InputGroup className="h-12 border-none bg-transparent shadow-none! dark:bg-transparent *:data-[slot=input-group-addon]:ps-4!">
        <Autocomplete.Input
          data-slot="command-input"
          aria-label={placeholder}
          placeholder={placeholder}
          className="h-full w-full pe-4 text-base outline-hidden placeholder:text-muted-foreground"
          onKeyDown={(event) => {
            const list = event.currentTarget.closest('[data-slot="command"]');
            const row = jumpsTo(event, [
              ...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
            ]);
            if (!row) return;
            // Base UI has no such keys, and no way to name the current row but the pointer's.
            event.preventBaseUIHandler();
            event.preventDefault();
            row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, movementX: 1 }));
            row.scrollIntoView({ block: "nearest" });
          }}
        />
        <InputGroupAddon>
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

/**
 * Says what was found. A screen reader reads it whenever it changes: how many rows there are, and
 * the first, which is the one Enter chooses. To the eye it shows only when there is none. It is
 * always there, also with nothing to say, or the first change would go unread.
 */
function CommandStatus({
  names,
  search,
  nothing,
}: {
  /** What each row is read as, in order. */
  names: readonly string[];
  search: string;
  /** What it says when no row matches. */
  nothing: string;
}) {
  const { t } = useTranslation();
  const [first] = names;
  const found = search.trim() === "" ? "" : t("common.results", { count: names.length, first });
  return (
    <Autocomplete.Status
      data-slot="command-status"
      className={first === undefined ? "py-8 text-center text-sm text-muted-foreground" : "sr-only"}
    >
      {first === undefined ? nothing : found}
    </Autocomplete.Status>
  );
}

function CommandList({
  label,
  children,
}: {
  /** What the list is called, for a screen reader. */
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Autocomplete.List
      data-slot="command-list"
      aria-label={label}
      className="max-h-[min(22rem,60vh)] scroll-py-2 overflow-x-hidden overflow-y-auto py-1 outline-none"
    >
      {children}
    </Autocomplete.List>
  );
}

function CommandGroup({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <Autocomplete.Group data-slot="command-group" className="overflow-hidden p-1 text-foreground">
      <Autocomplete.GroupLabel
        data-slot="command-group-label"
        className="px-3 pt-2.5 pb-1 text-2xs font-medium text-muted-foreground"
      >
        {heading}
      </Autocomplete.GroupLabel>
      {children}
    </Autocomplete.Group>
  );
}

function CommandItem({
  className,
  onChoose,
  ...props
}: Omit<Autocomplete.Item.Props, "onClick" | "render" | "value"> & {
  /** What the row is known by: the current row stays the current one when the list changes. */
  value: string;
  onChoose: () => void;
}) {
  return (
    <Autocomplete.Item
      data-slot="command-item"
      className={cn(
        // Back on the first row of a group, the group's name is in view too.
        "flex h-9 items-center gap-2.5 rounded-md px-3 text-sm outline-hidden select-none data-highlighted:bg-muted data-highlighted:text-foreground [[data-slot=command-group-label]+&]:scroll-mt-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-highlighted:*:[svg]:text-foreground",
        className,
      )}
      onClick={onChoose}
      // The current row is the selected one: Base UI only points the search line at it.
      render={(row, { highlighted }) => <div {...row} aria-selected={highlighted} />}
      {...props}
    />
  );
}

export { Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandStatus };
