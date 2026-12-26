# Triển khai toàn bộ lên một host (Docker)

Một máy chạy đủ 6 container: **postgres, backend, frontend, simulator, n8n** và **Caddy**. Caddy tự xin chứng chỉ HTTPS miễn phí.

| Địa chỉ | Dịch vụ |
|---|---|
| `https://app.<DOMAIN>` | Dashboard |
| `https://n8n.<DOMAIN>` | n8n (tài khoản n8n riêng) |
| `https://sim.<DOMAIN>` | Simulator (có mật khẩu) |

Backend và Postgres **không mở ra Internet**. Dashboard, n8n và simulator gọi backend qua mạng nội bộ Docker. Sau khi chuyển lên host, không còn cần ngrok, Render hay Vercel.

## 0. Yêu cầu
- Ubuntu/Debian đã cài Docker và Docker Compose plugin. Kiểm tra bằng `docker compose version`.
- RAM tối thiểu 2 GB, nên có 4 GB. Nếu máy dưới 4 GB, tạo swap trước để bước build không bị dừng giữa chừng:
  ```bash
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
  ```
- **Mở cổng 80 và 443.** Mở ở firewall của nhà cung cấp (Azure: Network security group; GCP: VPC firewall; AWS: Security group) và cả trên máy nếu có `ufw`: `sudo ufw allow 80,443/tcp`.

## 1. Tên miền
- **Không có domain:** dùng `<IP-public>.sslip.io`, ví dụ `20.10.30.40.sslip.io`. Các tên `app.20.10.30.40.sslip.io`… tự trỏ về IP đó, không cần cấu hình gì. Đây là mặc định của `init.sh`.
- **Có domain:** tạo 3 bản ghi A là `app`, `n8n`, `sim`, cùng trỏ về IP của host.

## 2. Lấy code và khởi tạo
```bash
git clone https://github.com/KLKhoaLe/smart_classroom_V2.git smart-room
cd smart-room/deploy
sh init.sh                      # hoặc: sh init.sh tenmien.com
```
`init.sh` tạo file `deploy/.env` với mật khẩu ngẫu nhiên, và in ra **mật khẩu simulator**. Hãy lưu mật khẩu này lại.

Mở `deploy/.env` và điền `GROQ_API_KEY=...`. Nếu để trống, AI tự chuyển sang chạy theo quy tắc.

## 3. Chạy
```bash
docker compose up -d --build     # lần đầu khoảng 5–10 phút
docker compose ps                # tất cả phải ở trạng thái running/healthy
docker compose logs -f backend   # phải thấy "Seed hoàn tất" rồi "API: http://localhost:3001/api"
```
Backend tự chạy migration, seed và cài cấu hình giám sát (cho WF07–09) mỗi lần khởi động. Các thao tác này chạy lại nhiều lần cũng không bị trùng dữ liệu.

## 4. n8n — làm ngay sau bước 3
1. Mở `https://n8n.<DOMAIN>` và **tạo tài khoản owner ngay**. Ai vào trang này đầu tiên sẽ thành owner.
2. Import và kích hoạt cả 14 workflow:
   ```bash
   docker compose exec n8n n8n import:workflow --separate --input=/workflows
   docker compose exec n8n sh -c 'for id in $(n8n list:workflow 2>/dev/null | grep "|" | cut -d"|" -f1); do n8n publish:workflow --id=$id; done'
   docker compose restart n8n
   ```
3. Kiểm tra: trong n8n, cả 14 workflow phải hiện Active/Published.

Các biến `BACKEND_BASE_URL`, token, `GROQ_API_KEY`… đã được truyền vào n8n từ `compose.yaml`, không phải nhập tay.

## 5. Simulator và dashboard
- Mở `https://sim.<DOMAIN>` (user `admin`, mật khẩu do `init.sh` in ra). Simulator đã ở chế độ **HTTP**, và các URL đã trỏ sẵn tới n8n/backend nội bộ. Chọn kịch bản rồi bấm **Bắt đầu**.
- Mở `https://app.<DOMAIN>`. Dữ liệu cảm biến, quyết định và lệnh sẽ xuất hiện sau vài giây. Hai panel AI nằm ở đầu trang.

## 6. Vận hành hằng ngày
| Việc | Lệnh (chạy trong `deploy/`) |
|---|---|
| Cập nhật code | `git pull && docker compose up -d --build` |
| Cập nhật một workflow | `docker compose exec n8n n8n import:workflow --input=/workflows/<file>.json`, sau đó `publish:workflow --id=<id>`, rồi `docker compose restart n8n` |
| Xem log | `docker compose logs -f --tail=100 backend n8n` |
| Sao lưu DB | `docker compose exec -T postgres pg_dump -U smartuser smart_classroom_v2 > backup-$(date +%F).sql` |
| Khôi phục DB | `docker compose exec -T postgres psql -U smartuser smart_classroom_v2 < backup.sql` |
| Dừng (giữ dữ liệu) | `docker compose down` |
| Xóa sạch dữ liệu | `docker compose down -v` (không hoàn tác được) |

Import lại WF11 và WF12 (báo cáo AI), chạy trong thư mục `deploy` sau khi `git pull`:
```bash
docker compose exec n8n n8n import:workflow --input=/workflows/11_DAILY_REPORT.json
docker compose exec n8n n8n import:workflow --input=/workflows/12_WEEKLY_AI_OPTIMIZATION.json
docker compose exec n8n n8n publish:workflow --id=5ruKQh3zhNNCHRpw
docker compose exec n8n n8n publish:workflow --id=GUP9WDzFI5WPCmIf
docker compose restart n8n
```

Các workflow trong repo có `id` cố định, nên import lại thì n8n cập nhật đúng workflow cũ thay vì tạo bản trùng.

## 7. Lỗi thường gặp
- **Trình duyệt báo lỗi chứng chỉ, hoặc Caddy log `challenge failed`:** cổng 80/443 chưa mở, hoặc DNS chưa trỏ đúng IP. Sửa xong thì chạy `docker compose restart caddy`.
- **502 Bad Gateway:** dịch vụ phía sau chưa khởi động xong hoặc đã dừng. Xem `docker compose ps` và log của dịch vụ đó.
- **Build bị `Killed`:** máy hết RAM, tạo swap như ở bước 0.
- **Dashboard báo "Không kết nối được backend":** xem `docker compose logs backend`, thường do sai `POSTGRES_PASSWORD` sau khi sửa `.env`. Mật khẩu chỉ áp dụng lúc tạo volume lần đầu.
- **AI báo `n8n ... trả HTTP 404`:** workflow 13/14 chưa được publish, hoặc n8n chưa restart sau khi publish.
- **Simulator báo lỗi 401:** `OUTBOUND_TOKEN` phải bằng `API_TOKEN`. Compose đã tự đặt; chỉ sai khi bạn sửa tay trong giao diện simulator.

## 8. Ghi chú bảo mật
- Không commit `deploy/.env` và `deploy/sim_auth.caddy`. Cả hai đã có trong `.gitignore`.
- Seed tạo sẵn 3 tài khoản mẫu (`admin`/`admin123`, `operator`/`operator123`, `viewer`/`viewer123`) cho API đăng nhập. Nên đổi mật khẩu nếu dùng lâu dài.
