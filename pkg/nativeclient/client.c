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

int64_t bn_now(void) { return (int64_t)time(NULL); }

int64_t bn_minutes(int64_t epoch) {
    time_t when = (time_t)epoch;
    struct tm tm;
    if (!localtime_r(&when, &tm)) return -1;
    return tm.tm_hour * 60 + tm.tm_min;
}

#ifndef __APPLE__
// The app is macOS only. These keep the package checkable on Linux.
int64_t bn_composer(double x, double y, double width, double height, uint32_t ink, uint32_t caret,
                    const uint8_t *draft, size_t length) {
    (void)x; (void)y; (void)width; (void)height; (void)ink; (void)caret; (void)draft; (void)length;
    return -1;
}
int32_t bn_composer_fd(void) { return -1; }
int32_t bn_composer_event(void) { return 0; }
int64_t bn_composer_text(uint8_t *output, size_t capacity) { (void)output; (void)capacity; return -1; }
void bn_composer_focus(void) {}
int64_t bn_advance(int32_t face, int32_t character) { (void)face; (void)character; return 600; }
int32_t bn_diagram_draw(const uint8_t *source, size_t length, const uint8_t *theme, size_t theme_length) {
    (void)source; (void)length; (void)theme; (void)theme_length;
    return 0;
}
int32_t bn_diagram_open(const uint8_t *source, size_t length, const uint8_t *theme, size_t theme_length) {
    return bn_diagram_draw(source, length, theme, theme_length);
}
int32_t bn_diagram_state(void) { return 0; }
int32_t bn_diagram_width(void) { return 0; }
int32_t bn_diagram_height(void) { return 0; }
int32_t bn_diagram_points(void) { return 0; }
int32_t bn_diagram_take(uint8_t *output, size_t capacity) { (void)output; (void)capacity; return 0; }
#endif
