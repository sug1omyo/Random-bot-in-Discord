import { QueueRepeatMode } from 'discord-player';

// Every song keeps the number it had when its list was added. Played and skipped songs stay in
// the queue's history, so the whole list remains available in its original order.
const numbers = new WeakMap();
const totals = new WeakMap();

export const trackNumber = (track) => numbers.get(track) ?? 0;
export const listTotal = (queue) => totals.get(queue) ?? 0;
export const isLoopingList = (queue) => queue.repeatMode === QueueRepeatMode.QUEUE;

const playedTracks = (queue) => queue.history.tracks.toArray().reverse();

export function wholeList(queue) {
  const current = queue.currentTrack ? [queue.currentTrack] : [];
  return [...playedTracks(queue), ...current, ...queue.tracks.toArray()]
    .sort((first, second) => trackNumber(first) - trackNumber(second));
}

export function startNewList(queue) {
  queue.history.clear();
  totals.set(queue, 0);
}

// While a list loops, songs that already played wait behind the ones still to come.
function wrapIndex(queue) {
  let previous = queue.currentTrack ? trackNumber(queue.currentTrack) : 0;
  const index = queue.tracks.store.findIndex((track) => {
    const wrapped = trackNumber(track) < previous;
    previous = trackNumber(track);
    return wrapped;
  });
  return index < 0 ? queue.tracks.size : index;
}

export function appendToList(queue, tracks) {
  let total = listTotal(queue);
  const position = isLoopingList(queue) ? wrapIndex(queue) : queue.tracks.size;
  for (const track of tracks) numbers.set(track, total += 1);
  totals.set(queue, total);
  queue.tracks.store.splice(position, 0, ...tracks);
}

export function fileAsPlayed(queue, tracks) {
  if (isLoopingList(queue)) queue.tracks.store.push(...tracks);
  else for (const track of tracks) queue.history.push(track);
}

export function setLoopMode(queue, mode) {
  const wasLooping = isLoopingList(queue);
  if (queue.currentTrack && mode === QueueRepeatMode.QUEUE && !wasLooping) {
    queue.tracks.store.push(...playedTracks(queue));
    queue.history.clear();
  } else if (queue.currentTrack && mode !== QueueRepeatMode.QUEUE && wasLooping) {
    for (const track of queue.tracks.store.splice(wrapIndex(queue))) queue.history.push(track);
  }
  queue.setRepeatMode(mode);
}

// Reorders waiting songs. Numbers follow the new playing order, so /queue still counts upwards.
function reorderWaiting(queue, reorder) {
  const order = queue.tracks.store.map(trackNumber);
  reorder(queue.tracks.store);
  queue.tracks.store.forEach((track, index) => numbers.set(track, order[index]));
}

export function shuffleWaiting(queue) {
  reorderWaiting(queue, () => queue.tracks.shuffle());
}

const waitingIndex = (queue, number) => queue.tracks.store.findIndex((track) => trackNumber(track) === number);

export function moveWaiting(queue, from, to) {
  const source = waitingIndex(queue, from);
  const target = waitingIndex(queue, to);
  if (source < 0 || target < 0) return null;
  const track = queue.tracks.store[source];
  reorderWaiting(queue, (store) => store.splice(target, 0, ...store.splice(source, 1)));
  return track;
}

function closeGaps(queue) {
  const list = wholeList(queue);
  list.forEach((track, index) => numbers.set(track, index + 1));
  totals.set(queue, list.length);
}

export function removeWaiting(queue, number) {
  const index = waitingIndex(queue, number);
  if (index < 0) return null;
  const [track] = queue.tracks.store.splice(index, 1);
  closeGaps(queue);
  return track;
}

export function clearWaiting(queue) {
  const count = queue.tracks.size;
  queue.tracks.clear();
  closeGaps(queue);
  return count;
}
