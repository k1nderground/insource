import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { verifyProxyHeaders } from './verify-proxy-headers.mjs';

const args = process.argv.slice(2);
const production = args.includes('--production');
const persistence = args.includes('--persistence');
const projectIndex = args.indexOf('--project');
const project =
  projectIndex >= 0 ? args[projectIndex + 1] : process.env.COMPOSE_PROJECT_NAME || 'insource';
assert.match(project || '', /^[a-z0-9][a-z0-9_-]*$/);
const base = ['compose', '-p', project, '-f', 'docker-compose.yml'];
if (production) base.push('-f', 'docker-compose.production.yml');
const docker = (command, input) =>
  execFileSync('docker', command, {
    input,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 4 * 1024 * 1024,
  });
const compose = (command, input) => docker([...base, ...command], input);
const serviceNames = ['mysql', 'redis', 'backend', 'worker', 'frontend'];
if (compose(['config', '--services']).split(/\s+/).includes('mailpit'))
  serviceNames.push('mailpit');
const inService = (service, code) =>
  compose(
    [
      'exec',
      '-T',
      service,
      'node',
      ...(!production ? ['--import', 'tsx'] : []),
      '--input-type=module',
    ],
    code,
  ).trim();
const backend = (code) => inService('backend', code);
const prefix = production ? './dist' : './src';
const extension = production ? 'js' : 'ts';
const imports = `import { parseConfig } from '${prefix}/config.${extension}';\nimport { createDatabase } from '${prefix}/database/index.${extension}';\nimport { LocalFileStorage } from '${prefix}/storage/index.${extension}';\nimport { createRedis } from '${prefix}/redis.${extension}';\nimport { createLogger } from '${prefix}/logging.${extension}';\nconst config = parseConfig(process.env);\n`;
const webPort = production
  ? process.env.NGINX_PUBLISHED_PORT || '8080'
  : process.env.FRONTEND_PUBLISHED_PORT || '5173';
