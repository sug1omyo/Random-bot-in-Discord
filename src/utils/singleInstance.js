import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const id = createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 16);
const pipePath = (role) => `\\\\.\\pipe\\oicai-discord-${role}-${id}`;
const claims = [];

// Two copies would log in as the same bot and answer every command twice. The named pipe is
// released automatically when this process ends, however it ends.
export async function claimSingleInstance(role) {
  if (process.platform !== 'win32') return true;

  // Other processes connect only to see whether this one is running.
  const server = createServer((socket) => socket.on('error', () => {}).destroy());
  server.listen(pipePath(role));
  try {
    await once(server, 'listening');
  } catch (error) {
    if (error.code === 'EADDRINUSE') return false;
    throw error;
  }
  server.unref();
  claims.push(server);
  return true;
}

export async function isInstanceRunning(role) {
  if (process.platform !== 'win32') return false;

  const socket = connect(pipePath(role));
  try {
    await once(socket, 'connect');
    return true;
  } catch (error) {
    // A busy pipe still belongs to a running process.
    return error.code !== 'ENOENT';
  } finally {
    socket.on('error', () => {}).destroy();
  }
}
