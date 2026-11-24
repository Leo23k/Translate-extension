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
