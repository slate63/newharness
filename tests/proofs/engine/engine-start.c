/*
 * Starts a program that is to be kept in: engine-start [--no-filter] <command> [arguments]
 *
 * The program can gain no rights, ends with whoever started it, is the first to go when memory runs out, waits for others when the processor
 * is busy, and has a process group of its own. Other processes of the same user cannot look into it. Where the kernel has system call
 * filters, one is set that cannot be taken off again. It refuses what needs no open file and so would pass a limit on open files: moving,
 * linking, removing and shortening files, changing their rights, reaching into other processes, io_uring, and new processes. Threads go on
 * working. The first line on the error output says whether the filter is on.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>

#define KEEP_OUT "/usr/local/lib/newharness/keep-out.so"

#if defined(__x86_64__)
#define THIS_ARCHITECTURE AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define THIS_ARCHITECTURE AUDIT_ARCH_AARCH64
#else
#error "The filter is written for x86-64 and arm64."
#endif

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define ANSWER(error) BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ((error) & SECCOMP_RET_DATA))
/* If the loaded number is this call, answer with an error; otherwise go on. */
#define REFUSE_WITH(call, error) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (call), 0, 1), ANSWER(error)
#define REFUSE(call) REFUSE_WITH(call, EPERM)

static int set_filter(void) {
  struct sock_filter filter[] = {
    /* Another architecture has other numbers, so nothing is let through there. */
    LOAD(arch),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, THIS_ARCHITECTURE, 1, 0),
    ANSWER(EPERM),
    LOAD(nr),
#if defined(__x86_64__)
    /* The x32 calls are the same calls under other numbers. */
    BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1),
    ANSWER(EPERM),
    /* The old forms, which arm64 never had. */
    REFUSE(SYS_rename), REFUSE(SYS_link), REFUSE(SYS_symlink), REFUSE(SYS_unlink), REFUSE(SYS_rmdir), REFUSE(SYS_mkdir), REFUSE(SYS_mknod),
    REFUSE(SYS_chmod), REFUSE(SYS_chown), REFUSE(SYS_lchown), REFUSE(SYS_fork), REFUSE(SYS_vfork),
#endif
#if defined(SYS_renameat)
    REFUSE(SYS_renameat),
#endif
    REFUSE(SYS_renameat2), REFUSE(SYS_linkat), REFUSE(SYS_symlinkat), REFUSE(SYS_unlinkat), REFUSE(SYS_mkdirat), REFUSE(SYS_mknodat),
    REFUSE(SYS_truncate), REFUSE(SYS_ftruncate), REFUSE(SYS_fchmod), REFUSE(SYS_fchmodat), REFUSE(SYS_fchown), REFUSE(SYS_fchownat),
    REFUSE(452), /* fchmodat2 */
    REFUSE(425), /* io_uring_setup */
    REFUSE(426), /* io_uring_enter */
    REFUSE(427), /* io_uring_register */
    REFUSE(438), /* pidfd_getfd */
    REFUSE(SYS_ptrace),
    REFUSE(SYS_process_vm_readv),
    REFUSE(SYS_process_vm_writev),
    /* A filter cannot read what clone3 is asked for. The C library then uses clone, whose flags it can read. */
    REFUSE_WITH(435, ENOSYS), /* clone3 */
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone, 0, 3),
    LOAD(args[0]),
    BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_THREAD, 1, 0),
    ANSWER(EPERM),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = { .len = sizeof filter / sizeof filter[0], .filter = filter };
  return prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program);
}

static void fail(const char *what) {
  fprintf(stderr, "engine-start: %s: %s\n", what, strerror(errno));
  exit(78);
}

int main(int count, char **arguments) {
  int wanted = 1, first = 1;
  if (count > 1 && strcmp(arguments[1], "--no-filter") == 0) { wanted = 0; first = 2; }
  if (count <= first) { fprintf(stderr, "usage: engine-start [--no-filter] <command> [arguments]\n"); return 64; }

  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) fail("it cannot give up new rights");
  if (prctl(PR_SET_PDEATHSIG, SIGKILL, 0, 0, 0) != 0) fail("it cannot be tied to its parent");
  if (setpgid(0, 0) != 0) fail("it cannot have a process group of its own");
  if (setpriority(PRIO_PROCESS, 0, 10) != 0) fail("it cannot be made to wait for others");
  int score = open("/proc/self/oom_score_adj", O_WRONLY | O_CLOEXEC);
  if (score < 0 || write(score, "1000", 4) != 4 || close(score) != 0) fail("it cannot be put first when memory runs out");

  const char *before = getenv("LD_PRELOAD");
  char libraries[4096];
  int length = before && *before ? snprintf(libraries, sizeof libraries, "%s:%s", before, KEEP_OUT) : snprintf(libraries, sizeof libraries, "%s", KEEP_OUT);
  if (length >= (int)sizeof libraries || setenv("LD_PRELOAD", libraries, 1) != 0) fail("it cannot be closed to other processes");

  if (!wanted) fprintf(stderr, "engine-start: filter off (not asked for)\n");
  else if (set_filter() == 0) fprintf(stderr, "engine-start: filter on\n");
  else fprintf(stderr, "engine-start: filter off (%s)\n", strerror(errno));
  execvp(arguments[first], arguments + first);
  perror(arguments[first]);
  return 127;
}
