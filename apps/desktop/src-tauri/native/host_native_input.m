#import "host_native_private.h"
#import <Carbon/Carbon.h>
#import <stdatomic.h>
#define PIOS_SYNTHETIC_EVENT_TAG INT64_C(0x50494F5353594E54)
extern void pios_host_tap_stop(int source, uint64_t ticket);
extern int pios_host_action_check(uint64_t operation);
extern bool pios_host_multiline_allowed(const char *role, bool settable, const char *bundle, bool approved);

static id ax(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    if (element) AXUIElementCopyAttributeValue(element, key, &value);
    return CFBridgingRelease(value);
}
static AXUIElementRef focused(pid_t pid) CF_RETURNS_RETAINED;
static AXUIElementRef focused(pid_t pid) {
    if (!AXIsProcessTrusted() || pid <= 0) return NULL;
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(app, 0.035f);
    id value = ax(app, kAXFocusedUIElementAttribute);
    CFRelease(app);
    if (!value || CFGetTypeID((__bridge CFTypeRef)value) != AXUIElementGetTypeID()) return NULL;
    AXUIElementRef element = (__bridge AXUIElementRef)value;
    AXUIElementSetMessagingTimeout(element, 0.035f);
    return (AXUIElementRef)CFRetain(element);
}
static atomic_uint_fast64_t desiredTap, readyTap, lastPhysical;
static CFMachPortRef tap;
static CFRunLoopSourceRef tapSource;
static CGPoint lastMotion;
static bool hasMotion, inEventCallback;

// Under Rust STATE this function must stay an atomic store, never AppKit or dispatch.
void pios_host_tap_publish(uint64_t ticket) { atomic_store(&desiredTap, ticket); }
static bool tapReady(uint64_t ticket) {
    return (ticket & 1) && atomic_load(&readyTap) == ticket && atomic_load(&desiredTap) == ticket;
}
int64_t pios_host_idle(void) {
    uint64_t ticket = atomic_load(&desiredTap);
    uint64_t last = atomic_load(&lastPhysical), now = pios_host_uptime_ms();
    return tapReady(ticket) ? (int64_t)(now - MIN(now, last)) : -1;
}

static const CGEventMask monitoredEvents = CGEventMaskBit(kCGEventLeftMouseDown) |
    CGEventMaskBit(kCGEventRightMouseDown) | CGEventMaskBit(kCGEventOtherMouseDown) | CGEventMaskBit(kCGEventMouseMoved) |
    CGEventMaskBit(kCGEventLeftMouseDragged) | CGEventMaskBit(kCGEventRightMouseDragged) | CGEventMaskBit(kCGEventOtherMouseDragged) |
    CGEventMaskBit(kCGEventScrollWheel) | CGEventMaskBit(kCGEventKeyDown);
static int inputDecision(CGEventType type, int64_t tag, int64_t key, double distance) {
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) return 3;
    if (type >= 64 || !(monitoredEvents & CGEventMaskBit(type)) || tag == PIOS_SYNTHETIC_EVENT_TAG) return -1;
    if (type == kCGEventKeyDown) return key == kVK_Escape ? 1 : 0;
    if (type == kCGEventMouseMoved && distance <= 12.0) return -1;
    return 0;
}
static CGEventRef inputEvent(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *context) {
    (void)proxy;
    uint64_t ticket = (uint64_t)(uintptr_t)context;
    if (!tapReady(ticket)) return event;
    int64_t tag = event ? CGEventGetIntegerValueField(event, kCGEventSourceUserData) : 0;
    int64_t key = type == kCGEventKeyDown && event ? CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode) : -1;
    bool pointer = event && type < 64 && type != kCGEventKeyDown && (monitoredEvents & CGEventMaskBit(type));
    CGPoint now = pointer ? CGEventGetLocation(event) : CGPointZero;
    int stop = inputDecision(type, tag, key, hasMotion ? hypot(now.x - lastMotion.x, now.y - lastMotion.y) : INFINITY);
    if (pointer && (stop == 0 || tag == PIOS_SYNTHETIC_EVENT_TAG)) { lastMotion = now; hasMotion = true; }
    if (stop == 3) atomic_store(&readyTap, 0);
    else if (stop >= 0 && event) atomic_store(&lastPhysical, pios_host_uptime_ms());
    else return event;
    inEventCallback = true;
    pios_host_tap_stop(stop, ticket);
    inEventCallback = false;
    pios_overlay_cursor_hide();
    return event;
}
static void removeTap(void) {
    atomic_store(&readyTap, 0);
    if (tapSource) { CFRunLoopRemoveSource(CFRunLoopGetMain(), tapSource, kCFRunLoopCommonModes); CFRelease(tapSource); tapSource = NULL; }
    if (tap) { CFMachPortInvalidate(tap); CFRelease(tap); tap = NULL; }
}
static bool createTap(CGEventTapOptions options, uint64_t ticket) {
    tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, options, monitoredEvents, inputEvent, (void *)(uintptr_t)ticket);
    if (!tap) return false;
    tapSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0);
    if (tapSource) {
        CFRunLoopAddSource(CFRunLoopGetMain(), tapSource, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
        if (CGEventTapIsEnabled(tap)) return true;
    }
    removeTap();
    return false;
}

