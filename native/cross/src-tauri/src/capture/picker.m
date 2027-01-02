// ScreenCaptureKit is weak-linked so Cross can still launch on macOS 11.
// Only the system picker's filter can enter the one-frame capture path.
#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <VideoToolbox/VideoToolbox.h>
#import <ImageIO/ImageIO.h>
#import "frozen-window.h"

typedef void (*Reply)(void *, int, const void *, size_t);

// Mirrors picker_target in macos.rs. Only CrossPickerDisplay may return
// an uncropped display to the caller.
typedef NS_ENUM(int, CrossPickerTarget) {
    CrossPickerDisplay = 0,
    CrossPickerWindow = 1,
    CrossPickerFrozenWindow = 2,
};

API_AVAILABLE(macos(14.0))
@interface CrossPicker : NSObject <SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput>
@property (nonatomic) Reply reply;
@property (nonatomic) void *context;
@property (nonatomic, copy) NSString *label;
@property (nonatomic) BOOL cursor;
@property (nonatomic) BOOL selected;
@property (nonatomic) CrossPickerTarget target;
@property (nonatomic) CGRect display;
@property (nonatomic, strong) CrossFrozenWindow *panel;
@property (nonatomic, strong) SCStream *stream;
@property (nonatomic, strong) SCContentSharingPickerConfiguration *previous;
@property (nonatomic, copy) NSDictionary<NSNumber *, NSValue *> *baseline;
// Latest complete frame held back while the layout looks inset.
@property (nonatomic, strong) id heldFrame;
@property (nonatomic) BOOL layoutSettled;
- (void)finish:(int)status image:(NSData *)png;
@end

static CrossPicker *current API_AVAILABLE(macos(14.0));
static BOOL (*layoutShiftedOverride)(CGRect display);
static NSArray<NSDictionary *> *windowsOverride;
// Upper bound for waiting on the layout, then the recheck interval and the
// time left for a fresh frame once the layout is back.
static NSTimeInterval layoutWaitLimit = 1.5;
static NSTimeInterval layoutPollInterval = 0.1;
static NSTimeInterval layoutSettleGrace = 0.3;

// Encode only a validated, complete video frame. No audio or recording output.
static NSData *encodeImage(CGImageRef image) {
    if (!image) return nil;
    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef destination = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data, CFSTR("public.png"), 1, NULL);
    BOOL encoded = NO;
    if (destination) {
        CGImageDestinationAddImage(destination, image, NULL);
        encoded = CGImageDestinationFinalize(destination);
        CFRelease(destination);
    }
    return encoded ? data : nil;
}

static NSData *encodeCrop(CGImageRef image, CGRect crop) {
    if (!image || CGRectIsEmpty(crop) || !CGRectEqualToRect(crop, CGRectIntegral(crop)) ||
        !CGRectContainsRect(CGRectMake(0, 0, CGImageGetWidth(image), CGImageGetHeight(image)), crop))
        return nil;
    CGImageRef selected = CGImageCreateWithImageInRect(image, crop);
    if (!selected) return nil;
    NSData *png = encodeImage(selected);
    CGImageRelease(selected);
    return png;
}

static BOOL readWindowBounds(NSDictionary *window, CGRect *bounds) {
    NSDictionary *info = window[(__bridge NSString *)kCGWindowBounds];
    return [info isKindOfClass:NSDictionary.class] &&
        CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)info, bounds);
}

static NSString *windowBundleID(NSDictionary *window) {
    NSString *marked = window[@"CrossCaptureBundleID"];
    if ([marked isKindOfClass:NSString.class]) return marked;
    NSNumber *pid = window[(__bridge NSString *)kCGWindowOwnerPID];
    if (![pid isKindOfClass:NSNumber.class]) return nil;
    return [NSRunningApplication runningApplicationWithProcessIdentifier:pid.intValue].bundleIdentifier;
}

// Typical menu-bar height when the selected display has no measured menu.
// Flush windows sit just below this band; a sharing-bar inset pushes them further.
static const CGFloat kPickerFallbackMenuHeight = 38;
static const CGFloat kPickerShiftSlop = 12;
static const CGFloat kPickerShiftBand = 160;

