// launchd supplies a bound AF_UNIX stream for the original receive.mjs fd 3.
// This launcher never binds a substitute, contacts a service or changes identity.
#include <launch.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/acl.h>
#include <fcntl.h>
#include <pwd.h>
#include <grp.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <CommonCrypto/CommonDigest.h>
#include <stdio.h>
#define BASE "/Library/Application Support/YNX Wallet QA/Client Intake"
#define NODE BASE "/node"
#define SLOT BASE "/receive.sock"
#define HOST BASE "/reader/apps/wallet-desktop/scripts/auth-service/client-intake/issuer-1219/host.mjs"
#define PIN "af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd"
static void require(int b) { if (!b) _exit(78); }
static void protectedItem(const char* p, int dir) {
 struct stat s;
 require(!lstat(p,&s)&&s.st_uid==0&&!(s.st_mode&07022)&&
  (dir?S_ISDIR(s.st_mode):S_ISREG(s.st_mode)&&s.st_nlink==1));
 acl_t a=acl_get_file(p, ACL_TYPE_EXTENDED);
 if(a){
   acl_entry_t e;
   require(acl_get_entry(a,ACL_FIRST_ENTRY,&e)<0&&errno==ENOENT);
   acl_free(a);
 }else require(errno==ENOENT);
}
static void validateNode(void){
 unsigned char block[65536],hash[CC_SHA256_DIGEST_LENGTH];
 char hex[65];ssize_t used;
 CC_SHA256_CTX c;
 int fd=open(NODE,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
 require(fd>=0 && CC_SHA256_Init(&c));
 while((used=read(fd,block,sizeof block))>0)require(CC_SHA256_Update(&c,block,(CC_LONG)used));
 require(!used&&!close(fd)&&CC_SHA256_Final(hash,&c));
 for(size_t i=0;i<sizeof hash;i++)snprintf(hex+2*i,3,"%02x",hash[i]);
 require(!strcmp(hex,PIN));
}
int main(int argc,char** argv){
 if(argc!=2||strlen(argv[1])!=64||strspn(argv[1],"0123456789abcdef")!=64)return 64;
 uid_t uid=getuid();gid_t gid=getgid();
 require(uid>0&&uid==geteuid()&&gid>0&&gid==getegid()&&(uid<481||uid>485));
 struct passwd* user=getpwnam("_ynxwintake");
 require(user&&user->pw_uid==uid&&user->pw_gid==gid&&!strcmp(user->pw_dir,"/var/empty")&&
   !strcmp(user->pw_shell,"/usr/bin/false"));
 struct group* own=getgrnam("_ynxwintake");
 require(own&&own->gr_gid==gid);
 struct group* clients=getgrnam("_ynxwsubmit");
 require(clients&&clients->gr_gid!=gid&&clients->gr_gid>100);
 gid_t group=clients->gr_gid;
 // No added privileged or client groups.
 gid_t groups[64];int count=getgroups(64,groups);
 require(count>=0);
 for(int i=0;i<count;i++)require(groups[i]==gid);
 char path[]=HOST;
 for(char* p=path+1;*p;p++)if(*p=='/'){ *p=0;protectedItem(path,1);*p='/'; }
 protectedItem("/",1);protectedItem(HOST,0);protectedItem(NODE,0);
 protectedItem(BASE "/activate",0);protectedItem(BASE "/reader/INTAKE-HOST.json",0);
 validateNode();
 int* descriptors=NULL;size_t n=0;
 require(launch_activate_socket("Intake",&descriptors,&n)==0&&n==1);
 int fd=descriptors[0],stream=0,accepting=0;
 free(descriptors);
 struct sockaddr_un addr={0};socklen_t len=sizeof addr;
 require(fd>=3&&!getsockname(fd,(struct sockaddr*)&addr,&len)&&addr.sun_family==AF_UNIX&&
  strnlen(addr.sun_path,sizeof addr.sun_path)==strlen(SLOT)&&!strcmp(addr.sun_path,SLOT));
 len=sizeof stream;
 require(!getsockopt(fd,SOL_SOCKET,SO_TYPE,&stream,&len)&&stream==SOCK_STREAM);
 len=sizeof accepting;
 require(!getsockopt(fd,SOL_SOCKET,SO_ACCEPTCONN,&accepting,&len)&&accepting);
 struct stat socket;
 require(!lstat(SLOT,&socket)&&S_ISSOCK(socket.st_mode)&&socket.st_uid==uid&&socket.st_gid==group&&
   socket.st_nlink==1&&(socket.st_mode&07777)==0660);
 if(fd!=3)require(dup2(fd,3)==3&&!close(fd));
 require(fcntl(3,F_SETFD,0)==0);
 umask(077);
 char* const args[]={NODE,"--no-global-search-paths","--no-addons","--disable-sigusr1",HOST,"listen",argv[1],NULL};
 char* const env[]={"PATH=/usr/bin:/bin","HOME=/var/empty",NULL};
 execve(NODE,args,env);
 return 78;
}
