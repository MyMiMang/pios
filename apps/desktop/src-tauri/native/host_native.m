#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <stdatomic.h>
#define PIOS_SYNTHETIC_EVENT_TAG INT64_C(0x50494F5353594E54)
extern uint32_t pios_overlay_window(void);
extern void pios_host_stop(int source);
extern bool pios_host_sensitive(const char *app, const char *title);
extern int pios_host_action_check(uint64_t operation);
extern int pios_host_capture_exception(bool sensitive, bool overlay, uint32_t owner, bool included);
extern bool pios_host_multiline_allowed(const char *role, bool settable, const char *bundle, bool approved);
static NSDictionary *failure(NSString *code) { return @{@"ok": @NO, @"code": code}; }
static NSString *safeString(id item) { return [item isKindOfClass:NSString.class] ? item : @""; }
static bool sensitive(NSString *app, NSString *title) { return pios_host_sensitive(app.UTF8String, title.UTF8String); }
static uint64_t uptimeMs(void) { return (uint64_t)(NSProcessInfo.processInfo.systemUptime * 1000.0); }
static bool unlocked(void) {
    NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
    id console = session[@"kCGSSessionOnConsoleKey"], lock = session[@"CGSSessionScreenIsLocked"];
    return console == (__bridge id)kCFBooleanTrue && (!lock || lock == (__bridge id)kCFBooleanFalse);
}
static NSString *systemGuard(void) {
    if (!unlocked()) return @"screen_locked";
    if (IsSecureEventInputEnabled()) return @"secure_input_active";
    NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!app || !app.bundleIdentifier.length) return @"witness_unavailable";
    if (sensitive(app.bundleIdentifier, app.localizedName ?: @"")) return @"blocked_target_window";
    return nil;
}