static CGRect resolvedPickerDisplay(CGRect display) {
    if (!CGRectIsEmpty(display) && !CGRectIsNull(display)) return display;
    uint32_t count = 0;
    if (CGGetActiveDisplayList(0, NULL, &count) != kCGErrorSuccess || count != 1) return display;
    CGDirectDisplayID identifier = 0;
    if (CGGetActiveDisplayList(1, &identifier, &count) != kCGErrorSuccess || count != 1) return display;
    return CGDisplayBounds(identifier);
}

// display must already be resolved and non-empty.
static CGFloat pickerMenuBottom(NSArray<NSDictionary *> *windows, CGRect display) {
    CGFloat menuBottom = CGRectGetMinY(display);
    BOOL haveMenu = NO;
    for (NSDictionary *window in windows) {
        NSNumber *layer = window[(__bridge NSString *)kCGWindowLayer];
        CGRect bounds;
        if (layer.integerValue != kCGMainMenuWindowLevel || !readWindowBounds(window, &bounds)) continue;
        CGRect visible = CGRectIntersection(display, bounds);
        if (CGRectIsEmpty(visible)) continue;
        haveMenu = YES;
        menuBottom = MAX(menuBottom, CGRectGetMaxY(visible));
    }
    if (!haveMenu) {
        for (NSScreen *screen in NSScreen.screens) {
            CGDirectDisplayID number = [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
            if (!CGRectEqualToRect(CGDisplayBounds(number), display)) continue;
            haveMenu = YES;
            menuBottom = CGRectGetMinY(display) + (NSMaxY(screen.frame) - NSMaxY(screen.visibleFrame));
            break;
        }
    }
    if (!haveMenu) {
        haveMenu = YES;
        menuBottom = CGRectGetMinY(display) + kPickerFallbackMenuHeight;
    }
    return menuBottom;
}

static BOOL isPickerBar(NSDictionary *window, CGRect visible, CGRect display, CGFloat menuBottom) {
    return CGRectGetWidth(visible) >= CGRectGetWidth(display) * 0.6 &&
        CGRectGetMinY(visible) <= menuBottom + 2 &&
        CGRectGetHeight(visible) >= 20 && CGRectGetHeight(visible) <= kPickerShiftBand &&
        [windowBundleID(window) isEqualToString:@"com.apple.controlcenter"];
}

// The system display picker can inset windows under a top bar. Detect that
// shifted layout from window geometry only; do not read titles or pixels.
// This absolute guess is the fallback when no pre-picker layout is known.
static BOOL displayPickerShifted(NSArray<NSDictionary *> *windows, CGRect display) {
    display = resolvedPickerDisplay(display);
    // An unknown display cannot prove the layout has returned to the menu bar.
    if (CGRectIsEmpty(display) || CGRectIsNull(display)) return YES;
    CGFloat menuBottom = pickerMenuBottom(windows, display);
    BOOL sawContent = NO;
    CGFloat topmost = CGFLOAT_MAX;
    for (NSDictionary *window in windows) {
        NSNumber *layer = window[(__bridge NSString *)kCGWindowLayer];
        NSNumber *alpha = window[(__bridge NSString *)kCGWindowAlpha];
        CGRect bounds;
        if (!layer || (alpha && alpha.doubleValue <= 0) || !readWindowBounds(window, &bounds)) continue;
        CGRect visible = CGRectIntersection(display, bounds);
        if (CGRectIsEmpty(visible)) continue;
        if (isPickerBar(window, visible, display, menuBottom)) return YES;
        if (layer.integerValue != 0) continue;
        sawContent = YES;
        topmost = MIN(topmost, CGRectGetMinY(visible));
        BOOL zoomed = CGRectGetWidth(visible) >= CGRectGetWidth(display) * 0.8 &&
            CGRectGetHeight(visible) >= CGRectGetHeight(display) * 0.55;
        if (zoomed && CGRectGetMinY(visible) > menuBottom + kPickerShiftSlop) return YES;
    }
    // A single floating dialog under the menu is normal layout. Treat the band as
    // a share-bar inset only when every layer-0 content window sits there and
    // either several windows are packed in, or the lone window spans most of the
    // display width (an inset desktop). Full-width Control Center bars and
    // zoomed insets already returned above.
    if (!sawContent || topmost <= menuBottom + kPickerShiftSlop ||
        topmost > menuBottom + kPickerShiftBand) {
        return NO;
    }
    NSUInteger banded = 0, content = 0;
    CGFloat widest = 0;
    for (NSDictionary *window in windows) {
        NSNumber *layer = window[(__bridge NSString *)kCGWindowLayer];
        NSNumber *alpha = window[(__bridge NSString *)kCGWindowAlpha];
        CGRect bounds;
        if (!layer || layer.integerValue != 0 || (alpha && alpha.doubleValue <= 0) ||
            !readWindowBounds(window, &bounds)) continue;
        CGRect visible = CGRectIntersection(display, bounds);
        if (CGRectIsEmpty(visible)) continue;
        content++;
        widest = MAX(widest, CGRectGetWidth(visible));
        CGFloat top = CGRectGetMinY(visible);
        if (top > menuBottom + kPickerShiftSlop && top <= menuBottom + kPickerShiftBand) banded++;
    }
    if (content == 0 || banded != content) return NO;
    if (content >= 2) return YES;
    return widest >= CGRectGetWidth(display) * 0.6;
}

// Keep only window numbers and frames of visible content windows.
static NSDictionary<NSNumber *, NSValue *> *pickerLayoutBaseline(NSArray<NSDictionary *> *windows) {
    if (!windows) return nil;
    NSMutableDictionary *baseline = [NSMutableDictionary dictionary];
    for (NSDictionary *window in windows) {
        NSNumber *number = window[(__bridge NSString *)kCGWindowNumber];
        NSNumber *layer = window[(__bridge NSString *)kCGWindowLayer];
        NSNumber *alpha = window[(__bridge NSString *)kCGWindowAlpha];
        CGRect bounds;
        if (![number isKindOfClass:NSNumber.class] || !layer || layer.integerValue != 0 ||
            (alpha && alpha.doubleValue <= 0) || !readWindowBounds(window, &bounds)) continue;
        baseline[number] = [NSValue valueWithRect:bounds];
    }
    return baseline;
}

// Compare against the layout recorded before the picker opened, so windows the
// user placed below the menu bar are never mistaken for a sharing-bar inset.
static BOOL displayPickerShiftedFrom(NSArray<NSDictionary *> *windows, CGRect display,
                                     NSDictionary<NSNumber *, NSValue *> *baseline) {
    display = resolvedPickerDisplay(display);
    if (CGRectIsEmpty(display) || CGRectIsNull(display)) return YES;
    if (!baseline) return displayPickerShifted(windows, display);
    CGFloat menuBottom = pickerMenuBottom(windows, display);
    BOOL matched = NO, unmatched = NO, shifted = NO;
    for (NSDictionary *window in windows) {
        NSNumber *layer = window[(__bridge NSString *)kCGWindowLayer];
        NSNumber *alpha = window[(__bridge NSString *)kCGWindowAlpha];
        CGRect bounds;
        if (!layer || (alpha && alpha.doubleValue <= 0) || !readWindowBounds(window, &bounds)) continue;
        CGRect visible = CGRectIntersection(display, bounds);
        if (CGRectIsEmpty(visible)) continue;
        if (isPickerBar(window, visible, display, menuBottom)) return YES;
        if (layer.integerValue != 0) continue;
        NSNumber *number = window[(__bridge NSString *)kCGWindowNumber];
        NSValue *recorded = number ? baseline[number] : nil;
        if (!recorded) { unmatched = YES; continue; }
        matched = YES;
        CGRect before = recorded.rectValue;
        CGFloat drop = CGRectGetMinY(bounds) - CGRectGetMinY(before);
        // An inset moves windows straight down by about one bar height.
        if (drop > kPickerShiftSlop && drop <= kPickerShiftBand &&
            fabs(CGRectGetMinX(bounds) - CGRectGetMinX(before)) <= kPickerShiftSlop) shifted = YES;
    }
    // The user may have switched Spaces while choosing.
    if (!matched && unmatched) return displayPickerShifted(windows, display);
    return shifted;
}

static CGRect displayBoundsForFilter(SCContentFilter *filter) API_AVAILABLE(macos(14.0)) {
    CGRect rect = filter.contentRect;
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 150200
    if (@available(macOS 15.2, *)) {
        SCDisplay *display = filter.includedDisplays.firstObject;
        if (display) return CGDisplayBounds(display.displayID);
    }
#endif
    uint32_t count = 0;
    if (CGGetActiveDisplayList(0, NULL, &count) != kCGErrorSuccess || count == 0) return rect;
    CGDirectDisplayID ids[count];
    if (CGGetActiveDisplayList(count, ids, &count) != kCGErrorSuccess) return rect;
    for (uint32_t i = 0; i < count; ++i) {
        CGRect bounds = CGDisplayBounds(ids[i]);
        if (CGRectEqualToRect(bounds, rect)) return bounds;
    }
    return rect;
}

static NSArray<NSDictionary *> *liveWindows(void) {
    if (windowsOverride) return windowsOverride;
    return CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
}

static BOOL liveDisplayPickerShifted(CGRect display, NSDictionary<NSNumber *, NSValue *> *baseline) {
    if (layoutShiftedOverride) return layoutShiftedOverride(display);
    display = resolvedPickerDisplay(display);
    if (CGRectIsEmpty(display) || CGRectIsNull(display)) return YES;
    NSArray *windows = liveWindows();
    return !windows || displayPickerShiftedFrom(windows, display, baseline);
}

static void afterDelay(NSTimeInterval delay, dispatch_block_t block) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), block);
}

