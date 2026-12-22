/*
 * Runs a command that can never use the network: no-network <command> [arguments]
 *
 * For hosts whose kernel gives a container no user namespaces, as on some NAS systems. A system call filter is set and cannot be taken off
 * again; it holds for the command and everything it starts. Private (Unix) sockets go on working. The ways round it are closed as well:
 * io_uring, which can open sockets by itself, and reaching into other processes, one of which is the network helper.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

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
#define REFUSE(call) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (call), 0, 1), ANSWER(EPERM)

int main(int count, char **arguments) {
  if (count < 2) { fprintf(stderr, "usage: no-network <command> [arguments]\n"); return 64; }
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
#endif
    REFUSE(425), /* io_uring_setup */
    REFUSE(426), /* io_uring_enter */
    REFUSE(427), /* io_uring_register */
    REFUSE(438), /* pidfd_getfd */
    REFUSE(SYS_ptrace),
    REFUSE(SYS_process_vm_readv),
    REFUSE(SYS_process_vm_writev),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_socket, 1, 0),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_socketpair, 0, 3),
    LOAD(args[0]),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 1, 0),
    ANSWER(EAFNOSUPPORT),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = { .len = sizeof filter / sizeof filter[0], .filter = filter };
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 || prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program) != 0) { perror("no-network"); return 78; }
  execvp(arguments[1], arguments + 1);
  perror(arguments[1]);
  return 127;
}
