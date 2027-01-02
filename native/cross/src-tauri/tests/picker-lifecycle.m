// Exercise the real observer lifetime without presenting a picker or reading
// screen pixels. Include the bridge here to keep its state private in production.
#import "../src/capture/frozen-window.m"
#import "../src/capture/picker.m"
#include <assert.h>
// Use synthetic pixels. This test does not ask TCC for any permission.
@interface StreamProbe : NSObject
@property (nonatomic) int stops;
@property (nonatomic) int removals;
@end
@implementation StreamProbe
- (void)stopCaptureWithCompletionHandler:(void (^)(NSError *))handler {
    ++_stops;
}
- (BOOL)removeStreamOutput:(id)output type:(NSInteger)type error:(NSError **)error {
    ++_removals;
    return YES;
}
@end

static int count = 0;
static int last = -1;
static void complete(void *context, int status, const void *bytes, size_t length) {
    assert(context == &count);
    if (status == 0) {
        NSData *png = [NSData dataWithBytes:bytes length:length];
        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithData:png];
        assert(bitmap.pixelsWide == 64 && bitmap.pixelsHigh == 32);
        NSColor *color = [[bitmap colorAtX:10 y:10] colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
        assert(color.blueComponent > 0.9 && color.redComponent < 0.1);
    } else {
        assert(length == 0 && bytes == NULL);
    }
    ++count;
    last = status;
}
API_AVAILABLE(macos(14.0))
static CrossPicker *request(void) {
    current = [CrossPicker new];
    current.context = &count;
    current.reply = complete;
    current.label = @"qa";
    current.previous = SCContentSharingPicker.sharedPicker.defaultConfiguration;
    [SCContentSharingPicker.sharedPicker addObserver:current];
    return current;
}

static NSDictionary *windowInfo(CGRect bounds, int layer, double alpha) {
    return @{(__bridge NSString *)kCGWindowLayer:@(layer),
             (__bridge NSString *)kCGWindowAlpha:@(alpha),
             (__bridge NSString *)kCGWindowBounds:CFBridgingRelease(CGRectCreateDictionaryRepresentation(bounds))};
}

static NSDictionary *ownedWindow(CGRect bounds, int layer, NSString *bundle) {
    NSMutableDictionary *info = [windowInfo(bounds, layer, 1) mutableCopy];
    info[@"CrossCaptureBundleID"] = bundle;
    return info;
}

static BOOL shiftedLayout = NO;
static BOOL stubLayoutShifted(CGRect display) {
    (void)display;
    return shiftedLayout;
}

static NSEvent *key(NSString *characters, NSEventModifierFlags flags) {
    return [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:flags
        timestamp:0 windowNumber:0 context:nil characters:characters charactersIgnoringModifiers:characters
        isARepeat:NO keyCode:0];
}

// Send only to the unshown test view, without synthesizing any system input.
static NSEvent *mouse(NSWindow *panel, NSEventType type, CGFloat x, CGFloat y) {
    return [NSEvent mouseEventWithType:type location:NSMakePoint(x, NSHeight(panel.contentView.bounds) - y)
        modifierFlags:0 timestamp:0 windowNumber:panel.windowNumber context:nil eventNumber:1 clickCount:1 pressure:0];
}

