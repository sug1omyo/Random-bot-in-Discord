**This project is for personal use only. Please do not use it for commercial purposes.**

# OiCai Discord Bot

## Cài đặt

1. Cài Node.js 24, rồi chạy `npm ci`.
2. Tạo `.env` theo `.env.example`, điền `DISCORD_TOKEN`, `CLIENT_ID` và `GUILD_ID`.
3. Muốn bot tự vào kênh thoại: đặt `AUTO_JOIN=true` và `VOICE_CHANNEL_ID`.
4. Chạy `npm run deploy` để đăng ký lệnh, rồi `npm start`.

## Chạy nền trên Windows

- Bấm đúp `start-bot.cmd` để chạy, `stop-bot.cmd` để dừng.
- Bot tự chạy khi đăng nhập Windows. Log nằm ở `logs/bot.log`.
- Mỗi lúc chỉ chạy được một bot: dừng bản chạy nền trước khi dùng `npm run dev`.

## Lệnh

| Lệnh | Tác dụng |
| --- | --- |
| `/play query:...` | Phát link YouTube hoặc nhạc trong thư viện |
| `/pause`, `/resume`, `/nowplaying` | Tạm dừng, tiếp tục, xem bài đang phát |
| `/skip count:10`, `/previous` | Bỏ qua (mặc định 1 bài), quay lại |
| `/seek seconds:90`, `/volume percent:50` | Tua, chỉnh âm lượng |
| `/queue count: from:` | Xem hàng chờ; `from:1` là bài đang phát |
| `/queue-edit remove`, `move`, `clear` | Xóa, đổi chỗ, dọn hàng chờ |
| `/shuffle`, `/loop mode:track\|queue\|off` | Xáo trộn, lặp |
| `/join`, `/stop`, `/leave` | Vào kênh, dừng nhạc, rời kênh |
| `/avatar user:@Tên` | Xem avatar |

## Nguồn nhạc

**YouTube:** nhận link video và playlist. Link video kèm `&list=` sẽ lấy cả playlist và phát từ bài đó. Không hỗ trợ mix tự tạo (`list=RD...`), livestream, video riêng tư hoặc giới hạn độ tuổi.

**Thư viện:** chép file (MP3, WAV, FLAC, AAC, M4A, OGG, Opus) vào `music-library`, hoặc đặt `MUSIC_LIBRARY_DIR`. `/play` nhận tên bài, tên thư mục, file `.m3u`/`.m3u8`, hoặc `.` để phát tất cả.

Tối đa 5.000 bài mỗi máy chủ. Danh sách đang phát được lưu lại và tiếp tục khi bot khởi động lại; `/stop` và `/leave` sẽ xóa nó.

## Lỗi thường gặp

- Không phát được YouTube: chạy `npm update youtubei.js` rồi khởi động lại.
- Cần log chi tiết: đặt `MUSIC_DEBUG=true`.
