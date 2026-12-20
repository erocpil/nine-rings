#import "frozen-window.h"

// Core Graphics supplies both display and window bounds in global points
// from the top left. Keep that orientation in our flipped view. Use only
// geometry and stacking order, never window titles or application names.
static NSArray<NSValue *> *windowRects(NSArray<NSDictionary *> *windows, CGRect display) {
    NSMutableArray *rects = [NSMutableArray array];
    for (NSDictionary *window in windows) {
        NSNumber *layer = window[(__bridge NSString *)kCGWindowLayer];
        NSNumber *alpha = window[(__bridge NSString *)kCGWindowAlpha];
        NSDictionary *bounds = window[(__bridge NSString *)kCGWindowBounds];
        CGRect rect;
        if (!layer || layer.integerValue != 0 || (alpha && alpha.doubleValue <= 0) ||
            ![bounds isKindOfClass:NSDictionary.class] ||
            !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &rect)) continue;
        rect = CGRectIntersection(display, rect);
        if (CGRectIsEmpty(rect)) continue;
        rect = CGRectOffset(rect, -display.origin.x, -display.origin.y);
        // Tab should also skip windows completely behind a foreground window.
        BOOL covered = NO;
        for (NSValue *front in rects) {
            if (CGRectContainsRect(front.rectValue, rect)) { covered = YES; break; }
        }
        if (!covered) [rects addObject:[NSValue valueWithRect:rect]];
    }
    return rects;
}

static CGRect pixelCrop(CGRect box, CGSize view, CGSize pixels) {
    if (CGRectIsEmpty(box) || view.width <= 0 || view.height <= 0 ||
        !CGRectContainsRect((CGRect){CGPointZero, view}, box)) return CGRectNull;
    // Scale edges independently to avoid off-by-one errors at fractional origins.
    CGFloat sx = pixels.width / view.width, sy = pixels.height / view.height;
    CGFloat x = round(CGRectGetMinX(box) * sx), y = round(CGRectGetMinY(box) * sy);
    CGFloat right = round(CGRectGetMaxX(box) * sx), bottom = round(CGRectGetMaxY(box) * sy);
    if (!(right > x && bottom > y && right <= pixels.width && bottom <= pixels.height))
        return CGRectNull;
    return CGRectMake(x, y, right - x, bottom - y);
}

@interface CrossWindowSurface : NSView
@property(nonatomic, strong) NSImage *snapshot;
@property(nonatomic) CGSize pixels;
@property(nonatomic, copy) NSArray<NSValue *> *boxes;
@property(nonatomic) NSUInteger selected;
@property(nonatomic) NSUInteger pressed;
@property(nonatomic, copy) void (^choose)(CGRect);
@end

@implementation CrossWindowSurface
- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)needsPanelToBecomeKey { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }

- (void)setSelected:(NSUInteger)index {
    if (_selected == index) return;
    _selected = index;
    self.needsDisplay = YES;
}

- (void)highlight:(NSPoint)point {
    for (NSUInteger i = 0; i < self.boxes.count; ++i) {
        if (CGRectContainsPoint(self.boxes[i].rectValue, point)) {
            self.selected = i;
            return;
        }
    }
    self.selected = NSNotFound;
}

- (void)completeSelection:(CGRect)crop {
    void (^choose)(CGRect) = self.choose;
    self.choose = nil;
    if (choose) choose(crop);
}

- (void)confirm {
    if (self.selected >= self.boxes.count) return;
    CGRect rect = self.boxes[self.selected].rectValue;
    CGRect crop = pixelCrop(rect, self.bounds.size, self.pixels);
    if (!CGRectIsEmpty(crop)) [self completeSelection:crop];
}

- (void)mouseMoved:(NSEvent *)event {
    [self highlight:[self convertPoint:event.locationInWindow fromView:nil]];
}

- (void)mouseDown:(NSEvent *)event {
    [self mouseMoved:event];
    self.pressed = self.selected;
}

- (void)mouseUp:(NSEvent *)event {
    [self mouseMoved:event];
    NSUInteger pressed = self.pressed;
    self.pressed = NSNotFound;
    if (pressed == self.selected) [self confirm];
}

- (void)cancelOperation:(id)sender { [self completeSelection:CGRectNull]; }

- (void)rightMouseUp:(NSEvent *)event { [self cancelOperation:nil]; }

- (void)keyDown:(NSEvent *)event {
    NSString *key = event.charactersIgnoringModifiers;
    if ([key isEqualToString:@"\033"]) [self cancelOperation:nil];
    else if ([key isEqualToString:@"\r"] || [key isEqualToString:@"\003"]) [self confirm];
    else if ([key isEqualToString:@"\t"] || [key isEqualToString:@"\031"]) {
        NSUInteger count = self.boxes.count;
        BOOL reverse = (event.modifierFlags & NSEventModifierFlagShift) != 0;
        if (!count) return;
        if (self.selected == NSNotFound) self.selected = reverse ? count - 1 : 0;
        else self.selected = (self.selected + (reverse ? count - 1 : 1)) % count;
    } else [super keyDown:event];
}

