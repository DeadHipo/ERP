/**
 * Royalty screens, stage 4: the network guard of the stand's Node processes.
 *
 * `NET_GUARD_SOURCE` is the text of a CommonJS file the launcher writes beside the stand's logs (outside both
 * repositories) and preloads into the backend and into Vite with `NODE_OPTIONS=--require`. Inside the process it
 * wraps every way Node opens a connection or asks a name server (`net.Socket.connect`, which TCP, TLS, HTTP, `fetch`,
 * `pg` and `ioredis` all end in; `dns.lookup` and the resolvers; UDP `send` and `connect`): a target that is not the
 * loopback is refused BEFORE the system call and one line is appended to the file of `STAND_NET_GUARD_LOG`.
 *
 * What it does not see: the query engine of Prisma is a native library with its own sockets. Its four addresses are
 * the `*_DATABASE_URL` keys, checked by `standRefusals` before the start and seen by `lsof` after it.
 *
 * The text is tested by `tests/zero-stand-guard.test.ts` with fake `net` / `dns` / `dgram` modules: no socket opens.
 */
export const NET_GUARD_FILE = 'stand-net-guard.cjs';

export const NET_GUARD_SOURCE = String.raw`'use strict';
// Written by packages/backend/scripts/zero-sandbox/real/stand.ts of the ERP repository. Do not edit: it is rewritten on every start.
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '::ffff:127.0.0.1']);

function isLocal(host) {
  if (host === undefined || host === null || host === '') return true; // Node's default is localhost
  const h = String(host).toLowerCase();
  return LOCAL.has(h) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function install(net, dns, dgram, report) {
  const refuse = (kind, host, port) => {
    report({ kind, host: String(host), port: port === undefined ? null : String(port) });
    const error = new Error('stand-net-guard: refused, ' + kind + ' to ' + host + (port === undefined ? '' : ':' + port) + ' is not local');
    error.code = 'ESTANDGUARD';
    return error;
  };

  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    let options = null;
    if (Array.isArray(args[0])) options = args[0][0];
    else if (args[0] !== null && typeof args[0] === 'object') options = args[0];
    let host;
    let port;
    if (options) {
      if (options.path) return connect.apply(this, args); // a local socket file
      host = options.host;
      port = options.port;
    } else if (typeof args[0] === 'string' && !/^\d+$/.test(args[0])) {
      return connect.apply(this, args); // a local socket file
    } else {
      port = args[0];
      host = typeof args[1] === 'string' ? args[1] : undefined;
    }
    if (isLocal(host)) return connect.apply(this, args);
    const error = refuse('connect', host, port);
    process.nextTick(() => this.destroy(error));
    return this;
  };

  const wrapNames = (target, names) => {
    for (const name of names) {
      const original = target && target[name];
      if (typeof original !== 'function') continue;
      target[name] = function (hostname, ...rest) {
        if (isLocal(hostname)) return original.call(this, hostname, ...rest);
        const error = refuse('dns ' + name, hostname);
        const callback = rest[rest.length - 1];
        if (typeof callback === 'function') {
          process.nextTick(() => callback(error));
          return undefined;
        }
        return Promise.reject(error);
      };
    }
  };
  const RESOLVERS = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse'];
  wrapNames(dns, ['lookup', ...RESOLVERS]);
  wrapNames(dns.promises, ['lookup', ...RESOLVERS]);
  wrapNames(dns.Resolver && dns.Resolver.prototype, RESOLVERS);
  wrapNames(dns.promises && dns.promises.Resolver && dns.promises.Resolver.prototype, RESOLVERS);

  if (dgram && dgram.Socket) {
    const send = dgram.Socket.prototype.send;
    dgram.Socket.prototype.send = function (...args) {
      const address = args.find((a, i) => i > 0 && typeof a === 'string');
      if (isLocal(address)) return send.apply(this, args);
      throw refuse('udp send', address);
    };
    const udpConnect = dgram.Socket.prototype.connect;
    dgram.Socket.prototype.connect = function (port, address, ...rest) {
      if (typeof address !== 'string' || isLocal(address)) return udpConnect.call(this, port, address, ...rest);
      throw refuse('udp connect', address, port);
    };
  }
}

module.exports = { isLocal, install };

if (!process.env.STAND_NET_GUARD_NO_INSTALL) {
  const fs = require('node:fs');
  const file = process.env.STAND_NET_GUARD_LOG;
  install(require('node:net'), require('node:dns'), require('node:dgram'), (entry) => {
    const line = JSON.stringify({ time: new Date().toISOString(), pid: process.pid, ...entry }) + '\n';
    try {
      if (file) fs.appendFileSync(file, line);
    } catch {
      // the refusal itself does not depend on the log
    }
    process.stderr.write('[stand-net-guard] refused: ' + line);
  });
}
`;
