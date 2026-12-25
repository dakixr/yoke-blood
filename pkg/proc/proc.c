/* Child processes that outlive the tool call that started them.
 *
 * Each child leads its own session, so one signal reaches every descendant that stayed in it.
 * One thread per child sleeps in poll() until output arrives, the child exits, its time runs out
 * or somebody asks it to stop. It decodes the output to UTF-8 and keeps the last MiB as numbered
 * records. Blood reads those records and never touches the child's descriptors. */
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#else
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef __APPLE__
#include <crt_externs.h>
#include <sys/event.h>
#define environ (*_NSGetEnviron())
#else
#include <sys/syscall.h>
#ifndef SYS_pidfd_open
#define SYS_pidfd_open 434
#endif
#ifndef SYS_close_range
#define SYS_close_range 436
#endif
extern char **environ;
#endif

#include "guard.h"

#define RETAINED_BYTES (1024u * 1024u)
#define READ_BYTES 4096
#define MS 1000000ull
#define TERM_GRACE (500 * MS)
#define KILL_WAIT (1000 * MS)
#define FINAL_DRAIN (900 * MS)

typedef struct record {
    struct record *next;
    uint64_t seq;
    size_t len;
    uint8_t data[];
} record;

typedef struct {
    int fd;
    size_t held;
    uint8_t part[4]; /* the start of a character whose rest has not arrived */
} source;

typedef struct {
    pthread_mutex_t lock;
    pthread_cond_t done;
    pthread_t thread;
    pid_t pid;
    source out[2];
    int input;   /* stdin, or the terminal's master side */
    int exit_fd; /* readable once the leader exits; -1 where the system has no such thing */
    int guard[2];
    int control[2];
    int changed[2];
    int change_pending;
    record *first, *last;
    record *mark; /* the last record read, where the next read usually continues */
    size_t bytes;
    uint64_t next_seq, dropped;
    uint64_t started, deadline, finished_at;
    int tty, exited, reaped, status;
    int stop, timed_out, finished, failed;
} proc;

static uint64_t now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000ull + (uint64_t)t.tv_nsec;
}

/* Output ------------------------------------------------------------------------------------- */

static void notify(proc *p) {
    if (p->change_pending) return;
    p->change_pending = 1;
    ssize_t n = write(p->changed[1], "x", 1);
    (void)n;
}

/* Length of the character at b: positive when whole, 0 when cut short, or minus the length of
 * the longest run that cannot start one. */
static int utf8_at(const uint8_t *b, size_t n) {
    uint8_t c = b[0], low = 0x80, high = 0xbf;
    int len;
    if (c < 0x80) return 1;
    if (c >= 0xc2 && c <= 0xdf) len = 2;
    else if (c >= 0xe0 && c <= 0xef) len = 3;
    else if (c >= 0xf0 && c <= 0xf4) len = 4;
    else return -1;
    if (c == 0xe0) low = 0xa0;
    if (c == 0xed) high = 0x9f;
    if (c == 0xf0) low = 0x90;
    if (c == 0xf4) high = 0x8f;
    for (int i = 1; i < len; i++) {
        if ((size_t)i >= n) return 0;
        if (b[i] < low || b[i] > high) return -i;
        low = 0x80;
        high = 0xbf;
    }
    return len;
}

/* Windows-1252, the fallback for bytes that are not UTF-8. */
static size_t put_legacy(uint8_t *out, uint8_t c) {
    static const uint16_t table[32] = {
        0x20ac, 0xfffd, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160,
        0x2039, 0x0152, 0xfffd, 0x017d, 0xfffd, 0xfffd, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022,
        0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0xfffd, 0x017e, 0x0178};
    unsigned u = c >= 0x80 && c < 0xa0 ? table[c - 0x80] : c;
    if (u < 0x80) {
        out[0] = (uint8_t)u;
        return 1;
    }
    if (u < 0x800) {
        out[0] = (uint8_t)(0xc0 | u >> 6);
        out[1] = (uint8_t)(0x80 | (u & 63));
        return 2;
    }
    out[0] = (uint8_t)(0xe0 | u >> 12);
    out[1] = (uint8_t)(0x80 | (u >> 6 & 63));
    out[2] = (uint8_t)(0x80 | (u & 63));
    return 3;
}

