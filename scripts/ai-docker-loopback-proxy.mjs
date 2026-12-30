import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function localDockerSocket(endpoint) {
  if (typeof endpoint !== 'string') throw new Error('nonlocal_docker');
  const pipe = /^npipe:\/\/\/\/\.\/pipe\/([a-zA-Z0-9_.-]+)$/i.exec(endpoint);
  if (pipe) return '\\\\.\\pipe\\' + pipe[1];
  if (process.platform !== 'win32' && /^unix:\/\/\/[a-zA-Z0-9_./-]+$/.test(endpoint)) {
    const path = endpoint.slice('unix://'.length);
    if (resolve(path) === path) return path;
  }
  throw new Error('nonlocal_docker');
}

// Docker's create API accepts HostIp per binding. Set it before the daemon
// receives the request, including when the client requested an implicit bind.
export function loopbackCreate(body, network) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid_create');
  const host = body.HostConfig;
  if (!host || typeof host !== 'object' || Array.isArray(host)
    || host.PublishAllPorts || host.Privileged
    || /^(?:host|container(?::|$))/i.test(host.NetworkMode ?? '')
    || [host.PidMode, host.IpcMode, host.UTSMode, host.UsernsMode].some(mode => /^(?:host|container:)/i.test(mode ?? ''))
    || (host.Devices?.length ?? 0) > 0
    || /docker\.sock|dockerDesktopLinuxEngine|\\\.\\pipe/i.test(JSON.stringify([host.Binds, host.Mounts]))) throw new Error('unsafe_create');
  if (network) {
    const allowed = new Set([network.id, network.name]);
    const mode = host.NetworkMode ?? '';
    const endpoints = Object.keys(body.NetworkingConfig?.EndpointsConfig ?? {});
    if ((mode && !allowed.has(mode)) || (!mode && !endpoints.length)
      || endpoints.some(name => !allowed.has(name))) throw new Error('unsafe_network');
  }
  if (host.PortBindings != null) {
    if (typeof host.PortBindings !== 'object' || Array.isArray(host.PortBindings)) throw new Error('invalid_bindings');
    for (const [port, bindings] of Object.entries(host.PortBindings)) {
      if (!/^\d{1,5}\/(?:tcp|udp|sctp)$/.test(port) || !Array.isArray(bindings)) throw new Error('invalid_bindings');
      for (const binding of bindings) {
        if (!binding || typeof binding !== 'object' || Array.isArray(binding)) throw new Error('invalid_bindings');
        const ip = binding.HostIp;
        if (ip != null && !['', '0.0.0.0', '::', '127.0.0.1', '::1'].includes(ip)) throw new Error('nonlocal_binding');
        binding.HostIp = '127.0.0.1';
        // Reject alternate spellings rather than letting JSON field matching
        // in the daemon override the explicit address.
        if (Object.keys(binding).some(key => key !== 'HostIp' && key.toLowerCase() === 'hostip')) throw new Error('invalid_bindings');
      }
    }
  }
  // Go's JSON decoder matches fields case-insensitively.
  if (Object.keys(body).some(key => key !== 'HostConfig' && key.toLowerCase() === 'hostconfig')
    || Object.keys(host).some(key => ['publishallports','portbindings','networkmode','privileged'].includes(key.toLowerCase())
      && !['PublishAllPorts','PortBindings','NetworkMode','Privileged'].includes(key))) throw new Error('invalid_create');
  return body;
}

function route(method, raw) {
  if (!raw?.startsWith('/') || raw.startsWith('//')) return null;
  const path = raw.split('?')[0];
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return null; }
  if (decoded.includes('\\') || decoded.split('/').some(part => part === '..' || part === '.')) return null;
  const p = path.replace(/^\/v\d+\.\d+(?=\/)/, '');
  if (method === 'POST' && p === '/containers/create') return 'create';
  const rules = {
    GET: /^\/(?:_ping|version|info|events|containers\/(?:json|[^/]+\/(?:json|logs|stats|archive|top|changes|export))|exec\/[^/]+\/json|images\/(?:json|.+\/(?:json|history))|networks(?:\/[^/]+)?|volumes(?:\/[^/]+)?)$/,
    HEAD: /^\/(?:_ping|containers\/[^/]+\/archive|images\/.+\/json)$/,
    POST: /^\/(?:containers\/(?:create|prune|[^/]+\/(?:start|stop|wait|kill|rename|attach|exec|resize|pause|unpause))|exec\/[^/]+\/(?:start|resize)|images\/create|networks\/(?:create|prune)|volumes\/(?:create|prune))$/,
    PUT: /^\/containers\/[^/]+\/archive$/,
    DELETE: /^\/(?:containers\/[^/]+|networks\/[^/]+|volumes\/[^/]+|images\/.+)$/
  };
  return rules[method]?.test(p) ? 'forward' : null;
}

