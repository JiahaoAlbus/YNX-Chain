#include <sys/socket.h>
#include <arpa/inet.h>
#include <unistd.h>
#include <stdio.h>
#include <stdint.h>
#include <signal.h>
#include <fcntl.h>
#ifndef LEASE_FIXTURE_VARIANT
#define LEASE_FIXTURE_VARIANT 1
#endif
static volatile sig_atomic_t reexec = 0;
static void request_exec(int value) { (void)value; reexec = 1; }
// Build/test-only owned backend, never a Tor/Nym stand-in or product entry point.
int main(int argc, char **argv) {
    (void)argc; signal(SIGUSR1,request_exec);
    int fd=socket(AF_INET,SOCK_STREAM,0); if(fd<0)return 70;
    struct sockaddr_in address={.sin_len=sizeof(address),.sin_family=AF_INET}; address.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
    if(bind(fd,(struct sockaddr *)&address,sizeof(address))||listen(fd,1))return 70;
    socklen_t size=sizeof(address); if(getsockname(fd,(struct sockaddr *)&address,&size))return 70;
    fcntl(fd,F_SETFD,FD_CLOEXEC);
    printf("{\"fixtureReady\":true,\"port\":%u,\"pid\":%d,\"variant\":%d}\n",ntohs(address.sin_port),getpid(),LEASE_FIXTURE_VARIANT);fflush(stdout);
    for(;;) { pause(); if(reexec) { execv(argv[0],argv); return 71; } }
}
