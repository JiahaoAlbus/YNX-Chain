#define __STDC_WANT_LIB_EXT1__ 1
// Dedicated isolated-test operator launch host. The normal build reads no
// input from argv, environment, stdin or caller-selected descriptors.
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <CommonCrypto/CommonDigest.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static int io(int fd,void *data,size_t len,int sending) {
    unsigned char *at=data;
    while(len){
        ssize_t n=sending?write(fd,at,len):read(fd,at,len);
        if(n<0&&errno==EINTR)continue;
        if(n<=0)return 0;
        len-=(size_t)n; at+=n;
    }
    return 1;
}
static int seal(int fd,const unsigned char pub[398],const unsigned char seed[32]){
    const void *names[]={kSecAttrKeyType,kSecAttrKeyClass};
    const void *values[]={kSecAttrKeyTypeRSA,kSecAttrKeyClassPublic};
    CFDictionaryRef attrs=CFDictionaryCreate(NULL,names,values,2,
        &kCFTypeDictionaryKeyCallBacks,&kCFTypeDictionaryValueCallBacks);
    CFDataRef der=CFDataCreate(NULL,pub,398);
    SecKeyRef rsa=SecKeyCreateWithData(der,attrs,NULL);
    CFRelease(attrs);CFRelease(der);
    if(!rsa)return 0;
    if(SecKeyGetBlockSize(rsa)!=384){CFRelease(rsa);return 0;}
    unsigned char pkcs[48]={0x30,0x2e,2,1,0,0x30,5,6,3,0x2b,0x65,0x70,4,0x22,4,0x20};
    memcpy(pkcs+16,seed,32);
    CFDataRef plain=CFDataCreateWithBytesNoCopy(NULL,pkcs,48,kCFAllocatorNull);
    CFDataRef wrapped=SecKeyCreateEncryptedData(rsa,kSecKeyAlgorithmRSAEncryptionOAEPSHA256,plain,NULL);
    CFRelease(plain);CFRelease(rsa);
    memset_s(pkcs,sizeof(pkcs),0,sizeof(pkcs));
    if(!wrapped)return 0;
    int ok=CFDataGetLength(wrapped)==384&&io(fd,(void *)CFDataGetBytePtr(wrapped),384,1);
    CFRelease(wrapped);
    return ok;
}

#ifdef PUBLIC_CUSTODY_CONTROL
// Separate test build. Only RFC 8032 public test vector 1 is present.
// No keychain access, private journal or privileged entry in this build.
int main(void){
    static const unsigned char vector[32]={
      0x9d,0x61,0xb1,0x9d,0xef,0xfd,0x5a,0x60,0xba,0x84,0x4a,0xf4,0x92,0xec,0x2c,0xc4,
      0x44,0x49,0xc5,0x69,0x7b,0x32,0x69,0x19,0x70,0x3b,0xac,0x03,0x1c,0xae,0x7f,0x60};
    unsigned char pub[398];
    return getuid()!=0&&io(0,pub,sizeof(pub),0)&&seal(1,pub,vector)?0:1;
}
#else

#define BASE "/Library/Application Support/YNX Wallet QA/PublisherCustody"
#define HOST BASE "/mac-keychain"
#define NODE BASE "/node"
#define ENTRY BASE "/publisher/issuer/custody/host.mjs"
#define PINS BASE "/launch.sha256"

static int owned(const char *path,mode_t mode){
    char abs[PATH_MAX],dir[PATH_MAX];
    struct stat st;
    if(!realpath(path,abs)||strcmp(path,abs)||lstat(path,&st)||!S_ISREG(st.st_mode)||
        st.st_uid||st.st_nlink!=1||(st.st_mode&07777)!=mode)return 0;
    strlcpy(dir,path,sizeof(dir));
    while(1){
        char *p=strrchr(dir,'/');
        if(!p)return 0;
        if(p==dir)break;
        *p=0;
        if(lstat(dir,&st)||!S_ISDIR(st.st_mode)||st.st_uid||(st.st_mode&0022))return 0;
    }
    return 1;
}
static int digest(const char *path,const char *wanted){
    unsigned char raw[CC_SHA256_DIGEST_LENGTH],buf[16384];
    char hex[65];
    CC_SHA256_CTX context;
    int fd=open(path,O_RDONLY|O_NOFOLLOW|O_CLOEXEC);
    if(fd<0)return 0;
    CC_SHA256_Init(&context);
    ssize_t n;
    while((n=read(fd,buf,sizeof(buf)))>0)CC_SHA256_Update(&context,buf,(CC_LONG)n);
    if(close(fd)||n<0)return 0;
    CC_SHA256_Final(raw,&context);
    for(size_t i=0;i<32;i++)snprintf(hex+2*i,3,"%02x",raw[i]);
    return !memcmp(hex,wanted,64);
}
static int installed(void){
    uint32_t len=PATH_MAX;
    char executable[PATH_MAX],pins[196];
    if(getuid()||geteuid()||_NSGetExecutablePath(executable,&len)||strcmp(executable,HOST)||
        !owned(HOST,0500)||!owned(NODE,0500)||!owned(ENTRY,0400)||!owned(PINS,0400))return 0;
    int fd=open(PINS,O_RDONLY|O_NOFOLLOW|O_CLOEXEC);
    if(fd<0)return 0;
    ssize_t n=read(fd,pins,sizeof(pins));
    if(close(fd)||n!=195||pins[64]!='\n'||pins[129]!='\n'||pins[194]!='\n')return 0;
    return digest(HOST,pins)&&digest(NODE,pins+65)&&digest(ENTRY,pins+130);
}

