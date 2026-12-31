#import "host_native_private.h"
#import <QuartzCore/QuartzCore.h>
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

@interface PIOSApprovalButton : NSButton
- (void)showApproval:(id)sender;
@end
@implementation PIOSApprovalButton
- (BOOL)acceptsFirstMouse:(NSEvent *)event { (void)event; return YES; }
- (void)showApproval:(id)sender {
    (void)sender;
    if (self.hidden) return;
    NSWindow *main = NSApp.mainWindow;
    if (!main) {
        for (NSWindow *window in NSApp.windows) {
            if (window.canBecomeMainWindow && ![window isKindOfClass:NSPanel.class]) { main = window; break; }
        }
    }
    [NSApp activateIgnoringOtherApps:YES];
    [main makeKeyAndOrderFront:nil];
}
@end
static PIOSApprovalButton *approval;

@interface PIOSCursorPanel : PIOSHostPanel
@end
@implementation PIOSCursorPanel
- (NSRect)constrainFrameRect:(NSRect)frame toScreen:(NSScreen *)screen { (void)screen; return frame; }
- (id)accessibilityHitTest:(NSPoint)point { (void)point; return nil; }
@end

// AppKit/layer state belongs to the main queue; hide requests can also arrive from the input thread.
static PIOSCursorPanel *cursorPanel;
static CALayer *cursorLayer;
static CGDirectDisplayID cursorDisplay;
static dispatch_block_t cursorIdle;
static uint_fast64_t cursorGeneration, shownAfterHides;
static atomic_uint_fast64_t cursorHideRequests;

static NSColor *cursorColor(uint32_t rgb) {
    return [NSColor colorWithSRGBRed:(rgb >> 16) / 255.0 green:((rgb >> 8) & 255) / 255.0
        blue:(rgb & 255) / 255.0 alpha:1];
}

