# Music Queue Defaults

## Shuffle and loop behavior

- Shuffle and loop are off by default. Do not add auto-shuffle, auto-loop, or autoplay radio behavior.
- Initialize every new music queue/session with `QueueRepeatMode.OFF`. Bot restarts must also start with loop off; do not persist shuffle or loop state in a database or `.env`.
- `/shuffle` is a one-time action, not a persistent mode. Shuffle only the tracks waiting in `queue.tracks`; never interrupt or move the currently playing track. Tracks added afterward are appended normally and are not shuffled automatically.
- `/loop track` repeats the current track. `/loop queue` repeats the queue. `/loop off` disables repeat. Do not enable loop unless the user explicitly invokes a loop mode.
- Reset repeat mode to `QueueRepeatMode.OFF` when creating a new music queue/session and when `/stop` or `/leave` ends the session. Do not carry loop state into another session.

Expected behavior:

```text
/play        -> play normally, then finish when the queue is empty
/shuffle     -> shuffle the waiting tracks once; keep the current track playing
/loop track  -> repeat the current track
/loop queue  -> repeat the queue
/loop off    -> disable repeat
/stop        -> stop and reset loop
/leave       -> leave and reset loop
```
