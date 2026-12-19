// ScreenCaptureKit is weak-linked so Cross can still launch on macOS 11.
// Only the system picker's filter can enter the one-frame capture path.
#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

typedef void (*Reply)(void *, int, const void *, size_t);

API_AVAILABLE(macos(14.0))
@interface CrossPicker : NSObject <SCContentSharingPickerObserver>
@property (nonatomic) Reply reply;
@property (nonatomic) void *context;
@property (nonatomic, copy) NSString *label;
@property (nonatomic) BOOL cursor;
@property (nonatomic) BOOL selected;
@property (nonatomic, strong) SCContentSharingPickerConfiguration *previous;
- (void)finish:(int)status image:(NSData *)png;
@end

static CrossPicker *current API_AVAILABLE(macos(14.0));

@implementation CrossPicker
// All state transitions, including timeout and late callbacks, run on main.
- (void)finish:(int)status image:(NSData *)png {
    if (current != self) return;
    SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
    [picker removeObserver:self];
    picker.active = NO;
    picker.defaultConfiguration = self.previous;
    Reply reply = self.reply;
    void *context = self.context;
    current = nil;
    reply(context, status, png.bytes, png.length);
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{ [self finish:1 image:nil]; });
}

- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {
    dispatch_async(dispatch_get_main_queue(), ^{ [self finish:2 image:nil]; });
}

- (void)contentSharingPicker:(SCContentSharingPicker *)picker
        didUpdateWithFilter:(SCContentFilter *)filter forStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self != current || self.selected) return;
        self.selected = YES;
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
        [SCScreenshotManager captureImageWithFilter:filter configuration:config
            completionHandler:^(CGImageRef image, NSError *error) {
                @autoreleasepool {
                    NSData *png = nil;
                    if (image && !error) {
                        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithCGImage:image];
                        png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                    }
                    dispatch_async(dispatch_get_main_queue(), ^{
                        [self finish:png ? 0 : 2 image:png];
                    });
                }
            }];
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

void cross_pick_frame(const char *label, int window, int cursor, void *context, Reply reply) {
    if (@available(macOS 14.0, *)) {
        if (current) { reply(context, 2, NULL, 0); return; }
        CrossPicker *request = [CrossPicker new];
        current = request;
        request.label = [NSString stringWithUTF8String:label];
        request.reply = reply;
        request.context = context;
        request.cursor = cursor != 0;
        SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
        request.previous = picker.defaultConfiguration;
        SCContentSharingPickerConfiguration *config = [SCContentSharingPickerConfiguration new];
        config.allowedPickerModes = window ? SCContentSharingPickerModeSingleWindow
                                           : SCContentSharingPickerModeSingleDisplay;
        config.allowsChangingSelectedContent = NO;
        picker.defaultConfiguration = config;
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