bool pios_host_tap(uint64_t ticket, int64_t seedIdle, uint64_t waitMs) {
    if (atomic_load(&desiredTap) != ticket) return false;
    if (!(ticket & 1)) {
        dispatch_block_t remove = ^{ if (atomic_load(&desiredTap) == ticket) removeTap(); };
        if (NSThread.isMainThread && !inEventCallback) remove();
        else dispatch_async(dispatch_get_main_queue(), remove);
        return false;
    }
    if (tapReady(ticket)) return true;
    if (waitMs == 0) return false;
    uint64_t wait = MIN(waitMs, 300), deadline = pios_host_uptime_ms() + wait;
    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)wait * NSEC_PER_MSEC);
    dispatch_block_t install = ^{
        if (atomic_load(&desiredTap) != ticket || pios_host_uptime_ms() >= deadline || tapReady(ticket)) return;
        removeTap();
        if (NSApp == nil) return;
        if (!createTap(kCGEventTapOptionDefault, ticket) && !createTap(kCGEventTapOptionListenOnly, ticket)) return;
        uint64_t now = pios_host_uptime_ms();
        if (now >= deadline || atomic_load(&desiredTap) != ticket) { removeTap(); return; }
        CGEventRef pointer = CGEventCreate(NULL);
        hasMotion = pointer != NULL;
        if (pointer) { lastMotion = CGEventGetLocation(pointer); CFRelease(pointer); }
        atomic_store(&lastPhysical, seedIdle < 0 ? now : now - MIN(now, (uint64_t)seedIdle));
        atomic_store(&readyTap, ticket);
    };
    if (NSThread.isMainThread) install();
    else {
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        dispatch_async(dispatch_get_main_queue(), ^{ install(); dispatch_semaphore_signal(ready); });
        if (dispatch_semaphore_wait(ready, timeout)) return false;
    }
    return tapReady(ticket);
}
static NSString *liveCheck(uint64_t op, pid_t pid) {
    NSString *guard = pios_host_system_guard();
    if (guard) return guard;
    int status = pios_host_action_check(op);
    if (status) return status == 2 ? @"emergency_stopped" : status == 3 ? @"human_takeover" : @"lease_expired";
    if (pios_host_idle() < 0) return @"human_input_monitor_unavailable";
    if (!AXIsProcessTrusted()) return @"accessibility_permission_missing";
    if (@available(macOS 10.15, *)) {
        if (!CGPreflightPostEventAccess()) return @"accessibility_permission_missing";
        if (!CGPreflightScreenCaptureAccess()) return @"screen_recording_permission_missing";
    }
    return pid > 0 && NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != pid ? @"focus_changed" : nil;
}

