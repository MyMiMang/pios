#import "host_native_private.h"
#import <Carbon/Carbon.h>
#import <ImageIO/ImageIO.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
extern uint32_t pios_overlay_window(void);
extern bool pios_host_sensitive(const char *app, const char *title);
extern int pios_host_capture_exception(bool sensitive, bool overlay, uint32_t owner, bool included);
NSDictionary *pios_host_failure(NSString *code) { return @{@"ok": @NO, @"code": code}; }
NSString *pios_host_safe_string(id item) { return [item isKindOfClass:NSString.class] ? item : @""; }
bool pios_host_is_sensitive(NSString *app, NSString *title) { return pios_host_sensitive(app.UTF8String, title.UTF8String); }
uint64_t pios_host_uptime_ms(void) { return (uint64_t)(NSProcessInfo.processInfo.systemUptime * 1000.0); }
CGRect pios_host_window_rect(NSDictionary *window) {
    CGRect rect = CGRectNull;
    id bounds = window[(id)kCGWindowBounds];
    if (![bounds isKindOfClass:NSDictionary.class] ||
        !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &rect) ||
        !isfinite(rect.origin.x) || !isfinite(rect.origin.y) || !isfinite(rect.size.width) ||
        !isfinite(rect.size.height) || rect.size.width < 0 || rect.size.height < 0) return CGRectNull;
    return rect;
}
static NSNumber *windowVisible(NSDictionary *window) {
    id onscreen = window[(id)kCGWindowIsOnscreen];
    if (onscreen && ![onscreen isKindOfClass:NSNumber.class]) return nil;
    if (onscreen && ![onscreen boolValue]) return @NO;
    id alpha = window[(id)kCGWindowAlpha];
    if (![alpha isKindOfClass:NSNumber.class]) return nil;
    double value = [alpha doubleValue];
    return isfinite(value) && value >= 0.0 && value <= 1.0 ? @(value > 0.0) : nil;
}
NSNumber *pios_host_visible_normal(NSDictionary *window) {
    id layer = window[(id)kCGWindowLayer];
    if (![layer isKindOfClass:NSNumber.class]) return nil;
    return [layer doubleValue] == 0.0 ? windowVisible(window) : @NO;
}
NSArray<NSDictionary *> *pios_host_windows(void) {
    return CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly |
        kCGWindowListExcludeDesktopElements, kCGNullWindowID));
}
NSRunningApplication *pios_host_window_owner(pid_t pid) {
    return [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
}
static bool systemDialogOwner(NSString *identity) {
    if (!identity.length) return false;
    for (NSString *name in @[@"com.apple.UserNotificationCenter", @"UserNotificationCenter",
        @"com.apple.coreservices.uiagent", @"com.apple.CoreServicesUIAgent", @"CoreServicesUIAgent"]) {
        if ([identity caseInsensitiveCompare:name] == NSOrderedSame) return true;
    }
    return false;
}
bool pios_host_window_may_be_dialog(NSDictionary *window, PIOSWindowOwnerLookup findOwner) {
    NSNumber *visible = windowVisible(window);
    if (visible && !visible.boolValue) return false;
    if (systemDialogOwner(pios_host_safe_string(window[(id)kCGWindowOwnerName]))) return true;
    id pid = window[(id)kCGWindowOwnerPID];
    if (![pid isKindOfClass:NSNumber.class] || [pid intValue] <= 0) return false;
    NSRunningApplication *owner = findOwner([pid intValue]);
    return systemDialogOwner(owner.bundleIdentifier) || systemDialogOwner(owner.localizedName);
}
bool pios_host_dialog_in_front(NSArray<NSDictionary *> *list, pid_t pid, PIOSWindowOwnerLookup findOwner) {
    CGRect foreground = CGRectNull;
    NSUInteger limit = list.count, firstNormal = 0;
    // Quartz orders the list front to back. Check windows above the front app's
    // first visible normal window, regardless of layer. Windowless apps have
    // no focus bounds to intersect; use the leading normal window as a z cutoff.
    for (NSUInteger i = 0; i < list.count; ++i) {
        NSDictionary *window = list[i];
        if (!pios_host_visible_normal(window).boolValue) continue;
        if (!firstNormal) firstNormal = i + 1;
        if (pid <= 0 || ![window[(id)kCGWindowOwnerPID] isEqual:@(pid)]) continue;
        foreground = pios_host_window_rect(window);
        limit = i + 1;
        break;
    }
    if (limit == list.count && CGRectIsNull(foreground) && firstNormal) limit = firstNormal;
    for (NSUInteger i = 0; i < limit; ++i) {
        NSDictionary *window = list[i];
        if (!pios_host_window_may_be_dialog(window, findOwner)) continue;
        CGRect rect = pios_host_window_rect(window);
        // Don't dismiss a known visible owner on incomplete geometry. With no
        // confirmed normal foreground window, a visible dialog can itself be it.
        if (CGRectIsNull(rect) || (!CGRectIsEmpty(rect) &&
            (CGRectIsNull(foreground) || CGRectIntersectsRect(foreground, rect)))) return true;
    }
    return false;
}

// Positive pid: ordinary front app; 0: unknown; -1: sensitive; -2: system dialog.
int32_t pios_host_frontmost_pid(CFArrayRef windows) {
    @autoreleasepool {
        NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
        if (systemDialogOwner(app.bundleIdentifier) || systemDialogOwner(app.localizedName) ||
            pios_host_dialog_in_front((__bridge NSArray *)windows, app.processIdentifier, pios_host_window_owner)) return -2;
        if (!app.bundleIdentifier.length) return 0;
        if (pios_host_is_sensitive(app.bundleIdentifier, app.localizedName ?: @"")) return -1;
        pid_t pid = app.processIdentifier;
        return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid ? pid : 0;
    }
}
static bool unlocked(void) {
    NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
    id console = session[@"kCGSSessionOnConsoleKey"], lock = session[@"CGSSessionScreenIsLocked"];
    return console == (__bridge id)kCFBooleanTrue && (!lock || lock == (__bridge id)kCFBooleanFalse);
}
static NSString *systemGuard(NSArray<NSDictionary *> *list) {
    if (!unlocked()) return @"screen_locked";
    if (IsSecureEventInputEnabled()) return @"secure_input_active";
    int32_t pid = pios_host_frontmost_pid((__bridge CFArrayRef)list);
    if (pid == -2) return @"system_dialog_active";
    if (pid == -1) return @"blocked_target_window";
    return !list || pid <= 0 ? @"witness_unavailable" : nil;
}
NSString *pios_host_system_guard(void) { return systemGuard(pios_host_windows()); }

static NSDictionary *displays(void) {
    uint32_t count = 0;
    if (CGGetActiveDisplayList(0, NULL, &count) || count == 0 || count > 128) return pios_host_failure(@"display_unavailable");
    CGDirectDisplayID ids[128];
    uint32_t actual = 0;
    if (CGGetActiveDisplayList(count, ids, &actual) || actual != count) return pios_host_failure(@"display_unavailable");
    NSMutableArray *result = [NSMutableArray arrayWithCapacity:count];
    for (uint32_t i = 0; i < count; ++i) {
        CGRect r = CGDisplayBounds(ids[i]);
        if (CGRectIsEmpty(r) || CGRectIsInfinite(r)) return pios_host_failure(@"display_unavailable");
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(ids[i]);
        size_t w = mode ? CGDisplayModeGetPixelWidth(mode) : CGDisplayPixelsWide(ids[i]);
        size_t h = mode ? CGDisplayModeGetPixelHeight(mode) : CGDisplayPixelsHigh(ids[i]);
        if (mode) CGDisplayModeRelease(mode);
        if (!w || !h) return pios_host_failure(@"display_unavailable");
        [result addObject:@{@"displayId": @(ids[i]), @"index": @(i), @"isPrimary": CGDisplayIsMain(ids[i]) ? @YES : @NO,
            @"logicalBounds": @{@"x": @(r.origin.x), @"y": @(r.origin.y), @"width": @(r.size.width), @"height": @(r.size.height)},
            @"pixelWidth": @(w), @"pixelHeight": @(h), @"scale": @((double)w / r.size.width)}];
    }
    return @{@"ok": @YES, @"displays": result};
}

// Select only a positive intersection. Equal areas retain the first active display.
uint32_t pios_host_largest_intersection(CGRect window, const CGRect *screens, uint32_t count) {
    uint32_t best = UINT32_MAX;
    double area = 0;
    for (uint32_t i = 0; i < count; ++i) {
        CGRect hit = CGRectIntersection(window, screens[i]);
        if (CGRectIsEmpty(hit)) continue;
        double size = hit.size.width * hit.size.height;
        if (size > area) { area = size; best = i; }
    }
    return best;
}

static CGDirectDisplayID displayForWindow(CGWindowID target) {
    if (!target) return 0;
    CGRect window = CGRectNull;
    for (NSDictionary *info in pios_host_windows()) {
        if ([info[(id)kCGWindowNumber] isEqual:@(target)]) { window = pios_host_window_rect(info); break; }
    }
    if (CGRectIsEmpty(window)) return 0;
    CGDirectDisplayID ids[128];
    uint32_t count = 0;
    if (CGGetActiveDisplayList(128, ids, &count) != kCGErrorSuccess) return 0;
    CGRect bounds[128];
    for (uint32_t i = 0; i < count; ++i) bounds[i] = CGDisplayBounds(ids[i]);
    uint32_t index = pios_host_largest_intersection(window, bounds, count);
    return index < count ? ids[index] : 0;
}

static id ax(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    if (element) AXUIElementCopyAttributeValue(element, key, &value);
    return CFBridgingRelease(value);
}
static bool axText(AXUIElementRef el, CFStringRef key, bool req, NSString **out) {
    CFTypeRef v = NULL; AXError e = el ? AXUIElementCopyAttributeValue(el, key, &v) : kAXErrorInvalidUIElement;
    id item = CFBridgingRelease(v); *out = e == kAXErrorSuccess ? pios_host_safe_string(item) : @"";
    return e == kAXErrorSuccess ? (!req || (*out).length > 0) : (!req && (e == kAXErrorAttributeUnsupported || e == kAXErrorNoValue));
}
int pios_host_element_safety(AXUIElementRef el) {
    NSString *r = @"", *sr = @"", *t = @"", *i = @"";
    bool role = axText(el, kAXRoleAttribute, true, &r);
    if ([r isEqualToString:@"AXSecureTextField"]) return 1;
    bool subrole = axText(el, kAXSubroleAttribute, false, &sr);
    if ([sr isEqualToString:@"AXSecureTextField"]) return 1;
    bool title = axText(el, kAXTitleAttribute, false, &t);
    if (pios_host_is_sensitive(t, @"")) return 1;
    bool identifier = axText(el, kAXIdentifierAttribute, false, &i);
    if (pios_host_is_sensitive(@"", i)) return 1;
    return role && subrole && title && identifier ? 0 : 2;
}
static NSDictionary *axSummary(void) {
    NSMutableArray *items = [NSMutableArray array];
    if (!AXIsProcessTrusted()) return @{@"ax": items, @"axTruncated": @YES};
    uint64_t deadline = pios_host_uptime_ms() + 130;
    pid_t pid = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    if (pid <= 0) return @{@"ax": items, @"axTruncated": @YES};
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(app, 0.025f);
    id root = ax(app, kAXFocusedWindowAttribute), focus = ax(app, kAXFocusedUIElementAttribute);
    CFRelease(app);
    if (!root) return @{@"ax": items, @"axTruncated": @YES};
    NSMutableArray *queue = [NSMutableArray arrayWithObject:root];
    if (focus && ![focus isEqual:root]) [queue insertObject:focus atIndex:0];
    BOOL truncated = NO;
    for (NSUInteger i = 0; i < queue.count; i++) {
        if (i >= 80 || pios_host_uptime_ms() >= deadline) { truncated = YES; break; }
        id entry = queue[i];
        if (CFGetTypeID((__bridge CFTypeRef)entry) != AXUIElementGetTypeID()) continue;
        AXUIElementRef el = (__bridge AXUIElementRef)entry;
        AXUIElementSetMessagingTimeout(el, 0.025f);
        if (pios_host_element_safety(el) != 0) continue;
        NSString *role = pios_host_safe_string(ax(el, kAXRoleAttribute));
        id position = ax(el, kAXPositionAttribute), size = ax(el, kAXSizeAttribute);
        CGPoint p; CGSize s;
        if (role.length && position && size && CFGetTypeID((__bridge CFTypeRef)position) == AXValueGetTypeID() &&
            CFGetTypeID((__bridge CFTypeRef)size) == AXValueGetTypeID() &&
            AXValueGetValue((__bridge AXValueRef)position, kAXValueCGPointType, &p) &&
            AXValueGetValue((__bridge AXValueRef)size, kAXValueCGSizeType, &s) &&
            isfinite(p.x) && isfinite(p.y) && isfinite(s.width) && isfinite(s.height) && s.width > 0 && s.height > 0) {
            NSString *title = pios_host_safe_string(ax(el, kAXTitleAttribute));
            if (title.length > 120) title = @"";
            if (!pios_host_is_sensitive(@"", title)) [items addObject:@{@"focused": @([entry isEqual:focus]), @"role": role, @"title": title,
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
    if (!image) return pios_host_failure(@"capture_failed");
    size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image), longest = MAX(w, h);
    if (!w || !h || !edge || longest > 32768) return pios_host_failure(@"capture_failed");
    if (longest > edge) {
        w = MAX(1, w * edge / longest); h = MAX(1, h * edge / longest);
    }
    CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, 0, color, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(color);
    if (!ctx) return pios_host_failure(@"capture_failed");
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
    CGImageRef resized = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    if (!resized) return pios_host_failure(@"capture_failed");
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
    if (!okay || jpeg.length > 1450000) return pios_host_failure(@"capture_failed");
    return @{@"ok": @YES, @"width": @(w), @"height": @(h), @"mimeType": @"image/jpeg",
        @"imageBase64": [jpeg base64EncodedStringWithOptions:0]};
}
static NSString *fallbackBlock(CGRect bounds) {
    NSArray *list = pios_host_windows();
    NSString *guard = systemGuard(list);
    if (guard) return guard;
    NSString *blocked = @"capture_blocked_sensitive";
    for (NSDictionary *window in list) {
        uint32_t overlay = pios_overlay_window();
        if (overlay && [window[(id)kCGWindowNumber] unsignedIntValue] == overlay &&
            [window[(id)kCGWindowSharingState] intValue] != kCGWindowSharingNone) return blocked;
        NSNumber *visible = pios_host_visible_normal(window);
        if (!visible) return blocked;
        if (!visible.boolValue) continue;
        CGRect rect = pios_host_window_rect(window);
        if (CGRectIsNull(rect)) return blocked;
        if (!CGRectIntersectsRect(bounds, rect)) continue;
        pid_t pid = [window[(id)kCGWindowOwnerPID] intValue];
        NSString *app = pios_host_safe_string(window[(id)kCGWindowOwnerName]), *title = pios_host_safe_string(window[(id)kCGWindowName]);
        NSRunningApplication *owner = pios_host_window_owner(pid);
        if (!app.length || pios_host_is_sensitive(app, title) || pios_host_is_sensitive(owner.bundleIdentifier ?: @"", owner.localizedName ?: @"")) return blocked;
    }
    return nil;
}

static NSDictionary *fallback(CGRect bounds, uint32_t edge, double quality, uint64_t deadline) {
    NSString *blocked = fallbackBlock(bounds);
    if (blocked) return pios_host_failure(blocked);
    NSString *pattern = [NSTemporaryDirectory() stringByAppendingPathComponent:@"pios-capture.XXXXXX"];
    char *dir = strdup(pattern.fileSystemRepresentation);
    if (!dir || !mkdtemp(dir)) { free(dir); return pios_host_failure(@"capture_failed"); }
    NSString *folder = [[NSFileManager defaultManager] stringWithFileSystemRepresentation:dir length:strlen(dir)];
    free(dir);
    NSString *file = [folder stringByAppendingPathComponent:@"frame.png"];
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/sbin/screencapture"];
    task.arguments = @[@"-x", @"-t", @"png", @"-R", [NSString stringWithFormat:@"%.0f,%.0f,%.0f,%.0f",
        bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height], file];
    task.standardOutput = NSFileHandle.fileHandleWithNullDevice;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    NSDictionary *reply = pios_host_failure(@"capture_failed");
    if (pios_host_uptime_ms() < deadline && [task launchAndReturnError:NULL]) {
        while (task.running && pios_host_uptime_ms() < deadline) [NSThread sleepForTimeInterval:.005];
        if (task.running) { kill(task.processIdentifier, SIGKILL); [task waitUntilExit]; }
        else if (task.terminationStatus == 0) {
            blocked = fallbackBlock(bounds);
            if (blocked) reply = pios_host_failure(blocked);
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
    uint64_t now = pios_host_uptime_ms();
    if (now >= deadline || dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(deadline - now) * NSEC_PER_MSEC)) || !content) return nil;
    SCDisplay *display = nil;
    for (SCDisplay *entry in content.displays) if (entry.displayID == idValue) { display = entry; break; }
    if (!display) return nil;
    NSMutableArray<SCRunningApplication *> *included = [NSMutableArray array];
    NSMutableSet<NSNumber *> *pids = [NSMutableSet set];
    for (SCRunningApplication *app in content.applications) {
        if (app.processID > 0 && app.bundleIdentifier.length && !pios_host_is_sensitive(app.bundleIdentifier, app.applicationName ?: @"")) {
            [included addObject:app]; [pids addObject:@(app.processID)];
        }
    }
    NSMutableArray<SCWindow *> *excepted = [NSMutableArray array];
    for (SCWindow *window in content.windows) {
        SCRunningApplication *owner = window.owningApplication;
        pid_t pid = owner.processID;
        bool secret = pios_host_is_sensitive(@"", window.title ?: @"");
        int rule = pios_host_capture_exception(secret, window.windowID == pios_overlay_window(),
            pid > 0 ? (uint32_t)pid : 0, [pids containsObject:@(pid)]);
        if (rule < 0) return pios_host_failure(@"sensitive_window_unowned");
        if (rule > 0) [excepted addObject:window];
    }
    if (!included.count) return pios_host_failure(@"capture_unavailable");
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display includingApplications:included exceptingWindows:excepted];
    SCStreamConfiguration *config = [SCStreamConfiguration new];
    CGRect bounds = CGDisplayBounds(idValue);
    double ratio = (double)edge / MAX(bounds.size.width, bounds.size.height);
    config.width = MAX(1, (size_t)lround(bounds.size.width * ratio));
    config.height = MAX(1, (size_t)lround(bounds.size.height * ratio));
    config.showsCursor = NO;
    if (@available(macOS 14.2, *)) filter.includeMenuBar = NO;
    NSString *guard = pios_host_system_guard();
    if (guard) return pios_host_failure(guard);
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block id image;
    [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef output, NSError *error) {
        if (!error && output) image = CFBridgingRelease(CGImageRetain(output));
        dispatch_semaphore_signal(done);
    }];
    now = pios_host_uptime_ms();
    if (now >= deadline || dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(deadline - now) * NSEC_PER_MSEC)) || !image) return nil;
    guard = pios_host_system_guard();
    return guard ? pios_host_failure(guard) : encode((__bridge CGImageRef)image, edge, quality);
}

