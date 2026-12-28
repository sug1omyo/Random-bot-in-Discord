**This project is for myself only. So... you know that xd.**

# OiCai Discord Bot

## Setup
Important: https://docs.discord.com/developers/bots/overview
 - Go here to get the bot.... idk man
1. Install Node.js 24, then run `npm ci`.
2. Create `.env` from `.env.example` and fill in `DISCORD_TOKEN`, `CLIENT_ID` and `GUILD_ID`.
3. To make the bot join a voice channel by itself, set `AUTO_JOIN=true` and `VOICE_CHANNEL_ID`.
4. Run `npm run deploy` to register the commands, then `npm start`.

## Running in the background on Windows

- Double-click `start-bot.cmd` to start the bot and `stop-bot.cmd` to stop it.
- The bot then starts whenever you sign in to Windows. Logs are in `logs/bot.log`.
- Only one bot can run at a time: stop the background one before using `npm run dev`.

## Commands

| Command | What it does |
| --- | --- |
| `/play query:...` | Play a YouTube link or music from the library |
| `/pause`, `/resume`, `/nowplaying` | Pause, resume, show the current song |
| `/skip count:10`, `/previous` | Skip ahead (1 song by default), go back |
| `/seek seconds:90`, `/volume percent:50` | Seek, set the volume |
| `/queue count: from:` | Show the queue; `from:1` is the current song |
| `/queue-edit remove`, `move`, `clear` | Remove, reorder or clear waiting songs |
| `/shuffle`, `/loop mode:track\|queue\|off` | Shuffle, loop |
| `/join`, `/stop`, `/leave` | Join the channel, stop the music, leave the channel |
| `/avatar user:@Name` | Show an avatar |

## Music sources

**YouTube:** video and playlist links work. A video link with `&list=` loads the whole playlist and starts from that video. Auto-generated mixes (`list=RD...`), livestreams, private videos and age-restricted videos are not supported.

**Library:** put your files (MP3, WAV, FLAC, AAC, M4A, OGG, Opus) in `music-library`, or set `MUSIC_LIBRARY_DIR`. `/play` accepts a song name, a folder name, an `.m3u`/`.m3u8` file, or `.` for everything.

Each server can queue up to 5,000 songs. The playing list is saved and continues after a restart; `/stop` and `/leave` delete it.

## Troubleshooting

- YouTube songs do not play: run `npm update youtubei.js`, then restart the bot.
- For detailed logs, set `MUSIC_DEBUG=true`.