typedef NSRunningApplication *(*WindowOwnerLookup)(pid_t);
static NSRunningApplication *windowOwner(pid_t pid) {
    return [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
}
static NSString *pointWindowGuard(NSArray<NSDictionary *> *list, CGPoint p, NSDictionary *action,
    pid_t pid, uint32_t expectedWindow, WindowOwnerLookup findOwner) {
    (void)expectedWindow; // Only an explicit window pin restricts same-process siblings.
    if (!list) return @"witness_unavailable";
    for (NSDictionary *window in list) {
        if (pios_host_window_may_be_dialog(window, findOwner)) {
            CGRect bounds = pios_host_window_rect(window);
            if (CGRectIsNull(bounds) || CGRectContainsPoint(bounds, p)) return @"system_dialog_active";
        }
        uint32_t idValue = [window[(id)kCGWindowNumber] unsignedIntValue];
        NSNumber *visible = pios_host_visible_normal(window);
        if (!visible) return @"witness_unavailable";
        if (!visible.boolValue) continue;
        CGRect rect = pios_host_window_rect(window);
        if (CGRectIsNull(rect)) return @"witness_unavailable";
        if (!CGRectContainsPoint(rect, p)) continue;
        pid_t ownerPID = [window[(id)kCGWindowOwnerPID] intValue];
        NSRunningApplication *owner = findOwner(ownerPID);
        NSString *ownerName = pios_host_safe_string(window[(id)kCGWindowOwnerName]);
        if (!idValue || !ownerName.length || !owner.bundleIdentifier.length) return @"witness_unavailable";
        if (pios_host_is_sensitive(ownerName, pios_host_safe_string(window[(id)kCGWindowName])) ||
            pios_host_is_sensitive(owner.bundleIdentifier, owner.localizedName ?: @"")) return @"blocked_target_window";
        id expectedId = action[@"expectedWindowId"], expectedBundle = action[@"expectedAppBundleId"];
        if (ownerPID != pid ||
            (expectedId && expectedId != NSNull.null && [expectedId unsignedIntValue] != idValue) ||
            (expectedBundle && expectedBundle != NSNull.null && ![owner.bundleIdentifier isEqual:expectedBundle])) return @"focus_changed";
        return nil;
    }
    return @"target_window_unavailable";
}
static NSString *pointGuard(CGPoint p, NSDictionary *action, pid_t pid, uint32_t window) {
    NSString *guard = pointWindowGuard(pios_host_windows(), p, action, pid, window, windowOwner);
    if (guard) return guard;
    AXUIElementRef system = AXUIElementCreateSystemWide(), target = NULL;
    if (!system) return nil;
    AXUIElementSetMessagingTimeout(system, .10f);
    AXError status = AXUIElementCopyElementAtPosition(system, (float)p.x, (float)p.y, &target);
    CFRelease(system);
    int safety = 2;
    if (status == kAXErrorSuccess && target) {
        AXUIElementSetMessagingTimeout(target, .10f);
        safety = pios_host_element_safety(target);
    }
    if (target) CFRelease(target);
    if (safety == 1) return @"secure_input_active";
    return pointWindowGuard(pios_host_windows(), p, action, pid, window, windowOwner);
}

// Linked by the Rust tests and an offline native fixture; no OS state or event delivery.
@interface PIOSWindowOwnerFixture : NSObject
@property(nonatomic, readonly) NSString *bundleIdentifier;
@property(nonatomic, readonly) NSString *localizedName;
@end
@implementation PIOSWindowOwnerFixture
- (NSString *)bundleIdentifier { return @"com.apple.finder"; }
- (NSString *)localizedName { return @"Finder"; }
@end
static NSRunningApplication *fixtureOwner(pid_t pid) {
    return pid == 4242 ? (NSRunningApplication *)[PIOSWindowOwnerFixture new] : nil;
}
bool pios_host_input_fixture(void) {
    @autoreleasepool {
        if (inputDecision(kCGEventKeyDown, 0, kVK_ANSI_A, 0) != 0 ||
            inputDecision(kCGEventKeyDown, 0, kVK_Escape, 0) != 1 ||
            inputDecision(kCGEventKeyDown, PIOS_SYNTHETIC_EVENT_TAG, kVK_Escape, 0) != -1 ||
            inputDecision(kCGEventKeyUp, 0, kVK_Escape, 0) != -1 ||
            inputDecision(kCGEventTapDisabledByTimeout, 0, 0, 0) != 3 ||
            inputDecision(kCGEventMouseMoved, 0, 0, 12) != -1 ||
            inputDecision(kCGEventMouseMoved, 0, 0, 13) != 0 ||
            inputDecision(kCGEventLeftMouseDragged, 0, 0, 0) != 0 ||
            inputDecision(kCGEventScrollWheel, 0, 0, 0) != 0) return false;
        NSDictionary *bounds = CFBridgingRelease(CGRectCreateDictionaryRepresentation(CGRectMake(0, 0, 100, 100)));
        NSDictionary *finder = @{(id)kCGWindowLayer: @0, (id)kCGWindowAlpha: @1, (id)kCGWindowIsOnscreen: @YES,
            (id)kCGWindowBounds: bounds, (id)kCGWindowOwnerName: @"Finder", (id)kCGWindowOwnerPID: @4242,
            (id)kCGWindowNumber: @77};
        NSMutableDictionary *statusBar = [finder mutableCopy]; statusBar[(id)kCGWindowLayer] = @25;
        NSMutableDictionary *hidden = [finder mutableCopy]; hidden[(id)kCGWindowIsOnscreen] = @NO;
        NSMutableDictionary *sensitive = [finder mutableCopy]; sensitive[(id)kCGWindowName] = @"Keychain Access";
        NSDictionary *action = @{@"expectedWindowId": @77, @"expectedAppBundleId": @"com.apple.finder"};
        CGPoint p = CGPointMake(10, 10);
        for (NSString *owner in @[@"com.apple.UserNotificationCenter", @"com.apple.CoreServicesUIAgent",
            @"com.apple.coreservices.uiagent", @"UserNotificationCenter", @"CoreServicesUIAgent"]) {
            NSMutableDictionary *dialog = [finder mutableCopy];
            dialog[(id)kCGWindowLayer] = @8;
            dialog[(id)kCGWindowOwnerName] = owner;
            dialog[(id)kCGWindowOwnerPID] = @4243;
            if (!pios_host_dialog_in_front(@[dialog, finder], 4242, fixtureOwner) ||
                pios_host_dialog_in_front(@[finder, dialog], 4242, fixtureOwner) ||
                ![pointWindowGuard(@[dialog, finder], p, action, 4242, 77, fixtureOwner) isEqual:@"system_dialog_active"]) return false;
            dialog[(id)kCGWindowIsOnscreen] = @NO;
            if (pios_host_dialog_in_front(@[dialog, finder], 4242, fixtureOwner) ||
                pointWindowGuard(@[dialog, finder], p, action, 4242, 77, fixtureOwner) != nil) return false;
        }
        return [pointWindowGuard(@[statusBar, hidden], p, action, 4242, 77, fixtureOwner) isEqual:@"target_window_unavailable"] &&
            pointWindowGuard(@[statusBar, hidden, finder], p, action, 4242, 77, fixtureOwner) == nil &&
            pointWindowGuard(@[finder], p, @{}, 4242, 78, fixtureOwner) == nil &&
            pointWindowGuard(@[finder], p, @{@"expectedWindowId": NSNull.null}, 4242, 78, fixtureOwner) == nil &&
            pointWindowGuard(@[finder], p, action, 4242, 78, fixtureOwner) == nil &&
            [pointWindowGuard(@[finder], p, @{@"expectedWindowId": @78}, 4242, 77, fixtureOwner) isEqual:@"focus_changed"] &&
            [pointWindowGuard(@[finder], p, @{}, 4243, 77, fixtureOwner) isEqual:@"focus_changed"] &&
            [pointWindowGuard(@[finder], p, @{@"expectedAppBundleId": @"example.other"}, 4242, 77, fixtureOwner) isEqual:@"focus_changed"] &&
            [pointWindowGuard(@[sensitive, finder], p, action, 4242, 77, fixtureOwner) isEqual:@"blocked_target_window"];
    }
}
static bool post(CGEventRef event) {
    if (!event) return false;
    CGEventSetIntegerValueField(event, kCGEventSourceUserData, PIOS_SYNTHETIC_EVENT_TAG);
    CGEventPost(kCGHIDEventTap, event);
    return true;
}
static bool pair(CGEventRef down, CGEventRef up) {
    bool okay = down && up && post(down) && post(up);
    if (down) CFRelease(down);
    if (up) CFRelease(up);
    return okay;
}
static NSDictionary *insertText(NSString *text, pid_t pid, uint64_t op, bool approved) {
    NSString *blocked = liveCheck(op, pid);
    if (blocked) return pios_host_failure(blocked);
    AXUIElementRef element = focused(pid);
    bool multiline = [text containsString:@"\n"];
    int safety = element ? pios_host_element_safety(element) : 2;
    if (safety == 1 || (multiline && safety != 0)) {
        if (element) CFRelease(element);
        return pios_host_failure(safety == 1 ? @"secure_input_active" : @"multiline_insert_unsupported");
    }
    if (multiline) {
        NSString *bundle = NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier ?: @"";
        NSString *role = pios_host_safe_string(ax(element, kAXRoleAttribute));
        Boolean settable = false;
        AXError status = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute, &settable);
        if (!pios_host_multiline_allowed(role.UTF8String, status == kAXErrorSuccess && settable, bundle.UTF8String, approved)) {
            CFRelease(element); return pios_host_failure(@"multiline_insert_unsupported");
        }
        AXUIElementRef current = focused(pid);
        int currentSafety = current ? pios_host_element_safety(current) : 2;
        if (currentSafety == 1) blocked = @"secure_input_active";
        else if (!current || !CFEqual(current, element)) blocked = @"focus_changed";
        else if (currentSafety != 0) blocked = @"multiline_insert_unsupported";
        else blocked = liveCheck(op, pid);
        if (current) CFRelease(current);
        status = blocked ? kAXErrorFailure : AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute, (__bridge CFStringRef)text);
        CFRelease(element);
        if (blocked) return pios_host_failure(blocked);
        if (status != kAXErrorSuccess) return pios_host_failure(@"multiline_insert_failed");
        return @{@"ok": @YES, @"confirmed": @YES, @"insertMethod": @"ax_selected_text"};
    }
    for (NSUInteger i = 0; i < text.length;) {
        AXUIElementRef current = focused(pid);
        if (current && pios_host_element_safety(current) == 1) blocked = @"secure_input_active";
        else blocked = liveCheck(op, pid);
        if (current) CFRelease(current);
        if (blocked) { if (element) CFRelease(element); return pios_host_failure(blocked); }
        NSUInteger len = MIN(16, text.length - i);
        if (i + len < text.length && CFStringIsSurrogateHighCharacter([text characterAtIndex:i + len - 1])) len--;
        UniChar units[16];
        [text getCharacters:units range:NSMakeRange(i, len)];
        CGEventRef down = CGEventCreateKeyboardEvent(NULL, 0, true), up = CGEventCreateKeyboardEvent(NULL, 0, false);
        if (down && up) {
            CGEventSetFlags(down, 0); CGEventSetFlags(up, 0);
            CGEventKeyboardSetUnicodeString(down, len, units);
            CGEventKeyboardSetUnicodeString(up, len, units);
        }
        if (!pair(down, up)) { if (element) CFRelease(element); return pios_host_failure(@"input_dispatch_failed"); }
        i += len;
    }
    if (element) CFRelease(element);
    return @{@"ok": @YES, @"confirmed": @YES, @"insertMethod": @"cgevent_unicode"};
}

