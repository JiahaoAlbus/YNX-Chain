// Local QA launcher for a sealed Linux browser on an Apple Silicon Mac.
// The guest receives its own private disk. Neither an SSH service nor file sharing is required.
#import <Cocoa/Cocoa.h>
#import <CommonCrypto/CommonDigest.h>
#import <sys/file.h>
#import <sys/stat.h>
#import <signal.h>
#import "HostPulse.m"

static NSString *const Homebrew = @"/opt/homebrew";
static NSString *const AppTitle = @"YNX Browser";
static NSString *const QAGroup = @"YNX Browser Linux";
static NSString *const DiskName = @"Profiles-v1.qcow2";
static BOOL regular(NSString *file, BOOL owned) {
    struct stat st;
    return lstat(file.fileSystemRepresentation, &st) == 0 && S_ISREG(st.st_mode)
        && (!owned || (st.st_uid == geteuid() && (st.st_mode & 0077) == 0 && st.st_nlink == 1));
}
static BOOL digest(NSString *path, NSString *expected) {
    if (expected.length != 64 || !regular(path, NO)) return NO;
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return NO;
    unsigned char out[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256_CTX ctx;
    CC_SHA256_Init(&ctx);
    unsigned char *buf = malloc(1024*1024);
    if (!buf) { close(fd); return NO; }
    ssize_t n;
    while ((n = read(fd, buf, 1024*1024)) > 0) CC_SHA256_Update(&ctx, buf, (CC_LONG)n);
    free(buf); close(fd);
    if (n < 0) return NO;
    CC_SHA256_Final(out, &ctx);
    NSMutableString *value = [NSMutableString string];
    for (size_t i = 0; i < sizeof(out); ++i) [value appendFormat:@"%02x", out[i]];
    return [value isEqual:expected];
}
static NSURL *file(NSString *path) { return [NSURL fileURLWithPath:path]; }
static NSString *drive(NSString *path) {
    return [path stringByReplacingOccurrencesOfString:@"," withString:@",,"];
}
static NSDictionary *safeEnv(NSString *profile) {
    return @{@"PATH": @"/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
             @"HOME":profile, @"TMPDIR":NSTemporaryDirectory(), @"LANG":@"en_US.UTF-8"};
}
static BOOL privateDirectory(NSString *path) {
    struct stat st;
    return lstat(path.fileSystemRepresentation, &st)==0 && S_ISDIR(st.st_mode)
           && st.st_uid == geteuid() && (st.st_mode & 0077)==0;
}
@interface BrowserVM : NSObject <NSApplicationDelegate>
@property(copy) NSString *directory;
@property(copy) NSString *scratch;
@property(strong) NSTask *vm;
@property(strong) NSPipe *commands;
@property(strong) NSPipe *replies;
@property(strong) NSStatusItem *item;
@property(strong) NSWindow *splash;
@property(strong) YNXHostPulse *pulse;
@property int gate;
@property BOOL quitting;
@property BOOL ready;
@property BOOL active;
@end
@implementation BrowserVM
- (void)alert:(NSString *)message {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"YNX Browser";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"好"];
    [NSApp activateIgnoringOtherApps:YES];
    [alert runModal];
}
- (void)closeScratch {
    if (self.scratch && privateDirectory(self.scratch) &&
        [self.scratch.stringByDeletingLastPathComponent isEqual:self.directory] &&
        [self.scratch.lastPathComponent hasPrefix:@"Session-"]) {
        [[NSFileManager defaultManager] removeItemAtPath:self.scratch error:nil];
    }
    self.scratch = nil;
    if (self.gate>=0) { close(self.gate); self.gate=-1; }
}
- (NSString *)prepare {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *environment = [Homebrew stringByAppendingPathComponent:@"share/qemu"];
    NSString *binary = [Homebrew stringByAppendingPathComponent:@"bin/qemu-system-aarch64"];
    NSString *img = [Homebrew stringByAppendingPathComponent:@"bin/qemu-img"];
    NSString *code = [environment stringByAppendingPathComponent:@"edk2-aarch64-code.fd"];
    NSString *vars = [environment stringByAppendingPathComponent:@"edk2-arm-vars.fd"];
    if (![fm isExecutableFileAtPath:binary] || ![fm isExecutableFileAtPath:img] ||
        ![fm isReadableFileAtPath:code] || ![fm isReadableFileAtPath:vars])
        return @"这台 Mac 需要安装 Apple 芯片版 Homebrew QEMU 及其 UEFI 固件。";
    NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
    self.directory = [support stringByAppendingPathComponent:QAGroup];
    NSString *profile = [self.directory stringByAppendingPathComponent:DiskName];
    if (mkdir(self.directory.fileSystemRepresentation,0700)!=0 && errno!=EEXIST)
        return @"无法创建浏览器本地资料目录。";
    if (!privateDirectory(self.directory))
        return @"资料目录应仅由当前用户访问。应用未更改现有权限或文件。";
    NSString *lock = [self.directory stringByAppendingPathComponent:@"Session.lock"];
    self.gate=open(lock.fileSystemRepresentation, O_RDWR|O_CREAT|O_NOFOLLOW|O_CLOEXEC,0600);
    if (self.gate<0 || !regular(lock, YES) || flock(self.gate,LOCK_EX|LOCK_NB))
        return @"另一个浏览器正在使用此资料盘。请先在原窗口中正常关机。";
    NSDictionary *space = [fm attributesOfFileSystemForPath:self.directory error:nil];
    if ([space[NSFileSystemFreeSize] unsignedLongLongValue] < 3ULL * 1024 * 1024 * 1024)
        return @"当前磁盘可用空间不足，请保留至少 3 GiB 后重试。";
    NSBundle *bundle=[NSBundle mainBundle];
    NSString *base=[bundle pathForResource:@"Browser" ofType:@"qcow2"];
    NSString *empty=[bundle pathForResource:@"EmptyProfiles" ofType:@"qcow2"];
    if (!base || !empty || !digest(base,@YNX_IMAGE_HASH) || !digest(empty,@YNX_PROFILE_HASH))
        return @"应用内的系统镜像或资料模板与构建记录不一致。请使用原始安装包。";
    if (access(profile.fileSystemRepresentation,F_OK)!=0 && errno==ENOENT) {
        NSString *pending = [self.directory stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        if (![fm copyItemAtPath:empty toPath:pending error:nil] ||
            chmod(pending.fileSystemRepresentation,0600)!=0 || !digest(pending,@YNX_PROFILE_HASH) ||
            renamex_np(pending.fileSystemRepresentation,profile.fileSystemRepresentation,RENAME_EXCL)!=0)
            return @"创建独立资料盘失败。没有替换已有资料。";
    }
    if (!regular(profile,YES)) return @"资料盘不可用。请保留现有文件并检查权限。";
    self.scratch=[self.directory stringByAppendingPathComponent:[@"Session-" stringByAppendingString:NSUUID.UUID.UUIDString]];
    if (mkdir(self.scratch.fileSystemRepresentation,0700)!=0)
        return @"未能创建本次启动所需的临时目录。";
    NSString *firmware=[self.scratch stringByAppendingPathComponent:@"nvram.fd"];
    NSString *overlay=[self.scratch stringByAppendingPathComponent:@"System.qcow2"];
    if (![fm copyItemAtPath:vars toPath:firmware error:nil] || chmod(firmware.fileSystemRepresentation,0600))
        return @"无法准备启动固件。";
    NSTask *setup=[NSTask new];
    setup.executableURL=file(img);
    setup.environment=safeEnv(self.directory);
    setup.arguments=@[@"create",@"-f",@"qcow2",@"-q",@"-F",@"qcow2",@"-b",base,overlay];
    setup.standardInput=NSFileHandle.fileHandleWithNullDevice;
    if (![setup launchAndReturnError:nil]) return @"无法运行本机的 qemu-img。";
    [setup waitUntilExit];
    if (setup.terminationStatus!=0 || !regular(overlay,YES)) return @"无法建立临时系统盘。原资料盘没有更改。";
    self.vm=[NSTask new];
    self.vm.executableURL=file(binary);
    self.vm.environment=safeEnv(self.directory);
    self.vm.currentDirectoryURL=file(self.directory);
    self.pulse=[[YNXHostPulse alloc] initAtDirectory:self.scratch];
    if (!self.pulse) return @"无法准备网络状态通知。资料盘没有更改。";
    self.vm.arguments=@[@"-name",AppTitle,@"-machine",@"virt,accel=hvf,highmem=on",@"-cpu",@"host",
        @"-m",@"2460",@"-smp",@"3",
        @"-drive", [@"if=pflash,format=raw,readonly=on,file=" stringByAppendingString:drive(code)],
        @"-drive", [@"if=pflash,format=raw,file=" stringByAppendingString:drive(firmware)],
        @"-drive", [NSString stringWithFormat:@"if=virtio,file=%@,format=qcow2,discard=unmap,detect-zeroes=unmap",drive(overlay)],
        @"-drive", [NSString stringWithFormat:@"if=none,id=profiles,file=%@,format=qcow2,discard=unmap",DiskName],
        @"-device",@"virtio-blk-pci,drive=profiles,serial=YNXPROFILES1",
        @"-device",@"virtio-rng-pci",@"-device",@"virtio-gpu-pci,xres=1440,yres=900",
        @"-device",@"qemu-xhci,addr=0x06",@"-device",@"usb-kbd",@"-device",@"usb-tablet",
        @"-netdev",@"user,id=usernet,ipv4=on,ipv6=on",
        @"-device",@"virtio-net-pci,netdev=usernet,addr=0x04",
        @"-device",@"virtio-serial-pci,id=ynxbus",
        @"-chardev",[@"pipe,id=hoststate,path=" stringByAppendingString:drive(self.pulse.path)],
        @"-device",@"virtserialport,bus=ynxbus.0,chardev=hoststate,name=org.ynx.browser.link",
        @"-display",@"cocoa,zoom-to-fit=on,show-cursor=off",
        @"-serial",@"none",@"-monitor",@"none",@"-qmp",@"stdio"];
    return nil;
}
- (BOOL)send:(NSString *)msg {
    if (!self.vm.running) return NO;
    @try {
        [self.commands.fileHandleForWriting writeData:[[msg stringByAppendingString:@"\r\n"] dataUsingEncoding:NSUTF8StringEncoding]];
    } @catch (NSException *e) { return NO; }
    return YES;
}
- (void)bringForward:(id)sender {
    if (self.vm.running)
        [[NSRunningApplication runningApplicationWithProcessIdentifier:self.vm.processIdentifier]
           activateWithOptions:NSApplicationActivateAllWindows];
}
- (void)showHelp:(id)sender {
    [self alert:@"在浏览器内按 Control + L 输入地址，Control + T 新建标签，Control + W 关闭标签。\nControl + 空格切换拼音。Control + Option + 0 返回窗口选择，可以安全关机。\n\n普通窗口会保存浏览记录。Tor 和 Nym 为试用中的独立连接，网站和连接可能受限。请勿用于敏感操作。\n\n下载保存在浏览器虚拟机内，Mac 未共享文件夹。"];
}
- (void)stop:(id)sender { [NSApp terminate:sender]; }
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (!self.active) return NSTerminateNow;
    if (!self.vm.running || self.quitting) return NSTerminateCancel;
    NSAlert *a=[NSAlert new];
    a.messageText=@"退出 YNX Browser？";
    a.informativeText=@"正在进行的下载和连接将停止。普通浏览标签会在下次启动时恢复。";
    [a addButtonWithTitle:@"关闭浏览器"];
    [a addButtonWithTitle:@"取消"];
    if ([a runModal]!=NSAlertFirstButtonReturn) return NSTerminateCancel;
    if (!self.ready || ![self send:@"{\"execute\":\"system_powerdown\"}"]) {
        [self alert:@"请在浏览器内按 Control + Option + 0，点击「关闭虚拟机」。"];
        return NSTerminateCancel;
    }
    self.quitting=YES;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 25*NSEC_PER_SEC),dispatch_get_main_queue(),^{
        if (self.quitting && self.vm.running) {
            self.quitting=NO;
            [NSApp replyToApplicationShouldTerminate:NO];
            [self alert:@"浏览器还在运行。请在窗口内按 Control + Option + 0，点击「关闭虚拟机」。"];
        }
    });
    return NSTerminateLater;
}
- (void)ended:(NSString *)failure {
    self.active=NO;
    [self.pulse stop];
    self.replies.fileHandleForReading.readabilityHandler=nil;
    [self.splash orderOut:nil];
    [self closeScratch];
    if (failure) [self alert:failure];
    if (self.quitting) [NSApp replyToApplicationShouldTerminate:YES];
    else [NSApp terminate:self];
}
- (void)startVM {
    self.commands=[NSPipe pipe];
    self.replies=[NSPipe pipe];
    self.vm.standardInput=self.commands;
    self.vm.standardOutput=self.replies;
    self.vm.standardError=NSFileHandle.fileHandleWithNullDevice;
    __weak typeof(self) weak=self;
    self.replies.fileHandleForReading.readabilityHandler=^(NSFileHandle *fh) {
        NSData *d=fh.availableData;
        if (!d.length) { fh.readabilityHandler=nil; return; }
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!weak.ready) {
                weak.ready=[weak send:@"{\"execute\":\"qmp_capabilities\"}"];
                [weak.splash orderOut:nil];
                [weak bringForward:nil];
            }
        });
    };
    self.vm.terminationHandler=^(NSTask *child) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [weak ended:child.terminationStatus!=0 ? @"虚拟机没有正常启动或退出。请检查 QEMU、可用内存以及资料盘是否被占用。":nil];
        });
    };
    [self.pulse start];
    if (![self.vm launchAndReturnError:nil]) [self ended:@"无法启动 QEMU，请检查本机安装。"];
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)flag {
    [self bringForward:nil]; return NO;
}
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.active=YES; self.gate=-1;
    self.item=[NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    self.item.button.title=@"YNX";
    NSMenu *menu=[NSMenu new]; menu.autoenablesItems=NO;
    for (NSArray *entry in @[@[@"显示浏览器",@"bringForward:"],@[@"快捷键与使用说明",@"showHelp:"],@[@"安全退出",@"stop:"]]) {
        NSMenuItem *m=[[NSMenuItem alloc] initWithTitle:entry[0] action:NSSelectorFromString(entry[1]) keyEquivalent:@""];
        m.target=self; [menu addItem:m];
    }
    self.item.menu=menu;
    self.splash=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,400,136)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    self.splash.title=AppTitle;
    NSTextField *label=[NSTextField labelWithString:@"正在检查应用并准备浏览器…"];
    label.frame=NSMakeRect(28,69,344,26);
    [self.splash.contentView addSubview:label];
    NSProgressIndicator *bar=[[NSProgressIndicator alloc] initWithFrame:NSMakeRect(28,36,344,16)];
    bar.indeterminate=YES; [bar startAnimation:nil];
    [self.splash.contentView addSubview:bar];
    [self.splash center]; [self.splash makeKeyAndOrderFront:nil];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        NSString *failure=[self prepare];
        dispatch_async(dispatch_get_main_queue(),^{
            if (failure) [self ended:failure]; else [self startVM];
        });
    });
}
@end

int main(int argc,const char *argv[]) {
    @autoreleasepool {
        umask(0077);
        signal(SIGPIPE,SIG_IGN);
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        BrowserVM *handler=[BrowserVM new];
        NSApp.delegate=handler;
        [NSApp run];
        (void)handler;
    }
    return 0;
}
