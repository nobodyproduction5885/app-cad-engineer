// tsx uses process.geteuid() only to derive a per-user temporary directory.
// Windows does not expose that POSIX API, so provide a process-unique numeric
// identity before tsx initializes. This avoids relying on uv_os_get_passwd,
// which can fail independently of the test process on constrained Windows hosts.
if (process.platform === 'win32' && typeof process.geteuid !== 'function') {
  Object.defineProperty(process, 'geteuid', {
    configurable: true,
    value: () => process.pid,
  });
}