static NSDictionary *hotkey(NSArray<NSString *> *keys, pid_t pid, uint64_t op) {
    NSDictionary *codes = @{@"a": @0, @"s": @1, @"d": @2, @"f": @3, @"h": @4, @"g": @5, @"z": @6, @"x": @7, @"c": @8, @"v": @9,
        @"b": @11, @"q": @12, @"w": @13, @"e": @14, @"r": @15, @"y": @16, @"t": @17, @"1": @18, @"2": @19, @"3": @20,
        @"4": @21, @"6": @22, @"5": @23, @"9": @25, @"7": @26, @"8": @28, @"0": @29, @"o": @31, @"u": @32, @"i": @34,
        @"p": @35, @"l": @37, @"j": @38, @"k": @40, @"n": @45, @"m": @46, @"return": @36, @"enter": @36, @"tab": @48,
        @"space": @49, @"delete": @51, @"backspace": @51, @"escape": @53, @"esc": @53, @"home": @115, @"pageup": @116,
        @"forwarddelete": @117, @"end": @119, @"pagedown": @121, @"left": @123, @"right": @124, @"down": @125, @"up": @126,
        @"f1": @122, @"f2": @120, @"f3": @99, @"f4": @118, @"f5": @96, @"f6": @97, @"f7": @98, @"f8": @100,
        @"f9": @101, @"f10": @109, @"f11": @103, @"f12": @111};
    NSNumber *key = codes[keys.lastObject];
    if (!key) return pios_host_failure(@"unsupported_hotkey");
    NSDictionary *flags = @{@"cmd": @(kCGEventFlagMaskCommand), @"ctrl": @(kCGEventFlagMaskControl),
        @"opt": @(kCGEventFlagMaskAlternate), @"shift": @(kCGEventFlagMaskShift)};
    CGEventFlags modifiers = 0;
    for (NSUInteger i = 0; i + 1 < keys.count; i++) modifiers |= [flags[keys[i]] unsignedLongLongValue];
    AXUIElementRef element = focused(pid);
    bool secure = element && pios_host_element_safety(element) == 1;
    if (element) CFRelease(element);
    NSString *guard = secure ? @"secure_input_active" : liveCheck(op, pid);
    if (guard) return pios_host_failure(guard);
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, key.unsignedShortValue, true);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, key.unsignedShortValue, false);
    if (down && up) { CGEventSetFlags(down, modifiers); CGEventSetFlags(up, modifiers); }
    return pair(down, up) ? @{@"ok": @YES, @"confirmed": @YES} : pios_host_failure(@"input_dispatch_failed");
}
static NSDictionary *pointer(NSDictionary *a, NSString *kind, pid_t pid, uint32_t window, uint64_t op) {
    CGPoint p = CGPointMake([a[@"x"] doubleValue], [a[@"y"] doubleValue]);
    bool drag = [kind isEqualToString:@"drag"];
    CGPoint to = drag ? CGPointMake([a[@"toX"] doubleValue], [a[@"toY"] doubleValue]) : p;
    NSString *blocked = (drag ? pointGuard(to, a, pid, window) : nil) ?: pointGuard(p, a, pid, window) ?: liveCheck(op, pid);
    if (blocked) return pios_host_failure(blocked);
    if ([kind isEqualToString:@"scroll"]) {
        int32_t dy = a[@"deltaY"] == NSNull.null ? 0 : [a[@"deltaY"] intValue];
        int32_t dx = a[@"deltaX"] == NSNull.null ? 0 : [a[@"deltaX"] intValue];
        CGEventRef scroll = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, dy, dx);
        if (!scroll) return pios_host_failure(@"input_dispatch_failed");
        CGEventSetLocation(scroll, p);
        pios_overlay_cursor(p.x, p.y, false);
        post(scroll); CFRelease(scroll);
    } else if (drag) {
        CGPoint previous = p;
        CGEventRef down = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDown, p, kCGMouseButtonLeft);
        CGEventRef up = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseUp, p, kCGMouseButtonLeft);
        if (!down || !up) { if (down) CFRelease(down); if (up) CFRelease(up); return pios_host_failure(@"input_dispatch_failed"); }
        pios_overlay_cursor(p.x, p.y, true);
        post(down); CFRelease(down);
        for (unsigned i = 1; i <= 12; i++) {
            CGPoint next = CGPointMake(p.x + (to.x - p.x) * i / 12.0, p.y + (to.y - p.y) * i / 12.0);
            blocked = pointGuard(next, a, pid, window) ?: liveCheck(op, pid);
            if (blocked) break;
            CGEventRef move = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDragged, next, kCGMouseButtonLeft);
            if (!move) { blocked = @"input_dispatch_failed"; break; }
            post(move); CFRelease(move); previous = next;
        }
        CGEventSetLocation(up, previous);
        if (!blocked) pios_overlay_cursor(to.x, to.y, false);
        post(up); CFRelease(up);
        if (blocked) return pios_host_failure(blocked);
    } else {
        bool right = [kind isEqualToString:@"right_click"];
        bool twice = [kind isEqualToString:@"double_click"];
        CGMouseButton button = right ? kCGMouseButtonRight : kCGMouseButtonLeft;
        for (int64_t i = 1; i <= (twice ? 2 : 1); i++) {
            blocked = i == 1 ? nil : (pointGuard(p, a, pid, window) ?: liveCheck(op, pid));
            if (blocked) return pios_host_failure(blocked);
            CGEventRef down = CGEventCreateMouseEvent(NULL, right ? kCGEventRightMouseDown : kCGEventLeftMouseDown, p, button);
            CGEventRef up = CGEventCreateMouseEvent(NULL, right ? kCGEventRightMouseUp : kCGEventLeftMouseUp, p, button);
            if (down && up) {
                CGEventSetIntegerValueField(down, kCGMouseEventClickState, i);
                CGEventSetIntegerValueField(up, kCGMouseEventClickState, i);
                if (i == 1) pios_overlay_cursor(p.x, p.y, true);
            }
            if (!pair(down, up)) return pios_host_failure(@"input_dispatch_failed");
        }
    }
    return @{@"ok": @YES, @"confirmed": @YES};
}

