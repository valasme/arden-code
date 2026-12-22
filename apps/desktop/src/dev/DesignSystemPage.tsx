import { CopyIcon, FolderIcon, SearchIcon, SettingsIcon, TerminalIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";

import { Logo, Mark, Wordmark } from "@/components/brand/Logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { RadioGroup, RadioGroupButton, RadioGroupItem } from "@/components/ui/radio-group";
import { Select } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import type { CornerRadius } from "@/ipc/bindings";
import { cornerRadii, paintCornerRadius } from "@/lib/appearance";
import { applyTheme, paintTheme, themeModes, type ThemeMode } from "@/lib/theme";

import { MessageBoxChoicesSample } from "./MessageBoxChoicesSample";
import { ChangesSample } from "./ChangesSample";
import { RewindSample } from "./RewindSample";
import { SessionItemsSample } from "./SessionItemsSample";
import { colorTokens, textSamples, translucentTokens, typeScale } from "./tokens";

export const zoomChoices = [1, 1.5, 2] as const;
export type Zoom = (typeof zoomChoices)[number];

const orders = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "name", label: "By name" },
] as const;

/** A list of choices, starting with one chosen or with none. */
function ChoiceSample({ label, first }: { label: string; first: "newest" | null }) {
  const [order, setOrder] = useState<(typeof orders)[number]["value"] | null>(first);
  return (
    <Select
      className="w-48"
      label={label}
      options={orders}
      value={order}
      placeholder="Choose an order"
      onChoose={setOrder}
    />
  );
}

const icons = [FolderIcon, SearchIcon, SettingsIcon, TerminalIcon, CopyIcon];

const shownUntilClosed = { duration: Number.POSITIVE_INFINITY };
const copyDetails = { label: "Copy details", onClick: () => {} };

/** One toast of each kind, written as the app writes them. */
const toastSamples = [
  { kind: "Success", show: () => toast.success("Settings exported", shownUntilClosed) },
  { kind: "Info", show: () => toast.info("Arden Code is up to date", shownUntilClosed) },
  {
    kind: "Warning",
    show: () =>
      toast.warning("Notice (ARD-SET-002)", {
        ...shownUntilClosed,
        description: "The settings file could not be read, so the defaults are in use.",
        action: copyDetails,
      }),
  },
  {
    kind: "Error",
    show: () =>
      toast.error("Something went wrong (ARD-APP-001)", {
        ...shownUntilClosed,
        description: "Something unexpected happened.",
        action: copyDetails,
      }),
  },
] as const;

/** A few choices of how the page looks, one of them pressed. */
function LookChoices<Choice extends string | number>({
  name,
  choices,
  chosen,
  label = String,
  onChoose,
}: {
  name: string;
  choices: readonly Choice[];
  chosen: Choice;
  label?: (choice: Choice) => string;
  onChoose: (choice: Choice) => void;
}) {
  return (
    <fieldset className="flex flex-wrap items-center gap-1">
      <legend className="sr-only">{name}</legend>
      {choices.map((choice) => (
        <Button
          key={choice}
          size="sm"
          variant={chosen === choice ? "default" : "outline"}
          aria-pressed={chosen === choice}
          onClick={() => {
            onChoose(choice);
          }}
        >
          {label(choice)}
        </Button>
      ))}
    </fieldset>
  );
}

interface DesignSystemPageProps {
  theme: ThemeMode;
  cornerRadius: CornerRadius;
  zoom: Zoom;
  /** The app's own theme and corner radius, put back when the page is left: the preview is the page's alone. */
  appTheme?: ThemeMode;
  appCornerRadius?: CornerRadius;
  onThemeChange: (theme: ThemeMode) => void;
  onCornerRadiusChange: (cornerRadius: CornerRadius) => void;
  onZoomChange: (zoom: Zoom) => void;
}

/**
 * Shows every design token, the type scale, fonts, focus, controls and brand assets. Development
 * builds only: it stands in for a Figma library and is the target of the screenshot tests.
 */