function deny(res, code = 403) {
  if (!res.headersSent) res.writeHead(code, { 'content-type': 'application/json', connection: 'close' });
  res.end('{"message":"isolated Docker request denied"}');
}

export async function listenDockerLoopbackProxy(socketPath, upstream, network, tracePath) {
  if (!network || !/^[a-f0-9]{64}$/.test(network.id ?? '') || !/^riva-ai-[a-f0-9-]+$/.test(network.name ?? '') || !/^riva-ai-[a-f0-9]{16}$/.test(network.project ?? '')) {
    throw new Error('invalid_network');
  }
  // Diagnostics contain only fixed resource names, methods and status codes.
  // Never record URLs, query strings, headers, bodies, IDs or credentials.
  const trace = [];
  const record = (method, raw, status) => {
    if (!tracePath) return;
    const path = (raw ?? '').split('?')[0].replace(/^\/v\d+\.\d+(?=\/)/, '');
    const resource = path.match(/^\/(?:_ping|version|info|events)$/)?.[0]?.slice(1)
      ?? path.match(/^\/(containers|images|networks|volumes|exec)(?:\/|$)/)?.[1] ?? 'other';
    const action = /\/(create|start|stop|wait|attach|exec|logs|json|prune|pull|inspect)$/.exec(path)?.[1] ?? 'request';
    trace.push({method:['GET','HEAD','POST','PUT','DELETE'].includes(method)?method:'other',resource,action,status});
    if (trace.length > 32) trace.shift();
    try { writeFileSync(tracePath, JSON.stringify(trace), {mode:0o600}); } catch {}
  };
  const containers = new Set();
  const expectedPorts = new Map();
  const execs = new Set();
  const volumes = new Set();
  const pathOf = raw => raw.split('?')[0].replace(/^\/v\d+\.\d+(?=\/)/, '');
  // Docker CLI's default ps formatter returns 12-character IDs. Resolve only
  // unique IDs created by this proxy and send the full ID to the daemon.
  const canonicalPath = raw => raw.replace(/(\/(containers|exec)\/)([a-f0-9]{12,63})(?=\/|\?|$)/g, (match, prefix, kind, short) => {
    const known=kind==='containers'?containers:execs;
    if(known.has(short)) return match;
    const matches=[...known].filter(id=>/^[a-f0-9]{64}$/.test(id) && id.startsWith(short));
    return matches.length===1?prefix+matches[0]:match;
  });
  const authorized = (method, raw) => {
    if (method === 'GET' || method === 'HEAD') return true;
    const p = pathOf(raw);
    if (method === 'POST' && (['/containers/create','/images/create','/volumes/create','/networks/create',
      '/containers/prune','/volumes/prune','/networks/prune'].includes(p))) return true;
    const container = p.match(/^\/containers\/([^/]+)(?:\/|$)/)?.[1];
    const execution = p.match(/^\/exec\/([^/]+)(?:\/|$)/)?.[1];
    const volume = p.match(/^\/volumes\/([^/]+)$/)?.[1];
    return (container && containers.has(decodeURIComponent(container)))
      || (execution && execs.has(decodeURIComponent(execution)))
      || (method === 'DELETE' && volume && volumes.has(decodeURIComponent(volume))) || false;
  };
  const daemonCall = (method, path) => new Promise((resolveCall, reject) => {
    const request = httpRequest({ socketPath: upstream, method, path, headers: { host: 'docker' } }, response => {
      const parts = []; let size = 0;
      response.on('data', part => { size += part.length; if (size <= 4 * 1024 * 1024) parts.push(part); });
      response.on('end', () => {
        if (size > 4 * 1024 * 1024 || response.statusCode < 200 || response.statusCode >= 300) { reject(new Error()); return; }
        resolveCall(Buffer.concat(parts).toString('utf8'));
      });
      response.on('error', reject);
    });
    request.setTimeout(30000, () => request.destroy(new Error('docker_inspect_timeout')));
    request.on('error', reject); request.end();
  });
  const server = createServer((req, res) => {
    req.url=canonicalPath(req.url);
    record(req.method, req.url, 'received');
    res.once('finish', () => record(req.method, req.url, res.statusCode));
    const kind = route(req.method, req.url);
    if (!kind || !authorized(req.method, req.url)) { deny(res); return; }
    const forward = (body) => {
      const headers = { ...req.headers, host: 'docker' };
      delete headers['proxy-connection'];
      if (body) {
        delete headers['transfer-encoding'];
        headers['content-length'] = Buffer.byteLength(body);
      }
      const target = httpRequest({ socketPath: upstream, method: req.method, path: req.url, headers }, response => {
        const p = pathOf(req.url);
        const start = p.match(/^\/containers\/([^/]+)\/start$/);
        if (req.method === 'POST' && start && response.statusCode >= 200 && response.statusCode < 300) {
          response.resume();
          response.on('end', async () => {
            const id = decodeURIComponent(start[1]);
            try {
              const info = JSON.parse(await daemonCall('GET', '/containers/' + encodeURIComponent(id) + '/json'));
              const networks = Object.values(info.NetworkSettings?.Networks ?? {});
              const ports = info.NetworkSettings?.Ports ?? {};
              if (networks.length !== 1 || networks[0].NetworkID !== network.id
                || Object.values(ports).some(bindings => (bindings ?? []).some(b => b.HostIp !== '127.0.0.1'))
                || (expectedPorts.get(info.Id) ?? []).some(port => !ports[port]?.length)) throw new Error();
              res.writeHead(response.statusCode, response.headers); res.end();
            } catch {
              try { await daemonCall('POST', '/containers/' + encodeURIComponent(id) + '/stop?t=0'); } catch {}
              deny(res, 502);
            }
          });
          return;
        }
        const track = req.method === 'POST' && (p === '/containers/create' || p === '/volumes/create'
          || /^\/containers\/[^/]+\/exec$/.test(p));
        if (!track || response.statusCode < 200 || response.statusCode >= 300) {
          res.writeHead(response.statusCode ?? 502, response.headers);
          // Docker's wait endpoint sends headers before the container starts,
          // then holds the body until exit. Forward the headers immediately.
          res.flushHeaders();
          response.pipe(res);
          return;
        }
        const parts = [];
        let length = 0;
        response.on('data', part => { length += part.length; if (length <= 1024 * 1024) parts.push(part); });
        response.on('end', () => {
          try {
            if (length > 1024 * 1024) throw new Error();
            const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
            if (p === '/containers/create') {
              if (!/^[a-f0-9]{64}$/.test(data.Id ?? '')) throw new Error();
              containers.add(data.Id);
              const create = JSON.parse(body);
              expectedPorts.set(data.Id, Object.entries(create.HostConfig.PortBindings ?? {})
                .filter(([, bindings]) => bindings.length).map(([port]) => port));
              const name = new URL(req.url, 'http://docker').searchParams.get('name');
              if (name) containers.add(name);
            } else if (p === '/volumes/create') {
              if (typeof data.Name !== 'string' || !data.Name) throw new Error();
              volumes.add(data.Name);
            } else {
              if (!/^[a-f0-9]{64}$/.test(data.Id ?? '')) throw new Error();
              execs.add(data.Id);
            }
            res.writeHead(response.statusCode, response.headers);
            res.end(Buffer.concat(parts));
          } catch { deny(res, 502); }
        });
        response.on('error', () => res.destroy());
      });
      target.on('error', () => { if (!res.headersSent) deny(res, 502); else res.destroy(); });
      req.on('aborted', () => target.destroy());
      if (body) target.end(body); else req.pipe(target);
    };
    const p = pathOf(req.url);
    const checkBody = kind === 'create' || (req.method === 'POST' && ['/networks/create','/volumes/create'].includes(p));
    if (req.method === 'POST' && /\/(?:containers|volumes|networks)\/prune$/.test(p)) {
      try {
        const filters = JSON.parse(new URL(req.url, 'http://docker').searchParams.get('filters') ?? '{}');
        const entries = Object.entries(filters.label ?? {});
        if (!Array.isArray(filters.label) && entries.some(([, value]) => value !== true)) throw new Error();
        const labels = Array.isArray(filters.label) ? filters.label : entries.map(([key]) => key);
        const all = filters.all;
        if (all != null && JSON.stringify(all) !== '["true"]' && JSON.stringify(all) !== '{"true":true}') throw new Error();
        if (labels.length !== 1 || labels[0] !== 'com.supabase.cli.project=' + network.project
          || Object.keys(filters).some(key => !['label','all'].includes(key))) throw new Error();
      } catch { deny(res); return; }
    }
    if (!checkBody) { forward(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size <= 4 * 1024 * 1024) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > 4 * 1024 * 1024) { deny(res, 413); return; }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (p === '/networks/create') {
          // Supabase requests a network create even when --network-id already
          // identifies the verified network. Report the existing-name conflict.
          if (![network.id, network.name].includes(body.Name)) throw new Error();
          res.writeHead(409, { 'content-type': 'application/json' });
          res.end('{"message":"isolated network already exists"}');
          return;
        }
        if (p === '/volumes/create' && (typeof body.Name !== 'string' || !body.Name.includes(network.project)
          || body.Labels?.['com.supabase.cli.project'] !== network.project)) throw new Error();
        forward(JSON.stringify(kind === 'create' ? loopbackCreate(body, network) : body));
      } catch { deny(res); }
    });
    req.on('error', () => res.destroy());
  });
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('connect', (_req, socket) => socket.destroy());
  server.on('upgrade', (req, socket, head) => {
    req.url=canonicalPath(req.url);
    record(req.method, req.url, 'upgrade');
    if (route(req.method, req.url) !== 'forward' || !authorized(req.method, req.url) || !/^\/v\d+\.\d+\/(?:containers\/[^/]+\/attach|exec\/[^/]+\/start)(?:\?|$)/.test(req.url)) {
      socket.destroy(); return;
    }
    // Docker's exec/attach handshake may include a JSON request body before
    // the stream switches protocols. Forward that body before waiting for 101.
    const length = Number(req.headers['content-length'] ?? 0);
    if (req.headers['transfer-encoding'] || !Number.isSafeInteger(length) || length < 0 || length > 65536) {
      socket.destroy(); return;
    }
    socket.pause();
    let buffered = head;
    const finish = () => {
      const body = buffered.subarray(0, length);
      const initial = buffered.subarray(length);
      const target = httpRequest({ socketPath: upstream, method: req.method, path: req.url,
        headers: { ...req.headers, host: 'docker' } });
      target.on('upgrade', (response, remote, remoteHead) => {
        const lines = ['HTTP/1.1 ' + response.statusCode + ' ' + response.statusMessage];
        for (let i = 0; i < response.rawHeaders.length; i += 2) lines.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
        socket.write(lines.join('\r\n') + '\r\n\r\n');
        if (remoteHead.length) socket.write(remoteHead);
        if (initial.length) remote.write(initial);
        remote.on('error', () => socket.destroy());
        socket.on('error', () => remote.destroy());
        socket.on('close', () => remote.destroy());
        socket.pipe(remote).pipe(socket);
        socket.resume();
      });
      target.on('response', () => socket.destroy());
      target.on('error', () => socket.destroy());
      target.end(body);
    };
    if (buffered.length >= length) { finish(); return; }
    const receive = chunk => {
      buffered = Buffer.concat([buffered, chunk]);
      if (buffered.length >= length) {
        socket.pause(); socket.removeListener('data', receive); finish();
      }
    };
    socket.on('data', receive);
    socket.on('error', () => socket.destroy());
    socket.resume();
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolveListen);
  });
  return { close: () => { for (const socket of sockets) socket.destroy(); server.close(); } };
}