static CGRect windowRect(NSDictionary *window) {
    CGRect rect = CGRectNull;
    id bounds = window[(id)kCGWindowBounds];
    if ([bounds isKindOfClass:NSDictionary.class])
        CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &rect);
    return rect;
}
static NSArray<NSDictionary *> *windows(void) {
    return CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly |
        kCGWindowListExcludeDesktopElements, kCGNullWindowID));
}
static NSDictionary *displays(void) {
    uint32_t count = 0;
    if (CGGetActiveDisplayList(0, NULL, &count) || count == 0 || count > 128) return failure(@"display_unavailable");
    CGDirectDisplayID ids[128];
    uint32_t actual = 0;
    if (CGGetActiveDisplayList(count, ids, &actual) || actual != count) return failure(@"display_unavailable");
    NSMutableArray *result = [NSMutableArray arrayWithCapacity:count];
    for (uint32_t i = 0; i < count; ++i) {
        CGRect r = CGDisplayBounds(ids[i]);
        if (CGRectIsEmpty(r) || CGRectIsInfinite(r)) return failure(@"display_unavailable");
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(ids[i]);
        size_t w = mode ? CGDisplayModeGetPixelWidth(mode) : CGDisplayPixelsWide(ids[i]);
        size_t h = mode ? CGDisplayModeGetPixelHeight(mode) : CGDisplayPixelsHigh(ids[i]);
        if (mode) CGDisplayModeRelease(mode);
        if (!w || !h) return failure(@"display_unavailable");
        [result addObject:@{@"displayId": @(ids[i]), @"index": @(i), @"isPrimary": CGDisplayIsMain(ids[i]) ? @YES : @NO,
            @"logicalBounds": @{@"x": @(r.origin.x), @"y": @(r.origin.y), @"width": @(r.size.width), @"height": @(r.size.height)},
            @"pixelWidth": @(w), @"pixelHeight": @(h), @"scale": @((double)w / r.size.width)}];
    }
    return @{@"ok": @YES, @"displays": result};
}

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
static bool axText(AXUIElementRef el, CFStringRef key, bool req, NSString **out) {
    CFTypeRef v = NULL; AXError e = el ? AXUIElementCopyAttributeValue(el, key, &v) : kAXErrorInvalidUIElement;
    id item = CFBridgingRelease(v); *out = e == kAXErrorSuccess ? safeString(item) : @"";
    return e == kAXErrorSuccess ? (!req || (*out).length > 0) : (!req && (e == kAXErrorAttributeUnsupported || e == kAXErrorNoValue));
}
static int elementSafety(AXUIElementRef el) {
    NSString *r = @"", *sr = @"", *t = @"", *i = @"";
    if (!axText(el, kAXRoleAttribute, true, &r) || !axText(el, kAXSubroleAttribute, false, &sr) ||
        !axText(el, kAXTitleAttribute, false, &t) || !axText(el, kAXIdentifierAttribute, false, &i)) return 2;
    return [r isEqualToString:@"AXSecureTextField"] || [sr isEqualToString:@"AXSecureTextField"] || sensitive(t, i) ? 1 : 0;
}
static NSString *focusGuard(pid_t pid) {
    AXUIElementRef el = focused(pid); if (!el) return @"witness_unavailable";
    int s = elementSafety(el); CFRelease(el); return s == 1 ? @"secure_input_active" : s ? @"witness_unavailable" : nil;
}
static NSDictionary *axSummary(void) {
    NSMutableArray *items = [NSMutableArray array];
    if (!AXIsProcessTrusted()) return @{@"ax": items, @"axTruncated": @YES};
    uint64_t deadline = uptimeMs() + 130;
    pid_t pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    if (pid <= 0) return @{@"ax": items, @"axTruncated": @YES};
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(app, 0.025f);
    id root = ax(app, kAXFocusedWindowAttribute);
    CFRelease(app);
    if (!root) return @{@"ax": items, @"axTruncated": @YES};
    NSMutableArray *queue = [NSMutableArray arrayWithObject:root];
    BOOL truncated = NO;
    for (NSUInteger i = 0; i < queue.count; i++) {
        if (i >= 80 || uptimeMs() >= deadline) { truncated = YES; break; }
        id entry = queue[i];
        if (CFGetTypeID((__bridge CFTypeRef)entry) != AXUIElementGetTypeID()) continue;
        AXUIElementRef el = (__bridge AXUIElementRef)entry;
        AXUIElementSetMessagingTimeout(el, 0.025f);
        if (elementSafety(el) != 0) continue;
        NSString *role = safeString(ax(el, kAXRoleAttribute));
        id position = ax(el, kAXPositionAttribute), size = ax(el, kAXSizeAttribute);
        CGPoint p; CGSize s;
        if (role.length && position && size && CFGetTypeID((__bridge CFTypeRef)position) == AXValueGetTypeID() &&
            CFGetTypeID((__bridge CFTypeRef)size) == AXValueGetTypeID() &&
            AXValueGetValue((__bridge AXValueRef)position, kAXValueCGPointType, &p) &&
            AXValueGetValue((__bridge AXValueRef)size, kAXValueCGSizeType, &s) &&
            isfinite(p.x) && isfinite(p.y) && isfinite(s.width) && isfinite(s.height) && s.width > 0 && s.height > 0) {
            NSString *title = safeString(ax(el, kAXTitleAttribute));
            if (title.length > 120) title = @"";
            if (!sensitive(@"", title)) [items addObject:@{@"role": role, @"title": title,
                @"x": @(p.x), @"y": @(p.y), @"width": @(s.width), @"height": @(s.height)}];
        }
        CFArrayRef children = NULL;
        if (queue.count < 81 && AXUIElementCopyAttributeValues(el, kAXVisibleChildrenAttribute, 0, 81 - queue.count, &children) != kAXErrorSuccess) {
            if (children) CFRelease(children);
            children = NULL;
            AXUIElementCopyAttributeValues(el, kAXChildrenAttribute, 0, 81 - queue.count, &children);
        }
        if (children) [queue addObjectsFromArray:CFBridgingRelease(children)];
    }
    return @{@"ax": items, @"axTruncated": @(truncated)};
}
static NSDictionary *encode(CGImageRef image, uint32_t edge, double quality) {
    if (!image) return failure(@"capture_failed");
    size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image), longest = MAX(w, h);
    if (!w || !h || !edge || longest > 32768) return failure(@"capture_failed");
    if (longest > edge) {
        w = MAX(1, w * edge / longest); h = MAX(1, h * edge / longest);
    }
    CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, 0, color, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(color);
    if (!ctx) return failure(@"capture_failed");
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
    CGImageRef resized = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    if (!resized) return failure(@"capture_failed");
    NSMutableData *jpeg = [NSMutableData data];
    CFStringRef type = CFSTR("public.jpeg");
    if (@available(macOS 11.0, *)) type = (__bridge CFStringRef)UTTypeJPEG.identifier;
    CGImageDestinationRef dst = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)jpeg, type, 1, NULL);
    bool okay = false;
    if (dst) {
        CGImageDestinationAddImage(dst, resized, (__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality: @(quality)});
        okay = CGImageDestinationFinalize(dst);
        CFRelease(dst);
    }
    CGImageRelease(resized);
    if (!okay || jpeg.length > 1450000) return failure(@"capture_failed");
    return @{@"ok": @YES, @"width": @(w), @"height": @(h), @"mimeType": @"image/jpeg",
        @"imageBase64": [jpeg base64EncodedStringWithOptions:0]};
}
static bool fallbackAllowed(CGRect bounds) {
    NSArray *list = windows();
    if (!list || systemGuard()) return false;
    for (NSDictionary *window in list) {
        CGRect rect = windowRect(window);
        if (CGRectIsNull(rect)) return false;
        if (!CGRectIntersectsRect(bounds, rect)) continue;
        if ([window[(id)kCGWindowNumber] unsignedIntValue] == pios_overlay_window()) { if ([window[(id)kCGWindowSharingState] intValue] == kCGWindowSharingNone) continue; return false; }
        pid_t pid = [window[(id)kCGWindowOwnerPID] intValue];
        NSString *app = safeString(window[(id)kCGWindowOwnerName]), *title = safeString(window[(id)kCGWindowName]);
        NSRunningApplication *owner = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        if (!app.length || sensitive(app, title) || sensitive(owner.bundleIdentifier ?: @"", owner.localizedName ?: @"")) return false;
    }
    return true;
}