const web = `http://localhost:${webPort}`;
const api = production ? web : `http://localhost:${process.env.BACKEND_PUBLISHED_PORT || '3000'}`;
async function fetchOk(url) {
  const response = await fetch(url, {
    headers: { Connection: 'close' },
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, url);
  return response;
}
function inspect(service) {
  const id = compose(['ps', '-a', '-q', service]).trim();
  assert.ok(id, `Missing service ${service}`);
  return JSON.parse(docker(['inspect', '--format', '{{json .}}', id]));
}
async function verify() {
  for (const service of serviceNames) {
    const container = inspect(service);
    assert.equal(container.State.Status, 'running', service);
    if (service !== 'worker') assert.equal(container.State.Health?.Status, 'healthy', service);
    for (const bindings of Object.values(container.HostConfig.PortBindings || {})) {
      for (const binding of bindings || [])
        assert.equal(binding.HostIp, '127.0.0.1', `${service} public port binding`);
    }
    if (production && ['mysql', 'redis', 'backend'].includes(service))
      assert.equal(
        Object.keys(container.NetworkSettings.Ports || {}).filter(
          (port) => container.NetworkSettings.Ports[port],
        ).length,
        0,
        `${service} must stay internal`,
      );
  }
  assert.equal(inspect('migrate').State.ExitCode, 0);
  const html = await (await fetchOk(web)).text();
  assert.match(html, /<title>InSource<\/title>/);
  const spa = await (await fetchOk(`${web}/organizations/infrastructure-check`)).text();
  assert.match(spa, /id="root"/);
  const script = html.match(/src="([^"]+\.js)"/);
  if (production) {
    assert.ok(script, 'Compiled SPA script');
    await (await fetchOk(new URL(script[1], web))).arrayBuffer();
  }
  const health = await (await fetchOk(`${web}/api/v1/health/ready`)).json();
  assert.deepEqual(health.dependencies, { mysql: true, redis: true });
  assert.equal(health.status, 'ok');
  const live = await fetchOk(`${api}/api/v1/health/live`);
  assert.equal(live.headers.get('x-content-type-options'), 'nosniff');
  if (production) {
    compose(['exec', '-T', 'frontend', 'nginx', '-t']);
    const response = await fetchOk(web);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  }
  await new Promise((resolve, reject) => {
    const socket = io(api, {
      transports: ['websocket'],
      path: process.env.WS_PATH || '/socket.io',
      extraHeaders: { Origin: web },
      reconnection: false,
      timeout: 5000,
      autoConnect: false,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Unauthenticated WebSocket rejection timeout'));
    }, 8000);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.disconnect();
      reject(new Error('Unauthenticated WebSocket unexpectedly accepted'));
    });
    socket.once('connect_error', () => {
      clearTimeout(timer);
      socket.disconnect();
      resolve();
    });
    socket.connect();
  });
  const queueCommand = production
    ? ['node', 'dist/jobs/smoke-cli.js']
    : ['node', '--import', 'tsx', 'src/jobs/smoke-cli.ts'];
  const result = compose(['exec', '-T', 'backend', ...queueCommand]);
  assert.match(result, /Smoke job succeeded/);
  backend(
    imports +
      `const store = new LocalFileStorage(config); const data = Buffer.from('compose private file'); const key = await store.upload(data, 'text/plain'); try { if (!await store.exists(key)) throw new Error('File missing'); if (!Buffer.from(await store.download(key)).equals(data)) throw new Error('File differs'); } finally { await store.delete(key); } if (await store.exists(key)) throw new Error('Delete failed');`,
  );
  console.log(
    `PASS ${production ? 'Nginx/production' : 'Vite/development'}: containers, health, SPA, API/MySQL/Redis, headers, unauthenticated WebSocket rejection, Worker retry, FileStorage`,
  );
}
await verify();
if (production) await verifyProxyHeaders(inspect('frontend').Image);
if (persistence) {
  const marker = `compose-${randomUUID()}`;
  const fileKey = backend(
    imports +
      `const store = new LocalFileStorage(config); const key = await store.upload(Buffer.from(${JSON.stringify(marker)}), 'text/plain'); const db = createDatabase(config); const redis = createRedis(config, createLogger(config)); try { await redis.connect(); await db.pool.execute('INSERT INTO platform_settings (setting_group, setting_key, setting_value) VALUES (?, ?, ?)', ['infrastructure-check', ${JSON.stringify(marker)}, JSON.stringify({marker:${JSON.stringify(marker)}})]); await redis.set(${JSON.stringify(marker)}, ${JSON.stringify(marker)}, 'EX', 3600); console.log(key); } finally { redis.disconnect(); await db.close(); }`,
  );
  const verifyMarker =
    imports +
    `const store = new LocalFileStorage(config); if (Buffer.from(await store.download(${JSON.stringify(fileKey)})).toString() !== ${JSON.stringify(marker)}) throw new Error('File volume not preserved');`;
  inService('worker', verifyMarker);
  const ids = Object.fromEntries(serviceNames.map((service) => [service, inspect(service).Id]));
  compose(['up', '-d', '--force-recreate', '--wait', '--wait-timeout', '150']);
  for (const service of Object.keys(ids)) assert.notEqual(inspect(service).Id, ids[service]);
  backend(
    verifyMarker +
      `const db = createDatabase(config); const redis = createRedis(config, createLogger(config)); try { await redis.connect(); const [rows] = await db.pool.execute('SELECT setting_value FROM platform_settings WHERE setting_group = ? AND setting_key = ?', ['infrastructure-check', ${JSON.stringify(marker)}]); if (rows.length !== 1) throw new Error('MySQL data not preserved'); const value = typeof rows[0].setting_value === 'string' ? JSON.parse(rows[0].setting_value) : rows[0].setting_value; if (value.marker !== ${JSON.stringify(marker)}) throw new Error('MySQL value differs'); if (await redis.get(${JSON.stringify(marker)}) !== ${JSON.stringify(marker)}) throw new Error('Redis AOF data not preserved'); await db.pool.execute('DELETE FROM platform_settings WHERE setting_group = ? AND setting_key = ?', ['infrastructure-check', ${JSON.stringify(marker)}]); await redis.del(${JSON.stringify(marker)}); await store.delete(${JSON.stringify(fileKey)}); } finally { redis.disconnect(); await db.close(); }`,
  );
  console.log(
    'PASS persistence: MySQL, Redis AOF, private file volume survived container recreation; only own markers cleaned',
  );
  compose(['stop', '--timeout', '20']);
  for (const service of Object.keys(ids)) {
    const container = inspect(service);
    assert.equal(container.State.Status, 'exited', service);
    assert.ok(
      [0, 143].includes(container.State.ExitCode),
      `${service} exit ${container.State.ExitCode}`,
    );
    assert.equal(container.State.OOMKilled, false);
    console.log(`PASS shutdown ${service}: exit=${container.State.ExitCode}`);
  }
  compose(['up', '-d', '--wait', '--wait-timeout', '150']);
  await verify();
}