static bool terminalApp(NSString *bundle, NSString *name) {
    return [@[@"com.apple.terminal", @"com.googlecode.iterm2", @"dev.warp.warp-stable", @"org.alacritty",
        @"net.kovidgoyal.kitty", @"com.mitchellh.ghostty", @"com.github.wez.wezterm", @"co.zeit.hyper",
        @"com.apple.scripteditor2", @"com.apple.automator"] containsObject:bundle.lowercaseString ?: @""] ||
        [@[@"terminal", @"终端", @"終端機", @"iterm", @"iterm2", @"warp", @"alacritty", @"kitty", @"ghostty",
        @"wezterm", @"hyper", @"script editor", @"脚本编辑器", @"automator", @"自动操作"] containsObject:name.lowercaseString ?: @""];
}

static NSRunningApplication *pickRunningApp(NSString *bundleId) {
    NSMutableArray<NSRunningApplication *> *apps = [NSMutableArray array];
    for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleId])
        if (!app.terminated) [apps addObject:app];
    if (apps.count <= 1) return apps.firstObject;
    for (NSDictionary *window in pios_host_windows()) {
        if (!pios_host_visible_normal(window).boolValue) continue;
        for (NSRunningApplication *app in apps)
            if ([window[(id)kCGWindowOwnerPID] isEqual:@(app.processIdentifier)]) return app;
    }
    for (NSRunningApplication *app in apps)
        if (app.activationPolicy == NSApplicationActivationPolicyRegular) return app;
    return apps.firstObject;
}