static NSDictionary *fallback(CGRect bounds, uint32_t edge, double quality, uint64_t deadline) {
    if (!fallbackAllowed(bounds)) return failure(@"capture_blocked_sensitive");
    NSString *pattern = [NSTemporaryDirectory() stringByAppendingPathComponent:@"pios-capture.XXXXXX"];
    char *dir = strdup(pattern.fileSystemRepresentation);
    if (!dir || !mkdtemp(dir)) { free(dir); return failure(@"capture_failed"); }
    NSString *folder = [[NSFileManager defaultManager] stringWithFileSystemRepresentation:dir length:strlen(dir)];
    free(dir);
    NSString *file = [folder stringByAppendingPathComponent:@"frame.png"];
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/sbin/screencapture"];
    task.arguments = @[@"-x", @"-t", @"png", @"-R", [NSString stringWithFormat:@"%.0f,%.0f,%.0f,%.0f",
        bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height], file];
    task.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    NSDictionary *reply = failure(@"capture_failed");
    if (uptimeMs() < deadline && [task launchAndReturnError:NULL]) {
        while (task.running && uptimeMs() < deadline) [NSThread sleepForTimeInterval:.005];
        if (task.running) { kill(task.processIdentifier, SIGKILL); [task waitUntilExit]; }
        else if (task.terminationStatus == 0) {
            if (!fallbackAllowed(bounds)) reply = failure(@"capture_blocked_sensitive");
            else {
                CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:file], NULL);
                CGImageRef image = src ? CGImageSourceCreateImageAtIndex(src, 0, NULL) : NULL;
                if (src) CFRelease(src);
                reply = encode(image, edge, quality);
                if (image) CGImageRelease(image);
            }
        }
    }
    [NSFileManager.defaultManager removeItemAtPath:folder error:NULL];
    return reply;
}

