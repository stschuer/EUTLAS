import { MONGODB_SEARCH_RESOURCES, PLAN_RESOURCES } from './kubernetes.service';
import { PLAN_SERVER_TYPES } from '../hetzner/hetzner-provisioner.service';
import { marksClusterFailed } from '../jobs/job-processor.service';

// RAM each plan is sold with (shared/src/constants/plans.ts, ramMB). Not
// imported: a path outside src/ would move the build output out of dist/.
const SOLD_RAM_MB: Record<string, number> = { MEDIUM: 2048, LARGE: 4096, XLARGE: 8192 };

// Hetzner server types the sized plans run on (RAM GiB, vCPUs).
const SERVER_CAPACITY: Record<string, { ramGi: number; vcpu: number }> = {
  cx33: { ramGi: 8, vcpu: 4 },
  cx43: { ramGi: 16, vcpu: 8 },
  cx53: { ramGi: 32, vcpu: 16 },
};
// OS, k3s, operator agent, primary-sync and backup pods.
const SYSTEM_RESERVE_GI = 1.5;

const gi = (q: string) => {
  const m = /^(\d+(?:\.\d+)?)(Mi|Gi)$/.exec(q)!;
  return Number(m[1]) / (m[2] === 'Mi' ? 1024 : 1);
};
const cores = (q: string) => (q.endsWith('m') ? Number(q.slice(0, -1)) / 1000 : Number(q));

describe.each(['MEDIUM', 'LARGE', 'XLARGE'])('%s plan sizing', (plan) => {
  const member = PLAN_RESOURCES[plan];
  const search = MONGODB_SEARCH_RESOURCES[plan];
  const server = SERVER_CAPACITY[PLAN_SERVER_TYPES[plan]];

  it('gives each member the RAM the plan is sold with', () => {
    expect(gi(member.memoryLimit) * 1024).toBe(SOLD_RAM_MB[plan]);
  });

  it('fits every member and the search companion on the plan’s server, at their limits', () => {
    const ram = member.replicas * gi(member.memoryLimit) + gi(search.memoryLimit);
    expect(ram).toBeLessThanOrEqual(server.ramGi - SYSTEM_RESERVE_GI);
  });

  it('can schedule every member and the search companion on that server', () => {
    expect(member.replicas * gi(member.memory) + gi(search.memory)).toBeLessThanOrEqual(server.ramGi - SYSTEM_RESERVE_GI);
    expect(member.replicas * cores(member.cpu) + cores(search.cpu)).toBeLessThanOrEqual(server.vcpu - 0.5);
  });
});

describe('cluster status after a failed job', () => {
  it('stays as it is when only a backup failed', () => {
    expect(marksClusterFailed('BACKUP_CLUSTER')).toBe(false);
  });

  it.each(['CREATE_CLUSTER', 'RESIZE_CLUSTER', 'RESTORE_CLUSTER', 'MIGRATE_TO_DEDICATED'])('is failed after %s failed', (type) => {
    expect(marksClusterFailed(type)).toBe(true);
  });
});
