/*
 * Loaded into the processes that can use the network or that hold people's data. Other processes of the same user can then not read or
 * change their memory, nor open their environment and files. The kernel forgets this when a program starts, hence a library and not a setting.
 */
#include <sys/prctl.h>

__attribute__((constructor)) static void keep_out(void) { prctl(PR_SET_DUMPABLE, 0, 0, 0, 0); }