static NSDictionary *sck(CGDirectDisplayID idValue, uint32_t edge, double quality, uint64_t deadline) API_AVAILABLE(macos(14.0));
static NSDictionary *sck(CGDirectDisplayID idValue, uint32_t edge, double quality, uint64_t deadline) {
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    __block SCShareableContent *content;
    [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:YES
        completionHandler:^(SCShareableContent *items, NSError *error) { if (!error) content = items; dispatch_semaphore_signal(ready); }];
    uint64_t now = uptimeMs();
    if (now >= deadline || dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(deadline - now) * NSEC_PER_MSEC)) || !content) return nil;
    SCDisplay *display = nil;
    for (SCDisplay *entry in content.displays) if (entry.displayID == idValue) { display = entry; break; }
    if (!display) return nil;
    NSMutableArray<SCRunningApplication *> *included = [NSMutableArray array];
    NSMutableSet<NSNumber *> *pids = [NSMutableSet set];
    for (SCRunningApplication *app in content.applications) {
        if (app.processID > 0 && app.bundleIdentifier.length && !sensitive(app.bundleIdentifier, app.applicationName ?: @"")) {
            [included addObject:app]; [pids addObject:@(app.processID)];
        }
    }
    NSMutableArray<SCWindow *> *excepted = [NSMutableArray array];
    for (SCWindow *window in content.windows) {
        SCRunningApplication *owner = window.owningApplication;
        pid_t pid = owner.processID;
        bool secret = sensitive(@"", window.title ?: @"");
        int rule = pios_host_capture_exception(secret, window.windowID == pios_overlay_window(),
            pid > 0 ? (uint32_t)pid : 0, [pids containsObject:@(pid)]);
        if (rule < 0) return failure(@"sensitive_window_unowned");
        if (rule > 0) [excepted addObject:window];
    }
    if (!included.count) return failure(@"capture_unavailable");
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display includingApplications:included exceptingWindows:excepted];
    SCStreamConfiguration *config = [SCStreamConfiguration new];
    CGRect bounds = CGDisplayBounds(idValue);
    double ratio = (double)edge / MAX(bounds.size.width, bounds.size.height);
    config.width = MAX(1, (size_t)lround(bounds.size.width * ratio));
    config.height = MAX(1, (size_t)lround(bounds.size.height * ratio));
    config.showsCursor = NO;
    if (@available(macOS 14.2, *)) filter.includeMenuBar = NO;
    NSString *guard = systemGuard();
    if (guard) return failure(guard);
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block id image;
    [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef output, NSError *error) {
        if (!error && output) image = CFBridgingRelease(CGImageRetain(output));
        dispatch_semaphore_signal(done);
    }];
    now = uptimeMs();
    if (now >= deadline || dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(deadline - now) * NSEC_PER_MSEC)) || !image) return nil;
    guard = systemGuard();
    return guard ? failure(guard) : encode((__bridge CGImageRef)image, edge, quality);
}

static NSDictionary *capture(CGDirectDisplayID idValue, uint32_t edge, double quality, uint64_t budget) {
    if (@available(macOS 10.15, *)) { if (!CGPreflightScreenCaptureAccess()) return failure(@"screen_recording_permission_missing"); }
    NSString *blocked = systemGuard();
    if (blocked) return failure(blocked);
    if (!CGDisplayIsActive(idValue)) return failure(@"display_unavailable");
    uint64_t start = uptimeMs();
    NSDictionary *result = nil;
    if (@available(macOS 14.0, *)) result = sck(idValue, edge, quality, start + budget * 2 / 3);
    if (!result) result = fallback(CGDisplayBounds(idValue), edge, quality, start + budget);
    if (![result[@"ok"] boolValue]) return result;
    NSMutableDictionary *reply = [result mutableCopy];
    [reply addEntriesFromDictionary:axSummary()];
    return reply;
}

static atomic_bool tapActive;
static atomic_uint_fast64_t lastPhysical;
static CFMachPortRef tap;
static CFRunLoopSourceRef tapSource;
static CGPoint lastMotion;
static bool hasMotion;

int64_t pios_host_idle(void) {
    if (!atomic_load(&tapActive)) return -1;
    return (int64_t)(uptimeMs() - atomic_load(&lastPhysical));
}

