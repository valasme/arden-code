# 0118. Smooth scrolling in the open view

- Status: Accepted
- Date: 2026-12-25

## Context

For [#434](https://github.com/valasme/arden-code/issues/434), a discrete wheel step and Page Down
were sampled on animation frames in the Linux app under Xvfb (WebKitGTK 2.52.6). The [first settled
run](https://github.com/valasme/arden-code/actions/runs/51757176599) read the setting back correctly.
With GTK animations on and off, Page Down followed the setting but the wheel always glided.
The Fedora Wayland report was the opposite for the wheel. That path remains unverified.

[WebKitGTK 2.54.5](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.5/Source/WebCore/page/scrolling/ThreadedScrollingTree.h)
keeps the initial scroll animator choice on the scrolling thread. The [overflow delegate](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.5/Source/WebCore/page/scrolling/coordinated/ScrollingTreeOverflowScrollingNodeCoordinated.cpp#L47)
copies it. The [page](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.5/Source/WebCore/rendering/RenderLayerScrollableArea.cpp#L1655-L1658)
reads the current setting. [Precise deltas](https://github.com/WebKit/WebKit/blob/webkitgtk-2.54.5/Source/WebCore/platform/ScrollingEffectsController.cpp#L427-L448)
still move immediately.

## Decision

On Linux, disable `AsyncOverflowScrolling` for the app's view using the
[WebKitGTK feature API](https://webkitgtk.org/reference/webkit2gtk/2.42.1/type_func.Settings.get_all_features.html).
Let WebKit scroll the page with its live preference, both at startup and after settings changes.
Leave GTK and the desktop's Reduce motion preference alone. The restart note in
[ADR 0048](0048-the-restart-note-across-a-settings-row.md) no longer applies to this switch on Linux.

On Windows, pass either `--enable-smooth-scrolling` or `--disable-smooth-scrolling` to WebView2 at startup.
With Windows client area animations off, a native wheel step and Page Down both jumped by default.

## Consequences

The [second Linux run](https://github.com/valasme/arden-code/actions/runs/51758273867) measured
both inputs gliding with the setting on and jumping with it off, under both GTK choices.
Overflow scrolling can now wait for a busy page. The feature API dates from WebKitGTK 2.42.

On Windows with animations off, an explicit enable gave wheel positions 0, 2, 7, 15, 28, 42,
58, 72, 85, 93, 98, 100 and Page Down went through 19, 74, 166, 288, 419, 537, 627, 677
to 692. Disabled, each went straight to its destination. Changing this still needs a restart.
