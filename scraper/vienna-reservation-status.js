// Read-only accounting for the planner, dependency-free public report and
// optional local review list. A hash match is never a release authorization.
export function reservationGroups(state) {
  const ids = state?.unconfirmed ?? [];
  if (state?.version !== 1 || !Array.isArray(ids)
    || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) {
    throw Error('Invalid Vienna reservation list');
  }
  const held = new Set(ids);
  const assigned = new Set();
  const manifests = [...(state.heldReservations ?? [])];
  if (state.report?.status === 'reserved' && state.reservation?.version === 1) {
    const { targets, hosts } = state.reservation;
    manifests.push({ targets, hosts: hosts ?? ids.slice(ids.length - targets.length), resolved: {} });
  }
  for (const { targets, hosts, resolved } of manifests) {
    if (!Array.isArray(targets) || !Array.isArray(hosts) || targets.length !== hosts.length
      || !resolved || typeof resolved !== 'object' || Array.isArray(resolved)) {
      throw Error('Invalid Vienna reservation mapping');
    }
    targets.forEach((key, index) => {
      if (Object.hasOwn(resolved, key)) return;
      const host = hosts[index];
      if (!held.has(host) || assigned.has(host)) throw Error('Invalid Vienna host binding');
      assigned.add(host);
    });
  }
  return {
    held, assigned,
    counts: {
      unconfirmedHosts: ids.length,
      awaitingCompletionHosts: assigned.size,
      unboundHostsForReview: held.size - assigned.size,
    },
  };
}