static NSDictionary *capture(CGDirectDisplayID idValue, uint32_t edge, double quality, uint64_t budget) {
    if (@available(macOS 10.15, *)) { if (!CGPreflightScreenCaptureAccess()) return pios_host_failure(@"screen_recording_permission_missing"); }
    NSString *blocked = pios_host_system_guard();
    if (blocked) return pios_host_failure(blocked);
    if (!CGDisplayIsActive(idValue)) return pios_host_failure(@"display_unavailable");
    uint64_t start = pios_host_uptime_ms();
    NSDictionary *result = nil;
    if (@available(macOS 14.0, *)) result = sck(idValue, edge, quality, start + budget * 2 / 3);
    if (!result) result = fallback(CGDisplayBounds(idValue), edge, quality, start + budget);
    if (![result[@"ok"] boolValue]) return result;
    NSMutableDictionary *reply = [result mutableCopy];
    [reply addEntriesFromDictionary:axSummary()];
    return reply;
}

static NSDictionary *sampleJPEG(void) {
    CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(NULL, 2880, 1800, 8, 0, color, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGColorSpaceRelease(color);
    if (!ctx) return pios_host_failure(@"capture_failed");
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
            case 2: response = pios_host_input_action(request[@"action"], [request[@"pid"] intValue], [request[@"window"] unsignedIntValue], [request[@"operation"] unsignedLongLongValue], [request[@"approved"] boolValue], budget); break;
            case 3: response = sampleJPEG(); break; // No bridge op; production codec self-test.
            case 8: response = @{@"ok": @YES, @"displayId": @(displayForWindow([request[@"window"] unsignedIntValue]))}; break;
            default: response = pios_host_failure(@"bad_request"); break;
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
