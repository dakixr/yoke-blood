// Access each component relative to an already opened directory. No path
// re-resolution between containment checks and the read, even during renames.
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#else
#define _GNU_SOURCE
#endif
#include <sys/stat.h>
#include <fcntl.h>
#include <dirent.h>
#include <stdint.h>
#include <stdlib.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include <limits.h>

static int beneath(const char *root,size_t n,const char *path,size_t m,int directory) {
    char base[PATH_MAX], rel[PATH_MAX];
    if(!n || root[0]!='/' || n>=sizeof(base) || m>=sizeof(rel) || (m && path[0]=='/') ||
       memchr(root,0,n) || (m && memchr(path,0,m))) return -1;
    memcpy(base,root,n); base[n]=0;
    if(m) memcpy(rel,path,m);
    rel[m]=0;
    int fd=open(base,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
    char *save=NULL, *part=strtok_r(rel,"/",&save);
    while(fd>=0 && part) {
        if(!strcmp(part,"..")) {close(fd); return -1;}
        char *next=strtok_r(NULL,"/",&save);
        int target=openat(fd,part,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK|((next || directory)?O_DIRECTORY:0));
        close(fd);
        fd=target;
        part=next;
    }
    return fd;
}

int64_t yb_list(const char *root,size_t n,const char *path,size_t m,char *out,size_t cap) {
    int fd=beneath(root,n,path,m,1);
    if(fd<0) return -1;
    DIR *dir=fdopendir(fd);
    if(!dir) {close(fd); return -1;}
    struct dirent *entry;
    size_t used=0;
    while((entry=readdir(dir))) {
        const char *name=entry->d_name;
        if(!strcmp(name,".") || !strcmp(name,"..")) continue;
        struct stat st;
        if(fstatat(fd,name,&st,AT_SYMLINK_NOFOLLOW)) continue;
        if(!S_ISREG(st.st_mode) && !S_ISDIR(st.st_mode)) continue;
        size_t len=strlen(name);
        if(len+2>cap-used) break;
        out[used++]=S_ISDIR(st.st_mode)?'d':'f';
        memcpy(out+used,name,len+1); used+=len+1;
    }
    closedir(dir);
    return used;
}

int64_t yb_file(const char *root,size_t n,const char *path,size_t m,char *out,size_t cap) {
    int fd=beneath(root,n,path,m,0);
    if(fd<0) return -1;
    struct stat st;
    if(fstat(fd,&st) || !S_ISREG(st.st_mode) || st.st_size<0 || (uint64_t)st.st_size>cap) {close(fd);return -1;}
    size_t used=0;
    while(used<(size_t)st.st_size) {
        ssize_t got=read(fd,out+used,(size_t)st.st_size-used);
        if(got<0 && errno==EINTR) continue;
        if(got<=0) break;
        used+=got;
    }
    close(fd);
    return used;
}