static void keep(proc *p, const uint8_t *data, size_t len) {
    record *r = len ? malloc(sizeof *r + len) : NULL;
    if (r == NULL) return;
    memcpy(r->data, data, len);
    r->len = len;
    r->next = NULL;
    pthread_mutex_lock(&p->lock);
    r->seq = p->next_seq++;
    if (p->last) p->last->next = r;
    else p->first = r;
    p->last = r;
    p->bytes += len;
    while (p->bytes > RETAINED_BYTES) {
        record *old = p->first;
        p->first = old->next;
        if (p->first == NULL) p->last = NULL;
        if (p->mark == old) p->mark = NULL;
        p->bytes -= old->len;
        p->dropped = old->seq;
        free(old);
    }
    notify(p);
    pthread_mutex_unlock(&p->lock);
}

static void decode(proc *p, source *s, const uint8_t *data, size_t len, int final) {
    uint8_t in[READ_BYTES + 4], out[3 * (READ_BYTES + 4)];
    size_t n = s->held, used = 0, i = 0;
    memcpy(in, s->part, n);
    memcpy(in + n, data, len);
    n += len;
    s->held = 0;
    while (i < n) {
        int k = utf8_at(in + i, n - i);
        if (k > 0) {
            memcpy(out + used, in + i, (size_t)k);
            used += (size_t)k;
            i += (size_t)k;
            continue;
        }
        if (k == 0 && !final) {
            s->held = n - i;
            memcpy(s->part, in + i, s->held);
            break;
        }
        for (size_t end = k == 0 ? n : i + (size_t)-k; i < end; i++) used += put_legacy(out + used, in[i]);
    }
    keep(p, out, used);
}

static void close_fd(int *fd) {
    if (*fd >= 0) close(*fd);
    *fd = -1;
}

static void close_source(proc *p, source *s) {
    if (s->fd < 0) return;
    decode(p, s, NULL, 0, 1);
    /* On a terminal, input and output share one descriptor. */
    pthread_mutex_lock(&p->lock);
    if (p->input == s->fd) p->input = -1;
    close_fd(&s->fd);
    pthread_mutex_unlock(&p->lock);
}

/* Lifetime ----------------------------------------------------------------------------------- */

static void check_exit(proc *p) {
    siginfo_t info;
    memset(&info, 0, sizeof info);
    if (p->exited) return;
    if (waitid(P_PID, (id_t)p->pid, &info, WEXITED | WNOHANG | WNOWAIT) == 0 && info.si_pid == p->pid) {
        pthread_mutex_lock(&p->lock);
        p->exited = 1;
        notify(p);
        pthread_mutex_unlock(&p->lock);
        close_fd(&p->exit_fd);
    }
}

/* Until this runs, the process ID and its group cannot be reused. */
static int reap(proc *p) {
    pthread_mutex_lock(&p->lock);
    if (!p->reaped && waitpid(p->pid, &p->status, WNOHANG) == p->pid) p->reaped = p->exited = 1;
    int done = p->reaped;
    pthread_mutex_unlock(&p->lock);
    return done;
}

