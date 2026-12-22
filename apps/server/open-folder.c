/*
 * PostgreSQL starts only when its folder's permissions are exactly 0700 or 0750. Storage that keeps access lists of its own, as many NAS
 * systems do, shows 0777 whatever is set, although PostgreSQL can use the folder. Loaded into PostgreSQL on such storage only, this answers
 * "private" when it asks about the one folder named in NH_OPEN_FOLDER, or that name with ".new". It changes no permission and no other answer.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

static int is_ours(const char *path) {
  const char *folder = getenv("NH_OPEN_FOLDER");
  size_t length = folder ? strlen(folder) : 0;
  return length && path && strncmp(path, folder, length) == 0 && (path[length] == '\0' || strcmp(path + length, ".new") == 0);
}

int stat(const char *restrict path, struct stat *restrict found) {
  static int (*real)(const char *, struct stat *);
  if (!real) real = (int (*)(const char *, struct stat *))dlsym(RTLD_NEXT, "stat");
  int result = real(path, found);
  if (result == 0 && S_ISDIR(found->st_mode) && is_ours(path)) found->st_mode &= ~(mode_t)077;
  return result;
}

int stat64(const char *restrict path, struct stat64 *restrict found) {
  static int (*real)(const char *, struct stat64 *);
  if (!real) real = (int (*)(const char *, struct stat64 *))dlsym(RTLD_NEXT, "stat64");
  int result = real(path, found);
  if (result == 0 && S_ISDIR(found->st_mode) && is_ours(path)) found->st_mode &= ~(mode_t)077;
  return result;
}
