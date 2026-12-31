// Kleiner pthread-Ersatz fuer libvmaf unter Windows (nur was libvmaf benutzt), eigener Code, frei verwendbar (0BSD).
// Ersetzt pthread-win32 (LGPL), damit nichts davon fest in g2pnv.exe steckt.
#ifndef G2P_PTHREAD_H
#define G2P_PTHREAD_H
#ifdef DEVICE_CODE
typedef void *pthread_t, *pthread_mutex_t, *pthread_cond_t;
#else
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <process.h>
#include <stdlib.h>
#include <errno.h>
typedef HANDLE pthread_t;
typedef SRWLOCK pthread_mutex_t;
typedef CONDITION_VARIABLE pthread_cond_t;
typedef void pthread_attr_t, pthread_mutexattr_t, pthread_condattr_t;
#define PTHREAD_MUTEX_INITIALIZER SRWLOCK_INIT
#define PTHREAD_COND_INITIALIZER CONDITION_VARIABLE_INIT
static __inline int pthread_mutex_init(pthread_mutex_t *m, const pthread_mutexattr_t *a) { (void)a; InitializeSRWLock(m); return 0; }
static __inline int pthread_mutex_destroy(pthread_mutex_t *m) { (void)m; return 0; }
static __inline int pthread_mutex_lock(pthread_mutex_t *m) { AcquireSRWLockExclusive(m); return 0; }
static __inline int pthread_mutex_unlock(pthread_mutex_t *m) { ReleaseSRWLockExclusive(m); return 0; }
static __inline int pthread_cond_init(pthread_cond_t *c, const pthread_condattr_t *a) { (void)a; InitializeConditionVariable(c); return 0; }
static __inline int pthread_cond_destroy(pthread_cond_t *c) { (void)c; return 0; }
static __inline int pthread_cond_signal(pthread_cond_t *c) { WakeConditionVariable(c); return 0; }
static __inline int pthread_cond_broadcast(pthread_cond_t *c) { WakeAllConditionVariable(c); return 0; }
static __inline int pthread_cond_wait(pthread_cond_t *c, pthread_mutex_t *m) { return SleepConditionVariableSRW(c, m, INFINITE, 0) ? 0 : EINVAL; }
typedef struct { void *(*f)(void *); void *a; } g2p_start;
static __inline unsigned __stdcall g2p_thread(void *p) { g2p_start s = *(g2p_start *)p; free(p); s.f(s.a); return 0; }
static __inline int pthread_create(pthread_t *t, const pthread_attr_t *a, void *(*f)(void *), void *arg) {
    g2p_start *s = (g2p_start *)malloc(sizeof *s);
    (void)a;
    if (!s) return ENOMEM;
    s->f = f; s->a = arg;
    *t = (HANDLE)_beginthreadex(NULL, 0, g2p_thread, s, 0, NULL);
    if (!*t) { free(s); return EAGAIN; }
    return 0;
}
static __inline int pthread_detach(pthread_t t) { return CloseHandle(t) ? 0 : EINVAL; }
static __inline int pthread_join(pthread_t t, void **r) { if (r) *r = NULL; WaitForSingleObject(t, INFINITE); return CloseHandle(t) ? 0 : EINVAL; }
#endif
#endif