// System daemon storage. Explicit file-keychain API because the data protection
// keychain is user-session scoped. Never consult a default or login keychain.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static char service[]="com.ynxweb4.wallet.qa.publisher.v1";
static char account[]="first-independent-publisher-ed25519";
static OSStatus provision(SecKeychainRef chain){
    SecTrustedApplicationRef app=NULL;
    SecAccessRef acl=NULL;
    OSStatus err=SecTrustedApplicationCreateFromPath(NULL,&app);
    if(err)return err;
    CFArrayRef allowed=CFArrayCreate(NULL,(const void **)&app,1,&kCFTypeArrayCallBacks);
    err=SecAccessCreate(CFSTR("YNX Wallet QA publisher"),allowed,&acl);
    CFRelease(allowed);CFRelease(app);
    if(err)return err;
    unsigned char seed[32];
    err=SecRandomCopyBytes(kSecRandomDefault,32,seed);
    if(!err){
        SecKeychainAttribute fields[]={{kSecServiceItemAttr,sizeof(service)-1,service},
            {kSecAccountItemAttr,sizeof(account)-1,account}};
        SecKeychainAttributeList list={2,fields};
        err=SecKeychainItemCreateFromContent(kSecGenericPasswordItemClass,&list,32,seed,chain,acl,NULL);
    }
    memset_s(seed,sizeof(seed),0,sizeof(seed));CFRelease(acl);
    return err;
}
static int broker(int fd){
    unsigned char frame[399];
    if(!io(fd,frame,sizeof(frame),0)||(frame[0]!='N'&&frame[0]!='R'))return 0;
    if(SecKeychainSetUserInteractionAllowed(false))return 0;
    SecKeychainRef chain=NULL;
    OSStatus err=SecKeychainOpen("/Library/Keychains/System.keychain",&chain);
    if(err||!chain)return 0;
    if(frame[0]=='N'){
        err=SecKeychainFindGenericPassword(chain,sizeof(service)-1,service,sizeof(account)-1,account,NULL,NULL,NULL);
        if(err!=errSecItemNotFound){CFRelease(chain);return 0;}
        err=provision(chain);
    }
    void *bytes=NULL;UInt32 size=0;
    if(!err)err=SecKeychainFindGenericPassword(chain,sizeof(service)-1,service,sizeof(account)-1,account,&size,&bytes,NULL);
    CFRelease(chain);
    int ok=!err&&size==32&&bytes&&seal(fd,frame+1,bytes);
    if(bytes){memset_s(bytes,size,0,size);SecKeychainItemFreeContent(NULL,bytes);}
    if(err)fprintf(stderr,"CUSTODY_KEYCHAIN_STATUS=%d\n",(int)err);
    return ok;
}
#pragma clang diagnostic pop

int main(int argc,char **argv){
    int verify_only=argc==2&&!strcmp(argv[1],"--check");
    if((argc!=1&&!verify_only)||!installed()){fputs("CUSTODY_PROTECTED_INSTALL_REQUIRED\n",stderr);return 2;}
    struct rlimit limit={0,0};
    if(setrlimit(RLIMIT_CORE,&limit)||chdir(BASE))return 3;
    umask(0117);
    int pair[2];
    if(socketpair(AF_UNIX,SOCK_STREAM,0,pair)||pair[0]<3)return 4;
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attrs;
    if(posix_spawn_file_actions_init(&actions)||posix_spawnattr_init(&attrs)||
       posix_spawnattr_setflags(&attrs,POSIX_SPAWN_CLOEXEC_DEFAULT)||
       posix_spawn_file_actions_adddup2(&actions,pair[1],3)||
       posix_spawn_file_actions_addopen(&actions,0,"/dev/null",O_RDONLY,0)||
       posix_spawn_file_actions_addinherit_np(&actions,1)||posix_spawn_file_actions_addinherit_np(&actions,2))return 5;
    char *args[]={NODE,"--no-addons",ENTRY,verify_only?"--check":NULL,NULL};
    char *env[]={"PATH=/usr/bin:/bin","HOME=/var/root",NULL};
    pid_t pid;
    if(posix_spawn(&pid,NODE,&actions,&attrs,args,env))return 6;
    close(pair[1]);
    signal(SIGPIPE,SIG_IGN);
    int ok=verify_only?1:broker(pair[0]);
    close(pair[0]);
    int status=0;
    while(waitpid(pid,&status,0)<0)if(errno!=EINTR)return 7;
    return ok&&WIFEXITED(status)&&!WEXITSTATUS(status)?0:8;
}
#endif
