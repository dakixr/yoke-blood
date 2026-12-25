/* Non-blocking OpenSSL client sessions for ossl.blood. The Blood side waits on
 * the descriptor, so task cancellation and deadlines work as they do elsewhere. */
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include <openssl/err.h>
#include <openssl/ssl.h>
#include <openssl/x509v3.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

enum { WANT_READ = -1, WANT_WRITE = -2, TRUNCATED = -3, FAILED = -4 };

typedef struct {
    SSL *ssl;
    int fd;
    char detail[256];
} Session;

static pthread_once_t once = PTHREAD_ONCE_INIT;
static SSL_CTX *verified, *unverified;
static BIO_METHOD *method;

static int sock_write(BIO *b, const char *p, int n) {
    int fd = (int)(intptr_t)BIO_get_data(b);
    ssize_t r;
    do { r = send(fd, p, (size_t)n, MSG_NOSIGNAL); } while (r < 0 && errno == EINTR);
    BIO_clear_retry_flags(b);
    if (r < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) BIO_set_retry_write(b);
    return (int)r;
}

static int sock_read(BIO *b, char *p, int n) {
    int fd = (int)(intptr_t)BIO_get_data(b);
    ssize_t r;
    do { r = recv(fd, p, (size_t)n, 0); } while (r < 0 && errno == EINTR);
    BIO_clear_retry_flags(b);
    if (r < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) BIO_set_retry_read(b);
    if (r == 0) BIO_set_flags(b, BIO_FLAGS_IN_EOF);
    return (int)r;
}

static long sock_ctrl(BIO *b, int cmd, long n, void *p) {
    (void)n; (void)p;
    if (cmd == BIO_CTRL_FLUSH) return 1;
    if (cmd == BIO_CTRL_EOF) return BIO_test_flags(b, BIO_FLAGS_IN_EOF) != 0;
    return 0;
}

static SSL_CTX *make_ctx(int verify) {
    SSL_CTX *c = SSL_CTX_new(TLS_client_method());
    if (!c) return NULL;
    SSL_CTX_set_min_proto_version(c, TLS1_2_VERSION);
    SSL_CTX_set_mode(c, SSL_MODE_ENABLE_PARTIAL_WRITE | SSL_MODE_ACCEPT_MOVING_WRITE_BUFFER |
                            SSL_MODE_RELEASE_BUFFERS);
    if (verify && SSL_CTX_set_default_verify_paths(c) != 1) {
        SSL_CTX_free(c);
        return NULL;
    }
    SSL_CTX_set_verify(c, verify ? SSL_VERIFY_PEER : SSL_VERIFY_NONE, NULL);
    return c;
}

static void init(void) {
    method = BIO_meth_new(BIO_get_new_index() | BIO_TYPE_SOURCE_SINK, "yoke socket");
    if (!method) return;
    BIO_meth_set_write(method, sock_write);
    BIO_meth_set_read(method, sock_read);
    BIO_meth_set_ctrl(method, sock_ctrl);
    verified = make_ctx(1);
    unverified = make_ctx(0);
}

/* Returns 0 on failure; the caller then still owns fd. */
uint64_t yoke_ossl_open(int32_t fd, const uint8_t *name, size_t name_len, int32_t h2, int32_t verify) {
    pthread_once(&once, init);
    SSL_CTX *ctx = verify ? verified : unverified;
    char host[256];
    if (!ctx || name_len == 0 || name_len >= sizeof host || memchr(name, 0, name_len)) return 0;
    memcpy(host, name, name_len);
    host[name_len] = 0;
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) return 0;
#ifdef SO_NOSIGPIPE
    int on = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif
    Session *s = calloc(1, sizeof *s);
    SSL *ssl = s ? SSL_new(ctx) : NULL;
    BIO *bio = ssl ? BIO_new(method) : NULL;
    if (!bio) goto fail;
    BIO_set_data(bio, (void *)(intptr_t)fd);
    BIO_set_init(bio, 1);
    SSL_set_bio(ssl, bio, bio);
    /* IP literals are matched against IP SANs and must not be sent as SNI. */
    if (X509_VERIFY_PARAM_set1_ip_asc(SSL_get0_param(ssl), host) != 1) {
        if (SSL_set1_host(ssl, host) != 1 || SSL_set_tlsext_host_name(ssl, host) != 1) goto fail;
    }
    static const unsigned char both[] = "\x02h2\x08http/1.1", h1[] = "\x08http/1.1";
    if (SSL_set_alpn_protos(ssl, h2 ? both : h1, h2 ? 12 : 9) != 0) goto fail;
    SSL_set_connect_state(ssl);
    s->ssl = ssl;
    s->fd = fd;
    return (uint64_t)(uintptr_t)s;
