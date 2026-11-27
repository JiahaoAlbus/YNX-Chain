/* Source-only Linux atomic-birth experiment. Not wired to the business guard.
 * Caller must retain the result object across interruptions and serialize FD
 * ownership throughout this call. No numeric-PID signal or fallback exists.
 * This candidate has not been built or executed on Linux. A Linux build must
 * use an audited, uninstrumented freestanding child path and inspect its
 * machine code before any use; the source alone does not prove that property.
 * The Linux entry is unconditionally disabled before any FD or process action:
 * glibc/NPTL reserved-signal handling has not been proven safe here. */
#ifdef __linux__
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/sched.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stddef.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef __GLIBC__
#error "candidate signal-set layout has not been established for this libc"
#endif
#if !defined(__x86_64__) && !defined(__aarch64__)
#error "unsupported atomic-birth architecture"
#endif

struct pq_birth_request {
    const char *path;
    char *const *argv;
    char *const *envp;
    int cwd_fd, stdin_fd, stdout_fd, stderr_fd;
    const int *keep_fds; /* strictly increasing, >= 3, <= 64 entries */
    size_t keep_count;
    const void *cpu_mask;
    size_t cpu_mask_size;
    uint64_t file_limit;
};
struct pq_birth_result {
    int pidfd, status_fd, pid;
    int stage, error_number, cleanup_unknown;
};
struct pq_birth_error { uint32_t stage; int32_t error_number; };

/* Raw syscalls only after clone. In particular no libc, Python, allocator,
 * locks, logging, or preexec callback runs in the child. */
