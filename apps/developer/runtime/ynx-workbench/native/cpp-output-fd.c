/* Experimental build helper. The caller must authorize the compiler and
 * arguments. This is not a launcher authorization or release input. */
#include <sys/stat.h>
#include <sys/types.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int fail(const char *message) { fprintf(stderr, "C/C++ output: %s\n", message); return 125; }
static int number(const char *s, uint64_t *value) {
  char *end; errno = 0; unsigned long long n = strtoull(s, &end, 10);
  if (errno || !*s || *end) return 0;
  *value = (uint64_t)n; return 1;
}
int main(int argc, char **argv) {
  if (argc < 8 || argv[1][0] != '/' || argv[4][0] != '/') return fail("invalid arguments");
  uint64_t device, inode;
  if (!number(argv[2], &device) || !number(argv[3], &inode)) return fail("invalid directory identity");
  int output = -1;
  for (int i = 5; i < argc; i++) if (!strcmp(argv[i], "-o")) {
    if (output != -1 || i + 1 >= argc) return fail("invalid output arguments");
    output = i + 1;
  }
  if (output == -1) return fail("output argument is missing");
  size_t n = strlen(argv[1]);
  if (strncmp(argv[output], argv[1], n) || strcmp(argv[output] + n, "/program")) return fail("unexpected output path");
  int dir = open(argv[1], O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (dir < 0) return fail("cannot open output directory");
  struct stat st;
  if (fstat(dir, &st) || !S_ISDIR(st.st_mode) || st.st_uid != getuid() || (st.st_mode & 077) ||
      (uint64_t)st.st_dev != device || (uint64_t)st.st_ino != inode) { close(dir); return fail("output directory changed"); }
  int fd = openat(dir, "program", O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0700);
  close(dir);
  if (fd < 0) return fail("cannot exclusively create output");
  if (fd != 3) { if (dup2(fd, 3) < 0) { close(fd); return fail("cannot inherit output"); } close(fd); }
  else if (fcntl(3, F_SETFD, 0) < 0) { close(3); return fail("cannot inherit output"); }
  argv[output] = "/dev/fd/3";
  execv(argv[4], &argv[4]);
  return fail("cannot start compiler");
}