// No visible window and no desktop data. The first simulated window covers a
// corner of the second, whose left side is off the selected display.
static void testWindowSelection(void) {
    CGRect screen = CGRectMake(-120, 70, 120, 90);
    NSDictionary *front = windowInfo(CGRectMake(-90, 80, 40, 25), 0, 1);
    NSArray *boxes = windowRects(@[
        @{}, windowInfo(screen, 1, 1), windowInfo(screen, 0, 0),
        windowInfo(CGRectMake(50, 100, 25, 30), 0, 1), front, front,
        windowInfo(CGRectMake(-80, 90, 10, 10), 0, 1),
        windowInfo(CGRectMake(-135, 90, 70, 80), 0, 1)
    ], screen);
    assert(boxes.count == 2);
    assert(CGRectEqualToRect([boxes[0] rectValue], CGRectMake(30, 10, 40, 25)));
    assert(CGRectEqualToRect([boxes[1] rectValue], CGRectMake(0, 20, 55, 70)));
    assert(!windowRects(@[front], CGRectMake(0, 0, 30, 30)).count);
    assert(CGRectIsNull(pixelCrop(CGRectNull, screen.size, screen.size)));
    assert(CGRectIsNull(pixelCrop(CGRectMake(-1, 0, 30, 10), screen.size, screen.size)));
    assert(CGRectEqualToRect(pixelCrop(CGRectMake(0.5, 10.5, 60, 20.5), screen.size, CGSizeMake(240, 180)),
                            CGRectMake(1, 21, 120, 41)));

    CrossFrozenWindow *panel = [CrossFrozenWindow selectionPanelInFrame:(NSRect){NSZeroPoint, screen.size}];
    CrossWindowSurface *surface = (CrossWindowSurface *)panel.contentView;
    assert((panel.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0);
    assert(!panel.hidesOnDeactivate && panel.canBecomeKeyWindow && panel.acceptsMouseMovedEvents);
    assert(surface.acceptsFirstResponder && surface.needsPanelToBecomeKey);
    assert(surface.trackingAreas.firstObject.options & NSTrackingActiveAlways);
    surface.boxes = boxes;
    surface.pixels = CGSizeMake(240, 180);
    assert(surface.pressed == NSNotFound && surface.selected == NSNotFound);
    __block int calls = 0;
    __block CGRect crop = CGRectNull;
    void (^receive)(CGRect) = ^(CGRect selected) { ++calls; crop = selected; };
    surface.choose = receive;
    [surface highlight:NSMakePoint(100, 55)];
    [surface confirm];
    assert(calls == 0 && surface.selected == NSNotFound);
    [surface keyDown:key(@"\t", NSEventModifierFlagShift)];
    assert(surface.selected == 1);
    [surface keyDown:key(@"\t", 0)];
    assert(surface.selected == 0);
    [surface highlight:NSMakePoint(20, 60)];
    assert(surface.selected == 1);
    [surface highlight:NSMakePoint(40, 25)];
    assert(surface.selected == 0);
    [surface keyDown:key(@"\r", 0)];
    [surface confirm];
    [surface cancelOperation:nil];
    assert(calls == 1 && CGRectEqualToRect(crop, CGRectMake(60, 20, 80, 50)));
    surface.choose = receive;
    [surface keyDown:key(@"\033", 0)];
    [surface confirm];
    assert(calls == 2 && CGRectIsNull(crop));
    surface.choose = receive;
    [surface mouseMoved:mouse(panel, NSEventTypeMouseMoved, 30, 26)];
    assert(surface.selected == 0);
    [surface mouseUp:mouse(panel, NSEventTypeLeftMouseUp, 40, 25)];
    [surface mouseDown:mouse(panel, NSEventTypeLeftMouseDown, 40, 25)];
    [surface mouseUp:mouse(panel, NSEventTypeLeftMouseUp, 20, 65)];
    assert(calls == 2); // unmatched release and drag to a different target
    [surface mouseDown:mouse(panel, NSEventTypeLeftMouseDown, 20, 65)];
    [surface mouseUp:mouse(panel, NSEventTypeLeftMouseUp, 20, 65)];
    assert(calls == 3 && CGRectEqualToRect(crop, CGRectMake(0, 40, 110, 140)));
    surface.choose = receive;
    [surface rightMouseUp:mouse(panel, NSEventTypeRightMouseUp, 20, 65)];
    [surface confirm];
    assert(calls == 4 && CGRectIsNull(crop));
    surface.choose = receive;
    [panel cancelOperation:nil];
    [surface confirm];
    assert(calls == 5 && CGRectIsNull(crop));
    surface.choose = receive;
    [panel dismiss];
    [surface confirm];
    assert(calls == 5 && !panel.visible);

    // Use different colors above and below the chosen region. A vertical
    // coordinate flip or encoding the full frame would fail this check.
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:nil
        pixelsWide:240 pixelsHigh:180 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
        colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:32];
    for (NSInteger y = 0; y < 180; ++y) {
        for (NSInteger x = 0; x < 240; ++x) {
            BOOL blue = x >= 60 && x < 140 && y >= 20 && y < 70;
            unsigned char *p = bitmap.bitmapData + y * bitmap.bytesPerRow + 4 * x;
            p[0] = blue ? 0 : 255;
            p[1] = 0;
            p[2] = blue ? 255 : 0;
            p[3] = 255;
        }
    }
    NSData *png = encodeCrop(bitmap.CGImage, CGRectMake(60, 20, 80, 50));
    NSBitmapImageRep *result = [[NSBitmapImageRep alloc] initWithData:png];
    assert(result.pixelsWide == 80 && result.pixelsHigh == 50);
    assert([result colorAtX:0 y:0].blueComponent > 0.9 && [result colorAtX:79 y:49].blueComponent > 0.9);
    assert(!encodeCrop(bitmap.CGImage, CGRectNull));
    assert(!encodeCrop(bitmap.CGImage, CGRectMake(0.5, 0, 10, 10)));
    assert(!encodeCrop(bitmap.CGImage, CGRectMake(235, 145, 10, 10)));
}