/* Handles whatever is ready, waiting at most timeout_ms (-1: no limit). */
static void pump(proc *p, int timeout_ms) {
    struct pollfd fds[4];
    source *from[4] = {0};
    nfds_t n = 0;
    int exit_at = -1;
    for (int i = 0; i < 2; i++) {
        if (p->out[i].fd < 0) continue;
        from[n] = &p->out[i];
        fds[n++] = (struct pollfd){.fd = p->out[i].fd, .events = POLLIN};
    }
    if (!p->exited && p->exit_fd >= 0) {
        exit_at = (int)n;
        fds[n++] = (struct pollfd){.fd = p->exit_fd, .events = POLLIN};
    }
    if (!p->stop) fds[n++] = (struct pollfd){.fd = p->control[0], .events = POLLIN};
    if (!p->exited && p->exit_fd < 0 && (timeout_ms < 0 || timeout_ms > 50)) timeout_ms = 50;
    int ready = poll(fds, n, timeout_ms);
    if (ready > 0) {
        for (nfds_t i = 0; i < n; i++) {
            if (from[i] == NULL || fds[i].revents == 0) continue;
            uint8_t buf[READ_BYTES];
            ssize_t got = read(from[i]->fd, buf, sizeof buf);
            if (got > 0) decode(p, from[i], buf, (size_t)got, 0);
            else if (got == 0 || (errno != EAGAIN && errno != EINTR)) close_source(p, from[i]);
        }
    }
    if (exit_at < 0) check_exit(p);
    else if (ready > 0 && fds[exit_at].revents != 0) {
        check_exit(p);
        /* macOS may announce the exit just before the status can be read. */
        if (!p->exited) usleep(1000);
    }
}

static int draining(proc *p) { return p->out[0].fd >= 0 || p->out[1].fd >= 0; }

static void kill_tree(proc *p) {
    pid_t group = p->pid;
    uint64_t until = now_ns() + TERM_GRACE;
    kill(-group, SIGTERM);
    while (now_ns() < until) {
        reap(p);
        if (kill(-group, 0) != 0 && errno == ESRCH) break;
        pump(p, 10);
        if (!draining(p)) usleep(5000);
    }
    if (kill(-group, 0) == 0 || errno != ESRCH) kill(-group, SIGKILL);
    until = now_ns() + KILL_WAIT;
    while (!reap(p) && now_ns() < until) {
        pump(p, 10);
        if (!draining(p)) usleep(5000);
    }
    until = now_ns() + FINAL_DRAIN;
    while (draining(p) && now_ns() < until) pump(p, 20);
}

static void *supervise(void *arg) {
    proc *p = arg;
    for (;;) {
        pthread_mutex_lock(&p->lock);
        int stop = p->stop;
        if (!stop && p->deadline && now_ns() >= p->deadline) stop = p->stop = p->timed_out = 1;
        pthread_mutex_unlock(&p->lock);
        if (stop) {
            kill_tree(p);
            break;
        }
        if (p->exited && !draining(p)) break;
        int wait = -1;
        if (p->deadline) {
            uint64_t now = now_ns(), left = p->deadline > now ? (p->deadline - now) / MS + 1 : 0;
            wait = left > 60000 ? 60000 : (int)left;
        }
        pump(p, wait);
    }
    for (int i = 0; i < 2; i++) close_source(p, &p->out[i]);
    close_fd(&p->guard[1]);
    reap(p);
    pthread_mutex_lock(&p->lock);
    close_fd(&p->input);
    close_fd(&p->exit_fd);
    p->failed = !p->reaped;
    p->finished_at = now_ns();
    p->finished = 1;
    notify(p);
    pthread_cond_broadcast(&p->done);
    pthread_mutex_unlock(&p->lock);
    return NULL;
}

/* Launch ------------------------------------------------------------------------------------- */

/* Descriptors 0 to 2 are the child's standard streams, so ours must be higher. */
static int above_stdio(int fd) {
    if (fd < 0) return fd;
    int high = fcntl(fd, F_DUPFD_CLOEXEC, 3);
    int e = errno;
    close(fd);
    errno = e;
    return high;
}

static int make_pipe(int fds[2]) {
    if (pipe(fds) != 0) return -1;
    fds[0] = above_stdio(fds[0]);
    fds[1] = above_stdio(fds[1]);
    if (fds[0] >= 0 && fds[1] >= 0) return 0;
    close_fd(&fds[0]);
    close_fd(&fds[1]);
    return -1;
}

