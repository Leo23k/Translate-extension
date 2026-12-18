# Page Translator

Extension Chrome dịch toàn bộ chữ trên trang web sang ngôn ngữ đích (mặc định: tự phát hiện → Tiếng Việt), dùng Google Dịch. Hoạt động tốt với trang động như Douyin, TikTok, YouTube.

## Tính năng
- Dịch mọi chữ trên trang, cả `placeholder`, `title`, `alt`, `aria-label`, tiêu đề tab
- Theo dõi nội dung mới khi cuộn / chuyển trang (SPA), hỗ trợ Shadow DOM và iframe
- Hơn 60 ngôn ngữ, gộp request + cache + tự thử lại khi lỗi mạng
- Sửa font để chữ tiếng Việt không bị giãn trên trang dùng font CJK
- Tự dịch theo trang hoặc mọi trang; nút "Hiện bản gốc" để khôi phục
- Phím tắt **Alt+T**; chuột phải → "Dịch đoạn đã chọn"

## Cài đặt
1. Tải file `.zip` ở mục **Releases** và giải nén (hoặc clone repo này).
2. Mở `chrome://extensions`, bật **Developer mode**.
3. Bấm **Load unpacked** và chọn thư mục extension.

## Dịch + đọc phụ đề video (1.3.0)

Chức năng riêng, không phụ thuộc "Dịch trang". Bật trong popup mục **Phụ đề video**, hoặc nhấn **Alt+S**.

- Lấy phụ đề trên Bilibili, YouTube, Netflix, Prime Video, Disney+, iQIYI, WeTV, Youku, Viki, Viu, cùng các trình phát video.js, JW Player, Plyr và `<track>` HTML5.
- Dịch phụ đề sang ngôn ngữ đích rồi hiện bản dịch lên video (có thể ẩn phụ đề gốc).
- Đọc phụ đề bằng **Kokoro-Vietnamese-Lite** (ONNX 9 MB, chạy trong máy qua WASM, không cần server). Có 2 giọng: nữ và nam.
  Nếu phụ đề đã là tiếng Việt thì đọc luôn, không dịch.
- Giữ sát thời gian thực:
  - Phụ đề được dịch ngay khi vừa xuất hiện.
  - Câu được tách theo dấu phẩy để đoạn đầu phát ngay.
  - Khi bị chậm, giọng đọc nhanh dần lên và bỏ qua câu cũ.
  - Khi video tạm dừng hoặc tua thì ngừng đọc.
  - Âm lượng video tự giảm khi đang đọc.
- Bắt luôn file phụ đề mà trình phát tải về (Bilibili JSON, YouTube timedtext, WebVTT/SRT) và khớp theo đồng hồ video:
  vẫn đọc khi chuyển sang tab hoặc ứng dụng khác, và dịch trước cả file nên gần như không trễ.
- Từ tiếng Anh thông dụng được đọc kiểu Việt cho cả 2 giọng ("video" → "vi đê ô", "Facebook" → "phây búc").
  Danh sách nằm ở `tts/en-vi.js`. Có thể chuyển về đọc theo phát âm tiếng Anh trong popup.
- **Không đọc được phụ đề cứng** (chữ in sẵn vào hình video), vì đó là điểm ảnh chứ không phải chữ. Phụ đề CC của Bilibili cần đăng nhập mới hiện.

Bản quyền: model [Kokoro-Vietnamese-Lite](https://huggingface.co/loanhviet/Kokoro-Vietnamese-Lite) (Apache-2.0), từ điển [SEA-G2P](https://github.com/pnnbao97/sea-g2p) (Apache-2.0) và onnxruntime-web (MIT), xem thư mục `tts/`.

## Nghe & tạo phụ đề (1.5.0)

Dành cho video/livestream **chưa có phụ đề**. Extension nghe âm thanh của tab, nhận giọng nói bằng SenseVoice (chạy trong máy), dịch sang ngôn ngữ đích, hiện lên video và có thể đọc bằng Kokoro.

- Bật trong popup mục **Nghe & tạo phụ đề** ("Bắt đầu nghe tab này") hoặc nhấn **Alt+L**. Không cần bật "Dịch phụ đề video".
- Nhận được tiếng Trung, Anh, Nhật, Hàn, Quảng Đông.
- Lần đầu phải tải model khoảng 240 MB từ Hugging Face (có hiện phần trăm), các lần sau dùng bản đã lưu.
- Do quy tắc bắt âm thanh của Chrome, phải bấm bắt đầu (hoặc Alt+L) một lần cho mỗi tab; mỗi lúc chỉ nghe được một tab.
- Khi nghe, tab vẫn có tiếng như thường. Lúc đang đọc bản dịch, âm thanh tab tự giảm theo mức "Âm lượng video lúc đang đọc".
- Nếu trang không có thẻ video, phụ đề hiện cố định ở đáy cửa sổ.
- Cần quyền mới `tabCapture`: Chrome sẽ hỏi lại khi cập nhật lên bản này.

## Làm trễ stream (1.6.0)

- Mục **Nghe & tạo phụ đề** có thanh "Làm trễ stream" (0-5 giây, mặc định 3, 0 = tắt): hình và tiếng chậm lại để extension nghe trọn câu, dịch xong rồi mới hiện phụ đề và đọc đúng lúc người xem nghe tới câu đó.
- Mỗi câu nhận được có mốc thời gian lúc được nói; phụ đề và giọng đọc chỉ bắt đầu sau mốc đó cộng độ trễ, theo đúng thứ tự.
- Phụ đề khớp theo thời điểm của video (không theo giờ thật): tạm dừng thì hình, tiếng và phụ đề cùng đứng, tua thì xoá phần đệm rồi trễ lại từ đầu. Câu đã ở đúng ngôn ngữ đích (vd. tiếng Việt) thì không phủ chữ lên video và giữ nguyên phụ đề gốc của trang.
- Chỉnh độ trễ khi đang nghe: tiếng đổi ngay, hình áp dụng ở lần bắt đầu nghe kế tiếp. Trang không làm trễ được hình thì chỉ trễ tiếng.
- Phụ đề ngắt theo nhịp nghỉ của người nói (nghỉ ~0,25 s hoặc dấu phẩy/chấm), chỉ hiện tối đa 2 dòng; câu dài tự chia khúc hiện lần lượt.

