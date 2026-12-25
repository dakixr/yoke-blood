// Unix process groups, nonblocking pipes and private atomic config replacement.
// The Blood manager owns each handle under its mutex.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/syscall.h>
#endif

#include "../proc/guard.h"

static char *path_copy(const char *p, size_t n) {
    return n && !memchr(p, 0, n) ? strndup(p, n) : NULL;
}

static int inside(const char *path, const char *base) {
    size_t n = strlen(base);
    return !strncmp(path, base, n) && (!path[n] || path[n] == '/');
}

int32_t yoke_mcp_save(const char *d, size_t dn, const char *h, size_t hn,
                      const char *data, size_t n) {
    char *dir = path_copy(d, dn), *home = path_copy(h, hn);
    char legacy[PATH_MAX], resolved[PATH_MAX], target[PATH_MAX];
    int ok = 0, fd = -1, parent = -1;
    char tmp[64] = "";
    if (!dir || !home || !realpath(home, resolved) ||
        snprintf(legacy, sizeof legacy, "%s/.yoke", resolved) >= (int)sizeof legacy) goto done;
    // Resolve the existing parent before creating even a directory.
    char *slash = strrchr(dir, '/');
    if (!slash) goto done;
    *slash = 0;
    if (!realpath(*dir ? dir : "/", target)) goto done;
    *slash = '/';
    if (inside(target, legacy)) goto done;
    if (!strcmp(target, resolved) && !strcmp(slash, "/.yoke")) goto done;
    if (realpath(legacy, resolved) && inside(target, resolved)) goto done;
    if (mkdir(dir, 0700) && errno != EEXIST) goto done;
    parent = open(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (parent < 0 || !realpath(dir, target) || inside(target, legacy)) goto done;
    if (realpath(legacy, resolved) && inside(target, resolved)) goto done;
    for (int i = 0; i < 128; i++) {
        snprintf(tmp, sizeof tmp, ".mcp-%ld-%d.tmp", (long)getpid(), i);
        fd = openat(parent, tmp, O_WRONLY | O_CLOEXEC | O_CREAT | O_EXCL, 0600);
        if (fd >= 0 || errno != EEXIST) break;
    }
    if (fd < 0) goto done;
    while (n) {
        ssize_t r = write(fd, data, n);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) goto done;
        data += r;
        n -= r;
    }
    ok = !fsync(fd) && !renameat(parent, tmp, parent, "mcp.json");
done:
    if (fd >= 0) {
        if (!ok) unlinkat(parent, tmp, 0);
        close(fd);
    }
    if (parent >= 0) close(parent);
    free(dir);
    free(home);
    return ok;
}

typedef struct {
    pid_t pid;
    int input, output, errors, guard;
    char tail[8192];
    size_t used;
} Child;

static char **unpack(const char *p, size_t len) {
    if (len && p[len - 1]) return NULL;
    size_t count = 0;
    for (size_t i = 0; i < len; i++) count += !p[i];
    char **v = calloc(count + 1, sizeof *v);
    if (!v) return NULL;
    for (size_t i = 0; i < count; i++) {
        v[i] = (char *)p;
        p += strlen(p) + 1;
    }
    return v;
}

static void close_extra(long maxfd) {
#ifdef __linux__
#ifdef SYS_close_range
    if (!syscall(SYS_close_range, 3u, ~0u, 0u)) return;
#endif
#endif
    for (long i = 3; i < maxfd; i++) close((int)i);
}

uint64_t yoke_mcp_start(const char *cwd, size_t cn, const char *args, size_t an,
                        const char *env, size_t en) {
    char *dir = path_copy(cwd, cn), **av = unpack(args, an), **ev = unpack(env, en);
    int f[8] = {-1,-1,-1,-1,-1,-1,-1,-1};
    Child *c = calloc(1, sizeof *c);
    char *paths = NULL, **commands = NULL;
    long maxfd = sysconf(_SC_OPEN_MAX);
    if (!dir || !av || !av[0] || !ev || !c || maxfd < 0) goto fail;
    // Resolve PATH in the child's cwd, using only the filtered environment.
    const char *path = "/bin:/usr/bin";
    for (size_t i = 0; ev[i]; i++) if (!strncmp(ev[i], "PATH=", 5)) path = ev[i] + 5;
    size_t count = 1;
    for (const char *p = path; *p; p++) count += *p == ':';
    commands = calloc(count + 1, sizeof *commands);
    paths = strdup(path);
    if (!commands || !paths) goto fail;
    if (strchr(av[0], '/')) {
        if (!(commands[0] = strdup(av[0]))) goto fail;
    } else {
        char *rest = paths;
        for (size_t i = 0; i < count; i++) {
            char *part = strsep(&rest, ":");
            if (asprintf(&commands[i], "%s/%s", *part ? part : ".", av[0]) < 0) goto fail;
        }
    }
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, f) || pipe(f+2) || pipe(f+4) || pipe(f+6)) goto fail;
    for (int i = 0; i < 8; i++) {
        if (f[i] < 3 || fcntl(f[i], F_SETFD, FD_CLOEXEC)) goto fail;
        if (i < 6 && !(i % 2) && fcntl(f[i], F_SETFL, O_NONBLOCK)) goto fail;
    }
