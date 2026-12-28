function timestamp() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const COLORS = { WARN: '\x1b[33m', ERROR: '\x1b[31m' };

function write(level, message) {
  // A terminal gets short colored lines; a redirected log keeps the date and level for later reading.
  if (!process.stdout.isTTY) {
    console.log(`[${timestamp()}] [${level}] ${message}`);
    return;
  }
  const color = COLORS[level];
  const line = `${timestamp().slice(11)} ${message}`;
  console.log(color ? `${color}${line}\x1b[0m` : line);
}

export function isMusicDebugEnabled() {
  return process.env.MUSIC_DEBUG?.trim().toLowerCase() === 'true';
}

export function logMusicError(context, error) {
  const message = error instanceof Error ? error.message : String(error);
  const stack = isMusicDebugEnabled() && error instanceof Error && error.stack
    ? `\n${error.stack}`
    : '';
  write('ERROR', `[Music ERROR] ${context}: ${message}${stack}`);
}

export const logger = {
  debug(message) {
    if (isMusicDebugEnabled()) write('DEBUG', message);
  },
  info(message) {
    write('INFO', message);
  },
  warn(message) {
    write('WARN', message);
  },
  error(message) {
    write('ERROR', message);
  },
};
