// Exercise the real observer lifetime without presenting a picker or reading
// screen pixels. Include the bridge here to keep its state private in production.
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
API_AVAILABLE(macos(14.0))
static void testFrame(void) {
    CVPixelBufferRef pixels = NULL;
    assert(CVPixelBufferCreate(NULL, 64, 32, kCVPixelFormatType_32BGRA, NULL, &pixels) == kCVReturnSuccess);
    CVPixelBufferLockBaseAddress(pixels, 0);
    for (int y = 0; y < 32; ++y) {
        uint32_t *row = (uint32_t *)((uint8_t *)CVPixelBufferGetBaseAddress(pixels) +
                                    y * CVPixelBufferGetBytesPerRow(pixels));
        for (int x = 0; x < 64; ++x) row[x] = 0xff0000ff;
    }
    CVPixelBufferUnlockBaseAddress(pixels, 0);
    CMVideoFormatDescriptionRef format = NULL;
    assert(CMVideoFormatDescriptionCreateForImageBuffer(NULL, pixels, &format) == noErr);
    CMSampleTimingInfo timing = {CMTimeMake(1, 60), kCMTimeZero, kCMTimeInvalid};
    CMSampleBufferRef sample = NULL;
    assert(CMSampleBufferCreateReadyWithImageBuffer(NULL, pixels, format, &timing, &sample) == noErr);
    CVPixelBufferRelease(pixels);
    CFRelease(format);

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
    [capture stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    assert(probe.stops == 1 && probe.removals == 1 && capture.stream == nil);
    [capture stream:stream didOutputSampleBuffer:sample ofType:SCStreamOutputTypeScreen];
    CFRelease(sample);
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (count == before && deadline.timeIntervalSinceNow > 0) {
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    }
    assert(count == before + 1 && last == 0 && probe.stops == 1 && probe.removals == 1);
    CrossPicker *cancel = request();
    cancel.selected = YES;
    cancel.stream = stream;
    cross_cancel_picker("qa");
    assert(count == before + 2 && last == 1 && probe.stops == 2 && probe.removals == 2);

    CrossPicker *stopped = request();
    stopped.selected = YES;
    stopped.stream = stream;
    NSError *userStop = [NSError errorWithDomain:SCStreamErrorDomain code:SCStreamErrorUserStopped userInfo:nil];
    [stopped stream:stream didStopWithError:userStop];
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    assert(count == before + 3 && last == 1 && probe.stops == 3 && probe.removals == 3);

    CrossPicker *matching = request();
    matching.selected = YES;
    matching.stream = stream;
    [matching contentSharingPicker:SCContentSharingPicker.sharedPicker didCancelForStream:stream];
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    assert(count == before + 4 && last == 1 && probe.stops == 4 && probe.removals == 4);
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
            testFrame();
            puts("Native picker class, cancellation, unrelated close, late callbacks, stream failure and single-frame PNG passed");
        }
    }
}