// Simulate the denied focus handoff seen after screen sharing. Never order
// the panel on screen or interfere with the keyboard of the test runner.
@interface UnfocusedPanel : CrossFrozenWindow
@end
@implementation UnfocusedPanel
- (void)makeKeyAndOrderFront:(id)sender {}
@end

API_AVAILABLE(macos(14.0))
static void testFocusHandoff(void) {
    int before = count;
    CrossPicker *cancelled = request();
    cancelled.panel = [UnfocusedPanel selectionPanelInFrame:NSMakeRect(0, 0, 200, 100)];
    [cancelled presentWindowPanel];
    cross_cancel_picker("qa");
    assert(count == before + 1 && last == 1 && !cancelled.panel);

    CrossPicker *stalled = request();
    stalled.panel = [UnfocusedPanel selectionPanelInFrame:NSMakeRect(0, 0, 200, 100)];
    [stalled presentWindowPanel];
    assert(!stalled.panel.keyWindow && !stalled.panel.visible && current == stalled);
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2];
    while (current && deadline.timeIntervalSinceNow > 0) {
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    assert(count == before + 2 && last == 9 && !current && !stalled.panel);
}

static void testPickerShift(void) {
    CGRect display = CGRectMake(0, 0, 1200, 800);
    NSDictionary *menu = windowInfo(CGRectMake(0, 0, 1200, 38), 24, 1);
    NSDictionary *flush = windowInfo(CGRectMake(0, 38, 1200, 762), 0, 1);
    NSDictionary *inset = windowInfo(CGRectMake(0, 86, 1200, 714), 0, 1);
    NSDictionary *dialog = windowInfo(CGRectMake(360, 220, 480, 280), 0, 1);
    NSDictionary *smallInset = windowInfo(CGRectMake(360, 86, 480, 280), 0, 1);
    NSDictionary *bar = ownedWindow(CGRectMake(0, 38, 1200, 48), 25, @"com.apple.controlcenter");
    NSDictionary *menuExtra = ownedWindow(CGRectMake(980, 0, 40, 38), 25, @"com.apple.controlcenter");
    NSDictionary *anotherSmall = windowInfo(CGRectMake(100, 100, 400, 240), 0, 1);
    assert(!displayPickerShifted(@[menu, flush], display));
    assert(displayPickerShifted(@[menu, inset], display));
    assert(!displayPickerShifted(@[menu, dialog], display));
    // A lone floating window under the menu is normal layout, not a share-bar inset.
    assert(!displayPickerShifted(@[menu, smallInset], display));
    assert(!displayPickerShifted(@[menu, dialog, smallInset], display));
    assert(displayPickerShifted(@[menu, flush, bar], display));
    assert(!displayPickerShifted(@[menu, flush, menuExtra], display));
    assert(displayPickerShifted(@[menu, inset], CGRectNull));
    assert(!displayPickerShifted(@[menu, flush], CGRectNull));
    assert(displayPickerShifted(@[inset], display));
    assert(!displayPickerShifted(@[flush], display));
    assert(!displayPickerShifted(@[smallInset], display));
    assert(!displayPickerShifted(@[dialog], display));
    assert(displayPickerShifted(@[inset, bar], display));
    // Several content windows packed into the share-bar band still count as inset.
    assert(displayPickerShifted(@[menu, smallInset, anotherSmall], display));
}

