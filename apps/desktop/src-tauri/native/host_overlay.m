#import <AppKit/AppKit.h>
#import <stdatomic.h>

extern void pios_host_stop(int source);
static NSPanel *panel;
static NSTextField *message;
static NSView *dot;
static atomic_uint number;
static atomic_uint_fast64_t revision;

@interface PIOSHostPanel : NSPanel
@end
@implementation PIOSHostPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
- (BOOL)worksWhenModal { return NO; }
@end

@interface PIOSHostStopButton : NSButton
- (void)stop:(id)sender;
@end
@implementation PIOSHostStopButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { (void)event; return YES; }
- (void)stop:(id)sender { (void)sender; pios_host_stop(2); }
@end

uint32_t pios_overlay_window(void) { return atomic_load(&number); }

static void build(void) {
    NSRect frame = NSMakeRect(0, 0, 424, 38);
    panel = [[PIOSHostPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary;
    panel.hidesOnDeactivate = NO;
    panel.sharingType = NSWindowSharingNone;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.releasedWhenClosed = NO;
    NSVisualEffectView *surface = [[NSVisualEffectView alloc] initWithFrame:frame];
    if (@available(macOS 10.14, *)) surface.material = NSVisualEffectMaterialHUDWindow;
    surface.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    surface.state = NSVisualEffectStateActive;
    surface.wantsLayer = YES;
    surface.layer.cornerRadius = 19;
    surface.layer.masksToBounds = YES;
    panel.contentView = surface;
    dot = [[NSView alloc] initWithFrame:NSMakeRect(14, 15, 8, 8)];
    dot.wantsLayer = YES;
    dot.layer.cornerRadius = 4;
    [surface addSubview:dot];
    message = [NSTextField labelWithString:@""];
    message.frame = NSMakeRect(32, 10, 286, 18);
    message.lineBreakMode = NSLineBreakByTruncatingTail;
    [surface addSubview:message];
    PIOSHostStopButton *stop = [[PIOSHostStopButton alloc] initWithFrame:NSMakeRect(324, 6, 56, 26)];
    stop.title = @"停手";
    stop.bezelStyle = NSBezelStyleTexturedRounded;
    stop.target = stop;
    stop.action = @selector(stop:);
    [surface addSubview:stop];
    NSTextField *hint = [NSTextField labelWithString:@"Esc"];
    hint.frame = NSMakeRect(386, 10, 34, 18);
    hint.textColor = NSColor.secondaryLabelColor;
    [surface addSubview:hint];
}

void pios_overlay_apply(uint64_t version, int state, const char *utf8) {
    uint_fast64_t prior = atomic_load(&revision);
    do { if (version <= prior) return; }
    while (!atomic_compare_exchange_weak(&revision, &prior, version));
    NSString *label = utf8 ? [NSString stringWithUTF8String:utf8] : @"";
    dispatch_async(dispatch_get_main_queue(), ^{
        if (version != atomic_load(&revision) || NSApp == nil) return;
        if (!state) { [panel orderOut:nil]; return; }
        if (!panel) build();
        atomic_store(&number, (uint32_t)panel.windowNumber);
        message.stringValue = label ?: @"";
        dot.layer.backgroundColor = (state == 4 ? NSColor.systemOrangeColor :
            state == 3 ? NSColor.systemBlueColor : NSColor.systemGreenColor).CGColor;
        NSScreen *screen = NSScreen.mainScreen;
        if (screen) {
            NSRect visible = screen.visibleFrame;
            [panel setFrameTopLeftPoint:NSMakePoint(NSMidX(visible) - panel.frame.size.width / 2,
                NSMaxY(visible) - 10)];
        }
        [panel orderFrontRegardless];
    });
}
