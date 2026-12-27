/** A made-up systemd Host's files, for a fixture Host root. Never part of the Image. */

/** What Lookout looks for to know that a Host runs systemd with cgroup v2. */
export const systemdHost = (): Record<string, string> => ({
  'run/systemd/system/.keep': '',
  'sys/fs/cgroup/cgroup.controllers': 'cpuset cpu io memory pids\n',
  'sys/fs/cgroup/system.slice/cgroup.events': 'populated 1\nfrozen 0\n',
});

/** One cgroup's files, by its path from the cgroup root. */
export function cgroupFiles(
  cgroup: string,
  { populated = 1, memory = 4096, inactiveFile = 0, cpuUsec = 0 } = {},
): Record<string, string> {
  const folder = `sys/fs/cgroup${cgroup}`;
  return {
    [`${folder}/cgroup.events`]: `populated ${populated}\nfrozen 0\n`,
    [`${folder}/memory.current`]: `${memory}\n`,
    [`${folder}/memory.stat`]: `anon 1\ninactive_file ${inactiveFile}\n`,
    [`${folder}/cpu.stat`]: `usage_usec ${cpuUsec}\nuser_usec 0\n`,
  };
}

/** One process's files: its cgroup as seen from inside a Container, and when it started. */
export function processFiles(
  pid: number,
  cgroup: string,
  startTicks: number,
  name = 'program',
): Record<string, string> {
  const fields = Array.from({ length: 49 }, () => '0');
  fields[18] = String(startTicks);
  return {
    [`proc/${pid}/cgroup`]: `0::${cgroup}\n`,
    [`proc/${pid}/stat`]: `${pid} (${name}) S ${fields.join(' ')}\n`,
    [`proc/${pid}/cmdline`]: 'program\0--password=never-read',
    [`proc/${pid}/environ`]: 'SECRET=never-read',
  };
}