export function DesignSystemPage({
  theme,
  appTheme = "system",
  cornerRadius,
  appCornerRadius = "default",
  zoom,
  onThemeChange,
  onCornerRadiusChange,
  onZoomChange,
}: DesignSystemPageProps) {
  const restoreAppTheme = useEffectEvent(() => {
    paintTheme(appTheme);
  });
  useEffect(() => {
    const stopFollowing = applyTheme(theme);
    return () => {
      stopFollowing();
      restoreAppTheme();
    };
  }, [theme]);
  const restoreAppCornerRadius = useEffectEvent(() => {
    paintCornerRadius(document.documentElement, appCornerRadius);
  });
  useEffect(() => {
    paintCornerRadius(document.documentElement, cornerRadius);
    return () => {
      restoreAppCornerRadius();
    };
  }, [cornerRadius]);
  // The zoom the Zoom setting gives: every rem grows, as in the app. CSS zoom would also grow the
  // window's own sizes, which the app never does, and push its frame out of the window. At 100% the
  // page leaves the app's own zoom alone.
  useEffect(() => {
    if (zoom === 1) return undefined;
    const root = document.documentElement;
    const before = root.style.getPropertyValue("--zoom");
    root.style.setProperty("--zoom", String(zoom));
    return () => {
      if (before) root.style.setProperty("--zoom", before);
      else root.style.removeProperty("--zoom");
    };
  }, [zoom]);

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-10 p-8 narrow:p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">Design system</h1>
        <div className="flex flex-wrap gap-6">
          <LookChoices name="Theme" choices={themeModes} chosen={theme} onChoose={onThemeChange} />
          <LookChoices
            name="Corner radius"
            choices={cornerRadii}
            chosen={cornerRadius}
            onChoose={onCornerRadiusChange}
          />
          <LookChoices
            name="Zoom"
            choices={zoomChoices}
            chosen={zoom}
            label={(choice) => `${choice * 100}%`}
            onChoose={onZoomChange}
          />
        </div>
      </div>

      <section aria-labelledby="ds-colors" className="flex flex-col gap-4">
        <h2 id="ds-colors" className="text-lg font-semibold">
          Colors
        </h2>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {colorTokens.map((token) => {
            const translucent = translucentTokens.includes(token);
            return (
              <li key={token} className="flex flex-col gap-1">
                <div
                  className="h-10 border border-border"
                  style={{
                    // A translucent color is shown as the app shows it: over the background.
                    background: translucent
                      ? `linear-gradient(var(--${token}), var(--${token})), var(--background)`
                      : `var(--${token})`,
                  }}
                  aria-hidden
                />
                <code className="text-2xs">--{token}</code>
                {translucent && (
                  <span className="text-2xs text-muted-foreground">over --background</span>
                )}
              </li>
            );
          })}
        </ul>
        <h3 className="text-base font-semibold">Text on its surface</h3>
        <ul className="grid grid-cols-2 gap-3 narrow:grid-cols-1 md:grid-cols-3">
          {textSamples.map(([text, surface]) => (
            <li
              key={`${text}-${surface}`}
              className="border border-border p-3 text-sm"
              style={{ color: `var(--${text})`, background: `var(--${surface})` }}
            >
              <span className="block font-medium">Aa The quick brown fox</span>
              <code className="text-2xs">
                {text} on {surface}
              </code>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="ds-type" className="flex flex-col gap-4">
        <h2 id="ds-type" className="text-lg font-semibold">
          Type
        </h2>
        <ul className="flex flex-col gap-2">
          {typeScale.map(([name, className, note]) => (
            <li key={name} className="flex items-baseline gap-4 narrow:flex-wrap narrow:gap-y-0">
              <code className="w-14 shrink-0 text-2xs text-muted-foreground">{name}</code>
              <span className={className}>Arden Code runs your coding agents</span>
              <span className="text-2xs text-muted-foreground">{note}</span>
            </li>
          ))}
        </ul>
        <p className="text-base">
          Inter Variable for the interface. Numbers in tables use tabular figures:{" "}
          <span className="tabular-nums">0123456789 · 1111111111</span>
        </p>
        <pre className="border border-border bg-muted p-3 text-sm whitespace-pre-wrap">
          <code>
            {"const isEqual = a !== b && c === d; // -> => >= <= Cascadia Code, no ligatures"}
          </code>
        </pre>
      </section>

      <section aria-labelledby="ds-controls" className="flex flex-col gap-4">
        <h2 id="ds-controls" className="text-lg font-semibold">
          Controls and focus
        </h2>
        <p className="text-sm text-muted-foreground">
          Press Tab to move focus. It shows a 1px outline for the keyboard only; clicking with the
          mouse shows none.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button>Default</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="destructive">Destructive</Button>
          <Button variant="link">Link</Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs">Extra small</Button>
          <Button size="sm">Small</Button>
          <Button>Default</Button>
          <Button size="lg">Large</Button>
        </div>
        {/* The states the app shows a field in: filled, empty with a hint, and refused (Rename). */}
        <div className="flex flex-wrap gap-4 text-sm">
          <span className="flex w-48 flex-col gap-1">
            <label htmlFor="ds-field-filled">A text field</label>
            <Input id="ds-field-filled" defaultValue="A rounded field" />
          </span>
          <span className="flex w-48 flex-col gap-1">
            <label htmlFor="ds-field-empty">An empty field</label>
            <Input id="ds-field-empty" placeholder="owner/repo" />
          </span>
          <span className="flex w-48 flex-col gap-1">
            <label htmlFor="ds-field-invalid">A name that is too long</label>
            <Input id="ds-field-invalid" aria-invalid defaultValue="A rounded field, and more" />
          </span>
        </div>
        <div className="flex flex-wrap gap-4">
          <ChoiceSample label="A list of choices" first="newest" />
          <ChoiceSample label="Nothing chosen yet" first={null} />
        </div>
        <div className="flex flex-wrap items-center gap-6 text-sm">
          <span className="flex items-center gap-2">
            <Switch id="ds-switch-on" defaultChecked />
            <label htmlFor="ds-switch-on">On</label>
          </span>
          <span className="flex items-center gap-2">
            <Switch id="ds-switch-off" />
            <label htmlFor="ds-switch-off">Off</label>
          </span>
          <span className="flex items-center gap-2">
            <Switch id="ds-switch-disabled" disabled />
            <label htmlFor="ds-switch-disabled">Disabled</label>
          </span>
          <RadioGroup
            aria-label="Radio buttons"
            defaultValue="checked"
            className="flex w-auto gap-6 narrow:flex-wrap"
          >
            <span className="flex items-center gap-2">
              <RadioGroupItem id="ds-radio-checked" value="checked" />
              <label htmlFor="ds-radio-checked">Checked</label>
            </span>
            <span className="flex items-center gap-2">
              <RadioGroupItem id="ds-radio-unchecked" value="unchecked" />
              <label htmlFor="ds-radio-unchecked">Not checked</label>
            </span>
          </RadioGroup>
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <RadioGroup
            aria-label="A choice"
            defaultValue="system"
            className="flex w-auto flex-wrap gap-0"
          >
            <RadioGroupButton value="system">Same as Windows</RadioGroupButton>
            <RadioGroupButton value="light">Light</RadioGroupButton>
            <RadioGroupButton value="dark">Dark</RadioGroupButton>
          </RadioGroup>
          <span className="flex w-64 items-center gap-3 text-xs">
            <span id="ds-slider">Zoom</span>
            <Slider aria-labelledby="ds-slider" min={80} max={200} defaultValue={[100]} />
          </span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Kbd>Ctrl+K</Kbd>
            <Kbd>Esc</Kbd>
          </span>
        </div>
      </section>

      <section aria-labelledby="ds-toasts" className="flex flex-col gap-4">
        <h2 id="ds-toasts" className="text-lg font-semibold">
          Toasts
        </h2>
        <p className="text-sm text-muted-foreground">
          Each kind of toast, at the bottom right of the window. They stay until closed.
        </p>
        <div className="flex flex-wrap gap-2">
          {toastSamples.map(({ kind, show }) => (
            <Button key={kind} variant="outline" onClick={show}>
              {kind}
            </Button>
          ))}
        </div>
      </section>

      <section aria-labelledby="ds-icons" className="flex flex-col gap-4">
        <h2 id="ds-icons" className="text-lg font-semibold">
          Icons
        </h2>
        <div className="flex items-center gap-4 narrow:flex-wrap">
          {icons.map((Icon) => (
            <Icon
              key={Icon.displayName ?? Icon.name}
              aria-hidden
              className="size-4"
              strokeWidth={1.5}
            />
          ))}
          <span className="text-2xs text-muted-foreground">16 px, 1.5 stroke</span>
          <SettingsIcon aria-hidden className="size-5" strokeWidth={1.5} />
          <span className="text-2xs text-muted-foreground">20 px in the title bar</span>
        </div>
      </section>

      <section aria-labelledby="ds-layout" className="flex flex-col gap-4">
        <h2 id="ds-layout" className="text-lg font-semibold">
          Layout
        </h2>
        <div className="grid h-64 grid-rows-[2rem_1fr_1.5rem] border border-border text-2xs">
          <div className="flex items-center border-b border-border bg-background px-2">
            Title bar
          </div>
          <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,8rem)] break-words">
            <div className="border-r border-border bg-sidebar p-2 text-sidebar-foreground">
              Sidebar
            </div>
            <div className="p-2">Session view</div>
            <div className="border-l border-dashed border-border bg-card p-2 text-card-foreground">
              Inspector (hidden by default)
            </div>
          </div>
          <div className="flex items-center border-t border-border bg-background px-2 text-muted-foreground">
            Status bar
          </div>
        </div>
      </section>

      <section aria-labelledby="ds-items" className="flex flex-col gap-4">
        <h2 id="ds-items" className="text-lg font-semibold">
          Session items
        </h2>
        <SessionItemsSample />
      </section>

      <section aria-labelledby="ds-choices" className="flex flex-col gap-4">
        <h2 id="ds-choices" className="text-lg font-semibold">
          Message box choices
        </h2>
        <MessageBoxChoicesSample />
      </section>

      <section aria-labelledby="ds-changes" className="flex flex-col gap-4">
        <h2 id="ds-changes" className="text-lg font-semibold">
          Changes
        </h2>
        <ChangesSample />
      </section>

      <section aria-labelledby="ds-rewind" className="flex flex-col gap-4">
        <h2 id="ds-rewind" className="text-lg font-semibold">
          Rewind
        </h2>
        <RewindSample />
      </section>

      <section aria-labelledby="ds-brand" className="flex flex-col gap-4">
        <h2 id="ds-brand" className="text-lg font-semibold">
          Brand
        </h2>
        <div className="flex flex-wrap items-center gap-8">
          <Logo className="h-12" />
          <Logo orientation="stacked" className="h-24" />
          <Mark className="h-12" />
          <Wordmark className="h-8" />
        </div>
      </section>
    </main>
  );
}