@implementation CrossPicker
- (void)stop {
    SCStream *stream = self.stream;
    if (!stream) return;
    self.stream = nil; // Ignore queued frames and delegate calls first.
    self.heldFrame = nil;
    self.baseline = nil;
    [stream stopCaptureWithCompletionHandler:nil];
    [stream removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
}

- (void)releasePicker {
    if (!self.previous) return;
    SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
    [picker removeObserver:self];
    picker.active = NO;
    picker.defaultConfiguration = self.previous;
    self.previous = nil;
}

- (void)failed:(NSError *)error {
    if (self != current) return;
    if ([error.domain isEqualToString:SCStreamErrorDomain]) {
        if (error.code == SCStreamErrorUserStopped) { [self finish:1 image:nil]; return; }
        if (error.code == SCStreamErrorUserDeclined) { [self finish:2 image:nil]; return; }
    }
    NSLog(@"Cross Capture: screen stream failed (%@, %ld)", error.domain, (long)error.code);
    [self finish:5 image:nil];
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (stream == self.stream) [self failed:error];
    });
}

- (void)chooseWindow:(id)frame {
    if (current != self) return;
    __weak CrossPicker *pending = self;
    self.panel = [CrossFrozenWindow panelWithImage:(__bridge CGImageRef)frame display:self.display
        choose:^(CGRect crop) {
            CrossPicker *request = pending;
            if (!request || current != request) return;
            [request.panel dismiss];
            request.panel = nil;
            if (CGRectIsNull(crop)) { [request finish:1 image:nil]; return; }
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                @autoreleasepool {
                    NSData *png = encodeCrop((__bridge CGImageRef)frame, crop);
                    dispatch_async(dispatch_get_main_queue(), ^{
                        [request finish:png ? 0 : 6 image:png];
                    });
                }
            });
        }];
    if (!self.panel) { [self finish:8 image:nil]; return; }
    [self presentWindowPanel];
}

