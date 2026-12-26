// Descriptor ownership, peer credentials and subprocess isolation for the Blood event loop.
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#include <mach-o/dyld.h>
#include <crt_externs.h>
#define environ (*_NSGetEnviron())
#else
#define _GNU_SOURCE
#include <sys/prctl.h>
#endif
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <sys/resource.h>
#include <netinet/in.h>
#include <fcntl.h>
#include <unistd.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <limits.h>
#include <errno.h>
#include <strings.h>
#include <time.h>

struct asset { const char *path, *mime, *data; size_t len; };
#include "assets.h"

// Clients share a number of connections. Workers take as many as the computer has.
enum { CLIENTS=334, FILES=65536, SPARE=32, MAX_PENDING=32*1024*1024 };
static struct pollfd *fds;
static struct peer {
    int local, closing, seen, control;
    pid_t pid;
    char *data;
    size_t off, len;
    time_t since;
} *peers;
static int size;
static struct rlimit files;
static size_t pending;
static int lockfd=-1;
static char sockpath[108], info[PATH_MAX], exe[PATH_MAX];
static volatile sig_atomic_t stopping;
static void stop(int sig) { stopping=sig; }

static int executable(void) {
#ifdef __APPLE__
    uint32_t size=sizeof(exe);
    return _NSGetExecutablePath(exe,&size);
#else
    ssize_t n=readlink("/proc/self/exe",exe,sizeof(exe)-1);
    if(n<=0 || n>=PATH_MAX-1) return -1;
    exe[n]=0;
    return 0;
#endif
}
static int setup(int i,int fd) {
    if(fd<0) return -1;
    if(fcntl(fd,F_SETFD,FD_CLOEXEC)<0 || fcntl(fd,F_SETFL,O_NONBLOCK)<0) {close(fd); return -1;}
    fds[i]=(struct pollfd){fd,POLLIN,0};
    peers[i]=(struct peer){.since=time(NULL)};
    return i;
}
// Moves both tables, so nothing may point into them across a call.
static int grow(void) {
    int more=size?size*2:64;
    struct pollfd *f=realloc(fds,(size_t)more*sizeof(*f));
    if(!f) return -1;
    fds=f;
    struct peer *p=realloc(peers,(size_t)more*sizeof(*p));
    if(!p) return -1;
    peers=p;
    for(int i=size;i<more;i++) { fds[i]=(struct pollfd){.fd=-1}; peers[i]=(struct peer){0}; }
    size=more;
    return 0;
}
static int slot(int worker) {
    int free=-1, clients=0;
    for(int i=2;i<size;i++) {
        if(fds[i].fd<0) { if(free<0) free=i; }
        else if(!peers[i].pid) clients++;
    }
    if(!worker && clients>=CLIENTS) return -1;
    if(free>=0) return free;
    int next=size;
    return grow()?-1:next;
}
int32_t yb_pid(void) { return getpid(); }
int32_t yb_dir(const char *p,size_t n) {
    char path[PATH_MAX];
    if(!n || p[0]!='/' || n>=sizeof(path) || memchr(p,0,n)) return 0;
    memcpy(path,p,n); path[n]=0;
    struct stat s;
    return !stat(path,&s) && S_ISDIR(s.st_mode) && !access(path,R_OK|X_OK);
}
// Guard project-local configuration against a workspace pointing at HOME.
int32_t yb_project(const char *p,size_t n) {
    char root[PATH_MAX];
    const char *home=getenv("HOME");
    if(!home || !yb_dir(p,n)) return 0;
    memcpy(root,p,n); root[n]=0;
    struct stat a,b;
    return !stat(home,&a) && !stat(root,&b) && (a.st_dev!=b.st_dev || a.st_ino!=b.st_ino);
}
int32_t yb_start(const char *p,size_t n,int32_t port,int32_t fallback) {
    char base[PATH_MAX], lock[PATH_MAX];
    if(!n || p[0]!='/' || n+13>=sizeof(sockpath) || executable()) return -1;
    memcpy(base,p,n); base[n]=0;
    if(!getrlimit(RLIMIT_NOFILE,&files)) {
        // Each worker takes two. macOS starts at 256 and refuses more than it allows a process.
        for(rlim_t want=FILES;want>files.rlim_cur && want>=1024;want/=2) {
            struct rlimit rl=files;
            rl.rlim_cur=files.rlim_max<want?files.rlim_max:want;
            if(!setrlimit(RLIMIT_NOFILE,&rl)) break;
        }
    }
    umask(077);
    if(mkdir(base,0700) && errno!=EEXIST) return -1;
    struct stat st;
    if(lstat(base,&st) || !S_ISDIR(st.st_mode) || st.st_uid!=getuid() || chmod(base,0700)) return -1;
    snprintf(lock,sizeof(lock),"%s/daemon.lock",base);
    lockfd=open(lock,O_CREAT|O_RDWR|O_CLOEXEC|O_NOFOLLOW,0600);
    if(lockfd<0 || flock(lockfd,LOCK_EX|LOCK_NB)) return -1;
    if(!size && grow()) return -1;
    snprintf(info,sizeof(info),"%s/daemon.json",base);
    snprintf(sockpath,sizeof(sockpath),"%s/daemon.sock",base);
    struct sockaddr_un un={.sun_family=AF_UNIX};
    if(strlen(sockpath)>=sizeof(un.sun_path)) return -1;
    strcpy(un.sun_path,sockpath);
    unlink(sockpath);
    if(setup(0,socket(AF_UNIX,SOCK_STREAM,0))<0 || bind(fds[0].fd,(void*)&un,sizeof(un)) || listen(fds[0].fd,128)) return -1;
    if(setup(1,socket(AF_INET,SOCK_STREAM,0))<0) return -1;
    struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(port),.sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
    int fd=fds[1].fd, one=1;
    setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&one,sizeof(one));
    if(bind(fd,(void*)&a,sizeof(a))) {
        a.sin_port=0;
        if(!fallback || bind(fd,(void*)&a,sizeof(a))) return -1;
    }
    socklen_t len=sizeof(a);
    if(listen(fd,128) || getsockname(fd,(void*)&a,&len)) return -1;
    signal(SIGPIPE,SIG_IGN); signal(SIGINT,stop); signal(SIGTERM,stop); signal(SIGHUP,stop);
    return ntohs(a.sin_port);
}
int32_t yb_publish(const char *p,size_t n) {
    char temp[PATH_MAX+12];
    snprintf(temp,sizeof(temp),"%s.XXXXXX",info);
    int f=mkstemp(temp);
    if(f<0) return -1;
    int ok=write(f,p,n)==(ssize_t)n;
    if(close(f) || !ok || rename(temp,info)) {unlink(temp); return -1;}
    return 0;
}
static int same_user(int fd) {
#ifdef __APPLE__
    uid_t u; gid_t g;
    return !getpeereid(fd,&u,&g) && u==getuid();
#else
    struct ucred c; socklen_t n=sizeof(c);
    return !getsockopt(fd,SOL_SOCKET,SO_PEERCRED,&c,&n) && c.uid==getuid();
#endif
}
void yb_close(int32_t i) {
    if(i<2 || i>=size || fds[i].fd<0) return;
    if(peers[i].pid>0) {
        kill(peers[i].pid,SIGKILL);
        while(waitpid(peers[i].pid,NULL,0)<0 && errno==EINTR) {}
    }
    if(peers[i].control>0) close(peers[i].control);
    close(fds[i].fd); fds[i].fd=-1;
    pending-=peers[i].len;
    free(peers[i].data); peers[i]=(struct peer){0};
}
// A cancellation belongs to one turn. A late datagram must not cancel its successor.
#include <stdatomic.h>
static _Atomic uint64_t stopped_turn;
void yb_cancel(int32_t i,uint64_t turn) {
    if(i>=2 && i<size && peers[i].control>0) {
        ssize_t n=send(peers[i].control,&turn,sizeof(turn),MSG_DONTWAIT|MSG_NOSIGNAL);
        (void)n;
    }
}
uint64_t yb_stopped(void) { return atomic_load(&stopped_turn); }
int32_t yb_send(int32_t i,const char *p,size_t n,int32_t done) {
    if(i<2 || i>=size || fds[i].fd<0) return -1;
    struct peer *c=&peers[i];
    // Readers that fall behind share a limit. A worker always reads its job.
    if(n>MAX_PENDING-c->len || (!c->pid && pending+n>128*1024*1024)) {
        shutdown(fds[i].fd,SHUT_RDWR);
        return -1;
    }
    if(n) {
        char *data=realloc(c->data,c->len+n);
        if(!data) return -1;
        memcpy(data+c->len,p,n);
        c->data=data; c->len+=n; pending+=n;
        fds[i].events|=POLLOUT;
    }
    if(done) {c->since=time(NULL); c->closing=1; fds[i].events=POLLOUT;}
    return 0;
}
int32_t yb_asset(int32_t i,const char *p,size_t n) {
    for(size_t j=0;j<sizeof(assets)/sizeof(*assets);j++) {
        const struct asset *a=assets+j;
        if(n!=strlen(a->path) || memcmp(p,a->path,n)) continue;
        char h[256];
        int len=snprintf(h,sizeof(h),"HTTP/1.1 200 OK\r\nCache-Control: %s\r\nConnection: close\r\nContent-Type: %s\r\nContent-Length: %zu\r\n\r\n",
            // The names of bundled files change with their content.
            strncmp(a->path,"/assets/app/",12) ? "no-store" : "private, max-age=31536000, immutable",a->mime,a->len);
        if(len<=0 || len>=(int)sizeof(h) || yb_send(i,h,len,0) || yb_send(i,a->data,a->len,1)) yb_close(i);
        return 1;
    }
    return 0;
}
static int flush(int i) {
    struct peer *c=&peers[i];
    if(c->len>c->off) {
        ssize_t n=write(fds[i].fd,c->data+c->off,c->len-c->off);
        if(n<0) return errno==EAGAIN || errno==EINTR ? 0 : -1;
        c->off+=(size_t)n;
        if(c->off<c->len) return 0;
    }
    pending-=c->len; free(c->data); c->data=NULL; c->len=c->off=0;
    fds[i].events=POLLIN;
    return c->closing ? -1 : 0;
}
// Return at most one readable peer, round-robin. -1 is EOF, -2 shutdown.
int64_t yb_next(int32_t *id,int32_t *local,char *buf,size_t len) {
    static int cursor=1;
    if(stopping) return -2;
    int end=size;
    while(end>2 && fds[end-1].fd<0) end--;
    int count=poll(fds,end,250);
    if(count<0) return 0;
    time_t now=time(NULL);
    for(int k=0;k<size;k++) {
        int i=cursor=(cursor+1)%size;
        struct pollfd *f=&fds[i];
        if(i>=end || f->fd<0) continue;
        if(i>=2 && !peers[i].seen && !peers[i].pid && now-peers[i].since>15) {
            *id=i; return -1;
        }
        if(!f->revents) continue;
        if(i<2) {
            int fd=accept(f->fd,NULL,NULL), s=slot(0);
            if(fd<0) continue;
            if(s<0 || (!i && !same_user(fd))) {close(fd); continue;}
            if(setup(s,fd)>=0) peers[s].local=!i;
            continue;
        }
        *id=i; *local=peers[i].local;
        if((f->revents&POLLOUT) && flush(i)<0) return -1;
        if(f->revents&(POLLIN|POLLERR|POLLHUP|POLLNVAL)) {
            ssize_t n=read(f->fd,buf,len);
            if(n<0 && (errno==EAGAIN || errno==EINTR)) continue;
            peers[i].seen=1; return n>0?n:-1;
        }
    }
    return 0;
}
int32_t yb_spawn(const char *env,size_t n) {
    int i=slot(1), pair[2];
    if(i<0 || (n && env[n-1]) || socketpair(AF_UNIX,SOCK_STREAM,0,pair)) return -1;
    char **vars=calloc(n+1,sizeof(char*));
    if(!vars) {close(pair[0]);close(pair[1]);return -1;}
    size_t count=0;
    for(size_t j=0;j<n;j+=strlen(env+j)+1) if(env[j]) vars[count++]=(char*)env+j;
    int ctl[2];
    if(socketpair(AF_UNIX,SOCK_DGRAM,0,ctl)) {
        free(vars); close(pair[0]); close(pair[1]); return -1;
    }
    // The daemon itself needs files too: for the database, uploads and clients.
    struct rlimit now;
    if(!getrlimit(RLIMIT_NOFILE,&now) && (rlim_t)ctl[1]+SPARE>now.rlim_cur) {
        free(vars); close(pair[0]); close(pair[1]); close(ctl[0]); close(ctl[1]); return -1;
    }
    fcntl(ctl[0],F_SETFD,FD_CLOEXEC);
    pid_t parent=getpid(), pid=fork();
    if(pid==0) {
#ifndef __APPLE__
        prctl(PR_SET_PDEATHSIG,SIGKILL);
        if(getppid()!=parent) _exit(1);
#else
        (void)parent;
#endif
        close(pair[0]);
        if(dup2(pair[1],0)<0 || dup2(pair[1],1)<0) _exit(1);
        close(pair[1]);
        if(dup2(ctl[1],3)<0) _exit(1);
        close(ctl[1]);
        // Programs that tools start expect the usual limit.
        if(files.rlim_cur) setrlimit(RLIMIT_NOFILE,&files);
        char *argv[]={exe,"daemon-worker",NULL};
        execve(exe,argv,n?vars:environ);
        _exit(127);
    }
    close(ctl[1]); free(vars); close(pair[1]);
    if(pid<0) {close(ctl[0]);close(pair[0]); return -1;}
    if(setup(i,pair[0])<0) {close(ctl[0]);kill(pid,SIGKILL);return -1;}
    peers[i].control=ctl[0];
    peers[i].pid=pid;
    return i;
}
void yb_reap(void) {
    for(int i=2;i<size;i++) {
        struct peer *c=&peers[i];
        if(c->pid>0 && waitpid(c->pid,NULL,WNOHANG)>0) { c->pid=0; c->seen=1; }
        if(fds[i].fd>=0 && c->closing && time(NULL)-c->since>30) yb_close(i);
    }
}
void yb_finish(void) {
    for(int i=2;i<size;i++) if(fds[i].fd>=0) {flush(i); yb_close(i);}
    close(fds[0].fd); close(fds[1].fd);
    unlink(info); unlink(sockpath); close(lockfd);
}

