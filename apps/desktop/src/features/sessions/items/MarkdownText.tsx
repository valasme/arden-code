import { CheckIcon } from "lucide-react";
import { type ComponentProps, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type IconMap, Streamdown } from "streamdown";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { commands } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";

import { classifyLink } from "../linkKind";
import { codeHighlighter } from "./codeHighlighter";

const plugins = { code: codeHighlighter };

/** The copy buttons stay; nothing is offered that saves a file or opens a bigger view. */
const controls = {
  code: { copy: true, download: false },
  table: { copy: true, download: false, fullscreen: false },
  mermaid: false,
  image: false,
} as const;

/** The check a copy button shows for a moment once it has copied. */
const icons: Partial<IconMap> = {
  CheckIcon: ({ size = 14, className }) => (
    <CheckIcon aria-hidden size={size} className={cn("arrives", className)} strokeWidth={1.5} />
  ),
};

/**
 * A link in an agent's reply. A web address opens in the default browser; another kind asks the
 * person first; some are never opened and are shown as plain text. The address is written in the
 * link, so people can see where it goes, but a click never navigates the app's own window.
 */
function SafeLink({ href, children }: ComponentProps<"a">) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const kind = classifyLink(href ?? "");

  if (href === undefined || kind === "blocked") {
    return (
      <span className="underline decoration-dotted">
        {children}
        <span className="sr-only"> ({t("markdown.link.blocked")})</span>
      </span>
    );
  }

  const open = (confirmed: boolean) => {
    commands.openLink(href, confirmed).catch((error: unknown) => {
      showErrorToast(toAppError(error));
    });
  };

  return (
    <>
      <a
        href={href}
        rel="noreferrer noopener"
        title={href}
        // In a contrast theme --primary is a fill color (ButtonFace), the color of the background.
        // A link takes the theme's own link color instead (ADR 0067).
        className="text-primary underline underline-offset-2 forced-colors:text-[LinkText]"
        onClick={(event) => {
          event.preventDefault();
          if (kind === "open") open(false);
          else setAsking(true);
        }}
        onAuxClick={(event) => {
          event.preventDefault();
        }}
      >
        {children}
      </a>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("markdown.link.confirmTitle")}
        description={t("markdown.link.confirmDescription", { url: href })}
        confirmLabel={t("markdown.link.open")}
        onConfirm={() => {
          open(true);
        }}
      />
    </>
  );
}

/** Images are never loaded: a picture from the internet is a way to track the person. */
function BlockedImage({ alt }: ComponentProps<"img">) {
  const { t } = useTranslation();

  return (
    <span className="inline-block rounded-md border border-dashed border-border px-2 py-0.5 text-xs text-muted-foreground">
      {alt ? t("markdown.image.blockedWithName", { name: alt }) : t("markdown.image.blocked")}
    </span>
  );
}

/**
 * A reply's headings sit under its turn's h2 and the agent's h3 (F-173), each drawn as the level it
 * was written, none larger than a page's title (#409): from the third on they are the size of the
 * text or just under it, and the fourth and the sixth are muted. An agent leaves levels out, or
 * starts at the third, so `outline` gives each the level it has among the others.
 */
function headingAt(level: 4 | 5 | 6, written: number, size: string) {
  const Tag = `h${level}` as const;
  return function Heading({ children, className }: ComponentProps<"h1">) {
    return (
      <Tag
        className={cn("mt-6 mb-2 font-semibold", size, className)}
        data-streamdown="heading"
        data-written={written}
      >
        {children}
      </Tag>
    );
  };
}

const components = {
  a: SafeLink,
  img: BlockedImage,
  h1: headingAt(4, 1, "text-xl"),
  h2: headingAt(5, 2, "text-lg"),
  h3: headingAt(6, 3, "text-base"),
  h4: headingAt(6, 4, "text-base text-muted-foreground"),
  h5: headingAt(6, 5, "text-sm"),
  h6: headingAt(6, 6, "text-sm text-muted-foreground"),
};

