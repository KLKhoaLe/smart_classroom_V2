# Chức năng AI: dự báo thời tiết và trợ lý bằng lời nói

Có hai chức năng mới, hiển thị ngay đầu trang Tổng quan.

| Chức năng | Luồng xử lý |
|---|---|
| **A. Dự báo thời tiết và điều chỉnh trước** | Open-Meteo (dự báo 6 giờ) → backend `outlook` → **WF13** (Groq dự đoán nhiệt độ phòng 1–3 giờ tới, nêu rủi ro và đề xuất) → proposal → **WF02** chủ động làm mát trước, đóng thông gió và bật hút ẩm trước khi mưa |
| **B. Trợ lý điều khiển bằng lời nói** | Dashboard (gõ hoặc nói tiếng Việt) → backend → **WF14** (Groq hiểu ý và lập lệnh) → backend kiểm tra lại từng lệnh → **WF03** → hàng đợi → simulator ACK |

Khi AI lỗi (thiếu key, bị giới hạn 429, JSON sai), cả hai chức năng tự chuyển sang **quy tắc dự phòng**. Dashboard ghi rõ nguồn là `AI` hay `Quy tắc dự phòng`, kèm lý do.

## 1. Cập nhật backend (Render)

Không có migration mới. Dữ liệu lưu vào bảng `device_events` và `control_proposals` đã có sẵn. Deploy code mới, rồi thêm các biến môi trường sau:

| Biến | Giá trị |
|---|---|
| `N8N_FORECAST_WEBHOOK_URL` | `https://<n8n>/webhook/ai-forecast` |
| `N8N_ASSISTANT_WEBHOOK_URL` | `https://<n8n>/webhook/ai-assistant` |
| `N8N_AUTOMATION_WEBHOOK_URL` | webhook WF03 hiện có. Trợ lý cần biến này để gửi lệnh |
| `WEATHER_MODE` | `live` (mặc định). Có thể đổi kịch bản ngay trên dashboard, không cần khởi động lại |
| `INTERNAL_WEBHOOK_TOKEN` | tùy chọn, phải trùng với giá trị bên n8n |

Kịch bản thời tiết chọn trên dashboard chỉ lưu trong bộ nhớ. Khi Render ngủ hoặc khởi động lại, kịch bản quay về `WEATHER_MODE`.

## 2. Cập nhật n8n

1. Import `13_AI_WEATHER_FORECAST.json` và `14_AI_ROOM_ASSISTANT.json` (lúc import ở trạng thái inactive), sau đó **Activate** cả hai.
2. Cập nhật nội dung **WF02 đang chạy** bằng file `02_AI_DECISION_ENGINE_V3.json` mới. Chỉ có 3 Code node thay đổi: Build Decision Context, Build AI Request, Finalize Decision.
3. Biến môi trường n8n: `BACKEND_BASE_URL`, `BACKEND_API_TOKEN` (nếu có), `GROQ_API_KEY`, `GROQ_MODEL` (mặc định `openai/gpt-oss-20b`), `AI_ENABLED=true`. Tùy chọn: `AI_FORECAST_ROOM` (mặc định A101).
4. WF13 tự chạy 30 phút một lần. Nút **Phân tích ngay** trên dashboard gọi WF13 ngay lập tức.

Muốn sửa code node của WF13/WF14 thì sửa trong `n8n-workflows/ai/build.cjs`, rồi chạy `node n8n-workflows/ai/build.cjs` để sinh lại JSON.

## 3. Frontend (Vercel)

Không cần biến mới. Proxy chỉ cho trình duyệt dùng các route `ai/weather/scenario`, `ai/forecast/:room` (GET, và POST `/run`) và `ai/assistant/:room`. Hai route `ai/context` và `POST ai/forecast/:room` chỉ n8n được gọi. Route AI có thời gian chờ 55 giây (`maxDuration = 60`).

Micro dùng Web Speech API, chạy được trên **Chrome/Edge** qua HTTPS (Vercel) hoặc `localhost`. Lần đầu trình duyệt sẽ hỏi quyền dùng micro.

