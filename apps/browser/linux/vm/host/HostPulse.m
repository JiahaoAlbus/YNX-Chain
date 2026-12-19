// Host to guest only. No host network IDs, device names, IPs or control commands.
// The guest never relies on slirp's virtual Ethernet carrier to detect host sleep.
#import <Cocoa/Cocoa.h>
#import <Network/Network.h>
#import <sys/stat.h>
#import <fcntl.h>
#import <unistd.h>

@interface YNXHostPulse : NSObject
@property(nonatomic, readonly) NSString *path;
- (instancetype)initAtDirectory:(NSString *)directory;
- (void)start;
- (void)stop;
@end

@implementation YNXHostPulse {
    dispatch_queue_t _queue;
    dispatch_source_t _timer;
    nw_path_monitor_t _monitor;
    nw_path_t _last;
    uint64_t _generation;
    uint64_t _serial;
    uint64_t _pulseTime;
    int _fd;
    BOOL _sleeping;
    BOOL _stopped;
}
- (instancetype)initAtDirectory:(NSString *)directory {
    self = [super init];
    if (!self) return nil;
    _fd = -1;
    _path = [directory stringByAppendingPathComponent:@"network-state"];
    NSString *input = [_path stringByAppendingPathExtension:@"in"];
    NSString *output = [_path stringByAppendingPathExtension:@"out"];
    if (mkfifo(input.fileSystemRepresentation,0600) ||
        mkfifo(output.fileSystemRepresentation,0600)) return nil;
    // QEMU opens both ends when the VM starts. Discard guest output by
    // never opening a host reader on the output FIFO.
    _queue = dispatch_queue_create("org.ynx.browser.network-state", DISPATCH_QUEUE_SERIAL);
    _monitor = nw_path_monitor_create();
    _timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _queue);
    _generation = 1;
    return self;
}
- (void)pulse {
    if (_stopped) return;
    uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1000000;
    // Delays can be caused by suspend even without a workspace notification.
    if (_pulseTime && (now <= _pulseTime || now - _pulseTime > 2000)) {
        if (now == _pulseTime) return;
        ++_generation;
    }
    _pulseTime = now;
    if (_fd < 0) {
        NSString *name = [_path stringByAppendingPathExtension:@"in"];
        _fd = open(name.fileSystemRepresentation, O_WRONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
        if (_fd < 0) return;
        struct stat st;
        if (fstat(_fd, &st) || !S_ISFIFO(st.st_mode) || st.st_uid != geteuid() ||
            (st.st_mode & 0077) || st.st_nlink != 1) {
            close(_fd);
            _fd = -1;
            return;
        }
    }
    BOOL online = !_sleeping && _last && nw_path_get_status(_last) == nw_path_status_satisfied;
    char row[100];
    int n = snprintf(row, sizeof(row), "YNX1 %llu %llu %llu %u\n",
                     (unsigned long long)++_serial, (unsigned long long)_generation,
                     (unsigned long long)now, online ? 1U : 0U);
    if (n <= 0 || n >= (int)sizeof(row) || write(_fd,row,(size_t)n) != n) {
        ++_generation;
        close(_fd);
        _fd = -1;
    }
}
- (void)willSleep:(NSNotification *)note {
    dispatch_sync(_queue, ^{ self->_sleeping=YES; ++self->_generation; [self pulse]; });
}
- (void)didWake:(NSNotification *)note {
    dispatch_async(_queue, ^{ self->_sleeping=NO; ++self->_generation; [self pulse]; });
}
- (void)start {
    NSNotificationCenter *center = NSWorkspace.sharedWorkspace.notificationCenter;
    [center addObserver:self selector:@selector(willSleep:) name:NSWorkspaceWillSleepNotification object:nil];
    [center addObserver:self selector:@selector(didWake:) name:NSWorkspaceDidWakeNotification object:nil];
    __weak typeof(self) weak = self;
    nw_path_monitor_set_queue(_monitor, _queue);
    nw_path_monitor_set_update_handler(_monitor, ^(nw_path_t path){
        typeof(self) owner = weak;
        if (!owner || owner->_stopped) return;
        if (owner->_last && !nw_path_is_equal(owner->_last,path)) ++owner->_generation;
        owner->_last = path;
        [owner pulse];
    });
    nw_path_monitor_start(_monitor);
    dispatch_source_set_timer(_timer, DISPATCH_TIME_NOW, 400*NSEC_PER_MSEC, 35*NSEC_PER_MSEC);
    dispatch_source_set_event_handler(_timer, ^{ [weak pulse]; });
    dispatch_activate(_timer);
}
- (void)stop {
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
    nw_path_monitor_cancel(_monitor);
    dispatch_source_cancel(_timer);
    dispatch_sync(_queue, ^{
        self->_stopped=YES;
        if (self->_fd >= 0) { close(self->_fd); self->_fd=-1; }
    });
}
@end
