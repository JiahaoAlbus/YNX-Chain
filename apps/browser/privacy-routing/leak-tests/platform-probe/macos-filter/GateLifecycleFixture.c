// Synthetic diagnostic only. Never a vendor replacement or a network-isolation fixture.
#include <sys/socket.h>
#include <arpa/inet.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

__attribute__((constructor)) static void record_user_code_started(void) {
    const char *path = getenv("YNX_GATE_MARKER_PATH");
    if (!path) _exit(70);
    int fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (fd < 0) _exit(71);
    const char bytes[] = "owned-synthetic-constructor\n";
    if (write(fd, bytes, sizeof(bytes) - 1) != sizeof(bytes) - 1) _exit(72);
    close(fd);
}
int main(void) {
    const char *stubborn = getenv("YNX_GATE_STUBBORN");
    if (stubborn && !strcmp(stubborn, "1")) signal(SIGINT, SIG_IGN);
    int listener = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in address = {.sin_len = sizeof(address), .sin_family = AF_INET};
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (listener < 0 || bind(listener, (struct sockaddr *)&address, sizeof(address)) || listen(listener, 1)) return 73;
    socklen_t size = sizeof(address);
    if (getsockname(listener, (struct sockaddr *)&address, &size)) return 74;
    printf("{\"fixtureReady\":true,\"pid\":%d,\"port\":%u}\n", getpid(), ntohs(address.sin_port)); fflush(stdout);
    for (;;) {
        struct pollfd input = {.fd = STDIN_FILENO, .events = POLLIN | POLLHUP};
        if (poll(&input, 1, 100) > 0 && (input.revents & (POLLIN | POLLHUP))) {
            unsigned char bytes[64];
            ssize_t count = read(STDIN_FILENO, bytes, sizeof(bytes));
            if (count == 0) {
                if (stubborn && !strcmp(stubborn, "1")) { for (;;) pause(); }
                puts("{\"stdinEOF\":true}"); fflush(stdout); close(listener); return 0;
            }
        }
    }
}