__attribute__((always_inline)) static inline long raw6(long n, long a, long b, long c, long d, long e, long f) {
#if defined(__x86_64__)
    register long r10 __asm__("r10") = d, r8 __asm__("r8") = e, r9 __asm__("r9") = f;
    long ret;
    __asm__ volatile("syscall" : "=a"(ret) : "a"(n), "D"(a), "S"(b), "d"(c),
                     "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
    return ret;
#else
    register long x8 __asm__("x8") = n, x0 __asm__("x0") = a, x1 __asm__("x1") = b;
    register long x2 __asm__("x2") = c, x3 __asm__("x3") = d, x4 __asm__("x4") = e, x5 __asm__("x5") = f;
    __asm__ volatile("svc 0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3), "r"(x4), "r"(x5) : "memory");
    return x0;
#endif
}
#define R(n,a,b,c,d,e,f) raw6((n),(long)(a),(long)(b),(long)(c),(long)(d),(long)(e),(long)(f))
__attribute__((noinline, no_stack_protector, noreturn))
static void child_fail(int fd, uint32_t stage, long result) {
    struct pq_birth_error error = { stage, (int32_t)(-result) };
    long n;
    do { n = R(SYS_write,fd,&error,sizeof(error),0,0,0); } while (n == -EINTR);
    (void)n; /* Failed/partial status publication is UNKNOWN, never success. */
    R(SYS_exit_group,127,0,0,0,0,0);
    __builtin_unreachable();
}

/* Linux kernel sigaction layout, not the libc sigaction layout. */
struct pq_kernel_action { uintptr_t handler; unsigned long flags; uintptr_t restorer; uint64_t mask; };

__attribute__((noinline, no_stack_protector, noreturn))
static void child_run(const struct pq_birth_request *r, int status_fd, uint64_t original_mask) {
    long v;
    struct rlimit limit = { (rlim_t)r->file_limit, (rlim_t)r->file_limit };
#define STEP(stage, expression) do { v = (expression); if (v < 0) child_fail(status_fd, stage, v); } while (0)
    STEP(1, R(SYS_setsid,0,0,0,0,0,0));
    STEP(2, R(SYS_fchdir,r->cwd_fd,0,0,0,0,0));
    STEP(3, R(SYS_dup3,r->stdin_fd,0,0,0,0,0));
    STEP(4, R(SYS_dup3,r->stdout_fd,1,0,0,0,0));
    STEP(5, R(SYS_dup3,r->stderr_fd,2,0,0,0,0));
    STEP(6, R(SYS_sched_setaffinity,0,r->cpu_mask_size,r->cpu_mask,0,0,0));
    STEP(7, R(SYS_prlimit64,0,RLIMIT_FSIZE,&limit,0,0,0));
    for (size_t i = 0; i < r->keep_count; ++i) {
        v = R(SYS_fcntl,r->keep_fds[i],F_GETFD,0,0,0,0);
        if (v < 0) child_fail(status_fd,8,v);
        STEP(8, R(SYS_fcntl,r->keep_fds[i],F_SETFD,v & ~FD_CLOEXEC,0,0,0));
    }
    /* Close all descriptors >= 3 except the explicit originals and pipe.
     * ENOSYS is a hard failure; never fall back to a racy /proc walk. */
    unsigned int from = 3;
    for (size_t i = 0; i <= r->keep_count; ++i) {
        int next = i == r->keep_count ? -1 : r->keep_fds[i];
        if (status_fd >= (int)from && (next < 0 || status_fd < next)) {
            if ((unsigned)status_fd > from)
                STEP(9, R(SYS_close_range,from,(unsigned)status_fd-1,0,0,0,0));
            from = (unsigned)status_fd + 1;
        }
        if (next < 0) break;
        if ((unsigned)next > from) STEP(9, R(SYS_close_range,from,(unsigned)next-1,0,0,0,0));
        from = (unsigned)next + 1;
    }
    STEP(9, R(SYS_close_range,from,~0U,0,0,0,0));
    /* Unreachable candidate path: caught handlers would be reset as by exec.
     * SIGPIPE and SIGXFSZ are additionally reset to default, mirroring the
     * intended Python Popen restore_signals contract; plain exec preserves
     * ignored dispositions. This does not establish safe clone-time masking. */
    for (int sig = 1; sig <= 64; ++sig) {
        if (sig == SIGKILL || sig == SIGSTOP) continue;
        struct pq_kernel_action old, action = {0,0,0,0};
        v = R(SYS_rt_sigaction,sig,0,&old,8,0,0);
        if (v == -EINVAL) continue;
        if (v < 0) child_fail(status_fd,10,v);
        if (old.handler > 1 || sig == SIGPIPE || sig == SIGXFSZ)
            STEP(10, R(SYS_rt_sigaction,sig,&action,0,8,0,0));
    }
    STEP(11, R(SYS_rt_sigprocmask,SIG_SETMASK,&original_mask,0,8,0,0));
    v = R(SYS_execve,r->path,r->argv,r->envp,0,0,0);
    child_fail(status_fd,12,v);
#undef STEP
}

/* Returns 0 only once clone3 returned pid and kernel-populated pidfd. Any
 * failure or interrupted caller is not evidence that no child exists. */
int pq_atomic_birth(const struct pq_birth_request *r, struct pq_birth_result *out) {
    if (!out) return EINVAL;
    out->pidfd = out->status_fd = out->pid = -1;
    out->stage = out->error_number = out->cleanup_unknown = 0;
#define EARLY_ERROR(n) do { out->stage = 14; out->error_number = (n); return (n); } while (0)
    if (!r || !r->path || r->path[0] != '/' || !r->argv || !r->argv[0] || !r->envp ||
        r->cwd_fd < 3 || r->stdin_fd < 3 || r->stdout_fd < 3 || r->stderr_fd < 3 ||
        !r->cpu_mask || !r->cpu_mask_size || !r->file_limit || r->keep_count > 64 ||
        (r->keep_count && !r->keep_fds)) EARLY_ERROR(EINVAL);
    if ((rlim_t)r->file_limit == RLIM_INFINITY ||
        (uint64_t)(rlim_t)r->file_limit != r->file_limit) EARLY_ERROR(EINVAL);
    /* No runtime switch. pthread_sigmask/sigfillset do not establish the
     * required NPTL reserved-signal boundary. Do not create a pipe or child. */
    EARLY_ERROR(ENOTSUP);
    for (size_t i = 0; i < r->keep_count; ++i)
        if (r->keep_fds[i] < 3 || (i && r->keep_fds[i-1] >= r->keep_fds[i])) EARLY_ERROR(EINVAL);
#define CHECK_FD(fd) do { if (fcntl((fd),F_GETFD) < 0) { int saved = errno; EARLY_ERROR(saved); } } while (0)
    CHECK_FD(r->cwd_fd); CHECK_FD(r->stdin_fd); CHECK_FD(r->stdout_fd); CHECK_FD(r->stderr_fd);
    for (size_t i = 0; i < r->keep_count; ++i)
        CHECK_FD(r->keep_fds[i]);
#undef CHECK_FD
    int p[2];
    if (pipe2(p,O_CLOEXEC|O_NONBLOCK) < 0) { int saved = errno; EARLY_ERROR(saved); }
    if (p[0] < 3 || p[1] < 3) {
        if (close(p[0]) < 0) out->cleanup_unknown = 1;
        if (close(p[1]) < 0) out->cleanup_unknown = 1;
        EARLY_ERROR(EINVAL);
    }
    sigset_t blocked, original;
    if (sigfillset(&blocked) < 0) {
        int saved = errno;
        if (close(p[0]) < 0) out->cleanup_unknown = 1;
        if (close(p[1]) < 0) out->cleanup_unknown = 1;
        EARLY_ERROR(saved);
    }
    int err = pthread_sigmask(SIG_SETMASK,&blocked,&original);
    if (err) {
        if (close(p[0]) < 0) out->cleanup_unknown = 1;
        if (close(p[1]) < 0) out->cleanup_unknown = 1;
        EARLY_ERROR(err);
    }
    uint64_t mask = 0;
    /* glibc's sigset_t stores the Linux kernel's 64-bit mask first. */
    __builtin_memcpy(&mask,&original,sizeof(mask));
    struct clone_args args = {0};
    args.flags = CLONE_PIDFD;
    args.pidfd = (uint64_t)(uintptr_t)&out->pidfd;
    args.exit_signal = SIGCHLD;
    long pid = R(SYS_clone3,&args,sizeof(args),0,0,0,0);
    if (pid == 0) child_run(r,p[1],mask);
    if (pid > 0) { out->pid = (int)pid; out->status_fd = p[0]; }
    int saved = pid < 0 ? (int)-pid : 0;
    if (close(p[1]) < 0) out->cleanup_unknown = 1;
    if (pid < 0 && close(p[0]) < 0) out->cleanup_unknown = 1;
    err = pthread_sigmask(SIG_SETMASK,&original,0);
    if (err) { out->cleanup_unknown = 1; if (!saved) saved = err; }
    out->stage = saved ? 13 : 0; out->error_number = saved;
#undef EARLY_ERROR
    return saved;
}
#else
/* Unsupported hosts cannot accidentally launch through a substitute API. */
int pq_atomic_birth_unavailable(void) { return -1; }
#endif