static CGEventRef inputEvent(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *context) {
    (void)proxy; (void)context;
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
        atomic_store(&tapActive, false);
        pios_host_stop(3);
        return event;
    }
    if (!event) return event;
    if (CGEventGetIntegerValueField(event, kCGEventSourceUserData) == PIOS_SYNTHETIC_EVENT_TAG) { if (type == kCGEventMouseMoved || type == kCGEventLeftMouseDown || type == kCGEventLeftMouseUp || type == kCGEventRightMouseDown || type == kCGEventRightMouseUp || type == kCGEventLeftMouseDragged) { lastMotion = CGEventGetLocation(event); hasMotion = true; } return event; }
    if (type == kCGEventMouseMoved) {
        CGPoint now = CGEventGetLocation(event);
        if (hasMotion && hypot(now.x - lastMotion.x, now.y - lastMotion.y) <= 12.0) return event;
        lastMotion = now;
        hasMotion = true;
    }
    atomic_store(&lastPhysical, uptimeMs());
    pios_host_stop(type == kCGEventKeyDown && CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode) == kVK_Escape ? 1 : 0);
    return event;
}

void pios_host_tap(bool enabled, int64_t seedIdle) {
    if (!enabled) atomic_store(&tapActive, false);
    dispatch_async(dispatch_get_main_queue(), ^{
        if (tapSource) { CFRunLoopRemoveSource(CFRunLoopGetMain(), tapSource, kCFRunLoopCommonModes); CFRelease(tapSource); tapSource = NULL; }
        if (tap) { CFMachPortInvalidate(tap); CFRelease(tap); tap = NULL; }
        if (!enabled || NSApp == nil) return;
        const CGEventType types[] = {kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGEventRightMouseDown, kCGEventRightMouseUp,
            kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGEventMouseMoved, kCGEventLeftMouseDragged, kCGEventRightMouseDragged,
            kCGEventOtherMouseDragged, kCGEventScrollWheel, kCGEventKeyDown, kCGEventKeyUp, kCGEventFlagsChanged};
        CGEventMask mask = 0;
        for (size_t i = 0; i < sizeof(types)/sizeof(types[0]); ++i) mask |= CGEventMaskBit(types[i]);
        tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionListenOnly, mask, inputEvent, NULL);
        if (!tap) return;
        tapSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0);
        if (!tapSource) { CFMachPortInvalidate(tap); CFRelease(tap); tap = NULL; return; }
        CGEventRef pointer = CGEventCreate(NULL);
        hasMotion = pointer != NULL;
        if (pointer) { lastMotion = CGEventGetLocation(pointer); CFRelease(pointer); }
        uint64_t now = uptimeMs();
        atomic_store(&lastPhysical, seedIdle < 0 ? now : now - MIN(now, (uint64_t)seedIdle));
        CFRunLoopAddSource(CFRunLoopGetMain(), tapSource, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
        atomic_store(&tapActive, CGEventTapIsEnabled(tap));
    });
}
static NSString *liveCheck(uint64_t op, pid_t pid) {
    NSString *guard = systemGuard();
    if (guard) return guard;
    int status = pios_host_action_check(op);
    if (status) return status == 2 ? @"emergency_stopped" : status == 3 ? @"human_takeover" : @"lease_expired";
    if (!atomic_load(&tapActive)) return @"human_input_monitor_unavailable";
    if (@available(macOS 10.15, *)) { if (!CGPreflightPostEventAccess()) return @"accessibility_permission_missing"; }
    return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != pid ? @"focus_changed" : nil;
}