static int make_terminal(int *master, int *slave) {
    *master = above_stdio(posix_openpt(O_RDWR | O_NOCTTY));
    if (*master < 0 || grantpt(*master) != 0 || unlockpt(*master) != 0) return -1;
    const char *name = ptsname(*master);
    *slave = name ? above_stdio(open(name, O_RDWR | O_NOCTTY)) : -1;
    return *slave < 0 ? -1 : 0;
}

static void set_nonblocking(int fd) { fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK); }

/* Splits NUL-terminated strings into a NULL-terminated array. */
static char **split(const uint8_t *data, size_t len) {
    size_t n = 0;
    for (size_t i = 0; i < len; i++) n += data[i] == 0;
    char **out = calloc(n + 1, sizeof *out);
    if (out == NULL || n == 0 || data[len - 1] != 0) return out;
    out[0] = (char *)data;
    for (size_t i = 0, k = 1; i + 1 < len; i++) {
        if (data[i] == 0) out[k++] = (char *)data + i + 1;
    }
    return out;
}

/* The NUL-separated files to try, in PATH order. */
static char *candidates(const char *program, char **env) {
    if (strchr(program, '/')) {
        char *one = calloc(strlen(program) + 2, 1);
        return one ? strcpy(one, program) : NULL;
    }
    const char *path = "/bin:/usr/bin";
    for (; *env; env++) {
        if (strncmp(*env, "PATH=", 5) == 0) path = *env + 5;
    }
    size_t parts = 1;
    for (const char *c = path; *c; c++) parts += *c == ':';
    char *out = calloc(strlen(path) + parts * (strlen(program) + 3) + 1, 1), *w = out;
    if (out == NULL) return NULL;
    for (const char *c = path;;) {
        size_t n = strcspn(c, ":");
        memcpy(w, n ? c : ".", n ? n : 1);
        w += n ? n : 1;
        *w++ = '/';
        w = strcpy(w, program) + strlen(program) + 1;
        if (c[n] == 0) return out;
        c += n + 1;
    }
}

/* Runs between fork and exec: only async-signal-safe calls. */
static void run_child(const int io[3], int report, int guard, const char *cwd, const char *files, char **argv, char **env) {
    int32_t why[2] = {0, 0};
    if (setsid() < 0) _exit(126);
    guard_group(guard);
    for (int i = 0; i < 3; i++) dup2(io[i], i);
    if (report != 3) dup2(report, 3);
    fcntl(3, F_SETFD, FD_CLOEXEC);
#ifndef __APPLE__
    if (syscall(SYS_close_range, 4u, ~0u, 0u) != 0)
#endif
    {
        int max = getdtablesize();
        for (int fd = 4; fd < (max > 0 && max < 10240 ? max : 10240); fd++) close(fd);
    }
    sigset_t none;
    sigemptyset(&none);
    /* exec keeps ignored signals ignored. This program may ignore some: a shell starts background
     * jobs without SIGINT, and Blood's signal watcher ignores what it watches on macOS. */
    for (int s = 1; s < NSIG; s++) signal(s, SIG_DFL);
    sigprocmask(SIG_SETMASK, &none, NULL);
    if (chdir(cwd) != 0) {
        why[0] = errno;
        why[1] = 1;
    } else {
        for (const char *f = files; *f; f += strlen(f) + 1) {
            execve(f, argv, env);
            if (errno != ENOENT && errno != ENOTDIR && why[0] == 0) why[0] = errno;
        }
        if (why[0] == 0) why[0] = ENOENT;
    }
    ssize_t n = write(3, why, sizeof why);
    (void)n;
    _exit(127);
}

