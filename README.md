# OiCai Discord Bot

Bot Discord phát nhạc từ link YouTube hoặc thư viện file trên máy chạy bot, và hiển thị avatar của người được chọn.

## Cài đặt

1. Dùng Node.js 24 và chạy `npm ci` trong thư mục bot.
2. Điền `DISCORD_TOKEN`, `CLIENT_ID` và `GUILD_ID` trong `.env` dựa trên `.env.example`. Giữ token trong file `.env`.
3. Để bot tự vào kênh thoại, đặt `AUTO_JOIN=true` và điền `VOICE_CHANNEL_ID`. Cấp cho bot quyền xem, kết nối và nói trong kênh thoại.
4. Chạy `npm run deploy` để đăng ký lệnh cho máy chủ đã cấu hình. Chạy `npm start` để chạy bot trong cửa sổ hiện tại.

## Phát từ YouTube

Dán link công khai vào `/play`:

- Link video (`youtube.com/watch`, `youtu.be`, `shorts`, YouTube Music) thêm một bài.
- Link `youtube.com/playlist?list=...` thêm cả playlist, tối đa 5.000 bài.
- Link video có kèm `&list=...` chỉ thêm video đó. Bot trả lời kèm link để thêm cả playlist.

Bot không nhận mix do YouTube tự tạo (`list=RD...`), livestream, video riêng tư hoặc giới hạn độ tuổi. Khi mất mạng, bot giữ nguyên hàng chờ và phát tiếp khi có mạng. Nếu 5 bài liên tiếp không tải được dù có mạng, bot dừng lại; dùng `/resume` để thử tiếp. YouTube có thể thay đổi cách phát bất cứ lúc nào; khi đó thử `npm update youtubei.js` rồi khởi động lại bot.

## Thư viện nhạc

Chép những file nhạc bạn có quyền sử dụng vào `music-library`. Có thể đặt thư mục khác qua `MUSIC_LIBRARY_DIR`. Các định dạng được hỗ trợ gồm MP3, WAV, FLAC, AAC, M4A, OGG và Opus.

- `/play query:tên bài` tìm theo tên file.
- `/play query:Tên thư mục` thêm các bài trong thư mục và thư mục con, theo thứ tự tên. Dùng `/play query:.` để thêm cả thư viện.
- `/play query:Mix.m3u8` thêm các bài theo thứ tự của playlist. Dùng M3U hoặc M3U8 UTF-8, mỗi dòng là đường dẫn file tương đối với file playlist. Ví dụ, `Album/01.mp3`, mỗi đường dẫn một dòng.

Hàng chờ có tối đa 5.000 bài mỗi máy chủ. `/queue page:2` mở trang thứ hai, với số thứ tự liên tục để dùng cho `/queue-edit`.

| Lệnh | Tác dụng |
| --- | --- |
| `/avatar user:@Tên` | Hiện ảnh đại diện trong kênh chat. Bỏ trống để xem avatar của bạn. |
| `/pause`, `/resume`, `/nowplaying` | Tạm dừng, tiếp tục hoặc xem bài đang phát. |
| `/skip count:3`, `/previous` | Bỏ qua ba bài, tính cả bài hiện tại, hoặc phát bài trước. |
| `/seek seconds:90`, `/volume percent:50` | Tua đến 1:30 hoặc chỉnh âm lượng. |
| `/queue-edit remove`, `/queue-edit move`, `/queue-edit clear` | Xóa, đổi vị trí hoặc dọn các bài đang chờ. |
| `/shuffle`, `/loop mode:track`, `/loop mode:queue`, `/loop mode:off` | Xáo trộn một lần, lặp bài, lặp hàng chờ hoặc tắt lặp. |
| `/join`, `/stop`, `/leave` | Vào kênh thoại, dừng nhạc và giữ kết nối, hoặc rời kênh. |

Bot mặc định phát theo thứ tự và tắt lặp. Bỏ qua bài hiện tại sẽ tắt chế độ lặp một bài nếu đang bật. Để bot vào lại sau `/leave`, dùng `/join`.

## Chạy nền trên Windows

Chạy `.\scripts\install-startup.ps1` trong PowerShell. Tác vụ `OiCaiDiscordBot` chạy dưới tài khoản Windows hiện tại, tự chạy khi đăng nhập và khởi động lại bot sau khi tiến trình thoát. Xem log trong `logs/bot.log`. Dùng `.\scripts\stop-bot.ps1` để dừng hẳn bot, hoặc `Start-ScheduledTask -TaskName OiCaiDiscordBot` để chạy lại. Chỉ dùng `Stop-ScheduledTask` thì bot vẫn chạy ngầm.

Để duy trì kết nối 24/7, máy chạy bot cần bật, có mạng và giữ phiên đăng nhập Windows. Hàng chờ nhạc nằm trong bộ nhớ và bắt đầu lại sau khi bot khởi động.