static NSString *pointGuard(CGPoint p, NSDictionary *action) {
    NSArray *list = windows();
    if (!list) return @"witness_unavailable";
    bool hit = false;
    for (NSDictionary *window in list) {
        uint32_t idValue = [window[(id)kCGWindowNumber] unsignedIntValue];
        if (idValue == pios_overlay_window() || [window[(id)kCGWindowAlpha] doubleValue] <= 0.0) continue;
        CGRect rect = windowRect(window);
        if (CGRectIsNull(rect)) return @"witness_unavailable";
        if (!CGRectContainsPoint(rect, p)) continue;
        NSRunningApplication *owner = [NSRunningApplication runningApplicationWithProcessIdentifier:[window[(id)kCGWindowOwnerPID] intValue]];
        NSString *ownerName = safeString(window[(id)kCGWindowOwnerName]);
        if (!ownerName.length || sensitive(ownerName, safeString(window[(id)kCGWindowName])) ||
            sensitive(owner.bundleIdentifier ?: @"", owner.localizedName ?: @"")) return @"blocked_target_window";
        if ((action[@"expectedWindowId"] != NSNull.null && [action[@"expectedWindowId"] unsignedIntValue] != idValue) ||
            (action[@"expectedAppBundleId"] != NSNull.null && ![owner.bundleIdentifier isEqual:action[@"expectedAppBundleId"]])) return @"focus_changed";
        hit = true;
        break;
    }
    if (!hit) return @"target_window_unavailable";
    AXUIElementRef system = AXUIElementCreateSystemWide(), target = NULL;
    AXUIElementSetMessagingTimeout(system, .04f);
    AXError status = AXUIElementCopyElementAtPosition(system, (float)p.x, (float)p.y, &target);
    CFRelease(system);
    if (status != kAXErrorSuccess || !target) { if (target) CFRelease(target); return @"target_accessibility_unavailable"; }
    AXUIElementSetMessagingTimeout(target, .035f);
    int safety = elementSafety(target); CFRelease(target);
    return safety == 1 ? @"secure_input_active" : safety ? @"target_accessibility_unavailable" : nil;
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
    if (blocked) return failure(blocked);
    AXUIElementRef element = focused(pid);
    bool multiline = [text containsString:@"\n"];
    if (!element) return failure(multiline ? @"multiline_insert_unsupported" : @"witness_unavailable");
    int safety = elementSafety(element);
    if (safety) { CFRelease(element); return failure(safety == 1 ? @"secure_input_active" : @"witness_unavailable"); }
    if (multiline) {
        NSString *bundle = NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier ?: @"";
        NSString *role = safeString(ax(element, kAXRoleAttribute));
        Boolean settable = false;
        AXError status = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute, &settable);
        if (!pios_host_multiline_allowed(role.UTF8String, status == kAXErrorSuccess && settable, bundle.UTF8String, approved)) {
            CFRelease(element); return failure(@"multiline_insert_unsupported");
        }
        AXUIElementRef current = focused(pid);
        blocked = !current || !CFEqual(current, element) ? @"focus_changed" : liveCheck(op, pid);
        if (current) CFRelease(current);
        status = blocked ? kAXErrorFailure : AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute, (__bridge CFStringRef)text);
        CFRelease(element);
        if (blocked) return failure(blocked);
        if (status != kAXErrorSuccess) return failure(@"multiline_insert_failed");
        return @{@"ok": @YES, @"confirmed": @YES, @"insertMethod": @"ax_selected_text"};
    }
    for (NSUInteger i = 0; i < text.length;) {
        AXUIElementRef current = focused(pid);
        blocked = !current || !CFEqual(current, element) ? @"focus_changed" : liveCheck(op, pid);
        if (current) CFRelease(current);
        if (blocked) { CFRelease(element); return failure(blocked); }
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
        if (!pair(down, up)) { CFRelease(element); return failure(@"input_dispatch_failed"); }
        i += len;
    }
    CFRelease(element);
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
    if (!key) return failure(@"unsupported_hotkey");
    NSDictionary *flags = @{@"cmd": @(kCGEventFlagMaskCommand), @"ctrl": @(kCGEventFlagMaskControl),
        @"opt": @(kCGEventFlagMaskAlternate), @"shift": @(kCGEventFlagMaskShift)};
    CGEventFlags modifiers = 0;
    for (NSUInteger i = 0; i + 1 < keys.count; i++) modifiers |= [flags[keys[i]] unsignedLongLongValue];
    NSString *guard = focusGuard(pid) ?: liveCheck(op, pid);
    if (guard) return failure(guard);
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, key.unsignedShortValue, true);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, key.unsignedShortValue, false);
    if (down && up) { CGEventSetFlags(down, modifiers); CGEventSetFlags(up, modifiers); }
    return pair(down, up) ? @{@"ok": @YES, @"confirmed": @YES} : failure(@"input_dispatch_failed");
}
static NSDictionary *pointer(NSDictionary *a, NSString *kind, pid_t pid, uint64_t op) {
    CGPoint p = CGPointMake([a[@"x"] doubleValue], [a[@"y"] doubleValue]);
    bool drag = [kind isEqualToString:@"drag"];
    CGPoint to = drag ? CGPointMake([a[@"toX"] doubleValue], [a[@"toY"] doubleValue]) : p;
    NSString *blocked = pointGuard(p, a) ?: (drag ? pointGuard(to, a) : nil) ?: liveCheck(op, pid);
    if (blocked) return failure(blocked);
    if ([kind isEqualToString:@"scroll"]) {
        int32_t dy = a[@"deltaY"] == NSNull.null ? 0 : [a[@"deltaY"] intValue];
        int32_t dx = a[@"deltaX"] == NSNull.null ? 0 : [a[@"deltaX"] intValue];
        CGEventRef scroll = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, dy, dx);
        if (!scroll) return failure(@"input_dispatch_failed");
        CGEventSetLocation(scroll, p); post(scroll); CFRelease(scroll);
    } else if (drag) {
        CGPoint previous = p;
        CGEventRef down = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDown, p, kCGMouseButtonLeft);
        CGEventRef up = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseUp, p, kCGMouseButtonLeft);
        if (!down || !up) { if (down) CFRelease(down); if (up) CFRelease(up); return failure(@"input_dispatch_failed"); }
        post(down); CFRelease(down);
        for (unsigned i = 1; i <= 12; i++) {
            CGPoint next = CGPointMake(p.x + (to.x - p.x) * i / 12.0, p.y + (to.y - p.y) * i / 12.0);
            blocked = pointGuard(next, a) ?: liveCheck(op, pid);
            if (blocked) break;
            CGEventRef move = CGEventCreateMouseEvent(NULL, kCGEventLeftMouseDragged, next, kCGMouseButtonLeft);
            if (!move) { blocked = @"input_dispatch_failed"; break; }
            post(move); CFRelease(move); previous = next;
        }
        CGEventSetLocation(up, previous); post(up); CFRelease(up);
        if (blocked) return failure(blocked);
    } else {
        bool right = [kind isEqualToString:@"right_click"];
        bool twice = [kind isEqualToString:@"double_click"];
        CGMouseButton button = right ? kCGMouseButtonRight : kCGMouseButtonLeft;
        for (int64_t i = 1; i <= (twice ? 2 : 1); i++) {
            blocked = pointGuard(p, a) ?: liveCheck(op, pid);
            if (blocked) return failure(blocked);
            CGEventRef down = CGEventCreateMouseEvent(NULL, right ? kCGEventRightMouseDown : kCGEventLeftMouseDown, p, button);
            CGEventRef up = CGEventCreateMouseEvent(NULL, right ? kCGEventRightMouseUp : kCGEventLeftMouseUp, p, button);
            if (down && up) {
                CGEventSetIntegerValueField(down, kCGMouseEventClickState, i);
                CGEventSetIntegerValueField(up, kCGMouseEventClickState, i);
            }
            if (!pair(down, up)) return failure(@"input_dispatch_failed");
        }
    }
    return @{@"ok": @YES, @"confirmed": @YES};
}

