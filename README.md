---
title: LumenVault 3D
emoji: 🎞️
colorFrom: gray
colorTo: red
sdk: docker
app_port: 7860
pinned: false
---

# LumenVault 3D — Webapp Upload Ảnh & Video Rust (Giao diện 3D + HTTPS Cố định)

Ứng dụng web viết bằng **Rust (`Axum 0.8 + Tokio`)** kết hợp sân khấu triển lãm **3D Three.js** cho phép tải lên ảnh và video dung lượng lớn (tới **2 GB**, chia nhỏ thành các chunk **8 MB** để vượt giới hạn 100 MB của Cloudflare Free) và phát lại mượt mà với **HTTP `206 Partial Content` Byte-Range Streaming**.

## Tính năng chính

- **Không gian 3D tương tác (Three.js):** 3 bố cục (`Vòng 3D`, `Xoắn ốc`, `Tường 3D`) + chế độ `Lưới`, xoay/thu phóng camera bằng chuột hoặc phím mũi tên `←` / `→`.
- **Upload chia nhỏ (Chunked Upload):** Tự động tách file thành các chunk `8 MB` ở trình duyệt, trích xuất thumbnail JPEG trực tiếp cho cả ảnh lẫn video bằng `<canvas>`.
- **Phân quyền bảo vệ công khai:** Ai mở link cũng xem và phát được; mọi thao tác **Tải lên / Đổi tên / Xóa** yêu cầu mở khóa bằng **mã PIN (`VAULT_PIN`)**.

---

## Triển khai HTTPS Cố định (3 Cách Khuyên Dùng)

### Cách 1: Hugging Face Docker Space (Miễn phí trên Cloud — có sẵn link `https://...hf.space` cố định)

Repo đã cấu hình sẵn [Dockerfile](./Dockerfile) (`port 7860`) và metadata YAML ở đầu file này:

1. Đăng nhập [huggingface.co](https://huggingface.co) → **New Space**.
2. Điền tên Space (ví dụ `media-vault-3d`), chọn SDK: **Docker** (Blank), phần **Space Hardware**: `CPU basic (free)`.
3. Trong tab **Settings → Variables and secrets** của Space, thêm Secret mới:
   - `VAULT_PIN` = mã PIN quản trị bạn chọn (vd `987654`).
4. Push code repo này lên remote Git của Hugging Face Space (hoặc clone Space về rồi copy code sang):
   ```bash
   git remote add hf https://huggingface.co/spaces/<USER_HF>/<TEN_SPACE>
   git push hf main
   ```
5. Đợi Space build xong Rust Docker image → web tự mở công khai ở `https://<USER_HF>-<TEN_SPACE>.hf.space`.

*(Lưu ý gói Free của Hugging Face Space: nếu không có người truy cập trong một khoảng thời gian Space sẽ tự ngủ và tự thức khi có người mở lại; dữ liệu container không gắn Persistent Storage trả phí sẽ bị reset khi Space khởi động lại / rebuild).*

---

### Cách 2: GitHub Codespaces (Chạy liên tục với Watchdog + Auto-Start, hỗ trợ Ngrok Static Domain & link `*.app.github.dev`)

Đã cấu hình sẵn [`.devcontainer/devcontainer.json`](./.devcontainer/devcontainer.json) (build sẵn bản `--release`, cài sẵn `cloudflared` + `ngrok`, tự mở cổng `3080` Public và tự chạy `./start.sh --bg` mỗi khi Codespace khởi động nếu đã có `.env`):

1. Mở repo trên GitHub → bấm **Code → Codespaces → Create codespace on main**.
2. Nâng thời gian chờ ngủ của Codespaces lên tối đa (`240 phút` / 4 giờ) tại **GitHub Profile → Settings → Codespaces → Default idle timeout** *(lưu ý nền tảng GitHub vẫn giới hạn chạy liên tục tối đa 12 giờ trước khi tự dừng dù đang ở gói Pro)*.
3. Tạo file `.env` trong Codespace (đặt `VAULT_PIN` mới và điền `NGROK_AUTHTOKEN` + `NGROK_DOMAIN` hoặc `CF_TUNNEL_TOKEN`):
   ```bash
   cat << 'EOF' > .env
   PORT=3080
   VAULT_PIN=987654
   NGROK_AUTHTOKEN=dán_token_ngrok
   NGROK_DOMAIN=ten-cua-ban.ngrok-free.app
   EOF
   ```
4. Chạy ở chế độ nền kèm watchdog tự khởi động lại nếu rớt tunnel/server:
   ```bash
   ./start.sh --bg
   ```
   Terminal sẽ in ngay link **Ngrok Static Domain (`https://...`)** lẫn link **GitHub Codespaces (`https://<codespace>-3080.app.github.dev`)**. Token đăng nhập PIN được lưu bền vững vào `data/sessions.json` nên trình duyệt không phải nhập lại PIN khi server khởi động lại (trừ khi bạn đổi `VAULT_PIN`).

---

### Cách 3: Chạy ngay từ máy Windows + Ngrok Static Domain cố định

Nếu bạn muốn mở link HTTPS cố định từ chính máy Windows của bạn:

1. Cài Ngrok trên Windows (1 lần duy nhất):
   ```powershell
   winget install Ngrok.Ngrok
   ```
2. Kiểm tra file `.env` (đã điền sẵn `VAULT_PIN`, `NGROK_AUTHTOKEN`, `NGROK_DOMAIN`).
3. Chạy:
   ```powershell
   .\start.ps1
   ```
   Script tự build Rust, mở server `:3080` và tự bật `ngrok` trỏ thẳng về tên miền tĩnh `https://...` trong `.env`.

---

### Cách 4: Chạy trên Ubuntu VPS thật (có hỗ trợ Cloudflare Named Tunnel & Ngrok)

Trên VPS Ubuntu thật (không ép qua proxy chặn socket):

```bash
git clone https://github.com/Thiennhan20/media-vault-3d.git
cd media-vault-3d
cp .env.example .env
# Điền VAULT_PIN và CF_TUNNEL_TOKEN (hoặc NGROK_AUTHTOKEN + NGROK_DOMAIN) vào .env
nohup ./start.sh > /tmp/boot.log 2>&1 &
```

---

## Kiểm thử tự động (Rust)

```bash
cargo test
```