static int open_exit_fd(pid_t pid) {
#ifdef __APPLE__
    int queue = above_stdio(kqueue());
    struct kevent ev;
    EV_SET(&ev, pid, EVFILT_PROC, EV_ADD, NOTE_EXIT, 0, NULL);
    if (queue >= 0 && kevent(queue, &ev, 1, NULL, 0, NULL) != 0) close_fd(&queue);
    return queue;
#else
    return above_stdio((int)syscall(SYS_pidfd_open, pid, 0));
#endif
}

static void discard(proc *p) {
    for (int i = 0; i < 2; i++) {
        if (p->out[i].fd == p->input) p->input = -1;
        close_fd(&p->out[i].fd);
        close_fd(&p->guard[i]);
        close_fd(&p->control[i]);
        close_fd(&p->changed[i]);
    }
    close_fd(&p->input);
    close_fd(&p->exit_fd);
    while (p->first) {
        record *r = p->first;
        p->first = r->next;
        free(r);
    }
    pthread_cond_destroy(&p->done);
    pthread_mutex_destroy(&p->lock);
    free(p);
}

/* Starts a program. On failure returns 0 with errno in *error, and *in_cwd set when the working
 * directory was at fault. */
uint64_t yoke_proc_launch(const uint8_t *args, size_t args_len, const uint8_t *vars, size_t vars_len,
                          const uint8_t *cwd, size_t cwd_len, int32_t tty, uint64_t timeout_ms,
                          int32_t *error, int32_t *in_cwd) {
    *error = EINVAL;
    *in_cwd = 0;
    if (args_len == 0 || args[args_len - 1] || cwd_len == 0 || cwd[cwd_len - 1]) return 0;
    if (vars_len && vars[vars_len - 1]) return 0;
    proc *p = calloc(1, sizeof *p);
    char **argv = split(args, args_len), **env = split(vars, vars_len);
    char *files = argv && env ? candidates(argv[0], env) : NULL;
    int io[3] = {-1, -1, -1}, report[2] = {-1, -1};
    int32_t why[2] = {0, 0};
    pid_t pid = -1;
    if (p == NULL || files == NULL) {
        *error = ENOMEM;
        free(p);
        p = NULL;
        goto out;
    }
    p->out[0].fd = p->out[1].fd = p->input = p->exit_fd = -1;
    p->control[0] = p->control[1] = p->changed[0] = p->changed[1] = -1;
    p->guard[0] = p->guard[1] = -1;
    p->next_seq = 1;
    p->tty = tty;
    pthread_mutex_init(&p->lock, NULL);
    pthread_cond_init(&p->done, NULL);

    int ok = make_pipe(p->guard) == 0 && make_pipe(p->control) == 0 && make_pipe(p->changed) == 0 && make_pipe(report) == 0;
    if (ok && tty) {
        ok = make_terminal(&p->out[0].fd, &io[0]) == 0;
        p->input = p->out[0].fd;
        if (ok) ok = (io[1] = fcntl(io[0], F_DUPFD_CLOEXEC, 3)) >= 0 && (io[2] = fcntl(io[0], F_DUPFD_CLOEXEC, 3)) >= 0;
    } else if (ok) {
        int in[2] = {-1, -1}, out[2] = {-1, -1}, err[2] = {-1, -1};
        ok = make_pipe(in) == 0 && make_pipe(out) == 0 && make_pipe(err) == 0;
        io[0] = in[0], io[1] = out[1], io[2] = err[1];
        p->input = in[1], p->out[0].fd = out[0], p->out[1].fd = err[0];
    }
    if (ok) {
        set_nonblocking(p->input);
        set_nonblocking(p->out[0].fd);
        if (!tty) set_nonblocking(p->out[1].fd);
        set_nonblocking(p->changed[0]);
        set_nonblocking(p->changed[1]);
        p->started = now_ns();
        p->deadline = timeout_ms ? p->started + timeout_ms * MS : 0;
        pid = fork();
        if (pid == 0) run_child(io, report[1], p->guard[0], (const char *)cwd, files, argv, env);
        ok = pid > 0;
    }
    if (!ok) *error = errno;
    close_fd(&p->guard[0]);
    close_fd(&report[1]);
    for (int i = 0; i < 3; i++) close_fd(&io[i]);
    if (ok) {
        ssize_t n;
        do n = read(report[0], why, sizeof why);
        while (n < 0 && errno == EINTR);
        if (n == (ssize_t)sizeof why) {
            waitpid(pid, NULL, 0);
            *error = why[0];
            *in_cwd = why[1];
            ok = 0;
        }
    }
    if (ok) {
        sigset_t all, old;
        p->pid = pid;
        p->exit_fd = open_exit_fd(pid);
        check_exit(p);
        sigfillset(&all);
        pthread_sigmask(SIG_SETMASK, &all, &old);
        int e = pthread_create(&p->thread, NULL, supervise, p);
        pthread_sigmask(SIG_SETMASK, &old, NULL);
        if (e != 0) {
            kill(-pid, SIGKILL);
            waitpid(pid, NULL, 0);
            *error = e;
            ok = 0;
        }
    }
    if (!ok) {
        discard(p);
        p = NULL;
    }
out:
    close_fd(&report[0]);
    free(files);
    free(argv);
    free(env);
    return (uint64_t)(uintptr_t)p;
}