export async function startDockerLoopbackProxy(endpoint, directory, env, network) {
  const upstream = localDockerSocket(endpoint);
  const name = 'riva-ai-' + randomUUID();
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : join(directory, name + '.sock');
  const proxyEndpoint = process.platform === 'win32' ? 'npipe:////./pipe/' + name : 'unix://' + socket;
  const child = fork(fileURLToPath(import.meta.url), [], { execArgv: [], env, windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  try {
    await new Promise((resolveReady, reject) => {
      const timer = setTimeout(() => reject(new Error('docker_proxy_start_failed')), 15000);
      child.once('message', message => {
        clearTimeout(timer);
        if (message === 'ready') resolveReady(); else reject(new Error('docker_proxy_start_failed'));
      });
      child.once('error', () => { clearTimeout(timer); reject(new Error('docker_proxy_start_failed')); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('docker_proxy_start_failed')); });
      child.send({ socket, upstream, network, tracePath:join(directory, 'docker-proxy-trace.json') });
    });
  } catch (error) { child.kill(); throw error; }
  return {
    endpoint: proxyEndpoint,
    close: () => new Promise(resolveClose => {
      if (child.exitCode !== null || child.signalCode !== null) { resolveClose(); return; }
      const timer = setTimeout(() => child.kill(), 3000);
      child.once('exit', () => { clearTimeout(timer); resolveClose(); });
      if (child.connected) child.disconnect(); else child.kill();
    })
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href && process.send) {
  let proxy;
  process.once('message', async ({ socket, upstream, network, tracePath }) => {
    try { proxy = await listenDockerLoopbackProxy(socket, upstream, network, tracePath); process.send('ready'); }
    catch { process.send('failed'); process.exitCode = 1; process.disconnect(); }
  });
  process.once('disconnect', () => { proxy?.close(); process.exit(); });
}
