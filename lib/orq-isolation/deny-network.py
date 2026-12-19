"""Trusted offline launcher. No network capability, no secret or user input.
Executed only inside the disposable read-only filesystem namespace.
Never use this syscall denylist as a general untrusted-code sandbox.
"""
import ctypes
import errno
import os
import resource
import sys

def main():
    if len(sys.argv)!=2 or sys.argv[1] not in ('/app/lib/orq-isolation/worker.js','/app/test/isolation/probe.js'):
        raise RuntimeError('INVALID_OFFLINE_ENTRY')
    lib=ctypes.CDLL('libseccomp.so.2',use_errno=True)
    lib.seccomp_init.argtypes=[ctypes.c_uint32]
    lib.seccomp_init.restype=ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes=[ctypes.c_char_p]
    lib.seccomp_syscall_resolve_name.restype=ctypes.c_int
    lib.seccomp_rule_add.argtypes=[ctypes.c_void_p,ctypes.c_uint32,ctypes.c_int,ctypes.c_uint]
    lib.seccomp_rule_add.restype=ctypes.c_int
    lib.seccomp_load.argtypes=[ctypes.c_void_p]
    lib.seccomp_load.restype=ctypes.c_int
    lib.seccomp_release.argtypes=[ctypes.c_void_p]
    filter_ctx=lib.seccomp_init(0x7fff0000)
    if not filter_ctx:
        raise RuntimeError('SECCOMP_INIT')
    try:
        # No inherited sockets; reject socket creation and all socket IO.
        # io_uring could issue network operations without ordinary syscalls.
        # fork/vfork disallowed; Node runtime threads are required by V8.
        for call in ('socket','socketpair','connect','bind','listen','accept','accept4',
                     'sendto','sendmsg','sendmmsg','recvfrom','recvmsg','recvmmsg',
                     'io_uring_setup','io_uring_enter','io_uring_register',
                     'ptrace','process_vm_readv','process_vm_writev','pidfd_getfd',
                     'fork','vfork','mount','umount2','pivot_root','unshare','setns',
                     'bpf','perf_event_open','keyctl','add_key','request_key'):
            number=lib.seccomp_syscall_resolve_name(call.encode())
            if number<0 or lib.seccomp_rule_add(filter_ctx,0x00050000|errno.EPERM,number,0)!=0:
                raise RuntimeError('SECCOMP_RULE')
        if lib.seccomp_load(filter_ctx)!=0:
            raise RuntimeError('SECCOMP_LOAD')
    finally:
        lib.seccomp_release(filter_ctx)
    if sys.argv[1]=='/app/test/isolation/probe.js':
        # The Python probe checks the OS namespace and seccomp independently
        # of the Node permission layer. No real resource or credential read.
        import socket
        if os.path.exists('/workspace') or os.path.exists('/home/agent') or os.path.exists('/app/.private-snapshot'):
            raise RuntimeError('HOST_MOUNT_PRESENT')
        try:
            fd=os.open('/app/os-write-probe',os.O_CREAT|os.O_WRONLY,0o600)
            os.close(fd)
            raise RuntimeError('WRITABLE_BUNDLE')
        except OSError as exc:
            if exc.errno not in (errno.EROFS,errno.EACCES,errno.EPERM):
                raise
        try:
            s=socket.socket()
            s.close()
            raise RuntimeError('NETWORK_PRESENT')
        except OSError as exc:
            if exc.errno!=errno.EPERM:
                raise
    fd_limit=resource.getrlimit(resource.RLIMIT_NOFILE)[0]
    os.closerange(3,fd_limit if fd_limit!=resource.RLIM_INFINITY else 1048576)
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    resource.setrlimit(resource.RLIMIT_CPU,(5,5))
    resource.setrlimit(resource.RLIMIT_FSIZE,(0,0))
    resource.setrlimit(resource.RLIMIT_NOFILE,(64,64))
    # No inherited credentials, no NODE_OPTIONS, no HOME, no PATH, no SSH.
    os.execve('/runtime/node',[
        '/runtime/node','--permission','--allow-fs-read=/app','--max-old-space-size=96',
        '--no-addons',sys.argv[1]
    ],{'LANG':'C.UTF-8'})
if __name__=='__main__':
    try:
        main()
    except Exception:
        # Suppress raw paths, environmental details and tracebacks.
        print('ISOLATION_LAUNCH_FAILED',file=sys.stderr)
        sys.exit(70)
