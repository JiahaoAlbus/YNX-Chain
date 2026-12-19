/* Local account build only. No protocol registration, URL, remote node,
 * developer command, identity selection, signing policy or inherited flags. */
#include <mach-o/dyld.h>
#include <sys/stat.h>
#include <errno.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static void join(char *out, const char *left, const char *right) {
  int n = snprintf(out, PATH_MAX, "%s%s", left, right);
  if (n < 1 || n >= PATH_MAX) exit(78);
}
static void owned(const char *dir, bool create, bool narrow) {
  if (create && mkdir(dir, 0700) && errno != EEXIST) exit(78);
  char actual[PATH_MAX];
  struct stat st;
  if (!realpath(dir, actual) || strcmp(actual, dir) ||
      lstat(dir, &st) || !S_ISDIR(st.st_mode) || st.st_uid != getuid() ||
      (st.st_mode & (narrow ? 0077 : 0022))) exit(78);
}
int main(void) {
  if (!getuid() || getuid()!=geteuid() || getgid()!=getegid()) return 78;
  umask(0077);
  char raw[PATH_MAX], base[PATH_MAX], runtime[PATH_MAX], executable[PATH_MAX];
  uint32_t length=sizeof raw;
  if (_NSGetExecutablePath(raw,&length) || !realpath(raw,base)) return 78;
  const char suffix[]="/Contents/MacOS/WalletLocal";
  const size_t n=strlen(base), cut=sizeof suffix-1;
  if (n<=cut || strcmp(base+n-cut,suffix)) return 78;
  base[n-cut]=0;
  join(runtime,base,"/Contents/Resources/apps/wallet-desktop");
  join(executable,base,"/Contents/Resources/engine/Electron.app/Contents/MacOS/Electron");
  char actual[PATH_MAX];
  if (!realpath(runtime,actual) || strcmp(runtime,actual) ||
      !realpath(executable,actual) || strcmp(executable,actual) || chdir(runtime)) return 78;
  const char *home=getenv("HOME");
  if (!home || *home!='/') return 78;
  owned(home,false,false);
  char library[PATH_MAX],support[PATH_MAX],profile[PATH_MAX];
  join(library,home,"/Library"); owned(library,true,false);
  join(support,library,"/Application Support"); owned(support,true,false);
  join(profile,support,"/YNX Wallet Account QA"); owned(profile,true,true);
  char envHome[PATH_MAX],envProfile[PATH_MAX],envTemp[PATH_MAX],temp[PATH_MAX];
  join(envHome,"HOME=",home); join(envProfile,"YNX_WALLET_PROFILE_PATH=",profile);
  size_t size=confstr(_CS_DARWIN_USER_TEMP_DIR,temp,sizeof temp);
  if (!size || size>sizeof temp) return 78;
  join(envTemp,"TMPDIR=",temp);
  char *argv[]={executable,".","--host-resolver-rules=MAP * ~NOTFOUND",NULL};
  char *env[]={envHome,envProfile,envTemp,"PATH=/usr/bin:/bin","LANG=en_US.UTF-8",
               "YNX_WALLET_LOCAL_ACCOUNT_QA=1",
#ifdef YNX_QA_TEST_OBSERVATION
               "YNX_WALLET_LOCAL_LEDGER=" YNX_QA_TEST_OBSERVATION,
#endif
               NULL};
  execve(executable,argv,env);
  return 78;
}
