import { BadRequestException } from '@nestjs/common';
import { HealthController } from './health.controller';
import { ServiceInfoController } from './service-info.controller';

const entries = [
  { name: 'database', status: 'Healthy' as const, responseTimeMs: 2 },
  { name: 'searxng', status: 'Unhealthy' as const, responseTimeMs: 3001 },
];

describe('HealthController', () => {
  const controller = new HealthController({ runAll: jest.fn(() => Promise.resolve(entries)) } as never);

  it('keeps /health a plain liveness probe', () => {
    expect(controller.check()).toEqual({ status: 'ok' });
  });

  it('lists every dependency on /health/check, even when one is down', async () => {
    await expect(controller.checkDependencies()).resolves.toEqual(entries);
  });

  it('narrows /health/check to one dependency with ?service=, and 400s an unknown name', async () => {
    await expect(controller.checkDependencies('searxng')).resolves.toEqual([entries[1]]);
    await expect(controller.checkDependencies('nope')).rejects.toThrow(/Unknown dependency "nope"/);
    await expect(controller.checkDependencies('nope')).rejects.toThrow(BadRequestException);
  });
});

describe('ServiceInfoController', () => {
  it('names the service on / without fingerprinting the deployment', () => {
    const info = new ServiceInfoController().info();
    expect(info).toEqual({ service: 'eq-ce', status: 'operational' });
    expect(info).not.toHaveProperty('environment');
    expect(info).not.toHaveProperty('version');
    expect(info).not.toHaveProperty('endpoints');
  });
});
