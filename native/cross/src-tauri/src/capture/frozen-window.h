// One frame from a user-selected display. Only a selected rectangle in image
// pixels, or CGRectNull for cancellation, can leave this panel.
#import <AppKit/AppKit.h>

@interface CrossFrozenWindow : NSPanel
+ (instancetype)panelWithImage:(CGImageRef)image
                       display:(CGRect)display
                        choose:(void (^)(CGRect pixels))choose;
- (void)present;
- (void)dismiss;
@end