// Client connections always use the uid-checked Unix endpoint. No TCP token
// is sent to a listener found via a potentially stale discovery file.
int32_t yb_connect(const char *p,size_t n,const char *request,size_t len) {
    struct sockaddr_un a={.sun_family=AF_UNIX};
    if(!n || p[0]!='/' || n>=sizeof(a.sun_path) || memchr(p,0,n)) return -1;
    memcpy(a.sun_path,p,n); a.sun_path[n]=0;
    int fd=socket(AF_UNIX,SOCK_STREAM,0);
    if(fd<0) return -1;
    struct timeval t={.tv_sec=30};
    if(fcntl(fd,F_SETFD,FD_CLOEXEC)<0 ||
       setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&t,sizeof(t)) ||
       setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&t,sizeof(t)) ||
       connect(fd,(void*)&a,sizeof(a)) || !same_user(fd)) {close(fd); return -1;}
#ifdef __APPLE__
    int one=1;
    setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&one,sizeof(one));
#endif
    while(len) {
        ssize_t sent=send(fd,request,len,MSG_NOSIGNAL);
        if(sent<0 && errno==EINTR) continue;
        if(sent<=0) {close(fd); return -1;}
        request+=sent; len-=sent;
    }
    return fd;
}
int64_t yb_read(int32_t fd,char *out,size_t len) {
    ssize_t n;
    do { n=read(fd,out,len); } while(n<0 && errno==EINTR);
    return n;
}
void yb_release(int32_t fd) { close(fd); }

