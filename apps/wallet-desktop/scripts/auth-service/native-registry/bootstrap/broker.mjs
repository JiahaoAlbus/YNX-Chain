// Build a dedicated, uninstalled macOS AES key custodian from the reviewed
// system-keychain primitives. No publisher seed, credential identifier, public
// test vector or Ed25519 wrapping format is carried over.
import {fileURLToPath} from 'node:url';
import {writeFileSync} from 'node:fs';
import {check,file,sha} from '../../commissioning/stage.mjs';
const template=file(fileURLToPath(new URL('../../publisher/issuer/custody/mac-keychain.c',import.meta.url)));
check(sha(template)==='3a4b65b0bdc0c6c4e7a153102c416982a05e433cc67202b36d90b27f31f19be8','ROLE_CUSTODY_TEMPLATE');
const src=template.toString();
function slice(begin,end){
  const a=src.indexOf(begin),b=src.indexOf(end,a);
  check(a>=0&&b>a,'ROLE_CUSTODY_TEMPLATE_RANGE');
  return src.slice(a,b);
}
export function render(role,uid,gid){
  check(['root','profile','current'].includes(role)&&[uid,gid].every(n=>typeof n==='string'&&/^[1-9][0-9]{2,8}$/.test(n)),
    'ROLE_CUSTODY_DEDICATED_SERVICE');
  const start=slice('#define __STDC_WANT_LIB_EXT1__','    unsigned char pkcs[48]');
  const protect=slice('    CFDataRef plain=','#ifdef PUBLIC_CUSTODY_CONTROL')
    .replace('pkcs,48','seed,32').replace('    memset_s(pkcs,sizeof(pkcs),0,sizeof(pkcs));','');
  const checks=slice('static int owned(','// System daemon storage.')
    .replace('owned(NODE,0500)','owned(NODE,0555)').replace('owned(ENTRY,0400)','owned(ENTRY,0444)');
  const storage=slice('#pragma clang diagnostic push','int main(int argc,char **argv)')
    .replace('com.ynxweb4.wallet.qa.publisher.v1','com.ynxweb4.wallet.qa.pq-role.v1')
    .replace('first-independent-publisher-ed25519','role-'+role+'-aes')
    .replace('YNX Wallet QA publisher','YNX Wallet QA '+role+' sealed custody')
    .replace("if(frame[0]=='N'){","if(frame[0]=='N'){\n        if(!claim_first_use()){CFRelease(chain);return 0;}");
  const c=start+protect+`
#ifdef PUBLIC_ROLE_TRANSPORT_CONTROL
int main(void){
    unsigned char pub[398],once[32];
    if(!getuid()||!io(0,pub,398,0)||SecRandomCopyBytes(kSecRandomDefault,32,once))return 1;
    int ok=seal(1,pub,once);
    memset_s(once,sizeof(once),0,sizeof(once));
    return ok?0:1;
}
#else
#include <grp.h>
#define BASE "/Library/Application Support/YNX Wallet QA/ServiceCustody/${role}"
#define HOST BASE "/mac-keychain"
#define NODE BASE "/node"
#define ENTRY BASE "/host.mjs"
#define PINS BASE "/launch.sha256"
#define ROLE_UID ${uid}
#define ROLE_GID ${gid}

${checks}
// This claim survives deletion of the SDK directory or keychain item.
// Never create a second credential on a failed or ambiguous first attempt.
static int claim_first_use(void){
    int fd=open(BASE "/FIRST-USE",O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0400);
    if(fd<0)return 0;
    int ok=(write(fd,"N",1)==1&&!fsync(fd));
    if(close(fd)||!ok)return 0;
    fd=open(BASE,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(fd<0)return 0;
    ok=!fsync(fd);
    return !close(fd)&&ok;
}
${storage}
int main(int argc,char **argv){
    (void)argv;
    if(argc!=1||!installed())return 2;
    struct rlimit limit={0,0};
    if(setrlimit(RLIMIT_CORE,&limit)||chdir(BASE))return 3;
    umask(0077);
    int pair[2];
    if(socketpair(AF_UNIX,SOCK_STREAM,0,pair)||pair[0]<3)return 4;
    gid_t group=ROLE_GID;
    char *args[]={NODE,"--no-global-search-paths","--disable-sigusr1",ENTRY,NULL};
    char *env[]={"PATH=/usr/bin:/bin","HOME=/var/empty",NULL};
    pid_t pid=fork();
    if(pid<0)return 5;
    if(!pid){
        if(close(pair[0])||dup2(pair[1],3)!=3||close(pair[1]))_exit(6);
        for(int fd=getdtablesize()-1;fd>3;fd--)close(fd);
        if(setgroups(1,&group)||setgid(group)||setuid(ROLE_UID)||
            getuid()!=ROLE_UID||geteuid()!=ROLE_UID||getgid()!=group||getegid()!=group)_exit(6);
        execve(NODE,args,env);
        _exit(6);
    }
    close(pair[1]);
    signal(SIGPIPE,SIG_IGN);
    int ok=broker(pair[0]);
    close(pair[0]);
    int status=0;
    while(waitpid(pid,&status,0)<0)if(errno!=EINTR)return 7;
    return ok&&WIFEXITED(status)&&!WEXITSTATUS(status)?0:8;
}
#endif
`;
  check(!/Ed25519|ed25519|publisher|pkcs|PUBLIC_CUSTODY_CONTROL/.test(c)&&c.includes('if(!claim_first_use())'),'ROLE_CUSTODY_DOMAIN');
  return c;
}
if(import.meta.main){
  check(process.argv.length===6,'ROLE_CUSTODY_USAGE');
  writeFileSync(process.argv[5],render(...process.argv.slice(2,5)),{mode:0o600,flag:'wx'});
}
