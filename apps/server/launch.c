/*
 * The first program in the container. It needs no settings.
 *
 * Started as root, as `docker run` does, it finds out which user the server should be: NH_USER, or else whoever owns /data. With
 * CAP_SYS_ADMIN it then runs the server's two halves as Compose runs them in two containers: the core in a network namespace that is empty,
 * and the network helper beside it. Some NAS kernels let nobody but root make such a namespace. Without that capability the entry point
 * finds another way to keep the core off the network, or says that there is none. Root and every capability are given up for good before the server starts,
 * by this program too.
 *
 * Started as an ordinary user, as Compose does, it only hands over to the entry point.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <netdb.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define ENTRY "/app/apps/server/src/entry.ts"
#define KEEP_OUT "/usr/local/lib/newharness/keep-out.so"
#define THIS_MACHINE "host.docker.internal"

static void refuse(const char *reason) {
  fprintf(stderr, "The server will not start: %s\n", reason);
  exit(78);
}

static void refuse_error(const char *what) {
  fprintf(stderr, "The server will not start: %s (%s). Start the container without --user and --cap-drop, or as an ordinary user with --user.\n", what, strerror(errno));
  exit(78);
}

/* Reads "1026:100". Root is not accepted. Without a setting it is the owner of /data, so that a folder of one's own just works. */
static void find_user(uid_t *user, gid_t *group) {
  const char *text = getenv("NH_USER");
  if (text && *text) {
    unsigned int first, second;
    char rest;
    if (strspn(text, "0123456789:") != strlen(text) || strlen(text) > 21 || sscanf(text, "%u:%u%c", &first, &second, &rest) != 2 || first == 0 || second == 0)
      refuse("NH_USER must be a user and a group number that are not 0, such as 1026:100.");
    *user = first;
    *group = second;
    return;
  }
  struct stat data;
  *user = *group = 10001;
  if (stat("/data", &data) == 0 && data.st_uid != 0) {
    *user = data.st_uid;
    *group = data.st_gid ? data.st_gid : (gid_t)data.st_uid;
  }
}

static int is_empty(const char *path) {
  DIR *folder = opendir(path);
  if (!folder) return 0;
  int entries = 0;
  while (readdir(folder)) entries++;
  closedir(folder);
  return entries <= 2;
}

/* Docker makes a folder that is not there yet as root. Nothing is in it, so it can be given to the server. */
static void hand_over_new_folders(uid_t user, gid_t group) {
  const char *folders[] = { "/data", "/database", "/workspaces" };
  for (size_t i = 0; i < sizeof folders / sizeof folders[0]; i++) {
    struct stat found;
    if (stat(folders[i], &found) == 0 && S_ISDIR(found.st_mode) && found.st_uid == 0 && is_empty(folders[i]) && chown(folders[i], user, group) != 0)
      fprintf(stderr, "%s could not be given to user %u: %s\n", folders[i], (unsigned)user, strerror(errno));
  }
}

/* The machine that runs Docker is the way out of the container. Docker Desktop, and --add-host, know the name already. */
static void name_the_host(void) {
  struct addrinfo *known = NULL;
  if (getaddrinfo(THIS_MACHINE, NULL, NULL, &known) == 0) { freeaddrinfo(known); return; }
  FILE *routes = fopen("/proc/net/route", "r");
  if (!routes) return;
  char line[256];
  unsigned int target, way, mask;
  while (fgets(line, sizeof line, routes)) {
    if (sscanf(line, "%*s %x %x %*s %*s %*s %*s %x", &target, &way, &mask) != 3 || target != 0 || mask != 0 || way == 0) continue;
    int hosts = open("/etc/hosts", O_WRONLY | O_APPEND | O_CLOEXEC);
    if (hosts >= 0) {
      dprintf(hosts, "%u.%u.%u.%u\t" THIS_MACHINE "\n", way & 255, (way >> 8) & 255, (way >> 16) & 255, way >> 24);
      close(hosts);
    }
    break;
  }
  fclose(routes);
}

/* Whether an address in this text has exactly that name. What follows it is a port, a path or the end. */
static int leads_to_this_machine(const char *text) {
  const char *start = "://" THIS_MACHINE;
  for (const char *at = strstr(text, start); at; at = strstr(at + 1, start)) if (strchr(":/\"", at[strlen(start)])) return 1;
  return 0;
}