fail:
    ERR_clear_error();
    SSL_free(ssl);
    free(s);
    return 0;
}

static int64_t outcome(Session *s, int r) {
    int kind = SSL_get_error(s->ssl, r);
    if (kind == SSL_ERROR_WANT_READ) return WANT_READ;
    if (kind == SSL_ERROR_WANT_WRITE) return WANT_WRITE;
    if (kind == SSL_ERROR_ZERO_RETURN) return 0;
    long bad = SSL_get_verify_result(s->ssl);
    unsigned long e = ERR_peek_last_error();
    int eof = e && ERR_GET_REASON(e) == SSL_R_UNEXPECTED_EOF_WHILE_READING;
    if (bad != X509_V_OK && SSL_get_verify_mode(s->ssl) != SSL_VERIFY_NONE)
        snprintf(s->detail, sizeof s->detail, "certificate rejected: %s", X509_verify_cert_error_string(bad));
    else if (e)
        ERR_error_string_n(e, s->detail, sizeof s->detail);
    else
        snprintf(s->detail, sizeof s->detail, "connection lost: %s", errno ? strerror(errno) : "end of file");
    ERR_clear_error();
    return eof || !e ? TRUNCATED : FAILED;
}

/* 1 when established. */
int64_t yoke_ossl_handshake(uint64_t h) {
    Session *s = (Session *)(uintptr_t)h;
    ERR_clear_error();
    errno = 0;
    int r = SSL_do_handshake(s->ssl);
    if (r == 1) return 1;
    int64_t o = outcome(s, r);
    return o == 0 ? TRUNCATED : o;
}

/* Bytes read, or 0 after the peer's close_notify. */
int64_t yoke_ossl_read(uint64_t h, uint8_t *p, size_t n) {
    Session *s = (Session *)(uintptr_t)h;
    size_t got = 0;
    ERR_clear_error();
    errno = 0;
    return SSL_read_ex(s->ssl, p, n, &got) ? (int64_t)got : outcome(s, 0);
}

int64_t yoke_ossl_write(uint64_t h, const uint8_t *p, size_t n) {
    Session *s = (Session *)(uintptr_t)h;
    size_t put = 0;
    ERR_clear_error();
    errno = 0;
    if (SSL_write_ex(s->ssl, p, n, &put)) return (int64_t)put;
    int64_t o = outcome(s, 0);
    return o == 0 ? TRUNCATED : o;
}

int32_t yoke_ossl_fd(uint64_t h) { return ((Session *)(uintptr_t)h)->fd; }

/* 0 pending, 1 established. */
int32_t yoke_ossl_ready(uint64_t h) { return SSL_is_init_finished(((Session *)(uintptr_t)h)->ssl); }

/* 0 none, 1 http/1.1, 2 h2. */
int32_t yoke_ossl_alpn(uint64_t h) {
    const unsigned char *p = NULL;
    unsigned n = 0;
    SSL_get0_alpn_selected(((Session *)(uintptr_t)h)->ssl, &p, &n);
    return n == 2 ? 2 : n == 8 ? 1 : 0;
}

/* Copies the last error text and returns its length. */
uint64_t yoke_ossl_detail(uint64_t h, uint8_t *out, size_t cap) {
    Session *s = (Session *)(uintptr_t)h;
    size_t n = strlen(s->detail);
    if (n > cap) n = cap;
    memcpy(out, s->detail, n);
    return n;
}

uint64_t yoke_ossl_name(uint64_t h, uint8_t *out, size_t cap) {
    const char *name = SSL_get_servername(((Session *)(uintptr_t)h)->ssl, TLSEXT_NAMETYPE_host_name);
    size_t n = name ? strlen(name) : 0;
    if (n > cap) n = cap;
    if (n) memcpy(out, name, n);
    return n;
}

/* Sends close_notify if it can without waiting. Closes fd only when asked. */
void yoke_ossl_close(uint64_t h, int32_t close_fd) {
    Session *s = (Session *)(uintptr_t)h;
    ERR_clear_error();
    if (close_fd && SSL_is_init_finished(s->ssl)) SSL_shutdown(s->ssl);
    ERR_clear_error();
    SSL_free(s->ssl);
    if (close_fd) close(s->fd);
    free(s);
}