static NSScreen *screenAtPoint(CGPoint point, CGDirectDisplayID *display) {
    CGDirectDisplayID matches[128]; uint32_t count = 0;
    if (CGGetDisplaysWithPoint(point, 128, matches, &count) != kCGErrorSuccess || !count) return nil;
    for (NSScreen *screen in NSScreen.screens) {
        CGDirectDisplayID idValue = [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
        for (uint32_t i = 0; i < count; i++) {
            if (idValue == matches[i]) { *display = idValue; return screen; }
        }
    }
    return nil;
}

static void buildCursorPanel(NSRect frame) {
    cursorPanel = [[PIOSCursorPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    cursorPanel.level = NSScreenSaverWindowLevel;
    cursorPanel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle |
        NSWindowCollectionBehaviorStationary;
    cursorPanel.hidesOnDeactivate = NO; cursorPanel.ignoresMouseEvents = YES;
    cursorPanel.sharingType = NSWindowSharingNone;
    cursorPanel.opaque = NO; cursorPanel.hasShadow = NO;
    cursorPanel.backgroundColor = NSColor.clearColor; cursorPanel.animationBehavior = NSWindowAnimationBehaviorNone; cursorPanel.releasedWhenClosed = NO;
    NSView *canvas = [[NSView alloc] initWithFrame:(NSRect){NSZeroPoint, frame.size}];
    canvas.accessibilityElement = NO; canvas.wantsLayer = YES;
    cursorPanel.contentView = canvas;
}

static CALayer *makeCursor(CGFloat scale) {
    CALayer *marker = [CALayer layer];
    marker.bounds = CGRectMake(0, 0, 43, 30);
    marker.anchorPoint = CGPointMake(0, 1); marker.contentsScale = scale;
    CAShapeLayer *arrow = [CAShapeLayer layer];
    const CGPoint outline[] = {{0, 30}, {2, 10}, {7, 16}, {12, 8}, {15, 10}, {10, 18}, {17, 19}};
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathAddLines(path, NULL, outline, sizeof(outline) / sizeof(*outline));
    CGPathCloseSubpath(path);
    arrow.path = path; CGPathRelease(path);
    arrow.frame = marker.bounds; arrow.contentsScale = scale;
    arrow.fillColor = cursorColor(0x38BDF8).CGColor;
    arrow.strokeColor = NSColor.whiteColor.CGColor;
    arrow.lineWidth = 1.4; arrow.lineJoin = kCALineJoinRound;
    [marker addSublayer:arrow];
    CALayer *badge = [CALayer layer];
    badge.frame = CGRectMake(19, 2, 22, 14);
    badge.cornerRadius = 7; badge.contentsScale = scale;
    badge.backgroundColor = cursorColor(0x4F46E5).CGColor;
    CATextLayer *label = [CATextLayer layer];
    label.frame = CGRectInset(badge.bounds, 0, 1);
    label.string = @"AI"; label.font = (__bridge CFTypeRef)[NSFont boldSystemFontOfSize:10].fontName;
    label.fontSize = 10; label.foregroundColor = NSColor.whiteColor.CGColor;
    label.alignmentMode = kCAAlignmentCenter; label.contentsScale = scale;
    [badge addSublayer:label]; [marker addSublayer:badge];
    return marker;
}

static CABasicAnimation *easeOut(NSString *key, id from, id to, CFTimeInterval seconds) {
    CABasicAnimation *animation = [CABasicAnimation animationWithKeyPath:key];
    animation.fromValue = from; animation.toValue = to;
    animation.duration = seconds;
    animation.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    return animation;
}

static void addRipple(CALayer *canvas, CGPoint point, CGFloat scale) {
    CAShapeLayer *ring = [CAShapeLayer layer];
    ring.bounds = CGRectMake(0, 0, 32, 32);
    ring.position = point; ring.contentsScale = scale;
    ring.fillColor = nil; ring.strokeColor = cursorColor(0x22D3EE).CGColor;
    ring.lineWidth = 2.2; ring.opacity = 0;
    CGPathRef circle = CGPathCreateWithEllipseInRect(ring.bounds, NULL);
    ring.path = circle; CGPathRelease(circle);
    [canvas addSublayer:ring];
    CAAnimationGroup *pulse = [CAAnimationGroup animation];
    pulse.duration = .48;
    pulse.animations = @[easeOut(@"transform.scale", @.35, @1.65, .48), easeOut(@"opacity", @.9, @0, .48)];
    [CATransaction begin];
    [CATransaction setCompletionBlock:^{ [ring removeFromSuperlayer]; }];
    [ring addAnimation:pulse forKey:@"pulse"];
    [CATransaction commit];
}
static void cancelCursorIdle(void) {
    if (cursorIdle) { dispatch_block_cancel(cursorIdle); cursorIdle = nil; }
}

static void hideCursor(void) {
    cancelCursorIdle();
    CALayer *canvas = cursorPanel.contentView.layer;
    if (!cursorPanel.isVisible || canvas.opacity == 0) return;
    const uint64_t generation = ++cursorGeneration;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [CATransaction setCompletionBlock:^{
        if (generation != cursorGeneration) return;
        [cursorPanel orderOut:nil];
        canvas.sublayers = nil; cursorLayer = nil;
    }];
    CALayer *shown = canvas.presentationLayer ?: canvas;
    [canvas addAnimation:easeOut(@"opacity", @(shown.opacity), @0, .18) forKey:@"fade"];
    canvas.opacity = 0;
    [CATransaction commit];
}

void pios_overlay_cursor_hide(void) {
    const uint_fast64_t request = atomic_fetch_add(&cursorHideRequests, 1) + 1;
    dispatch_async(dispatch_get_main_queue(), ^{ if (shownAfterHides < request) hideCursor(); });
}
void pios_overlay_cursor(double global_x, double global_y, bool ripple) {
    const uint_fast64_t hideRequests = atomic_load(&cursorHideRequests);
    dispatch_async(dispatch_get_main_queue(), ^{
        if (NSApp == nil || hideRequests != atomic_load(&cursorHideRequests) || !isfinite(global_x) || !isfinite(global_y)) return;
        CGDirectDisplayID display = 0; CGPoint global = CGPointMake(global_x, global_y);
        NSScreen *screen = screenAtPoint(global, &display);
        if (!screen) return;
        CGRect quartz = CGDisplayBounds(display); NSRect frame = screen.frame;
        CGPoint target = CGPointMake(global.x - quartz.origin.x, CGRectGetMaxY(quartz) - global.y);
        CGFloat scale = screen.backingScaleFactor;
        if (!cursorPanel) buildCursorPanel(frame);
        CALayer *canvas = cursorPanel.contentView.layer;
        cancelCursorIdle(); const uint64_t generation = ++cursorGeneration; shownAfterHides = hideRequests;
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        BOOL resized = !NSEqualRects(cursorPanel.frame, frame);
        if (display != cursorDisplay || resized || cursorLayer.contentsScale != scale) {
            if (resized) [cursorPanel setFrame:frame display:NO];
            cursorDisplay = display;
            canvas.sublayers = nil; cursorLayer = nil;
        }
        [canvas removeAnimationForKey:@"fade"]; canvas.opacity = 1;
        if (cursorLayer) {
            CALayer *shown = cursorLayer.presentationLayer ?: cursorLayer;
            [cursorLayer addAnimation:easeOut(@"position", [NSValue valueWithPoint:shown.position],
                [NSValue valueWithPoint:target], .14) forKey:@"glide"];
            cursorLayer.position = target;
        } else {
            cursorLayer = makeCursor(scale); cursorLayer.position = target;
            [canvas addSublayer:cursorLayer];
        }
        if (ripple) addRipple(canvas, target, scale);
        [CATransaction commit];
        if (!cursorPanel.isVisible) [cursorPanel orderFrontRegardless];
        cursorIdle = dispatch_block_create(0, ^{ if (generation == cursorGeneration) hideCursor(); });
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3400 * NSEC_PER_MSEC), dispatch_get_main_queue(), cursorIdle);
    });
}

uint32_t pios_overlay_window(void) { return atomic_load(&number); }

static BOOL customOrigin;
static NSPoint savedTopLeft;
static NSNumber *savedScreen;

static void positionCapsule(void) {
    if (!panel) return;
    NSScreen *target = nil;
    if (customOrigin) {
        for (NSScreen *screen in NSScreen.screens) {
            if ([screen.deviceDescription[@"NSScreenNumber"] isEqual:savedScreen]) { target = screen; break; }
        }
        if (!target) { customOrigin = NO; savedScreen = nil; }
    }
    target = target ?: NSScreen.screens.firstObject; // Menu bar display, not the key window's display.
    if (!target) return;
    NSRect area = target.visibleFrame;
    NSPoint origin = savedTopLeft;
    pios_overlay_origin(&origin.x, &origin.y, panel.frame.size.width, panel.frame.size.height,
        NSMinX(area), NSMaxY(area), NSMaxX(area), NSMinY(area), customOrigin);
    if (customOrigin) savedTopLeft = origin;
    [panel setFrameTopLeftPoint:origin];
}

static NSScreen *nearestScreen(NSPoint point) {
    NSScreen *best = nil;
    double distance = INFINITY;
    for (NSScreen *screen in NSScreen.screens) {
        NSRect frame = screen.frame;
        double dx = MAX(0, MAX(NSMinX(frame) - point.x, point.x - NSMaxX(frame)));
        double dy = MAX(0, MAX(NSMinY(frame) - point.y, point.y - NSMaxY(frame)));
        double squared = dx * dx + dy * dy;
        if (squared < distance) { best = screen; distance = squared; }
    }
    return best;
}

@interface PIOSCapsuleSurface : NSVisualEffectView
@end
@implementation PIOSCapsuleSurface {
    BOOL dragging;
    NSPoint offset;
}
- (BOOL)acceptsFirstMouse:(NSEvent *)event { (void)event; return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (NSView *)hitTest:(NSPoint)point {
    NSView *hit = [super hitTest:point];
    for (NSView *view = hit; view && view != self; view = view.superview) {
        if ([view isKindOfClass:NSButton.class]) return hit;
    }
    return hit ? self : nil;
}
- (void)mouseDown:(NSEvent *)event {
    NSPoint point = [panel convertPointToScreen:event.locationInWindow];
    NSRect frame = panel.frame;
    offset = NSMakePoint(point.x - NSMinX(frame), point.y - NSMaxY(frame));
    dragging = YES;
}
- (void)mouseDragged:(NSEvent *)event {
    (void)event;
    if (!dragging || !panel.isVisible) return;
    NSPoint point = NSEvent.mouseLocation;
    NSScreen *screen = nearestScreen(point);
    if (!screen) return;
    savedTopLeft = NSMakePoint(point.x - offset.x, point.y - offset.y);
    savedScreen = screen.deviceDescription[@"NSScreenNumber"];
    customOrigin = YES;
    positionCapsule();
}
- (void)mouseUp:(NSEvent *)event { (void)event; dragging = NO; }
@end

static void build(void) {
    NSRect frame = NSMakeRect(0, 0, 460, 38);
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
    NSVisualEffectView *surface = [[PIOSCapsuleSurface alloc] initWithFrame:frame];
    // Process-lifetime panel: neither status refresh nor display changes recreate it.
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification
        object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *notice) {
        (void)notice;
        positionCapsule();
    }];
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
    approval = [[PIOSApprovalButton alloc] initWithFrame:NSMakeRect(282, 6, 72, 26)];
    approval.title = @"去确认";
    approval.bezelStyle = NSBezelStyleTexturedRounded;
    approval.target = approval;
    approval.action = @selector(showApproval:);
    approval.hidden = YES;
    [surface addSubview:approval];
    PIOSHostStopButton *stop = [[PIOSHostStopButton alloc] initWithFrame:NSMakeRect(360, 6, 56, 26)];
    stop.title = @"停手";
    stop.bezelStyle = NSBezelStyleTexturedRounded;
    stop.target = stop;
    stop.action = @selector(stop:);
    [surface addSubview:stop];
    NSTextField *hint = [NSTextField labelWithString:@"Esc"];
    hint.frame = NSMakeRect(422, 10, 34, 18);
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
        if (!state || state == 4) hideCursor();
        if (!state) { approval.hidden = YES; [panel orderOut:nil]; return; }
        if (!panel) build();
        atomic_store(&number, (uint32_t)panel.windowNumber);
        message.stringValue = label ?: @"";
        approval.hidden = state != 5;
        message.frame = NSMakeRect(32, 10, state == 5 ? 244 : 322, 18);
        dot.layer.backgroundColor = (state == 4 || state == 5 ? NSColor.systemOrangeColor :
            state == 3 ? NSColor.systemBlueColor : NSColor.systemGreenColor).CGColor;
        positionCapsule();
        [panel orderFrontRegardless];
    });
}