/* Access ------------------------------------------------------------------------------------- */

static proc *of(uint64_t h) { return (proc *)(uintptr_t)h; }

enum { FINISHED, EXIT_CODE, TIMED_OUT, FAILED, LEADER_EXITED, ELAPSED_NS, LATEST_SEQ, DROPPED_SEQ, TTY, PID, FIELDS };

void yoke_proc_state(uint64_t h, int64_t *out, size_t len) {
    proc *p = of(h);
    if (len < FIELDS) return;
    pthread_mutex_lock(&p->lock);
    out[FINISHED] = p->finished;
    out[EXIT_CODE] = !p->reaped ? 0 : WIFEXITED(p->status) ? WEXITSTATUS(p->status) : -WTERMSIG(p->status);
    out[TIMED_OUT] = p->timed_out;
    out[FAILED] = p->failed;
    out[LEADER_EXITED] = p->exited;
    out[TTY] = p->tty;
    out[PID] = p->pid;
    out[ELAPSED_NS] = (int64_t)((p->finished ? p->finished_at : now_ns()) - p->started);
    out[LATEST_SEQ] = (int64_t)(p->next_seq - 1);
    out[DROPPED_SEQ] = (int64_t)p->dropped;
    pthread_mutex_unlock(&p->lock);
}

/* Copies the first retained record after `after`. Returns its length, or -1 when there is none. */
int64_t yoke_proc_record(uint64_t h, uint64_t after, uint64_t *seq, uint8_t *out, size_t len) {
    proc *p = of(h);
    int64_t n = -1;
    pthread_mutex_lock(&p->lock);
    record *r = p->mark && p->mark->seq <= after ? p->mark : p->first;
    if (after >= p->next_seq - 1) r = NULL;
    while (r && r->seq <= after) r = r->next;
    if (r && r->len <= len) {
        p->mark = r;
        memcpy(out, r->data, r->len);
        *seq = r->seq;
        n = (int64_t)r->len;
    }
    pthread_mutex_unlock(&p->lock);
    return n;
}

/* Writes without waiting. Returns the bytes taken, 0 when the pipe is full, or -errno. */
int64_t yoke_proc_write(uint64_t h, const uint8_t *data, size_t len) {
    proc *p = of(h);
    sigset_t pipe_set, old, pending;
    sigemptyset(&pipe_set);
    sigaddset(&pipe_set, SIGPIPE);
    pthread_sigmask(SIG_BLOCK, &pipe_set, &old);
    pthread_mutex_lock(&p->lock);
    ssize_t n = p->input < 0 ? (errno = EBADF, -1) : write(p->input, data, len);
    int e = errno;
    pthread_mutex_unlock(&p->lock);
    if (n < 0 && e == EPIPE && sigpending(&pending) == 0 && sigismember(&pending, SIGPIPE)) {
        int sig;
        sigwait(&pipe_set, &sig);
    }
    pthread_sigmask(SIG_SETMASK, &old, NULL);
    if (n >= 0) return n;
    return e == EAGAIN || e == EINTR ? 0 : -(int64_t)e;
}

