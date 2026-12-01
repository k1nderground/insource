import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { get } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

// Isolated disposable peers test the real production Nginx image without changing the app.
export async function verifyProxyHeaders(image) {
  const suffix = randomUUID().slice(0, 8);
  const network = `insource-header-check-${suffix}`;
  const upstream = `${network}-upstream`;
  const proxy = `${network}-proxy`;
  const docker = (args) =>
    execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
  docker(['network', 'create', network]);
  try {
    const source = `require('node:http').createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.headers));}).listen(3000,'0.0.0.0')`;
    docker([
      'run',
      '-d',
      '--name',
      upstream,
      '--network',
      network,
      '--network-alias',
      'backend',
      'node:22-bookworm-slim',
      'node',
      '-e',
      source,
    ]);
    docker(['run', '-d', '--name', proxy, '--network', network, '-p', '127.0.0.1::80', image]);
    const container = JSON.parse(
      docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', proxy]),
    );
    const port = container['80/tcp'][0].HostPort;
    let headers;
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        headers = await new Promise((resolve, reject) => {
          const request = get(
            `http://127.0.0.1:${port}/api/headers`,
            { headers: { Host: 'insource.test', 'X-Forwarded-For': '203.0.113.55' } },
            (response) => {
              let body = '';
              response.setEncoding('utf8');
              response.on('data', (chunk) => {
                body += chunk;
              });
              response.once('end', () => {
                try {
                  assert.equal(response.statusCode, 200);
                  resolve(JSON.parse(body));
                } catch (error) {
                  reject(error);
                }
              });
            },
          );
          request.setTimeout(1000, () => request.destroy(new Error('Header probe timeout')));
          request.once('error', reject);
        });
        break;
      } catch {
        /* Nginx may still be starting. */
      }
      await delay(100);
    }
    assert.ok(headers, 'Nginx header probe unavailable');
    assert.equal(headers.host, 'insource.test');
    assert.equal(headers['x-forwarded-proto'], 'http');
    assert.ok(headers['x-forwarded-for']);
    assert.notEqual(
      headers['x-forwarded-for'],
      '203.0.113.55',
      'Spoofed client header must be overwritten',
    );
    console.log('PASS Nginx upstream headers: Host, X-Forwarded-Proto, client IP overwrite');
  } finally {
    for (const name of [proxy, upstream]) {
      try {
        docker(['rm', '-f', name]);
      } catch {
        /* Retain the original assertion if startup failed. */
      }
    }
    docker(['network', 'rm', network]);
  }
}
