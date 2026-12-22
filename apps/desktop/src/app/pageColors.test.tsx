import { useLayoutStore } from "@/state/layout";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { everyTheme } from "@/test/colors";
import { everyPage, openPage } from "@/test/everyPage";

import "@/styles/global.css";

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState());
});

describe.each(everyTheme)("every page in the %s theme (#406)", (theme) => {
  it.each(everyPage)("has no accessibility violations on %s", async (route) => {
    await openPage(route, { theme });
    expect(document.documentElement).toHaveClass(theme);

    await expectNoAccessibilityViolations(document.body);
  });
});