## 4. Kịch bản demo (khoảng 5 phút)

Chuẩn bị: mở dashboard trước 5 phút để Render thức dậy. Simulator chạy ở chế độ HTTP, phòng có người, cài sẵn các giá trị bên dưới.

**Demo A — Nắng nóng: làm mát trước**
1. Simulator: 29 °C, ẩm 60 %, CO₂ 800 ppm, 4 người. Ở nhiệt độ này quạt nằm trong vùng linh hoạt (28–30 °C) nên quạt đang tắt.
2. Dashboard: chọn **Nắng nóng**, rồi bấm **Phân tích ngay**. Biểu đồ hiện đường dự báo ngoài trời lên 37 °C và đường AI dự đoán nhiệt độ phòng tăng dần. Mục kế hoạch hiện "Sau … phút → Bật quạt".
3. Đợi 1–2 bản tin. Quyết định mới hiện nhãn **⏱ Làm mát trước đợt nóng**, quạt bật mức 2 và có ACK.
4. Chọn **Khô mát** để đối chứng: rủi ro trở về ổn định và quạt không còn bị ép bật.

**Demo A2 — Sắp mưa: đóng thông gió, hút ẩm trước**
1. Simulator: 28.5 °C, ẩm 72 %, CO₂ 1100 ppm, 4 người.
2. Chọn **Sắp mưa**. Quyết định hiện **Đóng thông gió trước mưa** và **Hút ẩm trước mưa**.
3. Nếu tăng CO₂ lên trên 1200 ppm, thông gió vẫn bật. Đây là ý để nhấn mạnh khi trình bày: an toàn không khí luôn được ưu tiên hơn dự báo.

**Demo B — Trợ lý**
- Bấm 🎤 và nói "Phòng nóng quá" → bật quạt mức 3.
- Gõ "Bật quạt mức 3 và tắt đèn" → hai lệnh được tách riêng, mỗi lệnh có ✓.
- Gõ "Chuẩn bị thuyết trình" → đèn 30 %.
- Hỏi "Phòng đang bao nhiêu độ?" → trả lời bằng số liệu thật, không gửi lệnh nào.
- Mỗi lệnh từ trợ lý giữ quyền tay 15 phút. Ô thiết bị hiện "THỦ CÔNG". Bấm **Trả về AUTO** để AI lấy lại quyền điều khiển.

Sau buổi demo, nhớ chọn lại **Thời tiết thật**.

## 5. Test

`npm test --prefix backend` chạy luôn `tests/ai-features.test.cjs`. File này kiểm tra:
- các kịch bản thời tiết;
- rule làm mát trước, chặn thông gió khi sắp mưa, và ưu tiên CO₂;
- WF13/WF14 ở cả nhánh AI hợp lệ và nhánh fallback;
- bộ phân tích câu tiếng Việt;
- việc lưu proposal;
- luồng trợ lý → WF03.

`npm test --prefix frontend` kiểm tra danh sách route mà proxy cho phép.

## Báo cáo AI và duyệt ngưỡng (WF11, WF12)
Trang **Báo cáo** tính số liệu trực tiếp từ telemetry; AI viết nhận xét, việc nên làm và có thể đề xuất ngưỡng mới.

1. Chọn Ngày hoặc Tuần, bấm **Phân tích bằng AI**.
2. Nếu có mục **Đề xuất đổi ngưỡng**, bấm **Duyệt và áp dụng**: hệ thống tạo phiên bản ngưỡng mới, WF02 dùng từ lượt cảm biến tiếp theo.
3. Bấm **Quay lại ngưỡng trước đó**, hoặc mở **Lịch sử thay đổi ngưỡng** để chọn phiên bản cũ hơn.

Mỗi lần duyệt chỉ đổi trong giới hạn: quạt ±2°C (24–34), độ ẩm ±10% (55–85), CO₂ ±200 ppm (800–1500), ánh sáng ±15% (15–60). AI chỉ đề xuất khi số liệu ủng hộ. Để demo, cho simulator chạy phòng nóng hoặc CO₂ cao vài phút trước khi phân tích.