- (void)presentWindowPanel {
    __weak CrossPicker *pending = self;
    [self.panel present];
    // An inactive borderless panel can be visible without receiving Escape.
    // Allow the picker to hand off focus, then fail closed instead of trapping
    // the user behind a full-screen still for the system picker's timeout.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC),
                   dispatch_get_main_queue(), ^{
        CrossPicker *request = pending;
        CrossFrozenWindow *panel = request.panel;
        if (panel && (!panel.keyWindow || panel.firstResponder != panel.contentView))
            [request finish:9 image:nil];
    });
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
    // Screen output is explicitly delivered on the main queue.
    if (self != current || !stream || stream != self.stream || type != SCStreamOutputTypeScreen ||
        !sample || !CMSampleBufferIsValid(sample) || !CMSampleBufferDataIsReady(sample)) return;
    NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
    NSNumber *status = [attachments.firstObject objectForKey:SCStreamFrameInfoStatus];
    if (!status || status.integerValue != SCFrameStatusComplete) return;
    CVPixelBufferRef pixels = CMSampleBufferGetImageBuffer(sample);
    if (!pixels) return;
    size_t width = CVPixelBufferGetWidth(pixels), height = CVPixelBufferGetHeight(pixels);
    if (!width || !height || width > 32 * 1024 * 1024 / height) {
        [self finish:3 image:nil];
        return;
    }
    // Keep the picker stream until the selected display is no longer inset by
    // the system sharing bar. The first complete frame can still show that shift.
    if (self.target != CrossPickerWindow && !self.layoutSettled &&
        liveDisplayPickerShifted(self.display, self.baseline)) {
        BOOL waiting = self.heldFrame != nil;
        self.heldFrame = (__bridge id)pixels;
        if (!waiting) [self waitForLayout];
        return;
    }
    [self deliver:(__bridge id)pixels];
}

