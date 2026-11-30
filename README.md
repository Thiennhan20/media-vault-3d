# LumenVault 3D — Webapp Upload Ảnh & Video Rust (Giao diện 3D + Tên miền cố định)

Ứng dụng web viết bằng **Rust (`Axum 0.8 + Tokio`)** kết hợp sân khấu triển lãm **3D Three.js** cho phép tải lên ảnh và video dung lượng lớn (tới **2 GB**, chia nhỏ thành các chunk **8 MB** để vượt giới hạn 100 MB của Cloudflare Free) và phát lại mượt mà với **HTTP `206 Partial Content` Byte-Range Streaming**.

## Tính năng chính

- **Không gian 3D tương tác (Three.js):** 3 bố cục (`Vòng 3D`, `Xoắn ốc`, `Tường 3D`) + chế độ `Lưới`, xoay/thu phóng camera bằng chuột hoặc phím mũi tên `←` / `→`.
- **Upload chia nhỏ (Chunked Upload):** Tự động tách file thành các chunk `8 MB` ở trình duyệt, trích xuất thumbnail JPEG trực tiếp cho cả ảnh lẫn video bằng `<canvas>`, vượt qua giới hạn `100 MB/request` của Cloudflare Tunnel miễn phí.
- **Phân quyền bảo vệ công khai:** Ai mở link cũng xem và phát được ảnh/video; mọi thao tác **Tải lên / Đổi tên / Xóa** yêu cầu mở khóa bằng **mã PIN (`VAULT_PIN`)**.
- **Tích hợp sẵn 2 cơ chế tên miền cố định trong [`start.sh`](./start.sh):**
  1. **Cloudflare Named Tunnel** (`CF_TUNNEL_TOKEN`) — khuyên dùng nếu bạn có tên miền riêng trỏ về Cloudflare.
  2. **Ngrok Static Domain miễn phí** (`NGROK_AUTHTOKEN` + `NGROK_DOMAIN`) — dùng domain tĩnh miễn phí `*.ngrok-free.app` nếu chưa mua tên miền.
  3. **Cloudflare Quick Tunnel** — tự bật khi chưa điền token nào để test nhanh ngay lập tức.

---

## Chạy thử trên Windows (Local)

```powershell
copy .env.example .env
# Sửa VAULT_PIN trong .env nếu muốn đổi mã PIN mặc định (1234)
./start.ps1
```

Mở trình duyệt vào `http://127.0.0.1:3080`.

---

## Triển khai A–Z trên Ubuntu VPS / `box.simular.ai` với Tên miền cố định

### Bước 1: Đưa code lên máy Ubuntu / Box

Nếu bạn push thư mục `media-vault-3d` lên GitHub của bạn:

```bash
git clone <LINK_REPO_CUA_BAN> media-vault-3d
cd media-vault-3d
cp .env.example .env
chmod +x start.sh
```

Mở `.env` (hoặc dùng `cat << 'EOF' > .env`) để đặt **mã PIN** và **cấu hình tên miền cố định** theo **1 trong 2 cách** dưới đây.

---

### Cách 1: Tên miền cố định qua Cloudflare Named Tunnel (Khuyên dùng)

Yêu cầu: có 1 tên miền đã trỏ Nameserver về Cloudflare (không hỗ trợ `*.duckdns.org` vì DuckDNS không trỏ CNAME/NS sang Cloudflare Tunnel được).

1. Vào **Cloudflare Zero Trust Dashboard → Networking → Tunnels → Create a tunnel**.
2. Chọn **Cloudflared**, đặt tên tunnel (ví dụ `vault-3d`), copy chuỗi **Token** (`CF_TUNNEL_TOKEN`).
3. Trong tab **Published application routes (Public Hostname)** của tunnel đó:
   - **Subdomain + Domain**: ví dụ `vault.tenmiencuaban.com`
   - **Service Type**: `HTTP`
   - **URL**: `127.0.0.1:3080`
4. Điền vào `.env` trên máy Ubuntu:
   ```env
   PORT=3080
   VAULT_PIN=987654
   CF_TUNNEL_TOKEN=eyJhIjoi...TOKEN_CUA_BAN...
   ```

---

### Cách 2: Tên miền cố định miễn phí qua Ngrok Static Domain (`*.ngrok-free.app`)

Dùng cách này nếu bạn **chưa có tên miền riêng**:

1. Đăng ký tài khoản miễn phí tại [dashboard.ngrok.com](https://dashboard.ngrok.com).
2. Vào **Your Authtoken** copy `NGROK_AUTHTOKEN`.
3. Vào **Domains** (miễn phí 1 static domain/tài khoản) tạo domain tĩnh dạng `ten-cua-ban.ngrok-free.app`.
4. Điền vào `.env` trên máy Ubuntu:
   ```env
   PORT=3080
   VAULT_PIN=987654
   NGROK_AUTHTOKEN=2abc...TOKEN_CUA_BAN...
   NGROK_DOMAIN=ten-cua-ban.ngrok-free.app
   ```

*(Lưu ý: Ngrok gói miễn phí có thể hiện màn hình xác nhận "Visit Site" ở lần truy cập đầu tiên trên trình duyệt mới; Cloudflare Named Tunnel không có màn hình này).*

---

### Bước 2: Chạy ngầm không tắt khi đóng Terminal

Trên `box.simular.ai` / Ubuntu, chạy lệnh sau để khởi động Rust server + Tunnel cố định chạy ngầm:

```bash
nohup ./start.sh > /tmp/boot.log 2>&1 &
```

Đợi ~20–40 giây (lần đầu cài/biên dịch Rust) rồi xem kết quả & link:

```bash
cat /tmp/boot.log
```

Hoặc xem log chi tiết:

```bash
tail -n 30 /tmp/lumenvault.log
tail -n 30 /tmp/tunnel.log
```

Dừng toàn bộ dịch vụ khi cần:

```bash
pkill -f "start.sh"; pkill -x lumen_vault_3d; pkill -f cloudflared; pkill -f ngrok
```

---

## Kiểm thử tự động (Rust)

```bash
cargo test
```

