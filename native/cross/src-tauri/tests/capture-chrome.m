// Real offscreen WebKit host. Never order the window on screen or capture pixels.
#import "../src/capture/chrome.m"
#include <assert.h>

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSWindow *window = [[NSWindow alloc]
            initWithContentRect:NSMakeRect(0, 0, 594, 84)
            styleMask:NSWindowStyleMaskBorderless
            backing:NSBackingStoreBuffered defer:NO];
        NSView *host = window.contentView;
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        WKWebView *web = [[WKWebView alloc] initWithFrame:host.bounds configuration:config];
        web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        void *pointer = (__bridge void *)window;
        cross_capture_chrome(pointer, 1, 0);
        assert(host.subviews.count == 0);
        [host addSubview:web];
        for (int i = 0; i < 2; ++i) {
            cross_capture_chrome(pointer, 1, 0);
            assert(window.sharingType == NSWindowSharingNone);
            assert(!window.opaque && window.hasShadow && host.layer.masksToBounds);
            assert(host.layer.cornerRadius == 16 && host.subviews.count == 2);
            CrossCaptureBackdrop *effect = (CrossCaptureBackdrop *)host.subviews.firstObject;
            assert([effect isKindOfClass:CrossCaptureBackdrop.class]);
            assert(effect.panel == web && host.subviews.lastObject == web);
            assert(effect.hidden ? web.alphaValue == 1 : web.alphaValue == 0.96);
            [window setContentSize:NSMakeSize(594, 326)];
            cross_capture_chrome(pointer, 1, 0);
            assert(host.subviews.count == 2 && host.subviews.firstObject == effect);
            assert(NSEqualRects(web.frame, host.bounds) && NSEqualRects(effect.frame, host.bounds));
            cross_capture_chrome(pointer, 0, 1);
            assert(window.sharingType == NSWindowSharingNone);
            assert(window.opaque && !window.hasShadow && !host.layer.masksToBounds);
            assert(host.layer.cornerRadius == 0 && host.subviews.count == 1);
            assert(web.alphaValue == 1 && !effect.panel);
            [effect updateContrast:nil];
            assert(web.alphaValue == 1);
            cross_capture_chrome(pointer, 1, 0);
            cross_capture_chrome(pointer, 0, 0);
            assert(web.alphaValue == 1 && host.subviews.count == 1);
            assert(!window.opaque && window.hasShadow && host.layer.cornerRadius == 16);
            [window setContentSize:NSMakeSize(594, 84)];
        }
        assert(!window.visible);
    }
    return 0;
}
