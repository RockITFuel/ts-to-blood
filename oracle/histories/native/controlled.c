// Loaded in front of a server that is compared (LD_PRELOAD), so that its own code stays as it is on disk.
//
//   HISTORIES_CLOCK    a file with one 64-bit number: the nanoseconds since 1970 that every program has to see. 0 is the
//                      real time. The clock that measures how long something takes is never touched.
//   HISTORIES_ESCAPES  a file that gets a line for each connection to another machine. None is ever made: the caller gets
//                      "refused". What a test wants to see of the outside goes to a capture on this machine.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static const volatile int64_t *shared_clock;
static int (*real_clock_gettime)(clockid_t, struct timespec *);
static int (*real_connect)(int, const struct sockaddr *, socklen_t);
static ssize_t (*real_sendto)(int, const void *, size_t, int, const struct sockaddr *, socklen_t);
static ssize_t (*real_sendmsg)(int, const struct msghdr *, int);
static int (*real_sendmmsg)(int, struct mmsghdr *, unsigned int, int);

__attribute__((constructor)) static void prepare(void) {
    real_clock_gettime = dlsym(RTLD_NEXT, "clock_gettime");
    real_connect = dlsym(RTLD_NEXT, "connect");
    real_sendto = dlsym(RTLD_NEXT, "sendto");
    real_sendmsg = dlsym(RTLD_NEXT, "sendmsg");
    real_sendmmsg = dlsym(RTLD_NEXT, "sendmmsg");
    const char *path = getenv("HISTORIES_CLOCK");
    if (path == NULL) return;
    int file = open(path, O_RDONLY | O_CLOEXEC);
    if (file < 0) return;
    void *at = mmap(NULL, sizeof(int64_t), PROT_READ, MAP_SHARED, file, 0);
    close(file);
    if (at != MAP_FAILED) shared_clock = at;
}

static int64_t wanted(void) { return shared_clock == NULL ? 0 : *shared_clock; }

int clock_gettime(clockid_t which, struct timespec *out) {
    if (real_clock_gettime == NULL) real_clock_gettime = dlsym(RTLD_NEXT, "clock_gettime");
    int64_t now = wanted();
    if (now == 0 || (which != CLOCK_REALTIME && which != CLOCK_REALTIME_COARSE)) return real_clock_gettime(which, out);
    out->tv_sec = now / 1000000000;
    out->tv_nsec = now % 1000000000;
    return 0;
}

int gettimeofday(struct timeval *restrict out, void *restrict zone) {
    (void)zone;
    struct timespec now;
    if (clock_gettime(CLOCK_REALTIME, &now) != 0) return -1;
    out->tv_sec = now.tv_sec;
    out->tv_usec = now.tv_nsec / 1000;
    return 0;
}

time_t time(time_t *out) {
    struct timespec now;
    if (clock_gettime(CLOCK_REALTIME, &now) != 0) return (time_t)-1;
    if (out != NULL) *out = now.tv_sec;
    return now.tv_sec;
}

// Whether an address is of another machine. A name server is one too, also when it listens here: it passes the question on.
static int is_outside(const struct sockaddr *address, char *text, size_t size) {
    if (address == NULL) return 0;
    char host[INET6_ADDRSTRLEN] = "";
    int port = 0, is_local = 0;
    if (address->sa_family == AF_INET) {
        const struct sockaddr_in *four = (const struct sockaddr_in *)address;
        port = ntohs(four->sin_port);
        is_local = (ntohl(four->sin_addr.s_addr) >> 24) == 127;
        inet_ntop(AF_INET, &four->sin_addr, host, sizeof host);
    } else if (address->sa_family == AF_INET6) {
        const struct sockaddr_in6 *six = (const struct sockaddr_in6 *)address;
        port = ntohs(six->sin6_port);
        is_local = IN6_IS_ADDR_LOOPBACK(&six->sin6_addr) ||
                   (IN6_IS_ADDR_V4MAPPED(&six->sin6_addr) && six->sin6_addr.s6_addr[12] == 127);
        inet_ntop(AF_INET6, &six->sin6_addr, host, sizeof host);
    } else {
        return 0;
    }
    if (is_local && port != 53) return 0;
    snprintf(text, size, "%s port %d\n", host, port);
    return 1;
}

static void tell(const char *text) {
    int file = open(getenv("HISTORIES_ESCAPES"), O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0600);
    if (file < 0) return;
    ssize_t written = write(file, text, strlen(text));
    (void)written;
    close(file);
}

static int refused(const struct sockaddr *address) {
    char text[INET6_ADDRSTRLEN + 32];
    if (getenv("HISTORIES_ESCAPES") == NULL || !is_outside(address, text, sizeof text)) return 0;
    tell(text);
    errno = ECONNREFUSED;
    return 1;
}

// The library of C looks a name up with functions of its own that nothing can stand in front of. The name says enough.
int getaddrinfo(const char *restrict name, const char *restrict service, const struct addrinfo *restrict hints,
                struct addrinfo **restrict found) {
    static int (*real)(const char *, const char *, const struct addrinfo *, struct addrinfo **);
    if (real == NULL) real = dlsym(RTLD_NEXT, "getaddrinfo");
    struct in6_addr literal;
    if (getenv("HISTORIES_ESCAPES") == NULL || name == NULL || strcmp(name, "localhost") == 0 ||
        inet_pton(AF_INET, name, &literal) == 1 || inet_pton(AF_INET6, name, &literal) == 1)
        return real(name, service, hints, found);
    char text[300];
    snprintf(text, sizeof text, "%s, a name\n", name);
    tell(text);
    return EAI_FAIL;
}

int connect(int socket, const struct sockaddr *address, socklen_t size) {
    return refused(address) ? -1 : real_connect(socket, address, size);
}

// Without a connection: how a name is looked up, and how a metric is sent.
ssize_t sendto(int socket, const void *data, size_t length, int flags, const struct sockaddr *address, socklen_t size) {
    return refused(address) ? -1 : real_sendto(socket, data, length, flags, address, size);
}

ssize_t sendmsg(int socket, const struct msghdr *message, int flags) {
    return message != NULL && refused(message->msg_name) ? -1 : real_sendmsg(socket, message, flags);
}

int sendmmsg(int socket, struct mmsghdr *messages, unsigned int count, int flags) {
    for (unsigned int at = 0; at < count; at += 1)
        if (refused(messages[at].msg_hdr.msg_name)) return -1;
    return real_sendmmsg(socket, messages, count, flags);
}