static NSDictionary *numbered(int number, CGRect bounds) {
    NSMutableDictionary *info = [windowInfo(bounds, 0, 1) mutableCopy];
    info[(__bridge NSString *)kCGWindowNumber] = @(number);
    return info;
}

static void testPickerBaseline(void) {
    CGRect display = CGRectMake(0, 0, 1200, 800);
    NSDictionary *menu = windowInfo(CGRectMake(0, 0, 1200, 38), 24, 1);
    NSDictionary *bar = ownedWindow(CGRectMake(0, 38, 1200, 48), 25, @"com.apple.controlcenter");
    // Layouts the user chose. Each one fooled the absolute heuristic.
    NSArray *layouts = @[
        @[menu, numbered(1, CGRectMake(50, 60, 1100, 700))],
        @[menu, numbered(1, CGRectMake(50, 300, 1100, 480))],
        @[menu, numbered(1, CGRectMake(50, 90, 1100, 600)), numbered(2, CGRectMake(0, 38, 400, 300))],
        @[menu, numbered(1, CGRectMake(100, 120, 800, 500))],
        @[menu, numbered(1, CGRectMake(100, 90, 400, 300)), numbered(2, CGRectMake(600, 130, 400, 300))],
    ];
    for (NSArray *layout in layouts) {
        assert(displayPickerShifted(layout, display));
        NSDictionary *baseline = pickerLayoutBaseline(layout);
        assert(!displayPickerShiftedFrom(layout, display, baseline));
        assert(displayPickerShiftedFrom(layout, display, nil));
        assert(displayPickerShiftedFrom([layout arrayByAddingObject:bar], display, baseline));
    }

    NSArray *before = @[menu, numbered(1, CGRectMake(0, 38, 1200, 762)), numbered(2, CGRectMake(300, 60, 400, 300))];
    NSDictionary *baseline = pickerLayoutBaseline(before);
    assert(baseline.count == 2 && !pickerLayoutBaseline(nil));
    assert(displayPickerShiftedFrom(@[menu, numbered(1, CGRectMake(0, 86, 1200, 714)), before[2]], display, baseline));
    assert(displayPickerShiftedFrom(@[menu, before[1], numbered(2, CGRectMake(300, 108, 400, 300))], display, baseline));
    assert(!displayPickerShiftedFrom(before, display, baseline));
    // Jitter and deliberate moves by the user are not an inset.
    assert(!displayPickerShiftedFrom(@[menu, numbered(2, CGRectMake(300, 66, 400, 300))], display, baseline));
    assert(!displayPickerShiftedFrom(@[menu, numbered(2, CGRectMake(300, 400, 400, 300))], display, baseline));
    assert(!displayPickerShiftedFrom(@[menu, numbered(2, CGRectMake(500, 110, 400, 300))], display, baseline));
    assert(!displayPickerShiftedFrom(@[menu], display, baseline));
    // No window in common: fall back to the absolute heuristic.
    assert(displayPickerShiftedFrom(@[menu, numbered(9, CGRectMake(0, 86, 1200, 714))], display, baseline));
    assert(!displayPickerShiftedFrom(@[menu, numbered(9, CGRectMake(0, 38, 1200, 762))], display, baseline));
    // A shift on another display does not hold this one.
    CGRect other = CGRectMake(1200, -200, 1200, 800);
    NSDictionary *otherMenu = windowInfo(CGRectMake(1200, -200, 1200, 38), 24, 1);
    NSDictionary *both = pickerLayoutBaseline(@[before[1], numbered(3, CGRectMake(1300, -100, 1100, 600))]);
    NSArray *now = @[menu, otherMenu, numbered(1, CGRectMake(0, 86, 1200, 714)), numbered(3, CGRectMake(1300, -100, 1100, 600))];
    assert(displayPickerShiftedFrom(now, display, both));
    assert(!displayPickerShiftedFrom(now, other, both));
}