void yoke_proc_interrupt(uint64_t h) {
    proc *p = of(h);
    pthread_mutex_lock(&p->lock);
    if (!p->exited) kill(-p->pid, SIGINT);
    pthread_mutex_unlock(&p->lock);
}

/* Asks for the whole tree to end and waits for that. Returns 0 if a process survived. */
int32_t yoke_proc_terminate(uint64_t h) {
    proc *p = of(h);
    pthread_mutex_lock(&p->lock);
    if (!p->finished && !p->stop) {
        p->stop = 1;
        ssize_t n = write(p->control[1], "x", 1);
        (void)n;
    }
    while (!p->finished) pthread_cond_wait(&p->done, &p->lock);
    int ok = !p->failed;
    pthread_mutex_unlock(&p->lock);
    return ok;
}

/* A descriptor that turns readable when output arrives or the state changes. */
int32_t yoke_proc_changes(uint64_t h) { return of(h)->changed[0]; }

void yoke_proc_settle(uint64_t h) {
    proc *p = of(h);
    uint8_t buf[8];
    pthread_mutex_lock(&p->lock);
    while (read(p->changed[0], buf, sizeof buf) > 0) {}
    p->change_pending = 0;
    pthread_mutex_unlock(&p->lock);
}

/* Observers borrow handles only while holding this lock. The process pump
 * never uses it, so waiting for termination from an observer is safe. */
static pthread_mutex_t registry = PTHREAD_MUTEX_INITIALIZER;
static struct { uint64_t handle, number; char *meta; } slots[128];
void yoke_proc_lock(void) { pthread_mutex_lock(&registry); }
void yoke_proc_unlock(void) { pthread_mutex_unlock(&registry); }
void yoke_proc_register(uint64_t h, uint64_t number, const char *meta, size_t len) {
    if (len >= 65536) return;
    yoke_proc_lock();
    for (int i=0; i<128; ++i) if (!slots[i].handle) {
        slots[i].meta = strndup(meta,len);
        slots[i].number = number;
        slots[i].handle = h;
        break;
    }
    yoke_proc_unlock();
}
uint64_t yoke_proc_slot(uint64_t i, uint64_t *number, char *out, size_t len) {
    if (i>=128 || !slots[i].meta || strlen(slots[i].meta)>=len) return 0;
    *number = slots[i].number;
    strcpy(out,slots[i].meta);
    return slots[i].handle;
}

void yoke_proc_release(uint64_t h) {
    yoke_proc_lock();
    for (int i=0; i<128; ++i) if (slots[i].handle==h) {
        free(slots[i].meta);
        slots[i].meta = NULL;
        slots[i].handle = 0;
    }
    yoke_proc_unlock();
    proc *p = of(h);
    yoke_proc_terminate(h);
    pthread_join(p->thread, NULL);
    discard(p);
}

/* Copies this program's environment as NUL-terminated entries. Returns the size it needs. */
uint64_t yoke_proc_environment(uint8_t *out, size_t len) {
    size_t used = 0;
    for (char **e = environ; *e; e++) {
        size_t n = strlen(*e) + 1;
        if (used + n <= len) memcpy(out + used, *e, n);
        used += n;
    }
    return used;
}

uint64_t yoke_proc_error_text(int32_t code, uint8_t *out, size_t len) {
    const char *text = strerror(code);
    size_t n = strlen(text);
    if (n > len) n = len;
    memcpy(out, text, n);
    return n;
}
