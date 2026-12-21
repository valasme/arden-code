import * as React from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "cn";
import { CheckIcon, ChevronRightIcon } from "lucide-react";

import { slidesFromItsSide, useFocusBack, useOpen } from "./overlay";

/** What the parts of a menu share. */
interface MenuParts {
  isOpen: boolean;
  /** What gets the focus back. */
  opener: React.RefObject<HTMLElement | null>;
  setOpener: (opener: HTMLElement | null) => void;
  /** Keeps what was chosen, for when the menu starts to close. */
  choose: (act: () => void) => void;
  /** Does what was chosen, if something was. */
  doChosen: () => void;
}

const Parts = React.createContext<MenuParts | undefined>(undefined);

function useParts(): MenuParts {
  const parts = React.use(Parts);
  if (!parts) throw new Error("This belongs in a menu");
  return parts;
}

/** What a menu's root keeps for its parts, which it hands them with `MenuPartsProvider`. */
export function useMenuParts(isOpen: boolean): MenuParts {
  const opener = React.useRef<HTMLElement>(null);
  const chosen = React.useRef<() => void>(undefined);
  return React.useMemo(
    () => ({
      isOpen,
      opener,
      setOpener: (element) => {
        opener.current = element;
      },
      choose: (act) => {
        chosen.current = act;
      },
      doChosen: () => {
        const act = chosen.current;
        chosen.current = undefined;
        act?.();
      },
    }),
    [isOpen],
  );
}

export const MenuPartsProvider = Parts;

/**
 * What a menu shows, kept as it was while the menu fades out: what was chosen is done by then, and
 * can change what the menu would say.
 */
export function useWhileOpen<Value>(value: Value): Value {
  const { isOpen } = useParts();
  const [kept, setKept] = React.useState(value);
  if (isOpen && kept !== value) setKept(value);
  return isOpen ? value : kept;
}

function DropdownMenu({
  open,
  onOpenChange,
  ...props
}: Pick<MenuPrimitive.Root.Props, "children" | "modal" | "onOpenChange" | "open">) {
  const [isOpen, change] = useOpen(open, onOpenChange);
  const parts = useMenuParts(isOpen);
  return (
    <Parts value={parts}>
      <MenuPrimitive.Root open={isOpen} onOpenChange={change} {...props} />
    </Parts>
  );
}

/** The control the menu opens from: `render` is the control itself. */
function DropdownMenuTrigger(props: Omit<MenuPrimitive.Trigger.Props, "ref">) {
  const { setOpener } = useParts();
  return <MenuPrimitive.Trigger ref={setOpener} data-slot="dropdown-menu-trigger" {...props} />;
}

type Placement = Pick<MenuPrimitive.Positioner.Props, "align" | "sideOffset">;

function DropdownMenuContent({
  align = "start",
  sideOffset = 4,
  ...props
}: MenuPopupProps & Placement) {
  const portal = React.useRef<HTMLDivElement>(null);
  return (
    <MenuPrimitive.Portal ref={portal}>
      <MenuPrimitive.Positioner
        align={align}
        sideOffset={sideOffset}
        // Moved to fit, a menu stops short of the window's edges instead of touching them.
        collisionPadding={8}
        className="isolate z-50 outline-none"
      >
        <MenuPopup portal={portal} data-slot="dropdown-menu-content" {...props} />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

type PopupProps = Omit<MenuPrimitive.Popup.Props, "finalFocus">;

interface MenuPopupProps extends PopupProps {
  /**
   * Starts the menu on its first item that can be chosen, or on its first when none can, so that
   * item's reason is read.
   * The menu's own trigger needs no word of it: it knows what it was pressed with.
   */
  onFirstItem?: boolean;
}

const popupClasses = cn(
  "max-h-(--available-height) max-w-(--available-width) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none",
  slidesFromItsSide,
);

/** A menu's box, there from when it opens until it has faded out. */
export function MenuPopup({
  portal,
  onFirstItem = false,
  className,
  ...props
}: MenuPopupProps & { portal: React.RefObject<HTMLElement | null> }) {
  const { isOpen, opener, doChosen } = useParts();
  useFocusBack({ isOpen, overlay: portal, opener, onClosing: doChosen });
  React.useEffect(() => {
    if (!isOpen || !onFirstItem) return undefined;
    // The menu takes the focus itself as it opens, so this waits for that.
    const frame = requestAnimationFrame(() => {
      const items = [...(portal.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      const first = items.find((item) => !item.hasAttribute("data-disabled")) ?? items[0];
      first?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [isOpen, onFirstItem, portal]);

  return (
    <MenuPrimitive.Popup
      inert={!isOpen}
      finalFocus={false}
      className={cn(popupClasses, className)}
      {...props}
    />
  );
}

const itemClasses =
  "relative flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-inset:ps-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

/**
 * Something to do. `onChoose` does it as the menu starts to close, with the focus back on what the
 * menu opened from, so a dialog it opens can give the focus back there too. An item that is `disabled`
 * can still be reached with the arrow keys, as in a menu of Windows, and is read as unavailable.
 */
function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  onChoose,
  ...props
}: Omit<MenuPrimitive.Item.Props, "onClick"> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  onChoose: () => void;
}) {
  const { choose } = useParts();
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      onClick={() => {
        choose(onChoose);
      }}
      className={cn(
        "group/dropdown-menu-item",
        itemClasses,
        "not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:bg-destructive/10 data-[variant=destructive]:data-highlighted:text-destructive dark:data-[variant=destructive]:data-highlighted:bg-destructive/20 data-[variant=destructive]:*:[svg]:text-destructive",
        className,
      )}
      {...props}
    />
  );
}

const checkableClasses = cn(itemClasses, "pe-8 data-highlighted:**:text-accent-foreground");
const markClasses = "pointer-events-none absolute end-2 flex items-center justify-center";

/** A switch in a menu. The menu stays open, so the switch can be seen to change. */
function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: MenuPrimitive.CheckboxItem.Props) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(checkableClasses, className)}
      {...props}
    >
      <MenuPrimitive.CheckboxItemIndicator className={markClasses}>
        <CheckIcon />
      </MenuPrimitive.CheckboxItemIndicator>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({ className, children, ...props }: MenuPrimitive.RadioItem.Props) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      closeOnClick
      className={cn(checkableClasses, className)}
      {...props}
    >
      <MenuPrimitive.RadioItemIndicator className={markClasses}>
        <CheckIcon />
      </MenuPrimitive.RadioItemIndicator>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

function DropdownMenuLabel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dropdown-menu-label"
      className={cn("px-2 py-2 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      // A row highlighted beside the line keeps a gap from it (#208).
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ms-auto text-xs tracking-widest text-muted-foreground group-data-highlighted/dropdown-menu-item:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSub(props: MenuPrimitive.SubmenuRoot.Props) {
  return <MenuPrimitive.SubmenuRoot {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props) {
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(
        itemClasses,
        "data-highlighted:**:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ms-auto rtl:rotate-180" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function DropdownMenuSubContent({ className, ...props }: PopupProps) {
  const { isOpen } = useParts();
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        // Its first row is level with the row it opens from.
        alignOffset={-4}
        collisionPadding={8}
        className="isolate z-50 outline-none"
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-sub-content"
          inert={!isOpen}
          className={cn(popupClasses, "shadow-lg", className)}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
