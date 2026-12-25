// Local descriptors only. The worker waits for either an SSE read or a UI command.
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#else
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

void ya_close(int fd) { if (fd >= 0) close(fd); }

static int setup(int fd) {
    return fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 && fcntl(fd, F_SETFL, O_NONBLOCK) == 0;
}

int ya_pipe(int *out) {
    int p[2];
    if (pipe(p)) return -1;
    if (!setup(p[0]) || !setup(p[1])) {
        close(p[0]); close(p[1]);
        return -1;
    }
    *out = p[1];
    return p[0];
}

void ya_wake(int fd) {
    while (write(fd, ".", 1) < 0 && errno == EINTR) {}
}

static volatile sig_atomic_t interrupted;
static struct sigaction previous;
static void interrupt(int sig) { interrupted = sig; }
int ya_signal(int action) {
    if (action == 1) {
        struct sigaction sa = {0};
        sa.sa_handler = interrupt;
        sigemptyset(&sa.sa_mask);
        interrupted = 0;
        return sigaction(SIGINT, &sa, &previous);
    }
    if (action == -1) return sigaction(SIGINT, &previous, NULL);
    return interrupted;
}

int ya_wait(int fd, int commands, int ms) {
    struct pollfd fds[] = {{fd, POLLIN, 0}, {commands, POLLIN, 0}};
    int n = poll(fds, 2, ms);
    if (n < 0 && errno == EINTR) return 0;
    if (n <= 0) return n;
    if (fds[1].revents) {
        char buf[256];
        (void)read(commands, buf, sizeof buf);
    }
    return fds[0].revents ? 1 : 0;
}

static int writable(int fd) {
    struct pollfd p = {fd, POLLOUT, 0};
    return poll(&p, 1, 5000) == 1 && (p.revents & POLLOUT);
}

int ya_open(const char *path, size_t len, int port, const char *data, size_t n) {
    struct sockaddr_un un = {.sun_family = AF_UNIX};
    struct sockaddr_in ip = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    if (len >= sizeof un.sun_path || (!len && (port < 1 || port > 65535))) return -1;
    if (len) {
        if (path[0] != '/' || memchr(path, 0, len)) return -1;
        memcpy(un.sun_path, path, len);
    } else ip.sin_port = htons(port);
    int fd = socket(len ? AF_UNIX : AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    if (!setup(fd)) goto error;
    if (connect(fd, len ? (struct sockaddr *)&un : (struct sockaddr *)&ip,
                len ? sizeof un : sizeof ip) < 0) {
        int err = 0;
        socklen_t sz = sizeof err;
        if (errno != EINPROGRESS || !writable(fd) ||
            getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &sz) || err) goto error;
    }
    // Never hand the client's environment to a foreign Unix peer.
    if (len) {
#ifdef __APPLE__
        uid_t uid;
        gid_t gid;
        if (getpeereid(fd, &uid, &gid) || uid != geteuid()) goto error;
#else
        struct ucred cred;
        socklen_t size = sizeof cred;
        if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &cred, &size) ||
            size != sizeof cred || cred.uid != geteuid()) goto error;
#endif
    }
    while (n) {
        ssize_t sent = send(fd, data, n, MSG_NOSIGNAL);
        if (sent < 0 && errno == EINTR) continue;
        if (sent < 0 && errno == EAGAIN && writable(fd)) continue;
        if (sent <= 0) goto error;
        data += sent;
        n -= sent;
    }
    return fd;
error:
    close(fd);
    return -1;
}

int64_t ya_read(int fd, char *out, size_t size) {
    return recv(fd, out, size, 0);
}