/**
 * Gives a reply's headings the levels a screen reader says, from h4 down with none left out (#400):
 * each is one below the nearest heading before it that was written at a higher level.
 */
function outline(reply: HTMLElement) {
  const above: number[] = [];
  for (const heading of reply.querySelectorAll<HTMLElement>("[data-written]")) {
    const written = Number(heading.dataset["written"]);
    while ((above.at(-1) ?? 0) >= written) above.pop();
    above.push(written);
    heading.setAttribute("aria-level", String(Math.min(3 + above.length, 6)));
  }
}

/**
 * An agent's text, as Markdown. Raw HTML in it is dropped, images are not loaded, links are
 * handled by [`SafeLink`], and code is highlighted and can be copied.
 */
export function MarkdownText({ text, streaming }: { text: string; streaming: boolean }) {
  const { t } = useTranslation();
  const translations = useMemo(
    () => ({
      copyCode: t("markdown.copyCode"),
      copied: t("markdown.copied"),
      copyTable: t("markdown.copyTable"),
      copyTableAsCsv: t("markdown.copyTableAsCsv"),
      copyTableAsMarkdown: t("markdown.copyTableAsMarkdown"),
      copyTableAsTsv: t("markdown.copyTableAsTsv"),
    }),
    [t],
  );

  const box = useRef<HTMLDivElement>(null);

  // Code and tables scroll when they are wider than the text. A person who uses the keyboard must
  // be able to reach them to scroll, so one that scrolls becomes a stop on the Tab key, with a name
  // in the language the app speaks now (F-290). One that fits is no stop. Only what this adds is
  // changed and taken away again: what Streamdown or anything else put there is left as it is.
  useEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const sizes = new ResizeObserver(() => {
      mark();
    });
    function mark() {
      if (!element) return;
      outline(element);
      const regions = element.querySelectorAll<HTMLElement>(
        // A table scrolls in the box around it, inside the wrapper with its buttons.
        '[data-streamdown="code-block-body"], [data-streamdown="table-wrapper"] > :has(> table)',
      );
      for (const region of regions) {
        sizes.observe(region);
        const added = new Set(region.dataset["scrollStop"]?.split(" ").filter(Boolean) ?? []);
        const scrolls =
          region.scrollWidth > region.clientWidth + 1 ||
          region.scrollHeight > region.clientHeight + 1;
        if (!scrolls) {
          for (const name of added) region.removeAttribute(name);
          delete region.dataset["scrollStop"];
          continue;
        }
        const isCode = region.dataset["streamdown"] === "code-block-body";
        const wanted = {
          tabindex: "0",
          // Not a landmark: a session's replies can hold many of the same name (#400).
          role: "group",
          "aria-label": isCode
            ? t("markdown.codeRegion", { language: region.dataset["language"] ?? "" })
            : t("markdown.tableRegion"),
        };
        for (const [name, value] of Object.entries(wanted)) {
          if (region.hasAttribute(name) && !added.has(name)) continue;
          if (region.getAttribute(name) !== value) region.setAttribute(name, value);
          added.add(name);
        }
        region.dataset["scrollStop"] = [...added].join(" ");
      }
    }
    mark();
    sizes.observe(element);
    const observer = new MutationObserver(mark);
    observer.observe(element, { childList: true, subtree: true });
    // A font that arrives late makes the text wider or narrower without changing a box's size.
    document.fonts.addEventListener("loadingdone", mark);
    return () => {
      observer.disconnect();
      sizes.disconnect();
      document.fonts.removeEventListener("loadingdone", mark);
    };
  }, [t]);

  return (
    <div ref={box}>
      <Streamdown
        mode={streaming ? "streaming" : "static"}
        isAnimating={streaming}
        plugins={plugins}
        controls={controls}
        icons={icons}
        components={components}
        translations={translations}
        skipHtml
        linkSafety={{ enabled: false }}
        className="markdown text-base"
      >
        {text}
      </Streamdown>
    </div>
  );
}
