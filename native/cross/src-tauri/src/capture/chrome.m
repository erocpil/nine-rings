// The helper owns a single borderless window. Clip its content view with AppKit
// rather than changing WKWebView's private background drawing preferences.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>

@interface CrossCaptureBackdrop : NSVisualEffectView
@property(nonatomic, weak) NSView *panel;
@end

@implementation CrossCaptureBackdrop
- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        self.blendingMode = NSVisualEffectBlendingModeBehindWindow;
        // Popover matches the frosted system Screenshot / control materials
        // better than HUD across light and dark Capture themes.
        self.material = NSVisualEffectMaterialPopover;
        self.state = NSVisualEffectStateActive;
        [NSWorkspace.sharedWorkspace.notificationCenter
            addObserver:self selector:@selector(updateContrast:)
            name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
    }
    return self;
}

- (void)updateContrast:(NSNotification *)notification {
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    self.hidden = workspace.accessibilityDisplayShouldReduceTransparency ||
                  workspace.accessibilityDisplayShouldIncreaseContrast;
    self.panel.alphaValue = self.hidden ? 1 : 0.96;
}
@end

void cross_capture_chrome(void *pointer, int toolbar, int region) {
    NSWindow *window = (__bridge NSWindow *)pointer;
    NSView *host = window.contentView;
    NSView *web = nil;
    CrossCaptureBackdrop *effect = nil;
    for (NSView *view in host.subviews) {
        if ([view isKindOfClass:WKWebView.class]) web = view;
        if ([view isKindOfClass:CrossCaptureBackdrop.class]) effect = (CrossCaptureBackdrop *)view;
    }
    if (!web) return;

    // Keep capture chrome out of screencapture / ScreenCaptureKit frames even
    // when hide() has not yet cleared the compositor (fullscreen and region).
    window.sharingType = NSWindowSharingNone;
    window.opaque = region;
    window.backgroundColor = region ? NSColor.blackColor : NSColor.clearColor;
    window.hasShadow = !region;
    host.wantsLayer = YES;
    host.layer.masksToBounds = !region;
    host.layer.cornerRadius = region ? 0 : 12;

    if (toolbar && !region) {
        if (!effect) {
            effect = [[CrossCaptureBackdrop alloc] initWithFrame:host.bounds];
            effect.panel = web;
            [host addSubview:effect positioned:NSWindowBelow relativeTo:web];
        }
        [effect updateContrast:nil];
    } else {
        // Restore full opacity before displaying any screenshot, including
        // transitions from a toolbar to a full-screen selection in this window.
        effect.panel = nil;
        [effect removeFromSuperview];
        web.alphaValue = 1;
    }
    [window invalidateShadow];
}
