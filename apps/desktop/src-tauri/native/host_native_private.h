#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

NSDictionary *pios_host_failure(NSString *code);
NSString *pios_host_system_guard(void);
NSString *pios_host_safe_string(id item);
bool pios_host_is_sensitive(NSString *app, NSString *title);
uint64_t pios_host_uptime_ms(void);
CGRect pios_host_window_rect(NSDictionary *window);
uint32_t pios_host_largest_intersection(CGRect window, const CGRect *screens, uint32_t count);
NSArray<NSDictionary *> *pios_host_windows(void);
typedef NSRunningApplication *(*PIOSWindowOwnerLookup)(pid_t);
NSRunningApplication *pios_host_window_owner(pid_t pid);
bool pios_host_window_may_be_dialog(NSDictionary *window, PIOSWindowOwnerLookup findOwner);
bool pios_host_dialog_in_front(NSArray<NSDictionary *> *list, pid_t pid, PIOSWindowOwnerLookup findOwner);
// nil means visibility metadata is invalid, @NO means it can be ignored.
NSNumber *pios_host_visible_normal(NSDictionary *window);
void pios_overlay_origin(double *x, double *y, double width, double height,
    double left, double top, double right, double bottom, bool custom);
void pios_overlay_cursor(double global_x, double global_y, bool ripple);
void pios_overlay_cursor_hide(void);
int pios_host_element_safety(AXUIElementRef element);
NSDictionary *pios_host_input_action(NSDictionary *action, pid_t pid, uint32_t window,
    uint64_t operation, bool approved, uint64_t budget);
