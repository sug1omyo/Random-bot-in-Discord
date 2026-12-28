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
- Link video có kèm `&list=...` (và `&index=80`) lấy cả playlist và phát ngay bài đó, ví dụ bài thứ 80. Nếu đang phát danh sách khác, danh sách trong link thay thế nó. Muốn thêm riêng một bài, dùng nút Chia sẻ để lấy link `youtu.be/...` không có `list`.
- Video đã bị xóa hoặc riêng tư trong playlist không phát được. Bot báo có bao nhiêu video như vậy.

Bot không nhận mix do YouTube tự tạo (`list=RD...`), livestream, video riêng tư hoặc giới hạn độ tuổi. Khi mất mạng, bot giữ nguyên hàng chờ và phát tiếp khi có mạng. Nếu 5 bài liên tiếp không tải được dù có mạng, bot dừng lại; dùng `/resume` để thử tiếp. YouTube có thể thay đổi cách phát bất cứ lúc nào; khi đó thử `npm update youtubei.js` rồi khởi động lại bot.

## Thư viện nhạc

Chép những file nhạc bạn có quyền sử dụng vào `music-library`. Có thể đặt thư mục khác qua `MUSIC_LIBRARY_DIR`. Các định dạng được hỗ trợ gồm MP3, WAV, FLAC, AAC, M4A, OGG và Opus.

- `/play query:tên bài` tìm theo tên file.
- `/play query:Tên thư mục` thêm các bài trong thư mục và thư mục con, theo thứ tự tên. Dùng `/play query:.` để thêm cả thư viện.
- `/play query:Mix.m3u8` thêm các bài theo thứ tự của playlist. Dùng M3U hoặc M3U8 UTF-8, mỗi dòng là đường dẫn file tương đối với file playlist. Ví dụ, `Album/01.mp3`, mỗi đường dẫn một dòng.

Danh sách có tối đa 5.000 bài mỗi máy chủ. Mỗi bài giữ nguyên số thứ tự khi phát, bỏ qua hoặc quay lại. `/queue` hiện 20 bài tính từ bài đang phát. Nhập `count` (tối đa 500) để xem nhiều hơn, và `from` để xem xa hơn, đếm từ bài đang phát (`from:1` là bài đang phát, `from:21` là 20 bài sau đó); danh sách dài được chia thành nhiều tin nhắn. Dùng các số này cho `/queue-edit`. Khi xóa, chuyển hoặc xáo trộn, số được đánh lại theo thứ tự phát mới.

| Lệnh | Tác dụng |
| --- | --- |
| `/avatar user:@Tên` | Hiện ảnh đại diện trong kênh chat. Bỏ trống để xem avatar của bạn. |
| `/pause`, `/resume`, `/nowplaying` | Tạm dừng, tiếp tục hoặc xem bài đang phát. |
| `/skip count:10`, `/previous` | Bỏ qua số bài tùy ý tính từ bài đang phát (bỏ trống là 1), hoặc quay lại một bài. Đang ở bài 1, bỏ qua 10 bài sẽ tới bài 11. |
| `/seek seconds:90`, `/volume percent:50` | Tua đến 1:30 hoặc chỉnh âm lượng. |
| `/queue-edit remove`, `/queue-edit move`, `/queue-edit clear` | Xóa, đổi vị trí hoặc dọn các bài đang chờ. |
| `/shuffle`, `/loop mode:track`, `/loop mode:queue`, `/loop mode:off` | Xáo trộn một lần, lặp bài, lặp hàng chờ hoặc tắt lặp. |
| `/join`, `/stop`, `/leave` | Vào kênh thoại, dừng nhạc và giữ kết nối, hoặc rời kênh. |

Bot mặc định phát theo thứ tự và tắt lặp. Bỏ qua bài hiện tại sẽ tắt chế độ lặp một bài nếu đang bật. Để bot vào lại sau `/leave`, dùng `/join`.

## Chạy nền trên Windows

Bấm đúp `start-bot.cmd` để chạy bot ở chế độ nền, `stop-bot.cmd` để dừng hẳn. Tác vụ `OiCaiDiscordBot` chạy dưới tài khoản Windows hiện tại, tự chạy khi đăng nhập và khởi động lại bot sau khi tiến trình thoát. Xem log trong `logs/bot.log`; log tự chuyển sang `bot.previous.log` khi đạt 10 MB.

Mỗi lúc chỉ một bot được chạy. Nếu `npm run dev` hoặc `npm start` đang chạy, bản chạy nền chờ và tự thay thế khi cửa sổ đó đóng. Muốn dùng `npm run dev` khi bot đang chạy nền, hãy bấm `stop-bot.cmd` trước.

Để duy trì kết nối 24/7, máy chạy bot cần bật, có mạng và giữ phiên đăng nhập Windows. Bot lưu danh sách đang phát vào `data/saved-lists.json`. Khi khởi động lại, bot phát tiếp từ đầu bài đang nghe dở, với chế độ lặp tắt. `/stop` và `/leave` xóa danh sách đã lưu.