static NSDictionary *openApp(NSString *name, bool activateOnly, pid_t pid, uint64_t op, uint64_t budget) {
    NSDictionary *aliases = @{@"wechat": @"com.tencent.xinWeChat", @"微信": @"com.tencent.xinWeChat",
        @"notes": @"com.apple.Notes", @"备忘录": @"com.apple.Notes", @"備忘錄": @"com.apple.Notes",
        @"finder": @"com.apple.finder", @"访达": @"com.apple.finder", @"訪達": @"com.apple.finder",
        @"chrome": @"com.google.Chrome", @"google chrome": @"com.google.Chrome", @"谷歌浏览器": @"com.google.Chrome",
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
    NSBundle *bundle = url ? [NSBundle bundleWithURL:url] : nil;
    if (!bundle.bundleIdentifier.length || ![url.pathExtension.lowercaseString isEqualToString:@"app"]) return failure(@"app_not_found");
    NSString *label = safeString(bundle.localizedInfoDictionary[@"CFBundleDisplayName"] ?: bundle.infoDictionary[@"CFBundleName"]);
    if (sensitive(bundle.bundleIdentifier, label) || sensitive(url.lastPathComponent, name)) return failure(@"blocked_target_window");
    NSRunningApplication *running = [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle.bundleIdentifier].firstObject;
    if (activateOnly && !running) return failure(@"app_not_running");
    NSString *guard = focusGuard(pid) ?: liveCheck(op, pid);
    if (guard) return failure(guard);
    if (!running) {
        if (@available(macOS 10.15, *)) {
            NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
            config.activates = NO; config.addsToRecentItems = NO; config.createsNewApplicationInstance = NO;
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            __block NSRunningApplication *launched = nil;
            [workspace openApplicationAtURL:url configuration:config completionHandler:^(NSRunningApplication *app, NSError *error) {
                if (app && !error) launched = app;
                dispatch_semaphore_signal(done);
            }];
            if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)budget * NSEC_PER_MSEC))) return failure(@"dispatch_unconfirmed");
            running = launched;
        }
    }
    if (!running) return failure(@"input_dispatch_failed");
    if ((guard = focusGuard(pid) ?: liveCheck(op, pid))) return failure(guard);
    return [running activateWithOptions:0] ? @{@"ok": @YES, @"confirmed": @YES, @"appBundleId": bundle.bundleIdentifier} : failure(@"input_dispatch_failed");
}
static NSDictionary *action(NSDictionary *a, pid_t pid, uint64_t operation, bool approved, uint64_t budget) {
    NSString *kind = a[@"kind"];
    NSString *guard = liveCheck(operation, pid);
    if (guard) return failure(guard);
    if ([kind isEqualToString:@"type"]) return insertText(a[@"text"], pid, operation, approved);
    if ([kind isEqualToString:@"hotkey"]) return hotkey(a[@"keys"], pid, operation);
    if ([kind isEqualToString:@"open_app"] || [kind isEqualToString:@"activate_app"])
        return openApp(a[@"appNameOrBundleId"], [kind isEqualToString:@"activate_app"], pid, operation, budget);
    return pointer(a, kind, pid, operation);
}
static NSDictionary *sampleJPEG(void) {
    CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, 2880, 1800, 8, 0, color, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(color);
    if (!ctx) return failure(@"capture_failed");
    CGContextSetRGBFillColor(ctx, 0.23, 0.54, 0.81, 1.0);
    CGContextFillRect(ctx, CGRectMake(0, 0, 2880, 1800));
    CGImageRef image = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    NSDictionary *result = encode(image, 1280, .75);
    if (image) CGImageRelease(image);
    return result;
}
char *pios_host_call(int command, const uint8_t *json, size_t len, uint64_t budget) {
    @autoreleasepool {
        NSDictionary *request = nil;
        if (len) request = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:json length:len] options:0 error:NULL];
        NSDictionary *response;
        switch (command) {
            case 0: response = displays(); break;
            case 1: response = capture([request[@"displayId"] unsignedIntValue], [request[@"maxEdge"] unsignedIntValue], [request[@"quality"] doubleValue], budget); break;
            case 2: response = action(request[@"action"], [request[@"pid"] intValue], [request[@"operation"] unsignedLongLongValue], [request[@"approved"] boolValue], budget); break;
            case 3: response = sampleJPEG(); break; // No bridge op; production codec self-test.
            default: response = failure(@"bad_request"); break;
        }
        NSData *data = [NSJSONSerialization dataWithJSONObject:response options:0 error:NULL];
        if (!data) return NULL;
        char *result = malloc(data.length + 1);
        if (!result) return NULL;
        memcpy(result, data.bytes, data.length);
        result[data.length] = 0;
        return result;
    }
}