#ifdef SO_NOSIGPIPE
    int yes = 1;
    if (setsockopt(f[0], SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof yes)) goto fail;
#endif
    c->pid = fork();
    if (c->pid < 0) goto fail;
    if (!c->pid) {
        if (setpgid(0, 0) || chdir(dir) || dup2(f[1], 0) < 0 ||
            dup2(f[3], 1) < 0 || dup2(f[5], 2) < 0) _exit(126);
        guard_group(f[6]);
        close_extra(maxfd);
        for (size_t i = 0; commands[i]; i++) execve(commands[i], av, ev);
        _exit(127);
    }
    setpgid(c->pid, c->pid);
    c->guard = f[7];
    f[7] = -1;
    c->input = f[0];
    c->output = f[2];
    c->errors = f[4];
    f[0] = f[2] = f[4] = -1;
    goto done;
fail:
    free(c);
    c = NULL;
done:
    for (int i = 0; i < 8; i++) if (f[i] >= 0) close(f[i]);
    if (commands) for (size_t i = 0; commands[i]; i++) free(commands[i]);
    free(commands);
    free(paths);
    free(dir);
    free(av);
    free(ev);
    return (uintptr_t)c;
}

static void drain(Child *c) {
    char buf[4096];
    for (int i = 0; i < 16 && c->errors >= 0; i++) {
        ssize_t n = read(c->errors, buf, sizeof buf);
        if (!n) { close(c->errors); c->errors = -1; }
        if (n <= 0) break;
        if (c->used + n > sizeof c->tail) {
            size_t drop = c->used + n - sizeof c->tail;
            memmove(c->tail, c->tail + drop, c->used - drop);
            c->used -= drop;
        }
        memcpy(c->tail + c->used, buf, n);
        c->used += n;
    }
}

uint64_t yoke_mcp_errors(uint64_t h, char *out, size_t len) {
    Child *c = (Child *)(uintptr_t)h;
    drain(c);
    size_t n = c->used < len ? c->used : len;
    memcpy(out, c->tail + c->used - n, n);
    return n;
}

int64_t yoke_mcp_send(uint64_t h, const char *p, size_t len) {
    Child *c = (Child *)(uintptr_t)h;
    ssize_t n = send(c->input, p, len, MSG_NOSIGNAL);
    if (n < 0 && (errno == EAGAIN || errno == EINTR)) {
        drain(c);
        struct pollfd fd = {c->input, POLLOUT, 0};
        poll(&fd, 1, 5);
        return 0;
    }
    return n;
}

int64_t yoke_mcp_read(uint64_t h, char *p, size_t len, int32_t ms) {
    Child *c = (Child *)(uintptr_t)h;
    struct pollfd fds[] = {{c->output, POLLIN, 0}, {c->errors, POLLIN, 0}};
    if (poll(fds, 2, ms) < 0) return errno == EINTR ? 0 : -1;
    if (fds[1].revents) drain(c);
    if (!fds[0].revents) return 0;
    ssize_t n = read(c->output, p, len);
    if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 0;
    return n > 0 ? n : -1;
}

void yoke_mcp_close(uint64_t h) {
    Child *c = (Child *)(uintptr_t)h;
    close(c->input);
    // Allow a cooperative peer to consume a final cancellation before TERM.
    struct pollfd eof = {c->output, POLLIN, 0};
    poll(&eof, 1, 40);
    kill(-c->pid, SIGTERM);
    // Keep the leader unreaped until after the group kill to prevent PID reuse.
    for (int i = 0; i < 20; i++) {
        siginfo_t info = {0};
        if (!waitid(P_PID, c->pid, &info, WEXITED | WNOHANG | WNOWAIT) && info.si_pid) break;
        usleep(10000);
    }
    kill(-c->pid, SIGKILL);
    kill(c->pid, SIGKILL);
    while (waitpid(c->pid, NULL, 0) < 0 && errno == EINTR) {}
    close(c->guard);
    close(c->output);
    if (c->errors >= 0) close(c->errors);
    free(c);
}
