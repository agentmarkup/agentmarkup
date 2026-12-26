/**
 * This process's CPU time in milliseconds, as the clock (`now`) of the shared
 * linear-time helper. Wall time also counts the moments the machine runs
 * something else, and a long step loses more of those than a short one: under
 * 30 CPU burners, linear code at 5 times the size measured up to 20 times the
 * wall time but at most 9 times the CPU time, and the helper allows 16.7.
 */
export function cpuNow(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