/* A runner calls its server and nothing else, so it looks this name up only when its server has it: in the join text, or in what it kept from one. */
static int server_is_this_machine(void) {
  static const char letters[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  char plain[4096];
  size_t length = 0;
  const char *join = getenv("NH_JOIN");
  const char *at = join ? strchr(join, '.') : NULL;
  unsigned int bits = 0;
  int held = 0;
  while (at && *++at && length < sizeof plain - 1) {
    const char *letter = strchr(letters, *at);
    if (!letter) break;
    bits = (bits << 6 | (unsigned int)(letter - letters)) & 0xffff;
    held += 6;
    if (held < 8) continue;
    held -= 8;
    plain[length++] = (char)(bits >> held & 255);
  }
  plain[length] = 0;
  if (leads_to_this_machine(plain)) return 1;
  const char *folder = getenv("NH_DATA_DIR");
  char path[4096];
  if (snprintf(path, sizeof path, "%s/runner/identity.json", folder && *folder ? folder : "/data") >= (int)sizeof path) return 0;
  int kept = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (kept < 0) return 0;
  ssize_t got = read(kept, plain, sizeof plain - 1);
  close(kept);
  plain[got > 0 ? got : 0] = 0;
  return leads_to_this_machine(plain);
}

/* Whether a namespace can be made, tried in a process of its own. */
static int can_separate(void) {
  pid_t child = fork();
  if (child == 0) _exit(unshare(CLONE_NEWNET) == 0 ? 0 : 1);
  int status;
  return child > 0 && waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

/* Leaving user 0 clears every capability, and no program started later can get one back. */
static void become(uid_t user, gid_t group) {
  if (setgroups(0, NULL) != 0 || setresgid(group, group, group) != 0 || setresuid(user, user, user) != 0) refuse_error("it cannot become the user in NH_USER");
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) refuse_error("it cannot give up its rights");
  if (setuid(0) == 0 || getuid() != user || geteuid() != user || getgid() != group) refuse("it could not give up its rights.");
  (void)prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
}

static pid_t start(const char *role, int without_network, uid_t user, gid_t group, const sigset_t *signals) {
  pid_t child = fork();
  if (child < 0) refuse_error("it cannot start a process");
  if (child > 0) return child;
  if (without_network && unshare(CLONE_NEWNET) != 0) refuse_error("it cannot keep the part that holds your data off the network");
  become(user, group);
  setenv("NH_ROLE", role, 1);
  setenv("HOME", "/tmp", 1);
  setenv("LD_PRELOAD", KEEP_OUT, 1);
  if (!without_network) {
    /* As in the Compose file, only the core knows how to sign in to the database. */
    const char *names[] = { "NH_DATABASE_NAME", "NH_DATABASE_USER", "NH_DATABASE_PASSWORD", "NH_DATABASE_PASSWORD_FILE", "NH_DATABASE_TLS", "NH_DATABASE_CA_FILE" };
    for (size_t i = 0; i < sizeof names / sizeof names[0]; i++) unsetenv(names[i]);
  }
  sigprocmask(SIG_SETMASK, signals, NULL);
  execlp("node", "node", ENTRY, (char *)NULL);
  perror("node");
  _exit(127);
}

/* The entry point does the rest, in the role it was given or in both. */
static int hand_over(void) {
  setenv("LD_PRELOAD", KEEP_OUT, 1);
  execl("/usr/bin/tini", "tini", "--", "node", ENTRY, (char *)NULL);
  perror("tini");
  return 127;
}

int main(void) {
  if (geteuid() != 0) return hand_over();
  uid_t user;
  gid_t group;
  const char *role = getenv("NH_ROLE");
  find_user(&user, &group);
  hand_over_new_folders(user, group);
  if (!role || strcmp(role, "runner") != 0 || server_is_this_machine()) name_the_host();
  if ((role && *role) || !can_separate()) {
    become(user, group);
    setenv("HOME", "/tmp", 1);
    return hand_over();
  }
  sigset_t waited, before;
  sigemptyset(&waited);
  sigaddset(&waited, SIGCHLD);
  sigaddset(&waited, SIGTERM);
  sigaddset(&waited, SIGINT);
  sigprocmask(SIG_BLOCK, &waited, &before);
  pid_t core = start("core", 1, user, group, &before);
  pid_t network = start("network", 0, user, group, &before);
  become(user, group);
  int answer = -1;
  while (core > 0 || network > 0) {
    int signal = 0;
    if (sigwait(&waited, &signal) != 0) continue;
    int stop = signal != SIGCHLD;
    if (stop && answer < 0) answer = 0;
    int status;
    pid_t ended;
    /* As the first process it also collects what others leave behind. */
    while ((ended = waitpid(-1, &status, WNOHANG)) > 0) {
      if (ended != core && ended != network) continue;
      if (answer < 0) answer = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
      if (ended == core) core = 0; else network = 0;
      stop = 1;
    }
    /* One half ending ends the other, so that Docker restarts the whole. */
    if (stop && core > 0) kill(core, SIGTERM);
    if (stop && network > 0) kill(network, SIGTERM);
  }
  return answer < 0 ? 1 : answer;
}
