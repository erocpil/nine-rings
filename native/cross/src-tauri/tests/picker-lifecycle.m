// Exercise the real observer lifetime without presenting a picker or reading
// screen pixels. Include the bridge here to keep its state private in production.
#import "../src/capture/picker.m"
#include <assert.h>
static int count = 0;
static int last = -1;
static void complete(void *context, int status, const void *bytes, size_t length) {
    assert(context == &count);
    assert(length == 0 && bytes == NULL);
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
            assert(count == 3 && last == 2);
            puts("Native picker class, cancellation, unrelated close, late callbacks and start failure passed");
        }
    }
}