// A static screen sends no further complete frames, so recheck on a timer.
- (void)waitForLayout {
    __weak CrossPicker *pending = self;
    afterDelay(layoutWaitLimit, ^{ [pending deliverHeldFrame]; });
    afterDelay(layoutPollInterval, ^{ [pending recheckLayout]; });
}

- (void)recheckLayout {
    if (current != self || !self.heldFrame) return;
    __weak CrossPicker *pending = self;
    if (liveDisplayPickerShifted(self.display, self.baseline)) {
        afterDelay(layoutPollInterval, ^{ [pending recheckLayout]; });
        return;
    }
    // The held frame predates the recovery. Prefer the next complete frame.
    self.layoutSettled = YES;
    afterDelay(layoutSettleGrace, ^{ [pending deliverHeldFrame]; });
}

- (void)deliverHeldFrame {
    if (current != self || !self.stream || !self.heldFrame) return;
    [self deliver:self.heldFrame];
}

- (void)frameTimedOut {
    if (current != self || !self.stream) return;
    if (self.heldFrame) [self deliverHeldFrame];
    else [self finish:7 image:nil];
}

- (void)deliver:(id)held {
    CVPixelBufferRef pixels = (__bridge CVPixelBufferRef)held;
    BOOL freeze = self.target == CrossPickerFrozenWindow;
    CVPixelBufferRetain(pixels);
    [self stop];
    // Window selection is now entirely local. Do not keep the system's
    // picker active while the user is choosing a rectangle in the still frame.
    if (freeze) [self releasePicker];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        @autoreleasepool {
            CGImageRef image = NULL;
            OSStatus result = VTCreateCGImageFromCVPixelBuffer(pixels, NULL, &image);
            CVPixelBufferRelease(pixels);
            id frame = CFBridgingRelease(image);
            if (result != noErr || !frame) {
                dispatch_async(dispatch_get_main_queue(), ^{ [self finish:6 image:nil]; });
                return;
            }
            if (freeze) {
                dispatch_async(dispatch_get_main_queue(), ^{ [self chooseWindow:frame]; });
                return;
            }
            NSData *png = encodeImage((__bridge CGImageRef)frame);
            dispatch_async(dispatch_get_main_queue(), ^{
                [self finish:png ? 0 : 6 image:png];
            });
        }
    });
}


// All state transitions, including timeout and late callbacks, run on main.
- (void)finish:(int)status image:(NSData *)png {
    if (current != self) return;
    [self stop];
    [self.panel dismiss];
    self.panel = nil;
    [self releasePicker];
    Reply reply = self.reply;
    void *context = self.context;
    current = nil;
    reply(context, status, png.bytes, png.length);
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{
        // A picker opened without a stream can send a trailing nil cancellation
        // when its highlight closes on Sonoma. Once selected, the stream owns
        // the capture; its delegate still handles an explicit stop by the user.
        if (!self.selected || (stream && stream == self.stream)) {
            [self finish:1 image:nil];
        }
    });
}

- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {
    dispatch_async(dispatch_get_main_queue(), ^{ [self failed:error]; });
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker
        didUpdateWithFilter:(SCContentFilter *)filter forStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self != current || self.selected) return;
        self.selected = YES;
        if (self.target != CrossPickerWindow) {
            self.display = displayBoundsForFilter(filter);
        }
        if (self.target == CrossPickerFrozenWindow) {
            self.display = filter.contentRect;
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 150200
            if (@available(macOS 15.2, *)) {
                SCDisplay *display = filter.includedDisplays.firstObject;
                if (display) self.display = CGDisplayBounds(display.displayID);
            }
#endif
        }
        double width = round(filter.contentRect.size.width * filter.pointPixelScale);
        double height = round(filter.contentRect.size.height * filter.pointPixelScale);
        if (!(width >= 1 && height >= 1 && width * height <= 32 * 1024 * 1024)) {
            [self finish:3 image:nil];
            return;
        }
        SCStreamConfiguration *config = [SCStreamConfiguration new];
        config.width = (size_t)width;
        config.height = (size_t)height;
        config.showsCursor = self.cursor;
        // On Sonoma, SCScreenshotManager may ask TCC for full recording access
        // even after a successful picker selection. Start the selected stream.
        config.capturesAudio = NO;
        config.pixelFormat = kCVPixelFormatType_32BGRA;
        config.queueDepth = 3;
        SCStream *capture = [[SCStream alloc] initWithFilter:filter configuration:config delegate:self];
        NSError *error = nil;
        if (![capture addStreamOutput:self type:SCStreamOutputTypeScreen
                   sampleHandlerQueue:dispatch_get_main_queue() error:&error]) {
            [self failed:error];
            return;
        }
        self.stream = capture;
        [capture startCaptureWithCompletionHandler:^(NSError *error) {
            if (!error) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                if (capture == self.stream) [self failed:error];
            });
        }];
        __weak CrossPicker *pending = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC),
                       dispatch_get_main_queue(), ^{
            [pending frameTimedOut];
        });
    });
}
@end

int cross_picker_available(void) {
    if (@available(macOS 14.0, *)) return NSClassFromString(@"SCContentSharingPicker") != nil;
    return 0;
}

// The WebView may be destroyed while the system chooser is open.
void cross_cancel_picker(const char *label) {
    if (@available(macOS 14.0, *)) {
        if ([current.label isEqualToString:[NSString stringWithUTF8String:label]]) {
            [current finish:1 image:nil];
        }
    }
}

API_AVAILABLE(macos(14.0))
static SCContentSharingPickerConfiguration *pickerConfiguration(CrossPickerTarget target) {
    SCContentSharingPickerConfiguration *config = [SCContentSharingPickerConfiguration new];
    if (target == CrossPickerWindow) {
        config.allowedPickerModes = SCContentSharingPickerModeSingleWindow;
    } else {
        config.allowedPickerModes = SCContentSharingPickerModeSingleDisplay;
        // Sonoma's sharing panel can remain on top for the entire stream.
        // Exclude its owner before selection so even the first frame is clean.
        // Also drop Cross Capture itself: hide() can lose the compositor race,
        // and a fullscreen/region frame must not contain the capture chrome.
        config.excludedBundleIDs = @[
            @"com.apple.controlcenter",
            @"com.ninerings.cross.capture",
        ];
    }
    config.allowsChangingSelectedContent = NO;
    return config;
}

void cross_pick_frame(const char *label, int target, int cursor, void *context, Reply reply) {
    if (@available(macOS 14.0, *)) {
        if (current) { reply(context, 2, NULL, 0); return; }
        if (target < CrossPickerDisplay || target > CrossPickerFrozenWindow) {
            reply(context, 5, NULL, 0);
            return;
        }
        BOOL window = target == CrossPickerWindow;
        CrossPicker *request = [CrossPicker new];
        current = request;
        request.label = [NSString stringWithUTF8String:label];
        request.reply = reply;
        request.context = context;
        request.target = (CrossPickerTarget)target;
        request.cursor = cursor != 0;
        // Record the user's own layout before the system picker can move it.
        if (!window) request.baseline = pickerLayoutBaseline(liveWindows());
        SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
        request.previous = picker.defaultConfiguration;
        picker.defaultConfiguration = pickerConfiguration(request.target);
        [picker addObserver:request];
        picker.active = YES;
        if (!NSApp.active) [NSApp activate];
        [picker presentPickerUsingContentStyle:window ? SCShareableContentStyleWindow
                                                      : SCShareableContentStyleDisplay];
        __weak CrossPicker *pending = request;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_SEC),
                       dispatch_get_main_queue(), ^{ [pending finish:4 image:nil]; });
    } else {
        reply(context, 2, NULL, 0);
    }
}

int cross_capture_running(void) {
    return [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.ninerings.cross.capture"].count != 0;
}