API_AVAILABLE(macos(14.0))
static void testPickerConfiguration(void) {
    CrossPickerTarget displays[] = { CrossPickerDisplay, CrossPickerFrozenWindow };
    for (size_t i = 0; i < sizeof(displays) / sizeof(displays[0]); ++i) {
        SCContentSharingPickerConfiguration *config = pickerConfiguration(displays[i]);
        assert(config.allowedPickerModes == SCContentSharingPickerModeSingleDisplay);
        assert(!config.allowsChangingSelectedContent);
        assert([config.excludedBundleIDs isEqualToArray:(@[
            @"com.apple.controlcenter",
            @"com.ninerings.cross.capture",
        ])]);
    }
    SCContentSharingPickerConfiguration *window = pickerConfiguration(CrossPickerWindow);
    assert(window.allowedPickerModes == SCContentSharingPickerModeSingleWindow);
    assert(!window.allowsChangingSelectedContent && !window.excludedBundleIDs.count);
}

static CMSampleBufferRef makeSample(uint32_t color) CF_RETURNS_RETAINED {
    CVPixelBufferRef pixels = NULL;
    assert(CVPixelBufferCreate(NULL, 64, 32, kCVPixelFormatType_32BGRA, NULL, &pixels) == kCVReturnSuccess);
    CVPixelBufferLockBaseAddress(pixels, 0);
    for (int y = 0; y < 32; ++y) {
        uint32_t *row = (uint32_t *)((uint8_t *)CVPixelBufferGetBaseAddress(pixels) +
                                    y * CVPixelBufferGetBytesPerRow(pixels));
        for (int x = 0; x < 64; ++x) row[x] = color;
    }
    CVPixelBufferUnlockBaseAddress(pixels, 0);
    CMVideoFormatDescriptionRef format = NULL;
    assert(CMVideoFormatDescriptionCreateForImageBuffer(NULL, pixels, &format) == noErr);
    CMSampleTimingInfo timing = {CMTimeMake(1, 60), kCMTimeZero, kCMTimeInvalid};
    CMSampleBufferRef sample = NULL;
    assert(CMSampleBufferCreateReadyWithImageBuffer(NULL, pixels, format, &timing, &sample) == noErr);
    CVPixelBufferRelease(pixels);
    CFRelease(format);
    return sample;
}

static CMSampleBufferRef completeSample(uint32_t color) CF_RETURNS_RETAINED {
    CMSampleBufferRef sample = makeSample(color);
    NSArray *entries = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, true);
    [entries.firstObject setObject:@(SCFrameStatusComplete) forKey:SCStreamFrameInfoStatus];
    return sample;
}

static void spin(NSTimeInterval seconds) {
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

static void awaitReply(int expected) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (count < expected && deadline.timeIntervalSinceNow > 0) spin(0.01);
    assert(count == expected);
}

API_AVAILABLE(macos(14.0))
static CrossPicker *streaming(CrossPickerTarget target, CGRect display) {
    CrossPicker *capture = request();
    capture.target = target;
    capture.display = display;
    capture.selected = YES;
    capture.stream = (SCStream *)[StreamProbe new];
    return capture;
}