static bool hasVisibleWindow(pid_t pid) {
    for (NSDictionary *window in pios_host_windows())
        if ([window[(id)kCGWindowOwnerPID] isEqual:@(pid)] && pios_host_visible_normal(window).boolValue) return true;
    return false;
}

static bool isFrontmost(NSRunningApplication *front, NSRunningApplication *app, NSString *bundle) {
    return app && !app.terminated && !app.hidden && front.processIdentifier == app.processIdentifier &&
        [front.bundleIdentifier isEqualToString:bundle];
}

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static bool activateRunningApp(NSRunningApplication *app) {
    [app unhide];
    return [app activateWithOptions:NSApplicationActivateIgnoringOtherApps];
}
#pragma clang diagnostic pop

static NSDictionary *openUrl(NSString *rawUrl, pid_t pid, uint64_t op, uint64_t budget) {
    uint64_t deadline = pios_host_uptime_ms() + budget;
    if (![rawUrl isKindOfClass:NSString.class] || [rawUrl lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 2048 ||
        [rawUrl containsString:@"\\"] || [rawUrl rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound ||
        [rawUrl rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return pios_host_failure(@"invalid_action");
    NSURL *url = [NSURL URLWithString:rawUrl];
    NSString *scheme = url.scheme.lowercaseString;
    if (!([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) || !url.host.length || url.user || url.password)
        return pios_host_failure(@"invalid_action");
    if (pios_host_is_sensitive(url.host, rawUrl) || pios_host_is_sensitive(url.host, rawUrl.stringByRemovingPercentEncoding ?: rawUrl))
        return pios_host_failure(@"blocked_target_window");
    NSString *guard = liveCheck(op, pid);
    if (guard) return pios_host_failure(guard);
    if (pios_host_uptime_ms() >= deadline) return pios_host_failure(@"input_dispatch_failed");
    return [NSWorkspace.sharedWorkspace openURL:url] ? @{@"ok": @YES, @"confirmed": @YES} : pios_host_failure(@"input_dispatch_failed");
}

static NSDictionary *openApp(NSString *name, bool activateOnly, bool approved, pid_t pid, uint64_t op, uint64_t budget) {
    uint64_t deadline = pios_host_uptime_ms() + budget;
    NSDictionary *aliases = @{@"wechat": @"com.tencent.xinWeChat", @"微信": @"com.tencent.xinWeChat",
        @"notes": @"com.apple.Notes", @"备忘录": @"com.apple.Notes", @"備忘錄": @"com.apple.Notes",
        @"finder": @"com.apple.finder", @"访达": @"com.apple.finder", @"訪達": @"com.apple.finder",
        @"chrome": @"com.google.Chrome", @"google chrome": @"com.google.Chrome", @"谷歌": @"com.google.Chrome",
        @"谷歌浏览器": @"com.google.Chrome", @"谷歌瀏覽器": @"com.google.Chrome",
        @"safari": @"com.apple.Safari", @"safari浏览器": @"com.apple.Safari", @"safari 浏览器": @"com.apple.Safari",
        @"calculator": @"com.apple.calculator", @"计算器": @"com.apple.calculator", @"計算機": @"com.apple.calculator",
        @"textedit": @"com.apple.TextEdit", @"文本编辑": @"com.apple.TextEdit", @"pages": @"com.apple.iWork.Pages"};
    NSString *idValue = aliases[name.lowercaseString] ?: name;
    NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
    NSURL *url = [workspace URLForApplicationWithBundleIdentifier:idValue];
    if (!url) {
        for (NSRunningApplication *app in workspace.runningApplications) {
            if (app.localizedName && [app.localizedName caseInsensitiveCompare:name] == NSOrderedSame) { url = app.bundleURL; break; }
        }
    }
    if (!url) {
        for (NSString *folder in @[@"/Applications", @"/System/Applications", [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"]]) {
            NSString *file = [folder stringByAppendingPathComponent:[name stringByAppendingPathExtension:@"app"]];
            if ([NSFileManager.defaultManager fileExistsAtPath:file]) { url = [NSURL fileURLWithPath:file]; break; }
        }
    }
    if (!url) {
        NSFileManager *fm = NSFileManager.defaultManager;
        for (NSString *dir in @[@"/Applications", @"/System/Applications", [NSHomeDirectory() stringByAppendingPathComponent:@"Applications"]]) {
            for (NSString *entry in [fm contentsOfDirectoryAtPath:dir error:nil]) {
                if (pios_host_uptime_ms() >= deadline) return pios_host_failure(@"dispatch_timeout");
                if ([entry.pathExtension caseInsensitiveCompare:@"app"] != NSOrderedSame) continue;
                NSString *file = [dir stringByAppendingPathComponent:entry];
                NSBundle *candidate = [NSBundle bundleWithPath:file];
                if (!candidate.bundleIdentifier.length) continue;
                NSDictionary *localized = candidate.localizedInfoDictionary, *info = candidate.infoDictionary;
                for (id value in @[localized[@"CFBundleDisplayName"] ?: @"", localized[@"CFBundleName"] ?: @"",
                    info[@"CFBundleDisplayName"] ?: @"", info[@"CFBundleName"] ?: @"", [fm displayNameAtPath:file] ?: @""]) {
                    NSString *label = pios_host_safe_string(value);
                    if ([label.pathExtension.lowercaseString isEqualToString:@"app"]) label = label.stringByDeletingPathExtension;
                    if (label.length && [label caseInsensitiveCompare:name] == NSOrderedSame) { url = candidate.bundleURL; break; }
                }
                if (url) break;
            }
            if (url) break;
        }
    }
    NSBundle *bundle = url ? [NSBundle bundleWithURL:url] : nil;
    if (!bundle.bundleIdentifier.length || ![url.pathExtension.lowercaseString isEqualToString:@"app"]) return pios_host_failure(@"app_not_found");
    NSString *label = pios_host_safe_string(bundle.localizedInfoDictionary[@"CFBundleDisplayName"] ?: bundle.infoDictionary[@"CFBundleName"]);
    if (pios_host_is_sensitive(bundle.bundleIdentifier, label) || pios_host_is_sensitive(url.lastPathComponent, name)) return pios_host_failure(@"blocked_target_window");
    NSRunningApplication *running = pickRunningApp(bundle.bundleIdentifier);
    if (activateOnly && !running) return pios_host_failure(@"app_not_running");
    NSRunningApplication *front = workspace.frontmostApplication;
    if (!approved && (terminalApp(bundle.bundleIdentifier, label) || terminalApp(bundle.bundleIdentifier, name) ||
        terminalApp(front.bundleIdentifier, front.localizedName))) return pios_host_failure(@"approval_required");
    const bool direct = running && !isFrontmost(front, running, bundle.bundleIdentifier) &&
        (activateOnly || hasVisibleWindow(running.processIdentifier));
    NSString *guard = liveCheck(op, pid);
    if (guard) return pios_host_failure(guard);
    if (pios_host_uptime_ms() >= deadline || NSThread.isMainThread) return pios_host_failure(@"dispatch_timeout");
    bool dispatched = direct && activateRunningApp(running), opened = false;
    const uint64_t fallbackAt = dispatched ? pios_host_uptime_ms() + 150 : 0;
    uint64_t matchedAt = 0;
    while (pios_host_uptime_ms() < deadline) {
        guard = liveCheck(op, 0);
        if ([guard isEqualToString:@"witness_unavailable"]) {
            [NSThread sleepForTimeInterval:.010];
            continue;
        }
        if (guard) return pios_host_failure(guard);
        front = workspace.frontmostApplication;
        const uint64_t now = pios_host_uptime_ms();
        if (!front || front.processIdentifier <= 0 || !front.bundleIdentifier.length) {
            guard = @"witness_unavailable";
            [NSThread sleepForTimeInterval:.010];
            continue;
        }
        if (!front.terminated && !front.hidden && [front.bundleIdentifier isEqualToString:bundle.bundleIdentifier]) {
            running = front;
            if (activateOnly || hasVisibleWindow(front.processIdentifier) ||
                (matchedAt && now >= MIN(deadline, matchedAt + 1200)))
                return @{@"ok": @YES, @"confirmed": @YES, @"appBundleId": bundle.bundleIdentifier};
            if (opened && !matchedAt) matchedAt = now;
        } else {
            matchedAt = 0;
            if (front && front.processIdentifier > 0 && front.processIdentifier != pid) return pios_host_failure(@"focus_changed");
        }
        if (now >= deadline) break;
        if (!opened && now >= fallbackAt) {
            opened = true;
            if (@available(macOS 10.15, *)) {
                NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
                config.activates = YES; config.addsToRecentItems = NO; config.createsNewApplicationInstance = NO;
                dispatch_semaphore_t done = dispatch_semaphore_create(0);
                __block NSRunningApplication *launched = nil;
                [workspace openApplicationAtURL:url configuration:config completionHandler:^(NSRunningApplication *app, NSError *error) {
                    if (!error) launched = app;
                    dispatch_semaphore_signal(done);
                }];
                const bool activateAfterOpen = !dispatched;
                dispatched = true;
                if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(deadline - now) * NSEC_PER_MSEC)))
                    return pios_host_failure(@"dispatch_unconfirmed");
                if ([launched.bundleIdentifier isEqualToString:bundle.bundleIdentifier]) running = launched;
                if (!running) return pios_host_failure(@"input_dispatch_failed");
                if (activateAfterOpen && !isFrontmost(workspace.frontmostApplication, running, bundle.bundleIdentifier)) {
                    guard = liveCheck(op, 0);
                    if ([guard isEqualToString:@"witness_unavailable"]) { [NSThread sleepForTimeInterval:.010]; continue; }
                    if (guard) return pios_host_failure(guard);
                    if (pios_host_uptime_ms() >= deadline) return pios_host_failure(@"dispatch_unconfirmed");
                    if (workspace.frontmostApplication.processIdentifier == pid) activateRunningApp(running);
                }
                continue;
            }
        }
        if (!dispatched) break;
        [NSThread sleepForTimeInterval:.005];
    }
    if (guard) return pios_host_failure(guard);
    if (matchedAt) {
        guard = liveCheck(op, running.processIdentifier);
        if (guard) return pios_host_failure(guard);
        return @{@"ok": @YES, @"confirmed": @YES, @"appBundleId": bundle.bundleIdentifier};
    }
    return pios_host_failure(dispatched ? @"dispatch_unconfirmed" : @"input_dispatch_failed");
}
NSDictionary *pios_host_input_action(NSDictionary *a, pid_t pid, uint32_t window, uint64_t operation, bool approved, uint64_t budget) {
    NSString *kind = a[@"kind"];
    NSString *guard = liveCheck(operation, pid);
    if (guard) return pios_host_failure(guard);
    if ([kind isEqualToString:@"open_url"]) return openUrl(a[@"url"], pid, operation, budget);
    if ([kind isEqualToString:@"type"]) return insertText(a[@"text"], pid, operation, approved);
    if ([kind isEqualToString:@"hotkey"]) return hotkey(a[@"keys"], pid, operation);
    if ([kind isEqualToString:@"open_app"] || [kind isEqualToString:@"activate_app"])
        return openApp(a[@"appNameOrBundleId"], [kind isEqualToString:@"activate_app"], approved, pid, operation, budget);
    return pointer(a, kind, pid, window, operation);
}