int32_t yb_autostart(const char *env,size_t n) {
    if(!n || env[n-1] || executable()) return -1;
    char *vars[64]={0};
    size_t count=0;
    for(size_t j=0;j<n && count<63;j+=strlen(env+j)+1) if(env[j]) vars[count++]=(char*)env+j;
    pid_t pid=fork();
    if(pid<0) return -1;
    if(pid==0) {
        if(setsid()<0) _exit(1);
        pid_t child=fork();
        if(child!=0) _exit(child<0?1:0);
        int fd=open("/dev/null",O_RDWR);
        if(fd<0 || chdir("/")) _exit(1);
        for(int i=0;i<3;i++) if(dup2(fd,i)<0) _exit(1);
        if(fd>2) close(fd);
        char *argv[]={exe,"serve","--daemon",NULL};
        execve(exe,argv,vars);
        _exit(127);
    }
    int status=0;
    while(waitpid(pid,&status,0)<0 && errno==EINTR) {}
    return status;
}

// Never use a multipart filename as a path. Atomic replacement also avoids
// writing through a symlink or hard link created by a workspace command.
int32_t yb_materialize(const char *id,size_t n,const char *data,size_t len) {
    if(n!=28 || memcmp(id,"upl_",4)) return -1;
    for(size_t i=4;i<n;i++) if(!memchr("0123456789abcdef",id[i],16)) return -1;
    char name[29],base[PATH_MAX];
    memcpy(name,id,n); name[n]=0;
    snprintf(base,sizeof(base),"%s",info);
    char *slash=strrchr(base,'/');
    if(!slash) return -1;
    *slash=0;
    int root=open(base,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    if(root<0) return -1;
    mkdirat(root,"uploads",0700);
    int dir=openat(root,"uploads",O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    close(root);
    if(dir<0) return -1;
    unlinkat(dir,".incoming",0);
    int fd=openat(dir,".incoming",O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
    int result=-1;
    if(fd>=0) {
        int ok=write(fd,data,len)==(ssize_t)len;
        if(!close(fd) && ok) result=renameat(dir,".incoming",dir,name);
        if(result) unlinkat(dir,".incoming",0);
    }
    close(dir);
    return result;
}

// Keep discovery callable from an attach task, where Stdio is unavailable.
void yb_warn(void) {
    fputs("Warning: attaching to a busy daemon running a different build. Restart it when idle.\n",stderr);
}

int32_t yb_browser(const char *url,size_t n) {
    char address[256];
    if(n>=sizeof(address)) return -1;
    memcpy(address,url,n);
    address[n]=0;
#ifdef __APPLE__
    const char *program="open";
#else
    const char *program="xdg-open";
#endif
    pid_t pid=fork();
    if(pid<0) return -1;
    if(!pid) {
        execlp(program,program,address,(char*)NULL);
        _exit(127);
    }
    int status;
    while(waitpid(pid,&status,0)<0) if(errno!=EINTR) return -1;
    return status;
}

// Open a document in its default app. 1: missing, 2: a link to another type, -1: no opener.
int32_t yb_document(const char *path,size_t n) {
    char name[PATH_MAX],real[PATH_MAX];
    struct stat st;
    if(n>=sizeof(name)) return 1;
    memcpy(name,path,n);
    name[n]=0;
    if(!realpath(name,real) || stat(real,&st) || !S_ISREG(st.st_mode)) return 1;
    const char *want=strrchr(name,'.'),*have=strrchr(real,'.');
    if(!want || !have || strcasecmp(want,have)) return 2;
#ifdef __APPLE__
    const char *program="/usr/bin/open";
#else
    const char *program="xdg-open";
#endif
    int failed[2];
    if(pipe(failed)) return -1;
    fcntl(failed[0],F_SETFD,FD_CLOEXEC); fcntl(failed[1],F_SETFD,FD_CLOEXEC);
    pid_t pid=fork();
    if(!pid) {
        // The opener outlives this call, so it must not become the daemon's child.
        if(fork()) _exit(0);
        setsid();
        execlp(program,program,real,(char*)NULL);
        ssize_t ignored=write(failed[1],"x",1); (void)ignored;
        _exit(127);
    }
    close(failed[1]);
    char byte; ssize_t got=0;
    if(pid>0) {
        while(waitpid(pid,NULL,0)<0 && errno==EINTR);
        while((got=read(failed[0],&byte,1))<0 && errno==EINTR);
    }
    close(failed[0]);
    return pid<0 || got ? -1 : 0;
}

#include <pthread.h>
#ifdef __APPLE__
#include <sys/event.h>
static void *watch_parent(void *unused) {
    (void)unused;
    int k=kqueue();
    pid_t pid=getppid();
    struct kevent change, event;
    EV_SET(&change,pid,EVFILT_PROC,EV_ADD,NOTE_EXIT,0,NULL);
    if(pid<=1 || k<0 || kevent(k,&change,1,NULL,0,NULL)<0 || pid!=getppid()) _exit(1);
    while(kevent(k,NULL,0,&event,1,NULL)<0 && errno==EINTR) {}
    _exit(1);
}
#endif
int32_t yb_worker_init(void) {
#ifdef __APPLE__
    pthread_t watcher;
    if(pthread_create(&watcher,NULL,watch_parent,NULL)) return -1;
    pthread_detach(watcher);
#endif
    return 0;
}

// Worker events have two producers. Keep complete frames contiguous.
void yb_emit(const char *data,size_t len) {
    static pthread_mutex_t output=PTHREAD_MUTEX_INITIALIZER;
    pthread_mutex_lock(&output);
    while(len) {
        ssize_t n=write(1,data,len);
        if(n<0 && errno==EINTR) continue;
        if(n<=0) break;
        data+=n; len-=n;
    }
    pthread_mutex_unlock(&output);
}
int32_t yb_control(int32_t i,const char *data,size_t len) {
    if(i<2 || i>=size || !peers[i].control || len>65536) return -1;
    return send(peers[i].control,data,len,MSG_DONTWAIT|MSG_NOSIGNAL)==(ssize_t)len?0:-1;
}
// A worker without work or processes sleeps until its owner speaks or a job starts.
static _Atomic int working;
static int bell[2]={-1,-1};
void yb_working(int32_t on) {
    atomic_store(&working,on);
    if(on && bell[1]>=0) { ssize_t n=write(bell[1],"",1); (void)n; }
}
// 1 after sleeping, 0 when the caller must keep watching.
int32_t yb_rest(void) {
    if(bell[0]<0) {
        if(pipe(bell)) return 0;
        for(int i=0;i<2;i++) { fcntl(bell[i],F_SETFD,FD_CLOEXEC); fcntl(bell[i],F_SETFL,O_NONBLOCK); }
    }
    if(atomic_load(&working)) return 0;
    struct pollfd wait[2]={{.fd=3,.events=POLLIN},{.fd=bell[0],.events=POLLIN}};
    if(poll(wait,2,-1)<0) return 0;
    char drop[16];
    while(read(bell[0],drop,sizeof(drop))>0) {}
    // A closed owner stays readable. Its end is noticed elsewhere.
    return !(wait[0].revents&(POLLHUP|POLLERR|POLLNVAL));
}
int32_t yb_instruction(char *buf,size_t len) {
    ssize_t n=recv(3,buf,len,MSG_DONTWAIT);
    if(n==(ssize_t)sizeof(uint64_t)) {
        uint64_t turn;
        memcpy(&turn,buf,sizeof(turn));
        atomic_store(&stopped_turn,turn);
        return 0;
    }
    return n>0?(int32_t)n:0;
}