API_AVAILABLE(macos(14.0))
static void feed(CrossPicker *capture, CMSampleBufferRef sample) {
    [capture stream:capture.stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
}

// complete() accepts only blue, so delivering a stale red frame fails.
API_AVAILABLE(macos(14.0))
static void testLayoutWait(void) {
    CMSampleBufferRef blue = completeSample(0xff0000ff), red = completeSample(0xffff0000);
    CGRect display = CGRectMake(0, 0, 1200, 800);
    NSArray *placed = @[windowInfo(CGRectMake(0, 0, 1200, 38), 24, 1), numbered(1, CGRectMake(50, 100, 1100, 600))];
    NSArray *pushed = @[placed[0], numbered(1, CGRectMake(50, 148, 1100, 600))];
    int before = count;

    // A window left below the menu bar is captured on the first frame.
    windowsOverride = placed;
    CrossPicker *capture = streaming(CrossPickerDisplay, display);
    capture.baseline = pickerLayoutBaseline(liveWindows());
    feed(capture, blue);
    assert(!capture.stream && !capture.baseline);
    awaitReply(++before);
    assert(last == 0);

    capture = streaming(CrossPickerFrozenWindow, display);
    capture.baseline = pickerLayoutBaseline(liveWindows());
    feed(capture, blue);
    assert(!capture.stream);
    cross_cancel_picker("qa");
    awaitReply(++before);

    // A real inset waits for the layout and takes the fresh frame.
    layoutWaitLimit = 5; layoutPollInterval = 0.01; layoutSettleGrace = 5;
    capture = streaming(CrossPickerDisplay, display);
    capture.baseline = pickerLayoutBaseline(placed);
    windowsOverride = pushed;
    feed(capture, red);
    spin(0.05);
    assert(capture.stream && capture.heldFrame && !capture.layoutSettled);
    windowsOverride = placed;
    spin(0.05);
    assert(capture.stream && capture.layoutSettled);
    feed(capture, blue);
    assert(!capture.stream && !capture.heldFrame);
    awaitReply(++before);
    assert(last == 0);

    // Recovery on a static screen uses the latest held frame.
    layoutSettleGrace = 0.02;
    capture = streaming(CrossPickerDisplay, display);
    capture.baseline = pickerLayoutBaseline(placed);
    windowsOverride = pushed;
    feed(capture, red);
    feed(capture, blue);
    windowsOverride = placed;
    awaitReply(++before);
    assert(last == 0);

    // A layout that never recovers still yields a frame at the limit.
    layoutWaitLimit = 0.05;
    windowsOverride = pushed;
    capture = streaming(CrossPickerDisplay, display);
    capture.baseline = pickerLayoutBaseline(placed);
    feed(capture, blue);
    assert(capture.stream);
    awaitReply(++before);
    assert(last == 0);

    // The frozen fallback keeps its crop-only path.
    layoutShiftedOverride = stubLayoutShifted;
    shiftedLayout = YES;
    capture = streaming(CrossPickerFrozenWindow, CGRectNull);
    feed(capture, blue);
    awaitReply(++before);
    assert(last == 8 && !capture.previous);

    // Cancelling during the wait drops the frame and silences late timers.
    capture = streaming(CrossPickerDisplay, display);
    feed(capture, blue);
    cross_cancel_picker("qa");
    assert(!capture.heldFrame && count == ++before && last == 1);
    spin(0.1);
    assert(count == before);

    // The overall timeout delivers a held frame and otherwise still fails.
    layoutWaitLimit = 5;
    capture = streaming(CrossPickerDisplay, display);
    feed(capture, blue);
    [capture frameTimedOut];
    awaitReply(++before);
    assert(last == 0);
    [streaming(CrossPickerDisplay, display) frameTimedOut];
    assert(count == ++before && last == 7);

    // Single-window capture never waits.
    capture = streaming(CrossPickerWindow, display);
    feed(capture, blue);
    assert(!capture.stream);
    awaitReply(++before);
    assert(last == 0);

    layoutShiftedOverride = NULL; shiftedLayout = NO; windowsOverride = nil;
    layoutWaitLimit = 1.5; layoutPollInterval = 0.1; layoutSettleGrace = 0.3;
    CFRelease(blue);
    CFRelease(red);
}

API_AVAILABLE(macos(14.0))
static void testFrame(void) {
    CMSampleBufferRef sample = makeSample(0xff0000ff);

    CrossPicker *capture = request();
    StreamProbe *probe = [StreamProbe new];
    SCStream *stream = (SCStream *)probe;
    capture.selected = YES;
    capture.stream = stream;
    int before = count;
    // Sonoma can dismiss the display picker just after starting the stream,
    // before the first complete frame. The selection has already succeeded.
    [capture contentSharingPicker:SCContentSharingPicker.sharedPicker didCancelForStream:nil];
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    assert(current == capture && count == before && probe.stops == 0);

    [capture stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    NSArray *entries = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, true);
    NSMutableDictionary *info = entries.firstObject;
    info[SCStreamFrameInfoStatus] = @(SCFrameStatusIdle);
    [capture stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    assert(count == before && probe.stops == 0);
    info[SCStreamFrameInfoStatus] = @(SCFrameStatusComplete);
    capture.display = CGRectMake(0, 0, 1200, 800);
    layoutShiftedOverride = stubLayoutShifted;
    shiftedLayout = YES;
    [capture stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    assert(count == before && probe.stops == 0 && capture.stream == stream);
    shiftedLayout = NO;
    [capture stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    layoutShiftedOverride = NULL;
    shiftedLayout = NO;
    assert(probe.stops == 1 && probe.removals == 1 && capture.stream == nil);
    [capture stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (count == before && deadline.timeIntervalSinceNow > 0) {
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    assert(count == before + 1 && last == 0 && probe.stops == 1 && probe.removals == 1);

    // A missing display rect must not skip the inset wait.
    CrossPicker *unknown = request();
    StreamProbe *unknownProbe = [StreamProbe new];
    SCStream *unknownStream = (SCStream *)unknownProbe;
    unknown.selected = YES;
    unknown.stream = unknownStream;
    unknown.display = CGRectNull;
    layoutShiftedOverride = stubLayoutShifted;
    shiftedLayout = YES;
    [unknown stream:unknownStream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    assert(count == before + 1 && unknownProbe.stops == 0 && unknown.stream == unknownStream);
    shiftedLayout = NO;
    [unknown stream:unknownStream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    layoutShiftedOverride = NULL;
    shiftedLayout = NO;
    assert(unknownProbe.stops == 1 && unknownProbe.removals == 1 && unknown.stream == nil);
    deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (count == before + 1 && deadline.timeIntervalSinceNow > 0) {
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    assert(count == before + 2 && last == 0);

    CrossPicker *cancel = request();
    cancel.selected = YES;
    cancel.stream = stream;
    cross_cancel_picker("qa");
    assert(count == before + 3 && last == 1 && probe.stops == 2 && probe.removals == 2);

    CrossPicker *stopped = request();
    stopped.selected = YES;
    stopped.stream = stream;
    NSError *userStop = [NSError errorWithDomain:SCStreamErrorDomain code:SCStreamErrorUserStopped userInfo:nil];
    [stopped stream:stream didStopWithError:userStop];
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    assert(count == before + 4 && last == 1 && probe.stops == 3 && probe.removals == 3);

    CrossPicker *matching = request();
    matching.selected = YES;
    matching.stream = stream;
    [matching contentSharingPicker:SCContentSharingPicker.sharedPicker didCancelForStream:stream];
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    assert(count == before + 5 && last == 1 && probe.stops == 4 && probe.removals == 4);

    // The selected display disappeared. There must be no uncropped success.
    CrossPicker *frozen = request();
    frozen.target = CrossPickerFrozenWindow;
    frozen.display = CGRectNull;
    frozen.selected = YES;
    frozen.stream = stream;
    layoutShiftedOverride = stubLayoutShifted;
    shiftedLayout = NO;
    [frozen stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    layoutShiftedOverride = NULL;
    assert(frozen.previous == nil && frozen.stream == nil);
    CFRelease(sample);
    deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (count == before + 5 && deadline.timeIntervalSinceNow > 0) {
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    assert(count == before + 6 && last == 8 && probe.stops == 5 && probe.removals == 5);
    cross_pick_frame("test", 3, 0, &count, complete);
    assert(count == before + 7 && last == 5 && current == nil);
}

int main(void) {
    @autoreleasepool {
        if (@available(macOS 14.0, *)) {
            assert(cross_picker_available());
            [NSApplication sharedApplication];
            [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
            CrossPicker *prior = request();
            cross_cancel_picker("different");
            assert(current != nil && count == 0);
            cross_cancel_picker("qa");
            assert(current == nil && count == 1 && last == 1);
            CrossPicker *second = request();
            [prior finish:2 image:nil];
            assert(current == second && count == 1);
            [second contentSharingPicker:SCContentSharingPicker.sharedPicker didCancelForStream:nil];
            NSError *error = [NSError errorWithDomain:@"test" code:1 userInfo:nil];
            [second contentSharingPickerStartDidFailWithError:error];
            [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.2]];
            assert(current == nil && count == 2 && last == 1);
            [request() contentSharingPickerStartDidFailWithError:error];
            [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.2]];
            assert(count == 3 && last == 5);
            NSError *denied = [NSError errorWithDomain:SCStreamErrorDomain code:SCStreamErrorUserDeclined userInfo:nil];
            [request() failed:denied];
            assert(count == 4 && last == 2);
            testWindowSelection();
            testFocusHandoff();
            testPickerShift();
            testPickerBaseline();
            testPickerConfiguration();
            testFrame();
            testLayoutWait();
            puts("Native picker lifecycle, single-frame PNG, window selection, focus, cancellation and pixel crops passed");
        }
    }
}
