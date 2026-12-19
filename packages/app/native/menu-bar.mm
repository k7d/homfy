// Draws an orange dot over the Homfy menu bar icon. The icon stays a template image, so macOS keeps
// coloring the logo to match the menu bar, which Electron can't detect; only the dot keeps its color.

#import <AppKit/AppKit.h>
#include <node_api.h>

static NSString* const kDotId = @"dev.homfy.menuBarDot";

// The icon is 22×22 points, with the logo's dot centered 16 points from its left and 5 from its top.
static const CGFloat kIconSize = 22, kDotX = 16, kDotY = 5, kDotRadius = 2;

// Electron's Tray adds a StatusItemView to the status item's button, which is how we find the button.
static NSView* FindStatusItemView(NSView* view) {
  if ([NSStringFromClass([view class]) isEqualToString:@"StatusItemView"]) return view;
  for (NSView* subview in view.subviews) {
    NSView* found = FindStatusItemView(subview);
    if (found) return found;
  }
  return nil;
}

static napi_value SetMenuBarDot(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  bool visible = false;
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 1 || napi_get_value_bool(env, argv[0], &visible) != napi_ok) {
    napi_throw_type_error(env, nullptr, "setMenuBarDot expects a boolean");
    return nullptr;
  }

  for (NSWindow* window in NSApp.windows) {
    NSView* itemView = FindStatusItemView(window.contentView);
    if (!itemView) continue;
    NSView* button = itemView.superview;
    for (NSView* subview in [button.subviews copy])
      if ([subview.identifier isEqualToString:kDotId]) [subview removeFromSuperview];
    if (!visible) break;

    // The image sits centered in the button; the margins keep the dot with it when the button resizes.
    NSRect bounds = button.bounds;
    CGFloat left = NSMidX(bounds) - kIconSize / 2, top = NSMidY(bounds) - kIconSize / 2;
    CGFloat y = button.isFlipped ? top + kDotY : NSMaxY(bounds) - top - kDotY;
    NSView* dot = [[NSView alloc]
        initWithFrame:NSMakeRect(left + kDotX - kDotRadius, y - kDotRadius, kDotRadius * 2, kDotRadius * 2)];
    dot.identifier = kDotId;
    dot.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
    dot.wantsLayer = YES;
    dot.layer.backgroundColor = [NSColor colorWithSRGBRed:0xEC / 255.0 green:0x66 / 255.0 blue:0x44 / 255.0 alpha:1].CGColor;
    dot.layer.cornerRadius = kDotRadius;
    // Below Electron's view, which takes the clicks.
    [button addSubview:dot positioned:NSWindowBelow relativeTo:itemView];
    break;
  }
  return nullptr;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "setMenuBarDot", NAPI_AUTO_LENGTH, SetMenuBarDot, nullptr, &fn);
  napi_set_named_property(env, exports, "setMenuBarDot", fn);
  return exports;
}
