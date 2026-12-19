// ScreenCaptureKit is weak-linked so Cross can still launch on macOS 11.
// Only the system picker's filter can enter the one-frame capture path.
#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <VideoToolbox/VideoToolbox.h>
#import <ImageIO/ImageIO.h>

typedef void (*Reply)(void *, int, const void *, size_t);

API_AVAILABLE(macos(14.0))
@interface CrossPicker : NSObject <SCContentSharingPickerObserver, SCStreamDelegate, SCStreamOutput>
@property (nonatomic) Reply reply;
@property (nonatomic) void *context;
@property (nonatomic, copy) NSString *label;
@property (nonatomic) BOOL cursor;
@property (nonatomic) BOOL selected;
@property (nonatomic, strong) SCStream *stream;
@property (nonatomic, strong) SCContentSharingPickerConfiguration *previous;
- (void)finish:(int)status image:(NSData *)png;
@end

static CrossPicker *current API_AVAILABLE(macos(14.0));

// Encode only a validated, complete video frame. No audio or recording output.
static NSData *encodeFrame(CVPixelBufferRef pixels) {
    CGImageRef image = NULL;
    if (VTCreateCGImageFromCVPixelBuffer(pixels, NULL, &image) != noErr || !image) return nil;
    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef destination = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data, CFSTR("public.png"), 1, NULL);
    BOOL encoded = NO;
    if (destination) {
        CGImageDestinationAddImage(destination, image, NULL);
        encoded = CGImageDestinationFinalize(destination);
        CFRelease(destination);
    }
    CGImageRelease(image);
    return encoded ? data : nil;
}

@implementation CrossPicker
- (void)stop {
    SCStream *stream = self.stream;
    if (!stream) return;
    self.stream = nil; // Ignore queued frames and delegate calls first.
    [stream stopCaptureWithCompletionHandler:nil];
    [stream removeStreamOutput:self type:SCStreamOutputTypeScreen error:nil];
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
    CVPixelBufferRetain(pixels);
    [self stop];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        @autoreleasepool {
            NSData *png = encodeFrame(pixels);
            CVPixelBufferRelease(pixels);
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
            if (pending.stream) [pending finish:7 image:nil];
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
