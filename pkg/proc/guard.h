/* Called in a new process group before exec. The guard stays in that group,
 * so its ID cannot be recycled. Only the worker keeps the write end open.
 * A crash, SIGKILL or normal handle cleanup closes it and ends the group. */
static void guard_group(int reader) {
    pid_t guard = fork();
    if (guard < 0) _exit(126);
    if (guard) return;
    /* An interactive command can catch an interrupt and keep running. */
    sigset_t blocked;
    sigemptyset(&blocked);
    sigaddset(&blocked, SIGINT);
    sigprocmask(SIG_BLOCK, &blocked, NULL);
    if (dup2(reader, 0) < 0) {
        kill(0, SIGKILL);
        _exit(126);
    }
#ifdef __linux__
#ifdef SYS_close_range
    if (syscall(SYS_close_range, 1u, ~0u, 0u))
#endif
#endif
    {
        int max = getdtablesize();
        for (int i = 1; i < max; i++) close(i);
    }
    char byte;
    while (read(0, &byte, 1) < 0 && errno == EINTR) {}
    kill(0, SIGKILL);
    _exit(0);
}
