import { KubernetesService } from './kubernetes.service';
import { describeError } from '../jobs/job-processor.service';

/**
 * Backups failed for weeks because one failed pod (the database was briefly
 * unreachable) ended the wait although Kubernetes was still retrying, and the
 * control-plane retry then failed on "already exists" with only
 * "HTTP request failed" to show for it.
 */
describe('backup/restore Job handling', () => {
  const makeService = (batchApi: any, coreApi: any = {}) => {
    const service = new KubernetesService({ get: (_k: string, d?: any) => d } as any);
    (service as any).defaults = { batchApi, coreApi };
    return service;
  };

  it('keeps waiting while Kubernetes retries a failed pod, and returns once the Job succeeds', async () => {
    const statuses = [
      { failed: 1, active: 1 },
      { failed: 1, active: 1 },
      { failed: 1, succeeded: 1, conditions: [{ type: 'Complete', status: 'True' }] },
    ];
    const readNamespacedJob = jest.fn(async () => ({ body: { status: statuses.shift() } }));
    const service = makeService({ readNamespacedJob });

    await (service as any).waitForJobCompletion('ns', 'backup-x', 5_000, 1);

    expect(readNamespacedJob).toHaveBeenCalledTimes(3);
  });

  it('fails once the Job itself is Failed, with the failed pod’s reason', async () => {
    const readNamespacedJob = jest.fn(async () => ({
      body: { status: { failed: 3, conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }] } },
    }));
    const coreApi = {
      listNamespacedPod: jest.fn(async () => ({
        body: { items: [
          { metadata: { name: 'running' }, status: { phase: 'Running' } },
          { metadata: { name: 'dead' }, status: { phase: 'Failed' } },
        ] },
      })),
      readNamespacedPod: jest.fn(async (name: string) => ({
        body: { status: { initContainerStatuses: [{ name: 'mongodump', state: { terminated: { exitCode: 1, message: `${name}: connection refused` } } }] } },
      })),
    };
    const service = makeService({ readNamespacedJob }, coreApi);

    await expect((service as any).waitForJobCompletion('ns', 'backup-x', 5_000, 1)).rejects.toThrow(
      'Job backup-x failed: dead: connection refused',
    );
  });

  it('resumes a Job a previous attempt already created instead of failing on 409', async () => {
    const conflict = Object.assign(new Error('HTTP request failed'), { statusCode: 409 });
    const batchApi = { createNamespacedJob: jest.fn(async () => { throw conflict; }) };
    const service = makeService(batchApi);

    await expect((service as any).createJobOrResume(batchApi, 'ns', { metadata: { name: 'backup-x' } })).resolves.toBe(false);
  });

  it('still throws any other API error', async () => {
    const forbidden = Object.assign(new Error('HTTP request failed'), { statusCode: 403 });
    const batchApi = { createNamespacedJob: jest.fn(async () => { throw forbidden; }) };
    const service = makeService(batchApi);

    await expect((service as any).createJobOrResume(batchApi, 'ns', { metadata: { name: 'backup-x' } })).rejects.toBe(forbidden);
  });

  it('records the status code and API reason of a Kubernetes error', () => {
    const err = Object.assign(new Error('HTTP request failed'), {
      statusCode: 409,
      body: { message: 'jobs.batch "backup-x" already exists' },
    });
    expect(describeError(err)).toBe('HTTP request failed (409: jobs.batch "backup-x" already exists)');
    expect(describeError(new Error('plain'))).toBe('plain');
  });
});
