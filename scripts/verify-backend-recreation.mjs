import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'), 'Only a dedicated *_test deployment');
const project = process.env.IDENTITY_TEST_PROJECT || 'insource-auth-test';
assert.ok(project.includes('test'));
const base = [
  'compose',
  '-p',
  project,
  '-f',
  'docker-compose.yml',
  '-f',
  'docker-compose.production.yml',
];
const docker = (args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 180000 }).trim();
const compose = (args) => docker([...base, ...args]);
const inspect = (service) => JSON.parse(docker(['inspect', compose(['ps', '-q', service])]))[0];
const frontend = inspect('frontend'),
  backend = inspect('backend');
const [network, address] = Object.entries(backend.NetworkSettings.Networks)[0];
const oldIp = address.IPAddress;
const blocker = `insource-ip-fixture-${randomUUID().slice(0, 8)}`;
const url = `http://localhost:${process.env.NGINX_PUBLISHED_PORT || 8082}/api/v1/health/ready`;
let created = false;
try {
  compose(['stop', '--timeout', '20', 'backend']);
  compose(['rm', '-f', 'backend']);
  // Reserve the freed IP so recreation genuinely gets a different address.
  docker([
    'run',
    '-d',
    '--name',
    blocker,
    '--network',
    network,
    '--ip',
    oldIp,
    '--entrypoint',
    'sleep',
    'node:22-bookworm-slim',
    '120',
  ]);
  created = true;
  compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'backend']);
  const replacement = inspect('backend');
  assert.notEqual(replacement.Id, backend.Id);
  assert.notEqual(replacement.NetworkSettings.Networks[network].IPAddress, oldIp);
  assert.equal(inspect('frontend').Id, frontend.Id, 'Nginx must not be restarted to recover');
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { Connection: 'close' },
        signal: AbortSignal.timeout(2000),
      });
      await r.arrayBuffer();
      if (r.status === 200) {
        ready = true;
        break;
      }
    } catch {
      /* bounded DNS convergence */
    }
    await delay(500);
  }
  assert.ok(ready, 'Nginx did not recover after backend IP change');
  console.log(
    'PASS Docker DNS: backend received a different IP; unchanged Nginx recovered API forwarding',
  );
} finally {
  if (created) docker(['rm', '-f', blocker]);
  compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'backend']);
}
