/* Preloaded into a program so that every host name leads to this machine and HTTPS goes to the
 * test server: cc -shared -fPIC -o offline.so offline.c -ldl */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <netdb.h>
#include <netinet/in.h>
#include <stdlib.h>
#include <sys/socket.h>

int getaddrinfo(const char *host, const char *service, const struct addrinfo *hints, struct addrinfo **out) {
    int (*real)(const char *, const char *, const struct addrinfo *, struct addrinfo **) = dlsym(RTLD_NEXT, "getaddrinfo");
    return real(host ? "127.0.0.1" : host, service, hints, out);
}

int connect(int fd, const struct sockaddr *address, socklen_t length) {
    int (*real)(int, const struct sockaddr *, socklen_t) = dlsym(RTLD_NEXT, "connect");
    const char *port = getenv("YOKE_TEST_TLS_PORT");
    if (address->sa_family == AF_INET && port && ((const struct sockaddr_in *)address)->sin_port == htons(443)) {
        struct sockaddr_in local = *(const struct sockaddr_in *)address;
        local.sin_port = htons((unsigned short)atoi(port));
        local.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        return real(fd, (struct sockaddr *)&local, sizeof local);
    }
    return real(fd, address, length);
}
