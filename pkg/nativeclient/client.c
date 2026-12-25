// Reuse the terminal's nonblocking, same-user Unix socket transport.
#define ya_close bn_close
#define ya_wait bn_wait
#define ya_open bn_open
#define ya_read bn_read
#define ya_pipe bn_unused_pipe
#define ya_signal bn_unused_signal
#define ya_wake bn_unused_wake
#include "../attach/socket.c"
#include <sys/wait.h>
#include <time.h>

// Finder lacks shell provider settings. Start the installed CLI from the user's
// interactive shell. No workspace, prompt or model strings enter the command.
int bn_start(const char *path, size_t len) {
    static const char command[] =
        "export PATH=\"$HOME/.local/bin:$HOME/.vite-plus/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin\"; "
        "for exe in \"$HOME/.local/bin/byoke\" /opt/homebrew/bin/byoke /usr/local/bin/byoke; do "
        "if [ -x \"$exe\" ]; then exec \"$exe\" serve --daemon; fi; done; exit 127";
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        if (setsid() < 0) _exit(1);
        pid_t grandchild = fork();
        if (grandchild != 0) _exit(grandchild < 0 ? 1 : 0);
        int fd = open("/dev/null", O_RDWR);
        if (fd < 0 || chdir("/")) _exit(1);
        for (int i = 0; i < 3; i++) if (dup2(fd, i) < 0) _exit(1);
        if (fd > 2) close(fd);
#ifdef __APPLE__
        char *argv[] = {"/bin/zsh", "-ic", (char *)command, NULL};
#else
        char *argv[] = {"/bin/sh", "-c", (char *)command, NULL};
#endif
        execv(argv[0], argv);
        _exit(1);
    }
    int status;
    while (waitpid(pid, &status, 0) < 0) if (errno != EINTR) return -1;
    if (status != 0) return -1;
    // Never replay the original request. A probe cannot mutate state.
    const struct timespec pause = {0, 40000000};
    for (int n = 0; n < 100; ++n) {
        nanosleep(&pause, NULL);
        int fd = bn_open(path, len, 0, "", 0);
        if (fd >= 0) { bn_close(fd); return 0; }
    }
    return -1;
}