- (void)drawRect:(NSRect)dirty {
    NSRect area = self.bounds;
    [self.snapshot drawInRect:area fromRect:NSZeroRect operation:NSCompositingOperationCopy
                     fraction:1 respectFlipped:YES hints:nil];
    BOOL active = self.selected < self.boxes.count;
    NSRect rect = active ? self.boxes[self.selected].rectValue : NSZeroRect;
    NSBezierPath *shade = [NSBezierPath bezierPathWithRect:area];
    if (active) [shade appendBezierPathWithRect:rect];
    shade.windingRule = NSWindingRuleEvenOdd;
    [[NSColor colorWithWhite:0 alpha:0.4] setFill];
    [shade fill];
    if (active) {
        [[NSColor colorWithSRGBRed:0.35 green:0.9 blue:0.77 alpha:1] setFill];
        NSFrameRectWithWidthUsingOperation(rect, 3, NSCompositingOperationSourceOver);
    }
    NSString *hint = @"单击截取窗口可见范围   ·   ⇥ 切换   ·   ↩ 确认   ·   右键或 Esc 取消";
    NSDictionary *attrs = @{NSFontAttributeName:[NSFont systemFontOfSize:13 weight:NSFontWeightMedium],
                            NSForegroundColorAttributeName:NSColor.whiteColor};
    NSSize size = [hint sizeWithAttributes:attrs];
    CGFloat y = active && NSMidY(rect) > NSMidY(area) ? 24 : NSHeight(area) - size.height - 24;
    NSRect label = NSMakeRect(round(NSMidX(area) - size.width / 2), y, size.width, size.height);
    [[NSColor colorWithSRGBRed:0.09 green:0.12 blue:0.14 alpha:0.94] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(label, -14, -9) xRadius:12 yRadius:12] fill];
    [hint drawInRect:label withAttributes:attrs];
}
@end

@implementation CrossFrozenWindow
+ (instancetype)selectionPanelInFrame:(NSRect)frame {
    // The system picker can return focus to another application. The panel
    // must be able to become key without activating Cross or its other windows.
    CrossFrozenWindow *panel = [[self alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.hidesOnDeactivate = NO;
    panel.releasedWhenClosed = NO;
    panel.hasShadow = NO;
    panel.level = NSPopUpMenuWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
    panel.acceptsMouseMovedEvents = YES;
    panel.animationBehavior = NSWindowAnimationBehaviorNone;
    panel.backgroundColor = NSColor.blackColor;
    CrossWindowSurface *surface = [[CrossWindowSurface alloc] initWithFrame:(NSRect){NSZeroPoint, frame.size}];
    surface.pressed = surface.selected = NSNotFound;
    panel.contentView = surface;
    [surface addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingMouseMoved | NSTrackingActiveAlways | NSTrackingInVisibleRect
        owner:surface userInfo:nil]];
    return panel;
}

+ (instancetype)panelWithImage:(CGImageRef)image display:(CGRect)display choose:(void (^)(CGRect))choose {
    NSScreen *screen = nil;
    for (NSScreen *candidate in NSScreen.screens) {
        CGDirectDisplayID number = [candidate.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
        if (CGRectEqualToRect(CGDisplayBounds(number), display)) {
            screen = candidate;
            break;
        }
    }
    if (!screen || !image || CGRectIsEmpty(display)) return nil;
    NSArray *entries = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    NSArray *boxes = windowRects(entries, display);
    if (!boxes.count) return nil;

    CrossFrozenWindow *panel = [self selectionPanelInFrame:screen.frame];
    CrossWindowSurface *surface = (CrossWindowSurface *)panel.contentView;
    surface.snapshot = [[NSImage alloc] initWithCGImage:image size:display.size];
    surface.pixels = CGSizeMake(CGImageGetWidth(image), CGImageGetHeight(image));
    surface.boxes = boxes;
    surface.choose = choose;
    return panel;
}

- (BOOL)canBecomeKeyWindow { return YES; }

- (void)cancelOperation:(id)sender { [self.contentView cancelOperation:sender]; }

- (void)present {
    CrossWindowSurface *surface = (CrossWindowSurface *)self.contentView;
    [self makeKeyAndOrderFront:nil];
    [self makeFirstResponder:surface];
    [surface highlight:[surface convertPoint:self.mouseLocationOutsideOfEventStream fromView:nil]];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(cancelSelection:)
        name:NSWindowDidResignKeyNotification object:self];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(cancelSelection:)
        name:NSApplicationDidChangeScreenParametersNotification object:nil];
}

- (void)cancelSelection:(NSNotification *)notice {
    [self cancelOperation:nil];
}

- (void)dismiss {
    [NSNotificationCenter.defaultCenter removeObserver:self name:NSWindowDidResignKeyNotification object:self];
    [NSNotificationCenter.defaultCenter removeObserver:self name:NSApplicationDidChangeScreenParametersNotification object:nil];
    ((CrossWindowSurface *)self.contentView).choose = nil;
    [self orderOut:nil];
}
@end
